// Pure helpers with no 'sdk' import, so they can be tested under
// plain Node: site-output parsing, channel validation, menu and
// guide texts. The website builds the message; the bot only
// publishes what is pasted here.

import { anyButton } from './buttons.js';

export const SITE_URL = 'https://erffanhub-00.github.io/erffanhub-post-bot/';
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

// Button line in the site output: «سبز | متن دکمه | https://…».
// A plain pipe format, because Telegram eats [label](url) markdown
// when text is pasted as formatted text.
const BUTTON_LINE =
  /^(سبز|آبی|قرمز|خاکستری|شیشه‌ای|green|blue|red|grey|gray|glass)\s*\|\s*([^|]+?)\s*\|\s*(\S+)$/i;

// A line that is clearly meant to be a button but does not parse:
// an old bracket line, or a bare «سبز: …» label whose URL was
// stripped in transit. It is an error, never silent post text.
const LOOKS_LIKE_BUTTON =
  /^(\[[^\]]*(:|\]\()|(سبز|آبی|قرمز|خاکستری|شیشه‌ای|green|blue|red|grey|gray|glass)\s*[:|]|[^|]+\|[^|]+\|\s*\S+$)/i;

// No URL global in the tgcloud runtime: validate by shape.
const URL_SHAPE = /^(?:https?:\/\/[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(:\d+)?([/?#]\S*)?|tg:\/\/[A-Za-z0-9_]+(?:\?\S*)?)$/;

export class DraftError extends Error {}

function checkUrl(text, url) {
  if (!URL_SHAPE.test(url)) {
    throw new DraftError(
      `لینک دکمه «${text}» درست نیست؛ باید با https شروع شود.`,
    );
  }
}

// One button line → one colored URL button, or null when the
// line is not a button line. A bad link is a Persian DraftError.
function parseButtonLine(line) {
  const match = String(line).trim().match(BUTTON_LINE);
  if (!match) return null;
  const [, color, label, value] = match;
  const text = label.trim();
  if (text.length > 64) throw new DraftError('متن یک دکمه خیلی بلند است؛ کوتاه‌ترش کن.');
  const style = STYLES[color.toLowerCase()];
  // The value picks the kind: a link, «callback:…», «copy:…» or
  // «disabled». The builder site writes these; by hand a link is
  // all anyone needs.
  if (value.startsWith('callback:')) {
    const data = value.slice(9);
    if (!data || data.length > 64 || /^(menu:|publish$|cancel$)/.test(data)) {
      throw new DraftError(`مقدار دکمه «${text}» درست نیست؛ کوتاه‌ترش کن.`);
    }
    return anyButton(text, 'callback', data, style);
  }
  if (value.startsWith('copy:')) {
    let copied;
    try { copied = decodeURIComponent(value.slice(5)); } catch { copied = ''; }
    if (!copied || copied.length > 256) throw new DraftError(`متن کپی دکمه «${text}» خالی یا خیلی بلند است.`);
    return anyButton(text, 'copy', copied, style);
  }
  if (value === 'disabled') return anyButton(text, 'disabled', '', style);
  checkUrl(text, value);
  return anyButton(text, 'url', value, style);
}

// «@channel», «channel» or «https://t.me/channel» → «@channel»,
// or null when the shape is not a public channel username.
export function normalizeChannel(input) {
  const match = String(input ?? '')
    .trim()
    .match(/^(?:https?:\/\/)?(?:t\.me\/)?@?([A-Za-z][A-Za-z0-9_]{4,31})$/);
  return match ? `@${match[1]}` : null;
}

// Pasted site output → { text, rows, blocks, interleaved }. Button
// lines keep their exact place: a line in the middle of the text
// stays in the middle (rich form), lines at the end sit under a
// normal message. Buttons joined with « + » sit side by side.
export function parseDraft(input) {
  const blocks = [];
  const rows = [];
  const textLines = [];
  let paragraph = [];

  const flushParagraph = () => {
    const text = paragraph.join('\n').trim();
    paragraph = [];
    if (!text) return;
    // A trailing hashtag line becomes its own final paragraph,
    // aligned to the visual bottom-left (in RTL rich messages
    // align:'right' renders on the left).
    const lines = text.split('\n');
    if (lines.length > 1 && /^#[\w@]+$/.test(lines[lines.length - 1].trim())) {
      const hashtag = lines.pop().trim();
      const body = lines.join('\n').trim();
      if (body) blocks.push({ type: 'paragraph', text: body });
      blocks.push({ type: 'paragraph', text: hashtag, align: 'right' });
    } else if (/^#[\w@]+$/.test(text)) {
      blocks.push({ type: 'paragraph', text, align: 'right' });
    } else {
      blocks.push({ type: 'paragraph', text });
    }
  };

  for (const rawLine of String(input ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim();
    const segments = line.split(' + ');
    if (line && segments.every((segment) => BUTTON_LINE.test(segment.trim()))) {
      if (segments.length > MAX_ROW_BUTTONS) {
        throw new DraftError('در هر ردیف حداکثر ۸ دکمه می‌شود؛ در سایت ردیف را دو تا کن و دوباره کپی کن.');
      }
      flushParagraph();
      const row = segments.map((segment) => parseButtonLine(segment));
      rows.push(row);
      blocks.push({ type: 'buttons', align: 'right', buttons: row });
    } else if (LOOKS_LIKE_BUTTON.test(line)) {
      throw new DraftError(
        'این خروجی کامل کپی نشده. در سایت «کپی پیش‌نویس» را بزن و همان را اینجا بچسبان.',
      );
    } else if (!line) {
      flushParagraph();
      textLines.push('');
    } else {
      paragraph.push(rawLine.replace(/\s+$/, ''));
      textLines.push(rawLine.replace(/\s+$/, ''));
    }
  }
  flushParagraph();

  while (textLines.length && !textLines[0].trim()) textLines.shift();
  while (textLines.length && !textLines[textLines.length - 1].trim()) textLines.pop();
  const text = textLines.join('\n');
  // Interleaved = a button row with text after it. Those publish
  // rich so the buttons stay in the middle; buttons only at the
  // end publish as a normal message.
  const lastText = blocks.map((b) => b.type).lastIndexOf('paragraph');
  const interleaved = blocks.some(
    (block, i) => block.type === 'buttons' && i < lastText,
  );

  if (!text) {
    throw new DraftError(
      rows.length
        ? 'متن پیام نیست؛ پست فقط با دکمه نمی‌شود. در سایت متن را هم بنویس و دوباره کپی کن.'
        : 'چیزی برای انتشار نیست؛ پیامت را در سایت بساز و خروجی‌اش را اینجا بچسبان.',
    );
  }
  if (rows.reduce((sum, row) => sum + row.length, 0) > MAX_BUTTONS) {
    throw new DraftError('دکمه‌ها خیلی زیادند؛ در سایت کمترشان کن و دوباره کپی کن.');
  }
  if (text.length > MAX_TEXT_LENGTH) {
    throw new DraftError('متن پیام خیلی بلند است؛ در سایت کوتاهش کن و دوباره کپی کن.');
  }
  return { text, rows, blocks, interleaved, source: String(input ?? '').trim() };
}

export function menuText(channel) {
  return [
    'سلام 👋',
    'پیامت را در سایت می‌سازی، من در کانال خودت منتشرش می‌کنم.',
    channel
      ? `📣 کانال تو: ${channel}`
      : '📣 هنوز کانالی تنظیم نشده؛ داخل خروجی سایت می‌آید و خودش تنظیم می‌شود.',
    '',
    'خروجی سایت را همین‌جا بچسبان تا پیش‌نمایشش را ببینی.',
  ].join('\n');
}

export function helpText() {
  return [
    '📖 چطور منتشر کنی؟',
    '',
    '۱. «ساخت پیام در سایت» را بزن و پیامت را همان‌جا بساز: بلاک متن و ردیف دکمه به هر ترتیبی؛ دکمه وسط متن هم می‌شود. هشتگ را آخرین بلاک بگذار تا پایین پیام سمت چپ بنشیند.',
    '۲. آیدی کانالت را در سایت بنویس، «۱. کپی پیش‌نویس» را بزن، بعد «۲. باز کردن ربات».',
    '۳. اینجا بچسبان و بفرست. کانالت خودش تنظیم می‌شود و پیش‌نمایش دقیق پست را می‌بینی.',
    '۴. «انتشار» منتشر می‌کند، «ویرایش در سایت» تو را به سایت برمی‌گرداند و «لغو» پاک می‌کند. تا انتشار نزنی چیزی در کانالت نمی‌رود.',
    '',
    'بار اول:',
    'ربات را در کانالت ادمین کن، فقط با اجازه «ارسال پیام». همین و بس.',
    '',
    'امنیت:',
    'فقط سازنده یا ادمین کانال می‌تواند در آن منتشر کند؛ ربات قبل از انتشار بررسی می‌کند. هیچ‌کس نمی‌تواند در کانال دیگری منتشر کند و سایت هم توکن نمی‌خواهد.',
  ].join('\n');
}
