// Pure helpers with no 'sdk' import, so they can be tested under
// plain Node: draft parsing, the help text, and the setup-code hash.

import { urlButton } from './rich-buttons.js';

export const MAX_TEXT_LENGTH = 4000;

const STYLES = {
  'سبز': 'success',
  'آبی': 'primary',
  'قرمز': 'danger',
  'خاکستری': undefined,
  green: 'success',
  blue: 'primary',
  red: 'danger',
  grey: undefined,
  gray: undefined,
};

// One button per line: «سبز | متن دکمه | https://example.com».
// A plain pipe format, because Telegram eats [label](url) markdown
// when a draft is pasted as formatted text.
const BUTTON_LINE =
  /^(سبز|آبی|قرمز|خاکستری|green|blue|red|grey|gray)\s*\|\s*([^|]+?)\s*\|\s*(\S+)$/i;

// A line that is clearly meant to be a button but does not parse:
// an old bracket line, or a bare «سبز: …» label whose URL was
// stripped in transit. It is an error, never silent post text.
const LOOKS_LIKE_BUTTON =
  /^(\[[^\]]*(:|\]\()|(سبز|آبی|قرمز|خاکستری|green|blue|red|grey|gray)\s*[:|]|[^|]+\|[^|]+\|\s*\S+$)/i;

export class DraftError extends Error {}

// Draft text → { text, rows, items }. Button lines become one
// colored URL button each, in their own row, exactly where they
// were written — so a hashtag line after the buttons stays at the
// very bottom of the message. text/rows are the flat form used by
// the inline-keyboard fallback.
export function parseDraft(input) {
  const textLines = [];
  const rows = [];
  const items = [];

  for (const rawLine of String(input ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim();
    const match = line.match(BUTTON_LINE);
    if (match) {
      const [, color, label, url] = match;
      const text = label.trim();
      // No URL global in the tgcloud runtime: validate by shape.
      if (!/^https?:\/\/[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(:\d+)?([/?#]\S*)?$/.test(url)) {
        throw new DraftError(
          `لینک دکمه «${text}» درست نیست؛ باید با http یا https شروع شود.`,
        );
      }
      const row = [urlButton(text, url, STYLES[color.toLowerCase()])];
      rows.push(row);
      items.push({ type: 'buttons', rows: [row] });
    } else if (LOOKS_LIKE_BUTTON.test(line)) {
      throw new DraftError(
        'یک خط دکمه درست نوشته نشده. قالب درست این است:\nسبز | متن دکمه | https://example.com',
      );
    } else {
      textLines.push(rawLine.replace(/\s+$/, ''));
      if (!line) {
        items.push({ type: 'break' });
      } else if (items.length && items[items.length - 1].type === 'text') {
        items[items.length - 1].text += '\n' + line;
      } else {
        items.push({ type: 'text', text: line });
      }
    }
  }

  while (textLines.length && !textLines[0].trim()) textLines.shift();
  while (textLines.length && !textLines[textLines.length - 1].trim()) textLines.pop();
  const text = textLines.join('\n');

  if (!text && rows.length === 0) {
    throw new DraftError('پیش‌نویس خالی است؛ متن پست یا دست‌کم یک دکمه بفرست.');
  }
  if (text.length > MAX_TEXT_LENGTH) {
    throw new DraftError('متن پست خیلی بلند است؛ کوتاهش کن و دوباره بفرست.');
  }
  return { text, rows, items: items.filter((i) => i.type !== 'break') };
}

export function helpText() {
  return [
    'سلام 👋 متن پست را همین‌جا بفرست تا پیش‌نمایشش را ببینی.',
    '',
    'هر دکمه یک خط جدا، با این قالب:',
    'سبز | خواندن چیت‌شیت | https://example.com',
    '',
    'رنگ‌ها: سبز، آبی، قرمز، خاکستری.',
    'بقیه‌ی خط‌ها متن پست می‌شوند و هر خط جدا با فاصله نمایش داده می‌شود.',
    'هشتگ را بعد از دکمه‌ها، آخر پیام بگذار: #Tools@erffan_hub',
    'خط اول عنوان بزرگ می‌شود؛ --- جداکننده و > نقل‌قول است.',
    'بعد از پیش‌نمایش، با دکمه‌ی «انتشار» در کانال منتشر می‌شود.',
  ].join('\n');
}

export async function sha256Hex(value) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(String(value)),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}
