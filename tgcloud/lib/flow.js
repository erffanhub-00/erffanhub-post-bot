// All bot logic, dependency-injected ({ api, store }) so it can be
// tested with fakes. Handlers only wire the real sdk in.
//
// Public channel-post builder: anyone can use it, and each user
// publishes only to their own channel (the bot must be an admin
// there with only the post-messages permission). All state —
// channel, wizard, pending draft, notice — is keyed per user.
//
// Two modes:
//  A) «متن آماده + مدیریت دکمه‌ها» — the user sends the complete
//     ready post text (title, body, hashtag, all clean); the bot
//     shows it live and only manages the buttons under it: add as
//     many as they want, each with its own color
//     (green/blue/red/grey/glass) and its own place — beside the
//     previous button or on a new row, any mix. The preview's
//     keyboard updates after every change.
//  B) «حالت داخل متن» — one copy-ready draft with pipe button
//     lines («سبز | متن | لینک», « + » for side by side). Button
//     lines keep their place: interleaved with text they publish
//     rich (buttons inside the bubble, mid-message); only at the
//     end they publish as a normal message.
// Either way the user sees the exact preview and publishes only by
// tapping «انتشار».
//
// Message management: one live notice/prompt per user (a new one
// replaces the old), one live preview, answers are deleted once
// used, cancel deletes everything, and after publishing only
// «منتشر شد» with the post link and a next-post button remains.

import {
  DraftError,
  MAX_BUTTONS,
  MAX_ROW_BUTTONS,
  MAX_TEXT_LENGTH,
  SAMPLE_DRAFT,
  helpText,
  menuText,
  normalizeChannel,
  draftSource,
  parseDraft,
  parsePlainButton,
} from './pure.js';
import { sendDraft, sendPost, urlButton } from './buttons.js';

const MENU_KEYBOARD = [
  [{ text: '📝 متن آماده + دکمه‌ها', callback_data: 'menu:ready' }],
  [
    { text: '✍️ حالت داخل متن', callback_data: 'menu:inline' },
    { text: '🧪 نمونه آماده', callback_data: 'menu:sample' },
  ],
  [
    { text: '📣 کانال من', callback_data: 'menu:channel' },
    { text: '📖 راهنما', callback_data: 'menu:guide' },
  ],
];

const COLOR_CHOICES = [
  [
    { text: '🟢 سبز', callback_data: 'wiz:color:success' },
    { text: '🔵 آبی', callback_data: 'wiz:color:primary' },
    { text: '🔴 قرمز', callback_data: 'wiz:color:danger' },
  ],
  [
    { text: '⚪ خاکستری', callback_data: 'wiz:color:grey' },
    { text: '🫧 شیشه‌ای', callback_data: 'wiz:color:glass' },
  ],
];

const COLOR_NAMES = {
  success: 'سبز',
  primary: 'آبی',
  danger: 'قرمز',
  grey: 'خاکستری',
  glass: 'شیشه‌ای',
};

