// All bot logic, dependency-injected ({ api, store, cfg }) so it
// can be tested with fakes. Handlers only wire the real sdk in.
//
// Private channel-post builder: the owner sends a draft, sees the
// exact rich-message preview, and publishes to the channel only by
// tapping «انتشار». Before the owner claims the bot with the setup
// code — and for everyone else, always — the bot stays silent.

import { DraftError, helpText, parseDraft, sha256Hex } from './pure.js';
import { sendRich } from './rich-buttons.js';

const OWNER_KEY = 'owner';
const DRAFT_KEY = 'draft';
const NOTICE_KEY = 'notice';

export function createFlow({ api, store, cfg }) {
  async function deleteBestEffort(chatId, messageId) {
    if (!chatId || !messageId) return;
    try {
      await api.deleteMessage({ chat_id: chatId, message_id: messageId });
    } catch {
      // Already gone — never fatal.
    }
  }

  // Help, warnings and the publish result share one slot: a new
  // notice replaces the previous one instead of piling up.
  async function clearNotice(chatId) {
    const noticeId = Number(await store.getSetting(NOTICE_KEY)) || null;
    if (noticeId) {
      await store.setSetting(NOTICE_KEY, '');
      await deleteBestEffort(chatId, noticeId);
    }
  }

  function builderKeyboard() {
    if (!cfg.builderUrl) return undefined;
    return {
      keyboard: [[{ text: '📣 ساخت پست', web_app: { url: cfg.builderUrl } }]],
      resize_keyboard: true,
      is_persistent: true,
    };
  }

  async function sendText(chatId, text, replyMarkup = builderKeyboard()) {
    await clearNotice(chatId);
    try {
      const sent = await api.sendMessage({
        chat_id: chatId,
        text,
        link_preview_options: { is_disabled: true },
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
      if (sent?.message_id) {
        await store.setSetting(NOTICE_KEY, String(sent.message_id));
      }
    } catch {
      // The owner blocked the bot or it is unreachable; nothing to do.
    }
  }

  async function readDraft() {
    try {
      const raw = await store.getSetting(DRAFT_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  async function clearDraft() {
    await store.setSetting(DRAFT_KEY, '');
  }

  async function showPreview(chatId, draft) {
    const preview = await sendRich(api, chatId, draft.text, draft.rows, draft.items);
    let control;
    try {
      control = await api.sendMessage({
        chat_id: chatId,
        text: 'پیش‌نمایش بالاست. منتشرش کنم؟',
        reply_markup: {
          inline_keyboard: [
            [
              { text: 'انتشار', callback_data: 'publish' },
              { text: '✏️ ویرایش', callback_data: 'edit' },
              { text: 'لغو', callback_data: 'cancel' },
            ],
          ],
        },
      });
    } catch (error) {
      await deleteBestEffort(chatId, preview?.message_id);
      throw error;
    }
    return { previewId: preview?.message_id, controlId: control?.message_id };
  }

  async function handleDraft(chatId, input, sourceMessageId) {
    let draft;
    try {
      draft = parseDraft(input);
    } catch (error) {
      if (error instanceof DraftError) {
        await sendText(chatId, error.message);
        return;
      }
      throw error;
    }

    const previous = await readDraft();
    let ids;
    try {
      ids = await showPreview(chatId, draft);
    } catch {
      await sendText(chatId, 'پیش‌نمایش ساخته نشد؛ دوباره بفرست.');
      return;
    }
    if (previous) {
      await deleteBestEffort(chatId, previous.previewId);
      await deleteBestEffort(chatId, previous.controlId);
    }
    await clearNotice(chatId);
    await store.setSetting(DRAFT_KEY, JSON.stringify({ ...draft, ...ids, raw: input }));
    // The preview replaces the owner's draft message; a malformed
    // draft stays in the chat so it can be fixed and resent.
    await deleteBestEffort(chatId, sourceMessageId);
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
      await sendText(chatId, `راه‌اندازی شد ✅\n\n${helpText()}`);
      return;
    }

    if (userId !== owner) return; // everyone else: silence

    if (message.web_app_data?.data) {
      await handleDraft(chatId, message.web_app_data.data, message.message_id);
      return;
    }
    if (/^\/(start|help)(@\S+)?$/.test(text) || text.startsWith('/')) {
      // Reply-keyboard Web App button: only this launch type lets
      // the Mini App sendData back to the bot (inline cannot).
      await sendText(chatId, helpText());
      return;
    }
    if (!text) {
      await sendText(chatId, 'فقط متن می‌فرستم؛ متن پست را بفرست.');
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

    const draft = await readDraft();
    if (!draft) {
      await answer(query, 'پیش‌نویسی در کار نیست.');
      await deleteBestEffort(chatId, query.message.message_id);
      return;
    }

    if (query.data === 'cancel') {
      await clearDraft();
      await deleteBestEffort(chatId, draft.previewId);
      await deleteBestEffort(chatId, draft.controlId);
      await answer(query, 'لغو شد.');
      await sendText(chatId, 'لغو شد. برای پست جدید دکمه‌ی پایین را بزن 👇');
      return;
    }

    if (query.data === 'edit') {
      await answer(query, 'متن را ویرایش کن و دوباره بفرست.');
      await sendText(
        chatId,
        '✏️ همین متن را ویرایش کن و دوباره بفرست؛ پیش‌نمایش تازه ساخته می‌شود:\n\n' +
          (draft.raw || draft.text),
      );
      return;
    }

    if (query.data !== 'publish') return;

    let published;
    try {
      // Plain rich message to the channel: discussion/comments stay
      // open exactly as on a hand-written post.
      published = await sendRich(api, cfg.channel, draft.text, draft.rows, draft.items);
    } catch {
      await answer(
        query,
        'انتشار نشد. دسترسی ربات در کانال را چک کن و دوباره بزن.',
        true,
      );
      return; // draft kept for retry
    }

    await clearDraft();
    await deleteBestEffort(chatId, draft.previewId);
    const postUrl = published?.message_id
      ? `https://t.me/${cfg.channel.replace(/^@/, '')}/${published.message_id}`
      : null;
    try {
      await api.editMessageText({
        chat_id: chatId,
        message_id: draft.controlId,
        text: 'منتشر شد ✅',
        ...(postUrl
          ? {
              reply_markup: {
                inline_keyboard: [[{ text: 'مشاهده پست', url: postUrl }]],
              },
            }
          : {}),
      });
      if (draft.controlId) {
        await store.setSetting(NOTICE_KEY, String(draft.controlId));
      }
    } catch {
      // The post is live either way; replace the stale controls
      // with a plain result notice.
      await deleteBestEffort(chatId, draft.controlId);
      await sendText(chatId, postUrl ? `منتشر شد ✅\n${postUrl}` : 'منتشر شد ✅');
    }
    await answer(query, 'منتشر شد ✅');
  }

  return { handleMessage, handleCallback };
}
