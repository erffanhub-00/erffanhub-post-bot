// All bot logic, dependency-injected ({ api, store }) so it can be
// tested with fakes. Handlers only wire the real sdk in.
//
// Publisher only: the website builds the complete message, this
// bot publishes it. One flow for everyone:
//   build on the site → copy the output → paste it here →
//   exact preview → publish / edit on the site / cancel.
// The channel travels inside the site output and is set
// automatically after an ownership check; «کانال من» shows,
// changes or removes it. A legacy pipe draft pasted by hand is
// still parsed as a fallback, but it is not taught anywhere.
//
// Message management: one live screen (menu / guide / channel /
// notice) and one live preview per user. A new screen replaces
// the old, the pasted output is deleted once the preview is up,
// cancel returns to the menu, and after publishing only
// «منتشر شد» with the post link remains.

import {
  DraftError,
  SITE_URL,
  helpText,
  menuText,
  normalizeChannel,
  parseDraft,
} from './pure.js';
import { sendDraft } from './buttons.js';

const MENU_KEYBOARD = [
  [{ text: '🌐 ساخت پیام در سایت', url: SITE_URL }],
  [
    { text: '📣 کانال من', callback_data: 'menu:channel' },
    { text: '📖 راهنما', callback_data: 'menu:guide' },
  ],
];

