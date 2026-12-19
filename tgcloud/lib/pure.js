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

// Draft text → { text, rows }. The user chooses the button layout:
// one button line is one row under the post, and buttons joined
// with « + » on one line sit side by side in that row.
export function parseDraft(input) {
  const textLines = [];
  const rows = [];
  const items = [];

  for (const rawLine of String(input ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim();
    const segments = line.split(' + ');
    if (segments.every((segment) => BUTTON_LINE.test(segment.trim()))) {
      const row = segments.map((segment) => {
        const [, color, label, url] = segment.trim().match(BUTTON_LINE);
        const text = label.trim();
        // No URL global in the tgcloud runtime: validate by shape.
        if (!/^https?:\/\/[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(:\d+)?([/?#]\S*)?$/.test(url)) {
          throw new DraftError(
            `لینک دکمه «${text}» درست نیست؛ باید با http یا https شروع شود.`,
          );
        }
        return urlButton(text, url, STYLES[color.toLowerCase()]);
      });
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

  if (!text) {
    throw new DraftError(
      rows.length
        ? 'متن پست را هم بفرست؛ پست فقط با دکمه نمی‌شود. متن و دکمه‌ها را یکجا بفرست.'
        : 'پیش‌نویس خالی است؛ متن کامل پست را بفرست.',
    );
  }
  if (text.length > MAX_TEXT_LENGTH) {
    throw new DraftError('متن پست خیلی بلند است؛ کوتاهش کن و دوباره بفرست.');
  }
  return { text, rows, items: items.filter((i) => i.type !== 'break') };
}

export function helpText() {
  return [
    'سلام 👋 این ربات برای یک سبک خاص از پست‌های کانال است: متن تمیز با دکمه‌های رنگی زیر پست.',
    '',
    '۱. متن کامل پست را همین‌جا یکجا بفرست.',
    '۲. پیش‌نمایش دقیقش را می‌بینی.',
    '۳. «انتشار» را بزن تا در کانال منتشر شود؛ «لغو» یعنی هیچ‌چیز منتشر نمی‌شود.',
    '',
    'قالب پست:',
    '• خط اول عنوان است.',
    '• خط خالی یعنی پاراگراف جدید.',
    '• هر خط دکمه یعنی یک ردیف زیر پست: سبز | متن دکمه | https://example.com',
    '• دکمه‌ها را با + در یک خط بیاور تا کنار هم بنشینند:',
    'سبز | کانال | https://t.me/erffan_hub + آبی | سایت | https://example.com',
    '• رنگ‌ها: سبز، آبی، قرمز، خاکستری.',
    '• هشتگ آخر پیام، بعد از دکمه‌ها: #Tools@erffan_hub',
    '• خط با > نقل‌قول می‌شود.',
    '',
    'نمونه:',
    '📋 دستورها رو حفظ نکن',
    '',
    'هیچ‌کس همه‌ی دستورها رو حفظ نیست.',
    'آدم حرفه‌ای سریع پیداشون می‌کنه.',
    'سبز | 📚 چیت‌شیت گیت | https://example.com',
    '#CheatSheet@erffan_hub',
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
