// Pure helpers with no 'sdk' import, so they can be tested under
// plain Node: draft/button parsing, channel validation, menu and
// guide texts.

import { urlButton } from './rich-buttons.js';

export const MAX_TEXT_LENGTH = 4000;
// Telegram inline keyboards: up to 8 buttons per row; the total
// cap here is generous so users arrange rows as they like.
export const MAX_BUTTONS = 100;
export const MAX_ROW_BUTTONS = 8;

const STYLES = {
  'سبز': 'success',
  'آبی': 'primary',
  'قرمز': 'danger',
  'خاکستری': undefined,
  'شیشه‌ای': undefined,
  green: 'success',
  blue: 'primary',
  red: 'danger',
  grey: undefined,
  gray: undefined,
  glass: undefined,
};

// Mode B button line: «سبز | متن دکمه | https://example.com».
// A plain pipe format, because Telegram eats [label](url) markdown
// when a draft is pasted as formatted text.
const BUTTON_LINE =
  /^(سبز|آبی|قرمز|خاکستری|شیشه‌ای|green|blue|red|grey|gray|glass)\s*\|\s*([^|]+?)\s*\|\s*(\S+)$/i;

// Mode A button input: «متن دکمه | https://example.com» — the color
// is chosen afterwards with inline buttons.
const PLAIN_BUTTON_LINE = /^([^|]+?)\s*\|\s*(\S+)$/;

// A line that is clearly meant to be a button but does not parse:
// an old bracket line, or a bare «سبز: …» label whose URL was
// stripped in transit. It is an error, never silent post text.
const LOOKS_LIKE_BUTTON =
  /^(\[[^\]]*(:|\]\()|(سبز|آبی|قرمز|خاکستری|شیشه‌ای|green|blue|red|grey|gray|glass)\s*[:|]|[^|]+\|[^|]+\|\s*\S+$)/i;

