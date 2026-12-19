// Pure helpers with no 'sdk' import, so they can be tested under
// plain Node: draft/button parsing, channel validation, menu and
// guide texts.

import { anyButton } from './buttons.js';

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
const URL_SHAPE = /^(?:https?:\/\/[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(:\d+)?([/?#]\S*)?|tg:\/\/[A-Za-z0-9_]+(?:\?\S*)?)$/;

export class DraftError extends Error {}

function checkUrl(text, url) {
  if (!URL_SHAPE.test(url)) {
    throw new DraftError(
      `لینک دکمه «${text}» درست نیست؛ باید با https شروع شود.`,
    );
  }
}

// One mode-B button line → one colored URL button, or null when the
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
    if (!data || data.length > 64 || /^(menu:|wiz:|post:|publish$|edit$|cancel$)/.test(data)) {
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

// One mode-A button input → { text, url } (color chosen later), or
// null when it does not parse. A bad link is a Persian DraftError.
export function parsePlainButton(line) {
  const match = String(line).trim().match(PLAIN_BUTTON_LINE);
  if (!match) return null;
  const text = match[1].trim();
  if (text.length > 64) throw new DraftError('متن دکمه خیلی بلند است؛ کوتاه‌ترش کن.');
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

// Mode B draft text → { text, rows, blocks, interleaved }. Button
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
        throw new DraftError('در هر ردیف حداکثر ۸ دکمه می‌شود؛ بقیه را در خط بعدی بگذار.');
      }
      flushParagraph();
      const row = segments.map((segment) => parseButtonLine(segment));
      rows.push(row);
      blocks.push({ type: 'buttons', align: 'right', buttons: row });
    } else if (LOOKS_LIKE_BUTTON.test(line)) {
      throw new DraftError(
        'یک خط دکمه درست نوشته نشده. قالب درست این است:\nسبز | متن دکمه | https://example.com',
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
        ? 'متن پست را هم بفرست؛ پست فقط با دکمه نمی‌شود. متن و دکمه‌ها را یکجا بفرست.'
        : 'پیش‌نویس خالی است؛ متن کامل پست را بفرست.',
    );
  }
  if (rows.reduce((sum, row) => sum + row.length, 0) > MAX_BUTTONS) {
    throw new DraftError('دکمه‌ها خیلی زیادند؛ کمترشان کن و دوباره بفرست.');
  }
  if (text.length > MAX_TEXT_LENGTH) {
    throw new DraftError('متن پست خیلی بلند است؛ کوتاهش کن و دوباره بفرست.');
  }
  return { text, rows, blocks, interleaved, source: String(input ?? '').trim() };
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
    '📖 یاد بگیر چطور پستت را بسازی',
    '',
    'اول کانالت را وصل کن (یک بار):',
    'ربات را در کانال خودت ادمین کن، فقط با اجازه «ارسال پیام»، بعد از «کانال من» آیدی کانالت را بده. ربات بررسی می‌کند که خودت سازنده یا ادمین همان کانال باشی؛ هیچ‌کس نمی‌تواند در کانال دیگری منتشر کند.',
    '',
    'کدام حالت برای توست؟',
    '• متن پستت آماده است و فقط دکمه می‌خواهد ← «متن آماده + دکمه‌ها»',
    '• متن و دکمه‌ها را با هم در یک پیام می‌نویسی ← «حالت داخل متن»',
    '',
    'حالت ۱ — متن آماده + دکمه‌ها:',
    '۱. متن کامل پست را همان‌طور که می‌خواهی دیده شود بفرست؛ عنوان، متن و هشتگ داخل خودش. ربات به متن دست نمی‌زند.',
    '۲. پیامت همان لحظه نشان داده می‌شود. «افزودن دکمه» را بزن و دکمه را این‌طور بفرست: متن دکمه | لینک',
    '۳. رنگ دکمه را انتخاب کن.',
    '۴. جایش را انتخاب کن: «کنار دکمه قبلی» یعنی همان ردیف، «ردیف جدید» یعنی ردیف بعدی. همین دو انتخاب، چینش را می‌سازد: برای چند دکمه کنار هم، هر بار «کنار قبلی» را بزن؛ هر وقت ردیف تمام شد، دکمه بعدی را «ردیف جدید» کن.',
    '۵. اشتباه کردی؟ «حذف آخرین دکمه» برش می‌دارد. تمام که شد «تمام شد» را بزن، پیش‌نمایش نهایی را ببین و منتشر کن. بدون دکمه هم می‌شود.',
    '',
    'حالت ۲ — دکمه داخل متن:',
    'همه‌چیز را در یک پیام می‌نویسی. هر خطی که این قالب را داشته باشد دکمه می‌شود: رنگ | متن دکمه | لینک',
    'هر خط دکمه یعنی یک ردیف. دکمه‌های یک ردیف را با + در همان خط کنار هم بیاور؛ هر چند تا که خواستی.',
    'خط دکمه را هر جای متن بگذاری همان‌جا می‌نشیند: وسط متن یعنی دکمه وسط پیام، آخر متن یعنی دکمه زیر پیام معمولی. در سایت پیام‌ساز همین را با بلاک‌ها می‌سازی.',
    'رنگ را اول خط بنویس: سبز، آبی، قرمز یا خاکستری. خط دکمه خراب باشد ربات اخطار می‌دهد و چیزی منتشر نمی‌شود.',
    '',
    'رنگ‌ها را چطور انتخاب کنی؟',
    'سبز: اقدام اصلی پست. آبی: لینک دوم. خاکستری و شیشه‌ای: خنثی و کم‌اهمیت‌تر. قرمز: فقط هشدار واقعی.',
    'دکمه کمتر، پست تمیزتر. هر دکمه باید یک کار مشخص داشته باشد.',
    '',
    'در هر دو حالت اول پیش‌نمایش دقیق را می‌بینی؛ «انتشار» منتشر می‌کند، «ویرایش» پیش‌نویس کامل را برمی‌گرداند تا اصلاحش کنی و دوباره بفرستی (پیش‌نمایش جدید جای قبلی می‌نشیند) و «لغو» همه‌چیز را پاک می‌کند. تا «انتشار» را نزنی چیزی در کانال نمی‌رود.',
  ].join('\n');
}

// Full copyable draft for the edit button: the original source when
// we have it, else rebuilt from text + button rows.
export function draftSource(draft) {
  if (draft.source) return draft.source;
  const color = { success: 'سبز', primary: 'آبی', danger: 'قرمز' };
  const lines = (draft.rows || []).map((row) =>
    row
      .map((b) => {
        const value = b.url ?? (b.callback_data ? `callback:${b.callback_data}`
          : b.copy_text ? `copy:${encodeURIComponent(b.copy_text.text)}` : 'disabled');
        return `${color[b.style] || 'شیشه‌ای'} | ${b.text} | ${value}`;
      })
      .join(' + '),
  );
  return [draft.text, ...lines].filter(Boolean).join('\n');
}