const BACK_KEYBOARD = [[{ text: '⬅️ برگشت به منو', callback_data: 'menu:home' }]];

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

  // Menu, guide, channel screen and notices share one slot per
  // user: a new screen replaces the previous one.
  async function clearNotice(userId, chatId) {
    const noticeId =
      Number(await store.getSetting(key(userId, 'notice'))) || null;
    if (noticeId) {
      await store.setSetting(key(userId, 'notice'), '');
      await deleteBestEffort(chatId, noticeId);
    }
  }

  async function sendText(userId, chatId, text, keyboard = MENU_KEYBOARD) {
    await clearNotice(userId, chatId);
    try {
      const sent = await api.sendMessage({
        chat_id: chatId,
        text,
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: keyboard },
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
    await sendText(userId, chatId, menuText(await getChannel(userId)));
  }

  async function showChannel(userId, chatId) {
    const channel = await getChannel(userId);
    await sendText(
      userId,
      chatId,
      channel
        ? [
            `📣 کانال تو: ${channel}`,
            'پست‌ها فقط در همین کانال منتشر می‌شوند.',
            'ربات باید در آن ادمین باشد، فقط با اجازه «ارسال پیام».',
            '',
            'کانال داخل خروجی سایت هم می‌آید و خودش تنظیم می‌شود؛ اینجا فقط برای دیدن، تغییر یا حذف است.',
          ].join('\n')
        : [
            '📣 هنوز کانالی ثبت نکرده‌ای.',
            '',
            'لازم نیست جدا ثبتش کنی: در سایت آیدی کانالت را بنویس، خروجی را اینجا بچسبان و ربات خودش تنظیمش می‌کند.',
            'فقط ربات را در کانالت ادمین کن، با اجازه «ارسال پیام» و بس.',
          ].join('\n'),
      [
        [
          {
            text: channel ? '✏️ تغییر کانال' : '📣 ثبت کانال',
            callback_data: 'menu:channel-set',
          },
          ...(channel
            ? [{ text: '🗑 حذف کانال', callback_data: 'menu:channel-remove' }]
            : []),
        ],
        [{ text: '⬅️ برگشت به منو', callback_data: 'menu:home' }],
      ],
    );
  }

  // Ask for a channel id; the next plain message is the answer.
  // `next` is where to go after it is set: 'menu' or 'publish'.
  async function askChannel(userId, chatId, next = 'menu') {
    await saveJson(userId, 'awaiting', { step: 'channel', next });
    await sendText(
      userId,
      chatId,
      [
        '📣 آیدی کانالت را بفرست؛ مثلاً @erffan_hub',
        'ربات را هم در کانالت ادمین کن، فقط با اجازه «ارسال پیام».',
        'بررسی می‌کنم که خودت سازنده یا ادمین همان کانال باشی.',
      ].join('\n'),
      [[{ text: '✖️ انصراف', callback_data: 'menu:home' }]],
    );
  }

  async function presentDraft(userId, chatId, draft, sourceMessageId = null) {
    const previous = await readJson(userId, 'draft');
    let preview;
    let control;
    try {
      preview = await sendDraft(api, chatId, draft);
      control = await api.sendMessage({
        chat_id: chatId,
        text: '👆 پیش‌نمایش دقیق پست بالاست.\nتا «انتشار» را نزنی چیزی در کانالت نمی‌رود.',
        reply_markup: {
          inline_keyboard: [
            [
              { text: '✅ انتشار', callback_data: 'publish', style: 'success' },
              { text: '✏️ ویرایش در سایت', url: SITE_URL },
              { text: '✖️ لغو', callback_data: 'cancel' },
            ],
          ],
        },
      });
    } catch {
      await deleteBestEffort(chatId, preview?.message_id);
      await sendText(
        userId,
        chatId,
        'پیش‌نمایش ساخته نشد؛ خروجی سایت را دوباره کپی کن و بفرست.',
      );
      return;
    }
    if (previous) {
      await deleteBestEffort(chatId, previous.previewId);
      await deleteBestEffort(chatId, previous.controlId);
    }
    await clearNotice(userId, chatId);
    await saveJson(userId, 'draft', {
      ...draft,
      previewId: preview?.message_id,
      controlId: control?.message_id,
    });
    // The preview replaces the pasted output; a malformed draft
    // stays in the chat so it can be fixed and resent.
    await deleteBestEffort(chatId, sourceMessageId);
  }

  async function handleDraft(userId, chatId, input, sourceMessageId) {
    if (await rateLimited(userId, 'drafts', 20, 60_000)) {
      await sendText(
        userId,
        chatId,
        'کمی صبر کن؛ پیش‌نویس‌های زیادی پشت سر هم فرستادی. یک دقیقه بعد دوباره بفرست.',
      );
      return;
    }
    let draft;
    try {
      draft = parseDraft(input);
    } catch (error) {
      if (error instanceof DraftError) {
        await sendText(userId, chatId, `⚠️ ${error.message}`);
        return;
      }
      throw error;
    }
    await presentDraft(userId, chatId, draft, sourceMessageId);
  }

  async function handleChannelAnswer(userId, chatId, awaiting, message) {
    const channel = normalizeChannel(message.text);
    if (!channel) {
      await deleteBestEffort(chatId, message.message_id);
      await sendText(
        userId,
        chatId,
        '⚠️ این آیدی کانال درست نیست؛ مثلاً @erffan_hub بفرست.',
        [
          [{ text: '↩️ دوباره بفرستم', callback_data: 'menu:channel-set' }],
          [{ text: '⬅️ برگشت به منو', callback_data: 'menu:home' }],
        ],
      );
      return;
    }
    if (!(await verifyChannelOwner(userId, channel))) {
      await deleteBestEffort(chatId, message.message_id);
      await sendText(userId, chatId, `⚠️ ${ownerError(channel)}`, [
        [{ text: '↩️ دوباره بفرستم', callback_data: 'menu:channel-set' }],
        [{ text: '⬅️ برگشت به منو', callback_data: 'menu:home' }],
      ]);
      return;
    }
    await store.setSetting(key(userId, 'channel'), channel);
    await saveJson(userId, 'awaiting', null);
    await deleteBestEffort(chatId, message.message_id);
    if (awaiting.next === 'publish' && (await readJson(userId, 'draft'))) {
      await sendText(
        userId,
        chatId,
        `کانالت تنظیم شد: ${channel} ✅\nحالا روی «انتشار» پیش‌نمایش بزن.`,
        [[{ text: '⬅️ برگشت به منو', callback_data: 'menu:home' }]],
      );
    } else {
      await showChannel(userId, chatId);
    }
  }

  async function handleMessage(message) {
    if (message?.chat?.type !== 'private') return;
    const userId = message.from?.id;
    const chatId = message.chat.id;
    if (!userId) return;
    const text = typeof message.text === 'string' ? message.text.trim() : '';

    if (text.startsWith('/')) {
      // Any command lands on the one menu; stale building state
      // from the old bot-side flows is dropped.
      await saveJson(userId, 'awaiting', null);
      await saveJson(userId, 'wizard', null);
      if (/^\/help(@\S+)?$/.test(text)) {
        await sendText(userId, chatId, helpText(), BACK_KEYBOARD);
      } else {
        await showMenu(userId, chatId);
      }
      await deleteBestEffort(chatId, message.message_id);
      return;
    }
    if (!text) {
      await sendText(
        userId,
        chatId,
        'پیامت را در سایت بساز و خروجی‌اش را اینجا بچسبان؛ من منتشرش می‌کنم.',
      );
      return;
    }
    // Site output starts with «کانال: @username»: set it as the
    // user's channel automatically, then preview the rest.
    const directive = message.text.match(/^کانال:\s*(\S+)\s*\n?/);
    if (directive) {
      const channel = normalizeChannel(directive[1]);
      if (!channel) {
        await sendText(
          userId,
          chatId,
          '⚠️ آیدی کانال در خط اول درست نیست؛ در سایت آیدی کانالت را درست بنویس و دوباره کپی کن.',
        );
        return;
      }
      if (!(await verifyChannelOwner(userId, channel))) {
        await sendText(userId, chatId, `⚠️ ${ownerError(channel)}`);
        return; // message stays so it can be resent after fixing admin
      }
      await store.setSetting(key(userId, 'channel'), channel);
      await saveJson(userId, 'awaiting', null);
      await saveJson(userId, 'wizard', null);
      const rest = message.text.slice(directive[0].length).trim();
      if (rest) {
        await handleDraft(userId, chatId, rest, message.message_id);
      } else {
        await deleteBestEffort(chatId, message.message_id);
        await sendText(
          userId,
          chatId,
          `کانالت تنظیم شد: ${channel} ✅\nحالا پیامت را در سایت بساز و خروجی‌اش را اینجا بچسبان.`,
        );
      }
      return;
    }
    const awaiting = await readJson(userId, 'awaiting');
    if (awaiting?.step === 'channel') {
      await handleChannelAnswer(userId, chatId, awaiting, message);
      return;
    }
    // Anything else pasted here is a draft to preview: site output
    // without its channel line, or a legacy pipe draft.
    await saveJson(userId, 'wizard', null);
    await handleDraft(userId, chatId, message.text, message.message_id);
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

    if (data === 'menu:home') {
      await saveJson(userId, 'awaiting', null);
      await answer(query, 'منو 🏠');
      await showMenu(userId, chatId);
      return;
    }
    if (data === 'menu:guide') {
      await answer(query, 'راهنما 📖');
      await sendText(userId, chatId, helpText(), BACK_KEYBOARD);
      return;
    }
    if (data === 'menu:channel') {
      await answer(query, 'کانال من 📣');
      await showChannel(userId, chatId);
      return;
    }
    if (data === 'menu:channel-set') {
      await answer(query, 'آیدی کانال را بفرست.');
      await askChannel(userId, chatId);
      return;
    }
    if (data === 'menu:channel-remove') {
      await store.setSetting(key(userId, 'channel'), '');
      await answer(query, 'کانال حذف شد.');
      await showChannel(userId, chatId);
      return;
    }

    if (data !== 'publish' && data !== 'cancel') {
      // Stale buttons from the old building flows land on the menu.
      await answer(query, 'این دکمه دیگر نیست؛ از منو ادامه بده.');
      await showMenu(userId, chatId);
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

    const channel = await getChannel(userId);
    if (!channel) {
      await answer(query, 'اول کانالت را مشخص کن.', true);
      await askChannel(userId, chatId, 'publish');
      return;
    }
    if (!(await verifyChannelOwner(userId, channel))) {
      await answer(query, ownerError(channel), true);
      return; // draft kept
    }
    if (await rateLimited(userId, 'publishes', 20, 3_600_000)) {
      await answer(
        query,
        'در یک ساعت گذشته پست‌های زیادی منتشر کردی؛ کمی صبر کن و بعد دوباره «انتشار» را بزن.',
        true,
      );
      return;
    }
    let published;
    try {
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
            [{ text: '🌐 ساخت پیام بعدی', url: SITE_URL }],
            [{ text: '🏠 منو', callback_data: 'menu:home' }],
          ],
        },
      });
      if (draft.controlId) {
        await store.setSetting(key(userId, 'notice'), String(draft.controlId));
      }
    } catch {
      // The post is live either way; replace the stale controls
      // with a plain result screen.
      await deleteBestEffort(chatId, draft.controlId);
      await sendText(
        userId,
        chatId,
        postUrl ? `منتشر شد ✅\n${postUrl}` : 'منتشر شد ✅',
      );
    }
    await answer(query, 'منتشر شد ✅');
  }

  return { handleMessage, handleCallback };
}
