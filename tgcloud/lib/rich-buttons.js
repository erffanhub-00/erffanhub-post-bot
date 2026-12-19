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

export function callbackButton(text, callbackData, style) {
  const bytes = new TextEncoder().encode(String(callbackData ?? '')).length;
  if (bytes < 1 || bytes > 64) {
    throw new TypeError('callback_data must be 1-64 bytes');
  }
  return button(text, { callback_data: callbackData }, style);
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
    reply_markup: inlineKeyboard(rows),
    link_preview_options: { is_disabled: true },
  });
}
