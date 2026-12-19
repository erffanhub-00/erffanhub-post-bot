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
//     only manages the buttons: add one by one, pick each color
//     (green/blue/red/grey/glass), choose the layout.
//  B) «حالت داخل متن» — one copy-ready draft with pipe button
//     lines («سبز | متن | لینک», « + » for side by side).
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
  MAX_TEXT_LENGTH,
  SAMPLE_DRAFT,
  helpText,
  menuText,
  normalizeChannel,
  parseDraft,
  parsePlainButton,
} from './pure.js';
import { sendPost, urlButton } from './rich-buttons.js';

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

export function createFlow({ api, store }) {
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
    const preview = await sendPost(api, chatId, draft.text, draft.rows);
    let control;
    try {
      control = await api.sendMessage({
        chat_id: chatId,
        text: 'پیش‌نمایش بالاست. منتشرش کنم؟',
        reply_markup: {
          inline_keyboard: [
            [
              { text: '✅ انتشار', callback_data: 'publish', style: 'success' },
              { text: 'لغو', callback_data: 'cancel' },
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
  // Steps: channel → text → buttons → color (per button) →
  // layout → preview. Every prompt carries back/cancel buttons,
  // and each answer replaces the prompt instead of piling up.

  const NAV = [
    { text: '⬅️ برگشت', callback_data: 'wiz:back' },
    { text: '✖️ انصراف', callback_data: 'wiz:cancel' },
  ];
  const CANCEL_ONLY = [[{ text: '✖️ انصراف', callback_data: 'wiz:cancel' }]];

  function buttonSummary(buttons) {
    return buttons
      .map((b, i) => `${i + 1}. ${b.text} — ${COLOR_NAMES[b.color]}`)
      .join('\n');
  }

  async function wizardPrompt(userId, chatId, wizard) {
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
          'بعدش فقط دکمه‌ها را با هم مدیریت می‌کنیم.',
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
      buttons: [
        [
          wizard.buttons.length
            ? `دکمه‌ها تا اینجا:\n${buttonSummary(wizard.buttons)}\n\nدکمه بعدی را بفرست یا «تمام شد» را بزن.`
            : 'دکمه اول را بفرست، یا بدون دکمه ادامه بده.',
          'قالب: متن دکمه | https://example.com',
        ].join('\n'),
        [
          [
            {
              text: wizard.buttons.length ? '✅ تمام شد' : 'بدون دکمه ادامه بده',
              callback_data: 'wiz:buttons-done',
            },
          ],
          NAV,
        ],
      ],
      color: [
        `رنگ دکمه «${wizard.pending?.text ?? ''}» چه باشد؟`,
        [...COLOR_CHOICES, NAV],
      ],
      layout: [
        `دکمه‌ها چطور بنشینند؟\n${buttonSummary(wizard.buttons)}`,
        [
          [
            { text: '⬇️ زیر هم', callback_data: 'wiz:layout:stack' },
            { text: '↔️ کنار هم', callback_data: 'wiz:layout:side' },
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

  async function finishWizard(userId, chatId, wizard) {
    const buttons = wizard.buttons.map((b) =>
      urlButton(
        b.text,
        b.url,
        ['success', 'primary', 'danger'].includes(b.color) ? b.color : undefined,
      ),
    );
    const rows =
      wizard.layout === 'side' && buttons.length > 1
        ? [buttons]
        : buttons.map((button) => [button]);
    await saveJson(userId, 'wizard', null);
    await presentDraft(userId, chatId, { text: wizard.text, rows });
  }

  // After the channel is set, continue whatever the user started.
  async function continueAfterChannel(userId, chatId, next) {
    if (next === 'ready') {
      await wizardPrompt(userId, chatId, { step: 'text', buttons: [] });
    } else if (next === 'inline') {
      await wizardPrompt(userId, chatId, { step: 'inline', buttons: [] });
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
      await wizardPrompt(userId, chatId, { step: 'channel', next: mode, buttons: [] });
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
      wizard.step = 'buttons';
    } else if (wizard.step === 'buttons') {
      if (wizard.buttons.length >= MAX_BUTTONS) {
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
      return; // color/layout steps are button-only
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
      await saveJson(userId, 'wizard', null);
      await showMenu(userId, chatId);
      await deleteBestEffort(chatId, message.message_id);
      return;
    }
    if (!text) {
      await sendText(userId, chatId, 'فقط متن می‌فرستم؛ متن پست را بفرست.', MENU_KEYBOARD);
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
    if (!userId || !chatId) return;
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
      await wizardPrompt(userId, chatId, { step: 'channel', next: 'menu', buttons: [] });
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
        await answer(query, 'انصراف داده شد.');
        await showMenu(userId, chatId);
        return;
      }
      if (data === 'wiz:resume') {
        await answer(query, 'ادامه بده.');
        await wizardPrompt(userId, chatId, wizard);
        return;
      }
      if (data === 'wiz:back') {
        const back = {
          buttons: 'text',
          color: 'buttons',
          layout: 'buttons',
        };
        if (!back[wizard.step]) {
          await saveJson(userId, 'wizard', null);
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
        wizard.buttons.push({ ...wizard.pending, color });
        delete wizard.pending;
        wizard.step = 'buttons';
        await answer(query, `رنگش ${COLOR_NAMES[color]} شد.`);
        await wizardPrompt(userId, chatId, wizard);
        return;
      }
      if (data === 'wiz:buttons-done' && wizard.step === 'buttons') {
        await answer(query, 'مرحله بعد.');
        if (wizard.buttons.length > 1) {
          wizard.step = 'layout';
          await wizardPrompt(userId, chatId, wizard);
        } else {
          await finishWizard(userId, chatId, wizard);
        }
        return;
      }
      if (data.startsWith('wiz:layout:') && wizard.step === 'layout') {
        wizard.layout = data.endsWith(':side') ? 'side' : 'stack';
        await answer(query, 'پیش‌نمایش آماده است.');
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
      await wizardPrompt(userId, chatId, { step: 'channel', next: 'publish', buttons: [] });
      return;
    }

    let published;
    try {
      // Plain message to the user's own channel: discussion and
      // comments stay open exactly as on a hand-written post.
      published = await sendPost(api, channel, draft.text, draft.rows);
    } catch {
      await answer(
        query,
        'انتشار نشد. مطمئن شو ربات در کانالت ادمین است و اجازه «ارسال پیام» دارد، بعد دوباره بزن.',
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
