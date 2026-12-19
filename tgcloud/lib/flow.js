// All bot logic, dependency-injected ({ api, store, cfg }) so it
// can be tested with fakes. Handlers only wire the real sdk in.
//
// Private channel-post builder. Two ways to build a post: the
// step-by-step wizard (title → body → buttons → layout → hashtag)
// or one copy-ready draft message. Either way the owner sees the
// exact preview and publishes only by tapping «انتشار». Before the
// owner claims the bot with the setup code — and for everyone
// else, always — the bot stays silent.
//
// Message management: one live notice/prompt at a time (a new one
// replaces the old), one live preview, the owner's answers and
// drafts are deleted once used, cancel deletes everything, and
// after publishing only «منتشر شد» with the post link remains.

import {
  DraftError,
  SAMPLE_DRAFT,
  SHELVES,
  helpText,
  menuText,
  parseButtonLine,
  parseDraft,
  sha256Hex,
} from './pure.js';
import { sendPost } from './rich-buttons.js';

const OWNER_KEY = 'owner';
const DRAFT_KEY = 'draft';
const NOTICE_KEY = 'notice';
const WIZARD_KEY = 'wizard';

const MENU_KEYBOARD = [
  [{ text: '📝 ساخت پست مرحله‌ای', callback_data: 'menu:wizard' }],
  [
    { text: '📋 ارسال یکجا', callback_data: 'menu:oneshot' },
    { text: '🧪 نمونه آماده', callback_data: 'menu:sample' },
  ],
  [{ text: '📖 راهنما', callback_data: 'menu:guide' }],
];