// No URL global in the tgcloud runtime: validate by shape.
const URL_SHAPE = /^https?:\/\/[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(:\d+)?([/?#]\S*)?$/;

export class DraftError extends Error {}

function checkUrl(text, url) {
  if (!URL_SHAPE.test(url)) {
    throw new DraftError(
      `لینک دکمه «${text}» درست نیست؛ باید با http یا https شروع شود.`,
    );
  }
}

// One mode-B button line → one colored URL button, or null when the
// line is not a button line. A bad link is a Persian DraftError.
export function parseButtonLine(line) {
  const match = String(line).trim().match(BUTTON_LINE);
  if (!match) return null;
  const [, color, label, url] = match;
  const text = label.trim();
  checkUrl(text, url);
  return urlButton(text, url, STYLES[color.toLowerCase()]);
}

// One mode-A button input → { text, url } (color chosen later), or
// null when it does not parse. A bad link is a Persian DraftError.
export function parsePlainButton(line) {
  const match = String(line).trim().match(PLAIN_BUTTON_LINE);
  if (!match) return null;
  const text = match[1].trim();
  const url = match[2].trim();
  checkUrl(text, url);
  return { text, url };
}

// «@channel», «channel» or «https://t.me/channel» → «@channel»,
// or null when the shape is not a public channel username.
export function normalizeChannel(input) {
  const match = String(input ?? '')
    .trim()
    .match(/^(?:https?:\/\/)?(?:t\.me\/)?@?([A-Za-z][A-Za-z0-9_]{4,31})$/);
  return match ? `@${match[1]}` : null;
}

export const SAMPLE_DRAFT = [
  '🛠 ابزارت را قشنگ‌تر کن، نه شلوغ‌تر',
  '',
  'بیشتر ابزارها از کمبود امکانات نمی‌میرن؛',
  'از شلوغی می‌میرن.',
  '',
  'هر دکمه و هر گزینه باید یک دلیل داشته باشه.',
  'اگر دلیلی نداره، حذفش کن.',
  'سبز | 📣 کانال Erffan Hub | https://t.me/erffan_hub + آبی | 💻 گیت‌هاب من | https://github.com/erffanhub-00',
  '',
  '💬 تو کدوم ابزار را فقط به خاطر سادگی‌اش دوست داری؟',
  'توی کامنت‌ها بنویس.',
  '#Learn@erffan_hub',
].join('\n');

// Mode B draft text → { text, rows }. The user chooses the button
// layout inside the text: one button line is one row under the
// post, and buttons joined with « + » sit side by side.
export function parseDraft(input) {
  const textLines = [];
  const rows = [];

  for (const rawLine of String(input ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim();
    const segments = line.split(' + ');
    if (segments.every((segment) => BUTTON_LINE.test(segment.trim()))) {
      rows.push(segments.map((segment) => parseButtonLine(segment)));
    } else if (LOOKS_LIKE_BUTTON.test(line)) {
      throw new DraftError(
        'یک خط دکمه درست نوشته نشده. قالب درست این است:\nسبز | متن دکمه | https://example.com',
      );
    } else {
      textLines.push(rawLine.replace(/\s+$/, ''));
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
  return { text, rows };
}

export function menuText(channel) {
  return [
    'سلام 👋 پست‌ساز کانال اینجاست؛ برای همه.',
    channel ? `کانال تو: ${channel}` : 'اول کانال خودت را از «کانال من» مشخص کن.',
    '',
    'دو حالت ساخت پست:',
    '• متن آماده + دکمه‌ها: متن کامل و تمیز پست را می‌فرستی؛ ربات فقط دکمه‌ها را مدیریت می‌کند.',
    '• حالت داخل متن: دکمه‌ها را داخل خود متن می‌نویسی.',
    '',
    'در هر دو حالت اول پیش‌نمایش دقیق را می‌بینی و فقط با «انتشار» در کانال خودت منتشر می‌شود.',
  ].join('\n');
}

export function helpText() {
  return [
    '📖 راهنمای پست‌ساز',
    '',
    'اول کانالت را آماده کن:',
    '۱. ربات را در کانال خودت ادمین کن، فقط با اجازه «ارسال پیام».',
    '۲. از «کانال من» آیدی کانالت را بده؛ مثلاً @erffan_hub',
    'هر کس پستش را فقط در کانال خودش منتشر می‌کند.',
    '',
    'حالت ۱ — متن آماده + مدیریت دکمه‌ها (اصلی):',
    '۱. متن کامل و آماده پست را بفرست؛ عنوان، متن و هشتگ همه داخل خودش. پیامت همان لحظه نشان داده می‌شود.',
    '۲. «افزودن دکمه» را بزن و دکمه را بفرست: متن دکمه | https://example.com',
    '۳. رنگش را انتخاب کن: سبز، آبی، قرمز، خاکستری یا شیشه‌ای.',
    '۴. جایش را انتخاب کن: کنار دکمه قبلی یا ردیف جدید. هر تعداد دکمه با هر چینشی می‌شود؛ پیش‌نمایش زیر پیامت زنده عوض می‌شود و آخرین دکمه را هم می‌توانی حذف کنی.',
    '۵. «تمام شد» را بزن، پیش‌نمایش نهایی را ببین و «انتشار» را بزن. بدون دکمه هم می‌شود.',
    '',
    'حالت ۲ — دکمه داخل متن:',
    'متن کامل را یکجا بفرست و هر دکمه را یک خط جدا بنویس:',
    'سبز | متن دکمه | https://example.com',
    'دکمه‌ها با + در یک خط، کنار هم می‌نشینند:',
    'سبز | کانال | https://t.me/erffan_hub + آبی | سایت | https://example.com',
    '',
    'رنگ‌ها: سبز اقدام اصلی، آبی لینک دوم، قرمز فقط هشدار واقعی، خاکستری و شیشه‌ای خنثی.',
    'پست، پیام معمولی تلگرام است؛ فونت و چیدمانش مثل پست دستی می‌ماند و کامنت‌ها باز است.',
    'مدیریت پیام‌ها خودکار است: همیشه یک پیش‌نمایش زنده، لغو همه‌چیز را پاک می‌کند و بعد از انتشار فقط «منتشر شد» با لینک پست می‌ماند.',
  ].join('\n');
}