export function createFlow({ api, store, now = Date.now }) {
  const key = (userId, name) => `user:${userId}:${name}`;

  async function deleteBestEffort(chatId, messageId) {
    if (!chatId || !messageId) return;
    try {
      await api.deleteMessage({ chat_id: chatId, message_id: messageId });
    } catch {
      // Already gone — never fatal.
    }
  }

  async function readJson(userId, name) {
    try {
      const raw = await store.getSetting(key(userId, name));
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  const saveJson = (userId, name, value) =>
    store.setSetting(key(userId, name), value ? JSON.stringify(value) : '');
  const getChannel = async (userId) =>
    (await store.getSetting(key(userId, 'channel'))) || null;

  // Ownership: only a channel creator/administrator may publish
  // there. Checked when the channel is set and again at publish,
  // so the bot being admin in someone else's channel can never be
  // used by a stranger (e.g. via a site-output channel line).
  async function verifyChannelOwner(userId, channel) {
    try {
      const member = await api.getChatMember({
        chat_id: channel,
        user_id: userId,
      });
      return member?.status === 'creator' || member?.status === 'administrator';
    } catch {
      return false;
    }
  }
  const ownerError = (channel) =>
    `نمی‌توانم ${channel} را کانال تو ثبت کنم. فقط سازنده یا ادمین کانال می‌تواند در آن منتشر کند.\nربات را در کانال خودت ادمین کن (فقط اجازه «ارسال پیام») و مطمئن شو خودت هم ادمین همان کانالی، بعد دوباره بفرست.`;

  // Simple per-user rate limit, stored with the user's state.
  async function rateLimited(userId, kind, limit, windowMs) {
    const rate = (await readJson(userId, 'rate')) || {};
    const cutoff = now() - windowMs;
    rate[kind] = (rate[kind] || []).filter((t) => t > cutoff);
    if (rate[kind].length >= limit) {
      await saveJson(userId, 'rate', rate);
      return true;
    }
    rate[kind].push(now());
    await saveJson(userId, 'rate', rate);
    return false;
  }

  // Help, warnings, menus and prompts share one slot per user: a
  // new notice replaces the previous one instead of piling up.
  async function clearNotice(userId, chatId) {
    const noticeId =
      Number(await store.getSetting(key(userId, 'notice'))) || null;
    if (noticeId) {
      await store.setSetting(key(userId, 'notice'), '');
      await deleteBestEffort(chatId, noticeId);
    }
  }

  async function sendText(userId, chatId, text, keyboard = null) {
    await clearNotice(userId, chatId);
    try {
      const sent = await api.sendMessage({
        chat_id: chatId,
        text,
        link_preview_options: { is_disabled: true },
        reply_markup: keyboard
          ? { inline_keyboard: keyboard }
          : { remove_keyboard: true },
      });
      if (sent?.message_id) {
        await store.setSetting(key(userId, 'notice'), String(sent.message_id));
      }
      return sent;
    } catch {
      // The user blocked the bot or it is unreachable; nothing to do.
      return null;
    }
  }

  async function showMenu(userId, chatId) {
    await sendText(userId, chatId, menuText(await getChannel(userId)), MENU_KEYBOARD);
  }

  async function showPreview(chatId, draft) {
    const preview = await sendDraft(api, chatId, draft);
    let control;
    try {
      control = await api.sendMessage({
        chat_id: chatId,
        text: 'پیش‌نمایش بالاست. منتشرش کنم؟',
        reply_markup: {
          inline_keyboard: [
            [
              { text: '✅ انتشار', callback_data: 'publish', style: 'success' },
              { text: '✏️ ویرایش', callback_data: 'edit' },
              { text: '✖️ لغو', callback_data: 'cancel' },
            ],
            [{ text: '📝 ساخت پست جدید', callback_data: 'menu:ready' }],
          ],
        },
      });
    } catch (error) {
      await deleteBestEffort(chatId, preview?.message_id);
      throw error;
    }
    return { previewId: preview?.message_id, controlId: control?.message_id };
  }

  async function presentDraft(userId, chatId, draft, sourceMessageId = null) {
    const previous = await readJson(userId, 'draft');
    let ids;
    try {
      ids = await showPreview(chatId, draft);
    } catch {
      await sendText(
        userId,
        chatId,
        'پیش‌نمایش ساخته نشد؛ دوباره بفرست.',
        MENU_KEYBOARD,
      );
      return;
    }
    if (previous) {
      await deleteBestEffort(chatId, previous.previewId);
      await deleteBestEffort(chatId, previous.controlId);
    }
    await clearNotice(userId, chatId);
    await saveJson(userId, 'draft', { ...draft, ...ids });
    // The preview replaces the user's draft message; a malformed
    // draft stays in the chat so it can be fixed and resent.
    await deleteBestEffort(chatId, sourceMessageId);
  }

  async function handleInlineDraft(userId, chatId, input, sourceMessageId) {
    if (await rateLimited(userId, 'drafts', 20, 60_000)) {
      await sendText(userId, chatId, 'کمی صبر کن؛ پیش‌نویس‌های زیادی پشت سر هم فرستادی. یک دقیقه بعد دوباره بفرست.', MENU_KEYBOARD);
      return;
    }
    let draft;
    try {
      draft = parseDraft(input);
    } catch (error) {
      if (error instanceof DraftError) {
        await sendText(userId, chatId, error.message, MENU_KEYBOARD);
        return;
      }
      throw error;
    }
    await presentDraft(userId, chatId, draft, sourceMessageId);
  }

  // --- Wizard (mode A + channel setup) --------------------------
  // Mode A steps: text → build (live preview + controls) ⇄ add →
  // color → place (beside previous / new row). The wizard state
  // holds rows: [[{ text, url, color }]] exactly as arranged.

  const NAV = [
    { text: '⬅️ برگشت', callback_data: 'wiz:back' },
    { text: '✖️ انصراف', callback_data: 'wiz:cancel' },
  ];
  const CANCEL_ONLY = [[{ text: '✖️ انصراف', callback_data: 'wiz:cancel' }]];

  const buttonCount = (wizard) =>
    (wizard.rows || []).reduce((sum, row) => sum + row.length, 0);

  const toRows = (wizard) =>
    (wizard.rows || []).map((row) =>
      row.map((b) =>
        urlButton(
          b.text,
          b.url,
          ['success', 'primary', 'danger'].includes(b.color)
            ? b.color
            : undefined,
        ),
      ),
    );

  // The live preview under the user's text: edit its keyboard in
  // place; if that fails, resend the preview cleanly.
  async function refreshPreview(chatId, wizard) {
    const rows = toRows(wizard);
    if (wizard.previewId) {
      try {
        await api.editMessageReplyMarkup({
          chat_id: chatId,
          message_id: wizard.previewId,
          reply_markup: { inline_keyboard: rows },
        });
        return;
      } catch {
        await deleteBestEffort(chatId, wizard.previewId);
      }
    }
    const preview = await sendPost(api, chatId, wizard.text, rows);
    wizard.previewId = preview?.message_id;
  }

  // Build controls under the live preview.
  async function showBuild(userId, chatId, wizard) {
    wizard.step = 'build';
    await saveJson(userId, 'wizard', wizard);
    const count = buttonCount(wizard);
    const summary = (wizard.rows || [])
      .map(
        (row) =>
          row.map((b) => `${b.text} (${COLOR_NAMES[b.color]})`).join(' + '),
      )
      .join('\n');
    await sendText(
      userId,
      chatId,
      count
        ? `پیش‌نمایش بالاست و دکمه‌ها زیرش زنده عوض می‌شوند.\n${summary}\n\nدکمه دیگری هم می‌توانی اضافه کنی؛ هر تعداد، هر رنگ، هر چینش.`
        : 'متنت بالاست. حالا دکمه‌های زیرش را بساز؛ هر تعداد، هر رنگ، کنار هم یا ردیف جدا.',
      [
        [{ text: '➕ افزودن دکمه', callback_data: 'wiz:add' }],
        ...(count
          ? [[{ text: '🗑 حذف آخرین دکمه', callback_data: 'wiz:delete-last' }]]
          : []),
        [
          {
            text: '✅ تمام شد، پیش‌نمایش نهایی',
            callback_data: 'wiz:buttons-done',
            style: 'success',
          },
        ],
        [{ text: '✖️ انصراف', callback_data: 'wiz:cancel' }],
      ],
    );
  }

  async function wizardPrompt(userId, chatId, wizard) {
    if (wizard.step === 'build') {
      await showBuild(userId, chatId, wizard);
      return;
    }
    const prompts = {
      channel: [
        [
          '📣 کانال تو کدام است؟ آیدی‌اش را بفرست؛ مثلاً @erffan_hub',
          'ربات را هم در کانالت ادمین کن، فقط با اجازه «ارسال پیام».',
        ].join('\n'),
        CANCEL_ONLY,
      ],
      text: [
        [
          'متن کامل و آماده پست را بفرست؛ عنوان، متن و هشتگ همه داخل خودش.',
          'بعدش پیامت را نشان می‌دهم و فقط دکمه‌های زیرش را با هم می‌سازیم.',
        ].join('\n'),
        CANCEL_ONLY,
      ],
      inline: [
        [
          'متن کامل پست را یکجا بفرست؛ دکمه‌ها داخل خود متن:',
          'سبز | متن دکمه | https://example.com',
          'دکمه‌ها با + در یک خط، کنار هم می‌نشینند.',
        ].join('\n'),
        CANCEL_ONLY,
      ],
      add: [
        'دکمه جدید را بفرست.\nقالب: متن دکمه | https://example.com',
        [NAV],
      ],
      color: [
        `رنگ دکمه «${wizard.pending?.text ?? ''}» چه باشد؟`,
        [...COLOR_CHOICES, NAV],
      ],
      place: [
        `دکمه «${wizard.pending?.text ?? ''}» کجا بنشیند؟`,
        [
          [
            ...(wizard.rows?.[wizard.rows.length - 1]?.length <
            MAX_ROW_BUTTONS
              ? [{ text: '↔️ کنار دکمه قبلی', callback_data: 'wiz:place:side' }]
              : []),
            { text: '⬇️ ردیف جدید', callback_data: 'wiz:place:row' },
          ],
          NAV,
        ],
      ],
    };
    const [text, keyboard] = prompts[wizard.step];
    await saveJson(userId, 'wizard', wizard);
    await sendText(userId, chatId, text, keyboard);
  }

  async function wizardError(userId, chatId, wizard, message, text) {
    await deleteBestEffort(chatId, message.message_id);
    await saveJson(userId, 'wizard', wizard);
    await sendText(userId, chatId, text, [
      [{ text: '↩️ ادامه', callback_data: 'wiz:resume' }],
      [{ text: '✖️ انصراف', callback_data: 'wiz:cancel' }],
    ]);
  }

  // Place the pending button and return to the live build view.
  async function placeButton(userId, chatId, wizard, beside) {
    const button = wizard.pending;
    delete wizard.pending;
    wizard.rows = wizard.rows || [];
    if (beside && wizard.rows.length) {
      wizard.rows[wizard.rows.length - 1].push(button);
    } else {
      wizard.rows.push([button]);
    }
    await refreshPreview(chatId, wizard);
    await showBuild(userId, chatId, wizard);
  }

  // «تمام شد»: the live preview becomes the final preview; only
  // the control message changes to publish/cancel.
  async function finishWizard(userId, chatId, wizard) {
    const draft = { text: wizard.text, rows: toRows(wizard) };
    const previewId = wizard.previewId;
    await saveJson(userId, 'wizard', null);
    await clearNotice(userId, chatId);
    const previous = await readJson(userId, 'draft');
    if (previous) {
      await deleteBestEffort(chatId, previous.previewId);
      await deleteBestEffort(chatId, previous.controlId);
    }
    let control;
    try {
      control = await api.sendMessage({
        chat_id: chatId,
        text: 'پیش‌نمایش نهایی بالاست. منتشرش کنم؟',
        reply_markup: {
          inline_keyboard: [
            [
              { text: '✅ انتشار', callback_data: 'publish', style: 'success' },
              { text: '✏️ ویرایش', callback_data: 'edit' },
              { text: '✖️ لغو', callback_data: 'cancel' },
            ],
            [{ text: '📝 ساخت پست جدید', callback_data: 'menu:ready' }],
          ],
        },
      });
    } catch {
      await deleteBestEffort(chatId, previewId);
      await presentDraft(userId, chatId, draft);
      return;
    }
    await saveJson(userId, 'draft', {
      ...draft,
      previewId,
      controlId: control?.message_id,
    });
  }

  // After the channel is set, continue whatever the user started.
  async function continueAfterChannel(userId, chatId, next) {
    if (next === 'ready') {
      await wizardPrompt(userId, chatId, { step: 'text', rows: [] });
    } else if (next === 'inline') {
      await wizardPrompt(userId, chatId, { step: 'inline', rows: [] });
    } else if (next === 'sample') {
      await handleInlineDraft(userId, chatId, SAMPLE_DRAFT, null);
    } else if (next === 'publish') {
      await sendText(
        userId,
        chatId,
        'کانال ثبت شد ✅ حالا روی «انتشار» پیش‌نمایش بزن.',
        MENU_KEYBOARD,
      );
    } else {
      await showMenu(userId, chatId);
    }
  }

  async function startMode(userId, chatId, mode) {
    if (!(await getChannel(userId))) {
      await wizardPrompt(userId, chatId, { step: 'channel', next: mode, rows: [] });
      return;
    }
    await continueAfterChannel(userId, chatId, mode);
  }

  async function handleWizardAnswer(userId, chatId, wizard, message) {
    const text = message.text.trim();

    if (wizard.step === 'channel') {
      const channel = normalizeChannel(text);
      if (!channel) {
        await wizardError(
          userId,
          chatId,
          wizard,
          message,
          'این آیدی کانال درست نیست؛ مثلاً @erffan_hub بفرست.',
        );
        return;
      }
      if (!(await verifyChannelOwner(userId, channel))) {
        await wizardError(userId, chatId, wizard, message, ownerError(channel));
        return;
      }
      await store.setSetting(key(userId, 'channel'), channel);
      await saveJson(userId, 'wizard', null);
      await deleteBestEffort(chatId, message.message_id);
      await continueAfterChannel(userId, chatId, wizard.next);
      return;
    }

    if (wizard.step === 'inline') {
      await saveJson(userId, 'wizard', null);
      await handleInlineDraft(userId, chatId, message.text, message.message_id);
      return;
    }

    if (wizard.step === 'text') {
      if (text.length > MAX_TEXT_LENGTH) {
        await wizardError(userId, chatId, wizard, message, 'متن پست خیلی بلند است؛ کوتاهش کن و دوباره بفرست.');
        return;
      }
      wizard.text = text;
      wizard.rows = [];
      await deleteBestEffort(chatId, message.message_id);
      // The ready text appears at once; buttons are built under it.
      const preview = await sendPost(api, chatId, wizard.text, []);
      wizard.previewId = preview?.message_id;
      await showBuild(userId, chatId, wizard);
      return;
    }
    if (wizard.step === 'add') {
      if (buttonCount(wizard) >= MAX_BUTTONS) {
        await wizardError(userId, chatId, wizard, message, 'دکمه‌ها به حداکثر رسیدند؛ «تمام شد» را بزن.');
        return;
      }
      let button;
      try {
        button = parsePlainButton(text);
      } catch (error) {
        if (error instanceof DraftError) {
          await wizardError(userId, chatId, wizard, message, error.message);
          return;
        }
        throw error;
      }
      if (!button) {
        await wizardError(
          userId,
          chatId,
          wizard,
          message,
          'این خط دکمه نیست. قالب درست:\nمتن دکمه | https://example.com',
        );
        return;
      }
      wizard.pending = button;
      wizard.step = 'color';
    } else {
      return; // build/color/place steps are button-only
    }
    await deleteBestEffort(chatId, message.message_id);
    await wizardPrompt(userId, chatId, wizard);
  }

  async function handleMessage(message) {
    if (message?.chat?.type !== 'private') return;
    const userId = message.from?.id;
    const chatId = message.chat.id;
    if (!userId) return;
    const text = typeof message.text === 'string' ? message.text.trim() : '';

    if (/^\/(start|help)(@\S+)?$/.test(text) || text.startsWith('/')) {
      const stale = await readJson(userId, 'wizard');
      await saveJson(userId, 'wizard', null);
      await deleteBestEffort(chatId, stale?.previewId);
      await showMenu(userId, chatId);
      await deleteBestEffort(chatId, message.message_id);
      return;
    }
    if (!text) {
      await sendText(userId, chatId, 'فقط متن می‌فرستم؛ متن پست را بفرست.', MENU_KEYBOARD);
      return;
    }
    // Site output starts with «کانال: @username»: set it as the
    // user's channel automatically, then treat the rest as draft.
    const directive = message.text.match(/^کانال:\s*(\S+)\s*\n?/);
    if (directive) {
      const channel = normalizeChannel(directive[1]);
      if (!channel) {
        await sendText(userId, chatId, 'آیدی کانال در خط اول درست نیست؛ مثلاً این‌طور باشد:\nکانال: @erffan_hub', MENU_KEYBOARD);
        return;
      }
      if (!(await verifyChannelOwner(userId, channel))) {
        await sendText(userId, chatId, ownerError(channel), MENU_KEYBOARD);
        return; // message stays so it can be resent after fixing admin
      }
      await store.setSetting(key(userId, 'channel'), channel);
      await saveJson(userId, 'wizard', null);
      const rest = message.text.slice(directive[0].length).trim();
      if (rest) {
        await handleInlineDraft(userId, chatId, rest, message.message_id);
      } else {
        await sendText(userId, chatId, `کانالت تنظیم شد: ${channel} ✅\nحالا پیش‌نویس پست را بفرست.`, MENU_KEYBOARD);
      }
      return;
    }
    // A pasted site draft (button lines inside) always wins, even
    // if a wizard step was left open — no mode choice needed.
    if (/^(سبز|آبی|قرمز|خاکستری|شیشه‌ای)\s*\|/m.test(message.text)) {
      await saveJson(userId, 'wizard', null);
      await handleInlineDraft(userId, chatId, message.text, message.message_id);
      return;
    }
    const wizard = await readJson(userId, 'wizard');
    if (wizard) {
      await handleWizardAnswer(userId, chatId, wizard, message);
      return;
    }
    // No wizard running: a plain message is a mode-B draft.
    await handleInlineDraft(userId, chatId, message.text, message.message_id);
  }

  async function answer(query, text, showAlert = false) {
    try {
      await api.answerCallbackQuery({
        callback_query_id: query.id,
        text,
        show_alert: showAlert,
      });
    } catch {
      // Toast is best-effort.
    }
  }

  async function handleCallback(query) {
    const userId = query?.from?.id;
    const chatId = query?.message?.chat?.id;
    // Private chat with the bot only: taps on published channel
    // posts (or in groups) can never drive this flow.
    if (!userId || !chatId) return;
    if (query.message.chat.type !== 'private' || chatId !== userId) {
      await answer(query, 'این دکمه فقط برای نمایش است.');
      return;
    }
    const data = String(query.data || '');

    if (data === 'menu:ready' || data === 'menu:inline' || data === 'menu:sample') {
      await answer(query, 'شروع کنیم 📝');
      await startMode(userId, chatId, data.slice('menu:'.length));
      return;
    }
    if (data === 'menu:guide') {
      await answer(query, 'راهنما 📖');
      await sendText(userId, chatId, helpText(), MENU_KEYBOARD);
      return;
    }
    if (data === 'menu:channel') {
      await answer(query, 'کانال من 📣');
      const channel = await getChannel(userId);
      await sendText(
        userId,
        chatId,
        channel
          ? `کانال تو: ${channel}\nپست‌ها فقط در همین کانال منتشر می‌شوند. ربات باید در آن ادمین باشد، فقط با اجازه «ارسال پیام».`
          : 'هنوز کانالی ثبت نکرده‌ای. ربات را در کانالت ادمین کن، فقط با اجازه «ارسال پیام»، بعد آیدی کانال را ثبت کن.',
        [
          [
            {
              text: channel ? '✏️ تغییر کانال' : '📣 ثبت کانال',
              callback_data: 'menu:channel-set',
            },
          ],
          [{ text: '🏠 منو', callback_data: 'menu:home' }],
        ],
      );
      return;
    }
    if (data === 'menu:channel-set') {
      await answer(query, 'آیدی کانال را بفرست.');
      await wizardPrompt(userId, chatId, { step: 'channel', next: 'menu', rows: [] });
      return;
    }
    if (data === 'menu:home') {
      await answer(query, 'منو 🏠');
      await showMenu(userId, chatId);
      return;
    }

    if (data.startsWith('wiz:')) {
      const wizard = await readJson(userId, 'wizard');
      if (!wizard) {
        await answer(query, 'ساخت پستی در کار نیست.');
        await showMenu(userId, chatId);
        return;
      }
      if (data === 'wiz:cancel') {
        await saveJson(userId, 'wizard', null);
        await deleteBestEffort(chatId, wizard.previewId);
        await answer(query, 'انصراف داده شد.');
        await showMenu(userId, chatId);
        return;
      }
      if (data === 'wiz:add' && wizard.step === 'build') {
        if (buttonCount(wizard) >= MAX_BUTTONS) {
          await answer(query, 'دکمه‌ها به حداکثر رسیدند.', true);
          return;
        }
        wizard.step = 'add';
        await answer(query, 'دکمه جدید را بفرست.');
        await wizardPrompt(userId, chatId, wizard);
        return;
      }
      if (data === 'wiz:delete-last' && wizard.step === 'build') {
        const lastRow = wizard.rows?.[wizard.rows.length - 1];
        if (lastRow) {
          lastRow.pop();
          if (!lastRow.length) wizard.rows.pop();
        }
        await answer(query, 'آخرین دکمه حذف شد.');
        await refreshPreview(chatId, wizard);
        await showBuild(userId, chatId, wizard);
        return;
      }
      if (data === 'wiz:resume') {
        await answer(query, 'ادامه بده.');
        await wizardPrompt(userId, chatId, wizard);
        return;
      }
      if (data === 'wiz:back') {
        const back = {
          add: 'build',
          color: 'add',
          place: 'color',
        };
        if (!back[wizard.step]) {
          await saveJson(userId, 'wizard', null);
          await deleteBestEffort(chatId, wizard.previewId);
          await answer(query, 'برگشتیم به منو.');
          await showMenu(userId, chatId);
          return;
        }
        if (wizard.step === 'color') delete wizard.pending;
        wizard.step = back[wizard.step];
        await answer(query, 'برگشتیم.');
        await wizardPrompt(userId, chatId, wizard);
        return;
      }
      if (data.startsWith('wiz:color:') && wizard.step === 'color') {
        const color = data.slice('wiz:color:'.length);
        wizard.pending = { ...wizard.pending, color };
        await answer(query, `رنگش ${COLOR_NAMES[color]} شد.`);
        if (!buttonCount(wizard)) {
          // First button: its own row, no placement question.
          await placeButton(userId, chatId, wizard, false);
        } else {
          wizard.step = 'place';
          await wizardPrompt(userId, chatId, wizard);
        }
        return;
      }
      if (data.startsWith('wiz:place:') && wizard.step === 'place') {
        await answer(query, 'دکمه نشست.');
        await placeButton(userId, chatId, wizard, data.endsWith(':side'));
        return;
      }
      if (data === 'wiz:buttons-done' && wizard.step === 'build') {
        await answer(query, 'پیش‌نمایش نهایی آماده است.');
        await finishWizard(userId, chatId, wizard);
        return;
      }
      return;
    }

    const draft = await readJson(userId, 'draft');
    if (!draft) {
      await answer(query, 'پیش‌نویسی در کار نیست.');
      await deleteBestEffort(chatId, query.message.message_id);
      await showMenu(userId, chatId);
      return;
    }

    if (data === 'edit') {
      const source = draftSource(draft).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      await api.sendMessage({
        chat_id: chatId,
        text: `✏️ در سایت ویرایشش کن؛ پیامت همان‌جا ذخیره است. بعد دوباره «کپی پیش‌نویس» را بزن و اینجا بچسبان؛ پیش‌نمایش جدید جای قبلی می‌نشیند.\n\nیا روی پیش‌نویس زیر بزن تا کپی شود و همین‌جا ویرایشش کنی:\n\n<pre>${source}</pre>`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🌐 ویرایش در سایت', url: 'https://erffanhub-00.github.io/erffanhub-post-bot/' }],
          ],
        },
      });
      await answer(query, 'پیش‌نویس را ویرایش کن و دوباره بفرست ✏️');
      return;
    }

    if (data === 'cancel') {
      await saveJson(userId, 'draft', null);
      await deleteBestEffort(chatId, draft.previewId);
      await deleteBestEffort(chatId, draft.controlId);
      await answer(query, 'لغو شد.');
      await showMenu(userId, chatId);
      return;
    }

    if (data !== 'publish') return;

    const channel = await getChannel(userId);
    if (!channel) {
      await answer(query, 'اول کانالت را ثبت کن.', true);
      await wizardPrompt(userId, chatId, { step: 'channel', next: 'publish', rows: [] });
      return;
    }

    if (!(await verifyChannelOwner(userId, channel))) {
      await answer(query, ownerError(channel), true);
      return; // draft kept
    }
    if (await rateLimited(userId, 'publishes', 20, 3_600_000)) {
      await answer(query, 'در یک ساعت گذشته پست‌های زیادی منتشر کردی؛ کمی صبر کن و بعد دوباره «انتشار» را بزن.', true);
      return;
    }
    let published;
    try {
      // Plain message to the user's own channel: discussion and
      // comments stay open exactly as on a hand-written post.
      published = await sendDraft(api, channel, draft);
    } catch {
      await answer(
        query,
        `انتشار نشد. ربات هنوز در ${channel} ادمین نیست: در کانالت ← ادمین‌ها ← افزودن ادمین ← @erffanhub_post_bot را اضافه کن (فقط اجازه «ارسال پیام» کافی است)، بعد دوباره «انتشار» را بزن.`,
        true,
      );
      return; // draft kept for retry
    }

    await saveJson(userId, 'draft', null);
    await deleteBestEffort(chatId, draft.previewId);
    const postUrl = published?.message_id
      ? `https://t.me/${channel.replace(/^@/, '')}/${published.message_id}`
      : null;
    try {
      await api.editMessageText({
        chat_id: chatId,
        message_id: draft.controlId,
        text: 'منتشر شد ✅',
        reply_markup: {
          inline_keyboard: [
            ...(postUrl ? [[{ text: 'مشاهده پست', url: postUrl }]] : []),
            [{ text: '📝 ساخت پست بعدی', callback_data: 'menu:ready' }],
          ],
        },
      });
      if (draft.controlId) {
        await store.setSetting(key(userId, 'notice'), String(draft.controlId));
      }
    } catch {
      // The post is live either way; replace the stale controls
      // with a plain result notice.
      await deleteBestEffort(chatId, draft.controlId);
      await sendText(
        userId,
        chatId,
        postUrl ? `منتشر شد ✅\n${postUrl}` : 'منتشر شد ✅',
        MENU_KEYBOARD,
      );
    }
    await answer(query, 'منتشر شد ✅');
  }

  return { handleMessage, handleCallback };
}