export function createFlow({ api, store, cfg }) {
  async function deleteBestEffort(chatId, messageId) {
    if (!chatId || !messageId) return;
    try {
      await api.deleteMessage({ chat_id: chatId, message_id: messageId });
    } catch {
      // Already gone — never fatal.
    }
  }

  // Help, warnings, menus and prompts share one slot: a new notice
  // replaces the previous one instead of piling up.
  async function clearNotice(chatId) {
    const noticeId = Number(await store.getSetting(NOTICE_KEY)) || null;
    if (noticeId) {
      await store.setSetting(NOTICE_KEY, '');
      await deleteBestEffort(chatId, noticeId);
    }
  }

  async function sendText(chatId, text, keyboard = null) {
    await clearNotice(chatId);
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
        await store.setSetting(NOTICE_KEY, String(sent.message_id));
      }
      return sent;
    } catch {
      // The owner blocked the bot or it is unreachable; nothing to do.
      return null;
    }
  }

  const showMenu = (chatId) => sendText(chatId, menuText(), MENU_KEYBOARD);

  async function readJson(key) {
    try {
      const raw = await store.getSetting(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  const readDraft = () => readJson(DRAFT_KEY);
  const readWizard = () => readJson(WIZARD_KEY);
  const saveWizard = (wizard) =>
    store.setSetting(WIZARD_KEY, wizard ? JSON.stringify(wizard) : '');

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
            [{ text: '📝 ساخت پست جدید', callback_data: 'menu:wizard' }],
          ],
        },
      });
    } catch (error) {
      await deleteBestEffort(chatId, preview?.message_id);
      throw error;
    }
    return { previewId: preview?.message_id, controlId: control?.message_id };
  }

  async function presentDraft(chatId, draft, sourceMessageId = null) {
    const previous = await readDraft();
    let ids;
    try {
      ids = await showPreview(chatId, draft);
    } catch {
      await sendText(chatId, 'پیش‌نمایش ساخته نشد؛ دوباره بفرست.', MENU_KEYBOARD);
      return;
    }
    if (previous) {
      await deleteBestEffort(chatId, previous.previewId);
      await deleteBestEffort(chatId, previous.controlId);
    }
    await clearNotice(chatId);
    await store.setSetting(DRAFT_KEY, JSON.stringify({ ...draft, ...ids }));
    // The preview replaces the owner's draft message; a malformed
    // draft stays in the chat so it can be fixed and resent.
    await deleteBestEffort(chatId, sourceMessageId);
  }

  async function handleDraft(chatId, input, sourceMessageId) {
    let draft;
    try {
      draft = parseDraft(input);
    } catch (error) {
      if (error instanceof DraftError) {
        await sendText(chatId, error.message, MENU_KEYBOARD);
        return;
      }
      throw error;
    }
    await presentDraft(chatId, draft, sourceMessageId);
  }

  // --- Step-by-step wizard -------------------------------------
  // Steps: title → body → buttons (one per message) → layout →
  // hashtag → preview. Every prompt carries back/cancel buttons,
  // and each answer replaces the prompt instead of piling up.

  const WIZARD_NAV = [
    { text: '⬅️ برگشت', callback_data: 'wiz:back' },
    { text: '✖️ انصراف', callback_data: 'wiz:cancel' },
  ];

  async function wizardPrompt(chatId, wizard) {
    const prompts = {
      title: [
        'مرحله ۱ از ۵ — عنوان پست را بفرست.',
        [[{ text: '✖️ انصراف', callback_data: 'wiz:cancel' }]],
      ],
      body: [
        `مرحله ۲ از ۵ — متن پست را بفرست.\nخط خالی یعنی پاراگراف جدید.`,
        [WIZARD_NAV],
      ],
      buttons: [
        [
          'مرحله ۳ از ۵ — دکمه‌ها.',
          wizard.buttons.length
            ? `تا اینجا ${wizard.buttons.length} دکمه داری. دکمه بعدی را بفرست یا «تمام شد» را بزن.`
            : 'هر دکمه را در یک پیام بفرست، یا بدون دکمه ادامه بده.',
          'قالب: سبز | متن دکمه | https://example.com',
          'رنگ‌ها: سبز، آبی، قرمز، خاکستری.',
        ].join('\n'),
        [
          [
            {
              text: wizard.buttons.length ? '✅ تمام شد' : 'بدون دکمه ادامه بده',
              callback_data: 'wiz:buttons-done',
            },
          ],
          WIZARD_NAV,
        ],
      ],
      layout: [
        'مرحله ۴ از ۵ — دکمه‌ها چطور بنشینند؟',
        [
          [
            { text: '⬇️ زیر هم', callback_data: 'wiz:layout:stack' },
            { text: '↔️ کنار هم', callback_data: 'wiz:layout:side' },
          ],
          WIZARD_NAV,
        ],
      ],
      hashtag: [
        'مرحله ۵ از ۵ — هشتگ کدام قفسه باشد؟',
        [
          SHELVES.slice(0, 3).map((tag) => ({
            text: `#${tag}`,
            callback_data: `wiz:tag:${tag}`,
          })),
          SHELVES.slice(3).map((tag) => ({
            text: `#${tag}`,
            callback_data: `wiz:tag:${tag}`,
          })),
          [{ text: 'بدون هشتگ', callback_data: 'wiz:tag:none' }],
          WIZARD_NAV,
        ],
      ],
    };
    const [text, keyboard] = prompts[wizard.step];
    await saveWizard(wizard);
    await sendText(chatId, text, keyboard);
  }

  async function finishWizard(chatId, wizard) {
    const channelId = cfg.channel.replace(/^@/, '');
    const parts = [wizard.title, '', wizard.body];
    if (wizard.hashtag) parts.push('', `#${wizard.hashtag}@${channelId}`);
    const rows =
      wizard.layout === 'side' && wizard.buttons.length > 1
        ? [wizard.buttons]
        : wizard.buttons.map((button) => [button]);
    await saveWizard(null);
    await presentDraft(chatId, { text: parts.join('\n'), rows });
  }

  async function handleWizardAnswer(chatId, wizard, message) {
    const text = message.text.trim();
    if (wizard.step === 'title') {
      wizard.title = text.split('\n')[0].trim();
      wizard.step = 'body';
    } else if (wizard.step === 'body') {
      wizard.body = text;
      wizard.step = 'buttons';
    } else if (wizard.step === 'buttons') {
      let button;
      try {
        button = parseButtonLine(text);
      } catch (error) {
        if (error instanceof DraftError) {
          await deleteBestEffort(chatId, message.message_id);
          await sendText(chatId, error.message, [
            [{ text: '↩️ ادامه ساخت پست', callback_data: 'wiz:resume' }],
          ]);
          return;
        }
        throw error;
      }
      if (!button) {
        await deleteBestEffort(chatId, message.message_id);
        await sendText(
          chatId,
          'این خط دکمه نیست. قالب درست:\nسبز | متن دکمه | https://example.com',
          [[{ text: '↩️ ادامه ساخت پست', callback_data: 'wiz:resume' }]],
        );
        return;
      }
      wizard.buttons.push(button);
    } else {
      return; // layout/hashtag steps are button-only
    }
    await deleteBestEffort(chatId, message.message_id);
    await wizardPrompt(chatId, wizard);
  }

  async function handleMessage(message) {
    if (message?.chat?.type !== 'private') return;
    const userId = message.from?.id;
    const chatId = message.chat.id;
    if (!userId) return;

    const owner = Number(await store.getSetting(OWNER_KEY)) || null;
    const text = typeof message.text === 'string' ? message.text.trim() : '';

    if (!owner) {
      const setup = text.match(/^\/setup\s+(\S+)$/);
      if (!setup) return; // silent until claimed
      if ((await sha256Hex(setup[1])) !== cfg.setupCodeHash) return;
      await store.setSetting(OWNER_KEY, String(userId));
      await showMenu(chatId);
      return;
    }

    if (userId !== owner) return; // everyone else: silence

    if (/^\/(start|help)(@\S+)?$/.test(text) || text.startsWith('/')) {
      await saveWizard(null);
      await showMenu(chatId);
      await deleteBestEffort(chatId, message.message_id);
      return;
    }
    if (!text) {
      await sendText(chatId, 'فقط متن می‌فرستم؛ متن پست را بفرست.', MENU_KEYBOARD);
      return;
    }
    const wizard = await readWizard();
    if (wizard) {
      await handleWizardAnswer(chatId, wizard, message);
      return;
    }
    await handleDraft(chatId, message.text, message.message_id);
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
    const owner = Number(await store.getSetting(OWNER_KEY)) || null;
    if (!owner || query?.from?.id !== owner) return; // silence
    const chatId = query.message?.chat?.id;
    if (!chatId) return;
    const data = String(query.data || '');

    if (data === 'menu:wizard') {
      await answer(query, 'شروع کنیم 📝');
      await wizardPrompt(chatId, { step: 'title', buttons: [] });
      return;
    }
    if (data === 'menu:oneshot') {
      await answer(query, 'متن کامل را بفرست.');
      await sendText(
        chatId,
        'متن کامل پست را یکجا همین‌جا بفرست.\nقالبش در «راهنما» هست.',
        MENU_KEYBOARD,
      );
      return;
    }
    if (data === 'menu:guide') {
      await answer(query, 'راهنما 📖');
      await sendText(chatId, helpText(), MENU_KEYBOARD);
      return;
    }
    if (data === 'menu:sample') {
      await answer(query, 'نمونه آماده 🧪');
      await handleDraft(chatId, SAMPLE_DRAFT, null);
      return;
    }

    const wizard = await readWizard();
    if (data.startsWith('wiz:')) {
      if (!wizard) {
        await answer(query, 'ساخت پستی در کار نیست.');
        await showMenu(chatId);
        return;
      }
      if (data === 'wiz:cancel') {
        await saveWizard(null);
        await answer(query, 'انصراف داده شد.');
        await showMenu(chatId);
        return;
      }
      if (data === 'wiz:resume') {
        await answer(query, 'ادامه بده.');
        await wizardPrompt(chatId, wizard);
        return;
      }
      if (data === 'wiz:back') {
        const back = {
          body: 'title',
          buttons: 'body',
          layout: 'buttons',
          hashtag: wizard.buttons.length > 1 ? 'layout' : 'buttons',
        };
        wizard.step = back[wizard.step] || 'title';
        await answer(query, 'برگشتیم.');
        await wizardPrompt(chatId, wizard);
        return;
      }
      if (data === 'wiz:buttons-done') {
        wizard.step = wizard.buttons.length > 1 ? 'layout' : 'hashtag';
        await answer(query, 'مرحله بعد.');
        await wizardPrompt(chatId, wizard);
        return;
      }
      if (data.startsWith('wiz:layout:')) {
        wizard.layout = data.endsWith(':side') ? 'side' : 'stack';
        wizard.step = 'hashtag';
        await answer(query, 'مرحله بعد.');
        await wizardPrompt(chatId, wizard);
        return;
      }
      if (data.startsWith('wiz:tag:')) {
        const tag = data.slice('wiz:tag:'.length);
        wizard.hashtag = tag === 'none' ? null : tag;
        await answer(query, 'پیش‌نمایش آماده است.');
        await finishWizard(chatId, wizard);
        return;
      }
      return;
    }

    const draft = await readDraft();
    if (!draft) {
      await answer(query, 'پیش‌نویسی در کار نیست.');
      await deleteBestEffort(chatId, query.message.message_id);
      await showMenu(chatId);
      return;
    }

    if (data === 'cancel') {
      await store.setSetting(DRAFT_KEY, '');
      await deleteBestEffort(chatId, draft.previewId);
      await deleteBestEffort(chatId, draft.controlId);
      await answer(query, 'لغو شد.');
      await showMenu(chatId);
      return;
    }

    if (data !== 'publish') return;

    let published;
    try {
      // Plain message to the channel: discussion/comments stay
      // open exactly as on a hand-written post.
      published = await sendPost(api, cfg.channel, draft.text, draft.rows);
    } catch {
      await answer(
        query,
        'انتشار نشد. دسترسی ربات در کانال را چک کن و دوباره بزن.',
        true,
      );
      return; // draft kept for retry
    }

    await store.setSetting(DRAFT_KEY, '');
    await deleteBestEffort(chatId, draft.previewId);
    const postUrl = published?.message_id
      ? `https://t.me/${cfg.channel.replace(/^@/, '')}/${published.message_id}`
      : null;
    try {
      await api.editMessageText({
        chat_id: chatId,
        message_id: draft.controlId,
        text: 'منتشر شد ✅',
        reply_markup: {
          inline_keyboard: [
            ...(postUrl ? [[{ text: 'مشاهده پست', url: postUrl }]] : []),
            [{ text: '📝 ساخت پست بعدی', callback_data: 'menu:wizard' }],
          ],
        },
      });
      if (draft.controlId) {
        await store.setSetting(NOTICE_KEY, String(draft.controlId));
      }
    } catch {
      // The post is live either way; replace the stale controls
      // with a plain result notice.
      await deleteBestEffort(chatId, draft.controlId);
      await sendText(
        chatId,
        postUrl ? `منتشر شد ✅\n${postUrl}` : 'منتشر شد ✅',
        MENU_KEYBOARD,
      );
    }
    await answer(query, 'منتشر شد ✅');
  }

  return { handleMessage, handleCallback };
}
