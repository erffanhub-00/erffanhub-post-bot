// Rich-message buttons (Bot API 10.3): colored buttons inside the
// message bubble instead of an inline keyboard under it.
//
// This is the small, self-contained version: button builders, one
// rich-message builder, and send/edit helpers that fall back to a
// normal message + inline keyboard when Telegram rejects the rich
// form with a compatibility error. No dependencies; `api` is the
// Telegram Serverless sdk proxy (any Bot API method by name).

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

export function copyButton(text, copyText, style) {
  const value = String(copyText ?? '').trim();
  if (value.length < 1 || value.length > 256) {
    throw new TypeError('copy_text must be 1-256 characters');
  }
  return button(text, { copy_text: { text: value } }, style);
}

// A non-interactive pill inside the bubble (e.g. a status badge).
// It has no inline-keyboard equivalent, so the fallback drops it.
export const disabledButton = (text, style) => button(text, { disabled: {} }, style);

function checkRows(rows) {
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 1 || row.length > 8) {
      throw new TypeError('each button row must hold 1-8 buttons');
    }
  }
}

// Plain text + button rows → the `rich_message` object for
// sendRichMessage / editMessageText. The first line is the title
// heading, `---` is a divider, `> …` is a quote, and every other
// line is its own paragraph, so short lines keep their breathing
// room instead of collapsing into one dense block.
export function richMessage(text, rows = [], { rtl = true, items = null } = {}) {
  checkRows(rows);
  const lineBlock = (line, isTitle) => {
    if (isTitle) return { type: 'heading', size: 5, text: line };
    if (line === '---') return { type: 'divider' };
    if (line.startsWith('> ')) {
      return {
        type: 'blockquote',
        blocks: [{ type: 'paragraph', text: line.slice(2).trim() }],
      };
    }
    // A hashtag-only line is the post footer: Telegram renders it
    // small at the bottom-left, opposite the RTL body.
    if (/^#[\w@]+$/.test(line)) {
      return {
        type: 'table',
        is_compact: true,
        cells: [[{ text: line, align: 'right', valign: 'middle' }]],
      };
    }
    // Paragraphs render oversized next to the title; the smallest
    // heading matches the hand-written post's uniform text size.
    return { type: 'heading', size: 6, text: line };
  };
  const buttonBlock = (buttons) => ({
    type: 'buttons',
    align: 'left',
    buttons,
  });
  if (Array.isArray(items) && items.length) {
    let titleUsed = false;
    const blocks = [];
    for (const item of items) {
      if (item.type === 'buttons') {
        for (const buttons of item.rows) blocks.push(buttonBlock(buttons));
      } else {
        blocks.push(lineBlock(item.text, !titleUsed));
        titleUsed = true;
      }
    }
    return { is_rtl: rtl, blocks };
  }
  const lines = String(text)
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  const paragraphs = lines.map((line, index) => lineBlock(line, index === 0));
  return {
    is_rtl: rtl,
    blocks: [...paragraphs, ...rows.map(buttonBlock)],
  };
}

// The same rows as a classic inline keyboard, for the fallback.
export function inlineKeyboard(rows) {
  checkRows(rows);
  const keyboard = rows
    .map((row) => row.filter((b) => !b.disabled))
    .filter((row) => row.length > 0);
  return { inline_keyboard: keyboard };
}

// Fall back only on a compatibility rejection. Auth (401), blocked
// (403) and rate-limit (429) errors would fail the same way — or
// worse — on the retry, so they propagate.
function shouldFallback(error) {
  const code = error?.code;
  return (
    Number.isInteger(code) &&
    code >= 400 &&
    code < 500 &&
    code !== 401 &&
    code !== 403 &&
    code !== 429
  );
}

const isNotModified = (error) =>
  String(error?.description || error?.message || '').includes(
    'message is not modified',
  );

export async function sendRich(api, chatId, text, rows, items = null) {
  if (typeof api.sendRichMessage === 'function') {
    try {
      return await api.sendRichMessage({
        chat_id: chatId,
        rich_message: richMessage(text, rows, { items }),
      });
    } catch (error) {
      if (!shouldFallback(error)) throw error;
    }
  }
  return api.sendMessage({
    chat_id: chatId,
    text,
    reply_markup: inlineKeyboard(rows),
    link_preview_options: { is_disabled: true },
  });
}

export async function editRich(api, chatId, messageId, text, rows) {
  try {
    return await api.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      rich_message: richMessage(text, rows),
    });
  } catch (error) {
    if (isNotModified(error)) return true; // already showing this
    if (!shouldFallback(error)) throw error;
  }
  try {
    return await api.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      text,
      reply_markup: inlineKeyboard(rows),
      link_preview_options: { is_disabled: true },
    });
  } catch (error) {
    if (isNotModified(error)) return true;
    throw error;
  }
}
