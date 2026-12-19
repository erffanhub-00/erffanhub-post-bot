// Colored buttons (Bot API button styles): green/blue/red/grey
// inline buttons under a normal message. The post itself stays a
// plain Telegram message, so its font, spacing and hashtag look
// exactly like a hand-written channel post — rich messages change
// the whole font and layout, which is not wanted here.

const STYLES = new Set(['primary', 'success', 'danger']);

function button(text, action, style) {
  if (!text) throw new TypeError('button text is required');
  if (style !== undefined && !STYLES.has(style)) {
    throw new TypeError(`unknown button style: ${style}`);
  }
  return style ? { text, ...action, style } : { text, ...action };
}

export const urlButton = (text, url, style) => button(text, { url }, style);

// Any button kind the builder offers: link, callback, copy-text,
// disabled badge. Rich messages carry all of them inside the
// bubble; a normal message carries them in the inline keyboard.
export function anyButton(text, kind, value, style) {
  if (kind === 'callback') return button(text, { callback_data: value }, style);
  if (kind === 'copy') return button(text, { copy_text: { text: value } }, style);
  if (kind === 'disabled') return button(text, { disabled: {} }, style);
  return urlButton(text, value, style);
}

function checkRows(rows) {
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 1 || row.length > 8) {
      throw new TypeError('each button row must hold 1-8 buttons');
    }
  }
}

export function inlineKeyboard(rows) {
  checkRows(rows);
  return { inline_keyboard: rows.filter((row) => row.length > 0) };
}

// One normal message: the draft text as written (grouped lines,
// blank-line paragraphs, hashtag last) with the colored buttons
// under it. No link preview card.
export function sendPost(api, chatId, text, rows) {
  return api.sendMessage({
    chat_id: chatId,
    text,
    ...(rows.length ? { reply_markup: inlineKeyboard(rows) } : {}),
    link_preview_options: { is_disabled: true },
  });
}

// Buttons in the middle of the text only exist inside the bubble:
// a rich message whose blocks keep the exact order the user built
// (paragraph, button row, paragraph, …).
const escapeHtml = (text) =>
  String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function sendRichPost(api, chatId, blocks) {
  // User text is plain text, never markup: escape it so no HTML
  // injection can smuggle formatting or links into the post.
  const safe = blocks.map((block) =>
    block.type === 'paragraph'
      ? { ...block, text: escapeHtml(block.text) }
      : block,
  );
  return api.sendRichMessage({
    chat_id: chatId,
    rich_message: { is_rtl: true, blocks: safe },
  });
}

// One draft, two forms: buttons only at the end publish as a
// normal message (hand-written look); buttons interleaved with
// text publish rich so their place in the middle survives.
export function sendDraft(api, chatId, draft) {
  if (draft.blocks && draft.interleaved) {
    return sendRichPost(api, chatId, draft.blocks);
  }
  return sendPost(api, chatId, draft.text, draft.rows);
}
