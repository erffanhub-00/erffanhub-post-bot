// Pure model for the SaaS post builder: content validation,
// ready templates and Telegram rendering helpers. No 'sdk'
// import, so it runs (and is tested) under plain Node.
//
// Content shape (the contract with the Mini App):
//   { blocks: [ { type: 'text', text }
//             | { type: 'row', buttons: [button, …] } ],
//     media: { mode: 'none'|'single'|'album',
//              items: [{ kind, fileId?, url?, name? }],
//              albumButtons: 'followup'|'none' } }
//   button = { text, type: 'url'|'callback'|'copy'|'disabled',
//              value, color: 'green'|'blue'|'red'|'grey'|'glass' }
//
// Rendering rule: button rows only at the end publish as a
// normal message with an inline keyboard (hand-written look).
// A row with text after it ("middle buttons") only exists
// inside a rich message, so that form is used then — and only
// then. Rich rendering for ordinary posts is rejected.

export const MINI_APP_URL = 'https://app9129146372.tgcloud.ai/';

export const CAPS = {
  title: 120,
  templateName: 80,
  blocks: 60,
  textTotal: 4096,
  captionTotal: 1024,
  buttonsTotal: 100,
  buttonsPerRow: 8,
  buttonText: 64,
  url: 2048,
  callbackValue: 200, // shown as a toast; Telegram caps it at 200
  copyValue: 256,
  fileId: 512,
  albumItems: 10,
};

export class AppError extends Error {
  constructor(message, code = 'BAD_REQUEST') {
    super(message);
    this.code = code;
  }
}

const fail = (message, code) => {
  throw new AppError(message, code);
};

const isObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const clone = (value) => JSON.parse(JSON.stringify(value));

// No URL global in the tgcloud runtime: validate by shape.
// Only https:// and tg:// links are allowed in buttons.
const URL_SHAPE =
  /^(?:https:\/\/[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(:\d+)?([/?#]\S*)?|tg:\/\/[A-Za-z0-9_]+(?:\?\S*)?)$/;
const HTTPS_SHAPE =
  /^https:\/\/[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(:\d+)?([/?#]\S*)?$/;

export const isValidButtonUrl = (value) =>
  typeof value === 'string' &&
  value.length <= CAPS.url &&
  URL_SHAPE.test(value);

export const isValidHttpsUrl = (value) =>
  typeof value === 'string' &&
  value.length <= CAPS.url &&
  HTTPS_SHAPE.test(value);

// «@channel», «channel», «https://t.me/channel», a numeric chat
// id, or { username } / { chatId } / { id } → { username, chatId }
// (one of them set), or null when the shape is not a channel.
export function normalizeChannelInput(input) {
  if (isObject(input)) {
    const chatId = Number(input.chatId ?? input.id);
    if (Number.isInteger(chatId) && chatId < 0) {
      return { username: null, chatId };
    }
    return normalizeChannelInput(input.username ?? input.channel ?? '');
  }
  if (typeof input === 'number' && Number.isInteger(input) && input < 0) {
    return { username: null, chatId: input };
  }
  const text = String(input ?? '').trim();
  if (/^-\d+$/.test(text)) return { username: null, chatId: Number(text) };
  const match = text.match(
    /^(?:https?:\/\/)?(?:t\.me\/)?@?([A-Za-z][A-Za-z0-9_]{4,31})$/,
  );
  return match ? { username: `@${match[1]}`, chatId: null } : null;
}

const BUTTON_TYPES = new Set(['url', 'callback', 'copy', 'disabled']);
const BUTTON_COLORS = new Set(['green', 'blue', 'red', 'grey', 'glass']);
// Telegram button styles; grey/glass render as the plain button.
const BUTTON_STYLES = { green: 'success', blue: 'primary', red: 'danger' };

function validateButton(raw) {
  if (!isObject(raw)) fail('یک دکمه درست ساخته نشده؛ دوباره بسازش.');
  const text = String(raw.text ?? '').trim();
  if (!text) fail('متن یک دکمه خالی است.');
  if (text.length > CAPS.buttonText) {
    fail(`متن دکمه «${text.slice(0, 20)}…» خیلی بلند است؛ کوتاه‌ترش کن.`);
  }
  const type = BUTTON_TYPES.has(raw.type) ? raw.type : null;
  if (!type) fail(`نوع دکمه «${text}» درست نیست.`);
  let color = String(raw.color ?? 'grey').toLowerCase();
  if (color === 'gray') color = 'grey';
  if (!BUTTON_COLORS.has(color)) fail(`رنگ دکمه «${text}» درست نیست.`);
  let value = typeof raw.value === 'string' ? raw.value.trim() : '';
  if (type === 'url' && !isValidButtonUrl(value)) {
    fail(`لینک دکمه «${text}» درست نیست؛ باید با https:// یا tg:// شروع شود.`);
  }
  if (type === 'callback') {
    if (!value) fail(`پیام دکمه «${text}» خالی است؛ متنی بنویس که با کلیک نشان داده شود.`);
    if (value.length > CAPS.callbackValue) {
      fail(`پیام دکمه «${text}» خیلی بلند است؛ کوتاه‌ترش کن.`);
    }
  }
  if (type === 'copy') {
    if (!value) fail(`متن کپی دکمه «${text}» خالی است.`);
    if (value.length > CAPS.copyValue) {
      fail(`متن کپی دکمه «${text}» خیلی بلند است؛ کوتاه‌ترش کن.`);
    }
  }
  if (type === 'disabled') value = '';
  return { text, type, value, color };
}

// 'animation' is accepted for single media (sent via
// sendAnimation); the Mini App contract kinds are the first three.
const MEDIA_KINDS = new Set(['photo', 'video', 'document', 'animation']);

function validateMediaItem(raw) {
  if (!isObject(raw)) fail('یک رسانه درست انتخاب نشده؛ دوباره انتخابش کن.');
  const kind = MEDIA_KINDS.has(raw.kind) ? raw.kind : null;
  if (!kind) fail('نوع یک رسانه درست نیست.');
  const fileId =
    typeof raw.fileId === 'string' && raw.fileId.trim()
      ? raw.fileId.trim()
      : null;
  const url =
    typeof raw.url === 'string' && raw.url.trim() ? raw.url.trim() : null;
  // Inbox reference: the service resolves it scoped to the user
  // and the stored fileId/kind win over whatever the client sent.
  const mediaId =
    Number.isInteger(Number(raw.mediaId)) && Number(raw.mediaId) > 0
      ? Number(raw.mediaId)
      : null;
  if (raw.mediaId !== undefined && raw.mediaId !== null && !mediaId) {
    fail('شناسه یک رسانه درست نیست؛ دوباره انتخابش کن.');
  }
  if (fileId && (fileId.length > CAPS.fileId || /\s/.test(fileId))) {
    fail('شناسه یک رسانه درست نیست؛ دوباره برای ربات بفرستش.');
  }
  if (url && !isValidHttpsUrl(url)) {
    fail('لینک یک رسانه درست نیست؛ باید با https:// شروع شود.');
  }
  if (!fileId && !url && !mediaId) {
    fail('یک رسانه نه فایل دارد نه لینک؛ دوباره انتخابش کن.');
  }
  const name =
    typeof raw.name === 'string' && raw.name.trim()
      ? raw.name.trim().slice(0, 200)
      : null;
  return { kind, fileId, url, name, mediaId };
}

function validateMedia(raw) {
  if (raw === undefined || raw === null) {
    return { mode: 'none', items: [], albumButtons: 'followup' };
  }
  if (!isObject(raw)) fail('بخش رسانه درست نیست.');
  const mode = ['none', 'single', 'album'].includes(raw.mode)
    ? raw.mode
    : null;
  if (!mode) fail('حالت رسانه درست نیست.');
  const albumButtons = raw.albumButtons === 'none' ? 'none' : 'followup';
  const items = Array.isArray(raw.items) ? raw.items.map(validateMediaItem) : [];
  if (mode === 'none') return { mode, items: [], albumButtons };
  if (mode === 'single' && items.length !== 1) {
    fail('برای رسانه تکی دقیقاً یک فایل انتخاب کن.');
  }
  if (mode === 'album') {
    if (items.length < 2) fail('آلبوم حداقل دو رسانه می‌خواهد.');
    if (items.length > CAPS.albumItems) {
      fail(`آلبوم حداکثر ${CAPS.albumItems} رسانه می‌گیرد.`);
    }
    if (items.some((item) => item.kind === 'animation')) {
      fail('گیف داخل آلبوم نمی‌شود؛ تکی بفرستش.');
    }
    const documents = items.filter((item) => item.kind === 'document').length;
    if (documents && documents !== items.length) {
      fail('فایل‌ها را نمی‌شود با عکس و ویدیو در یک آلبوم گذاشت؛ جدا بفرستشان.');
    }
  }
  return { mode, items, albumButtons };
}

// Raw Mini App content → canonical content, or AppError with a
// clear Persian message. Unknown fields are stripped; empty
// text blocks are dropped.
export function validateContent(raw) {
  if (!isObject(raw)) fail('محتوای پست درست نیست؛ دوباره بسازش.');
  const rawBlocks = Array.isArray(raw.blocks) ? raw.blocks : null;
  if (!rawBlocks) fail('محتوای پست درست نیست؛ دوباره بسازش.');
  if (rawBlocks.length > CAPS.blocks) fail('بلاک‌های پست خیلی زیادند؛ کمترشان کن.');

  const blocks = [];
  let buttonCount = 0;
  for (const rawBlock of rawBlocks) {
    if (!isObject(rawBlock)) fail('یک بلاک پست درست نیست؛ دوباره بسازش.');
    if (rawBlock.type === 'text' || rawBlock.type === 'paragraph') {
      const text = String(rawBlock.text ?? '').replace(/\r\n?/g, '\n').trim();
      if (text) blocks.push({ type: 'text', text });
    } else if (rawBlock.type === 'row' || rawBlock.type === 'buttons') {
      const rawButtons = Array.isArray(rawBlock.buttons)
        ? rawBlock.buttons
        : [];
      if (!rawButtons.length) fail('یک ردیف دکمه خالی است؛ حذفش کن یا دکمه بگذار.');
      if (rawButtons.length > CAPS.buttonsPerRow) {
        fail(`در هر ردیف حداکثر ${CAPS.buttonsPerRow} دکمه می‌شود؛ ردیف را دو تا کن.`);
      }
      const buttons = rawButtons.map(validateButton);
      buttonCount += buttons.length;
      blocks.push({ type: 'row', buttons });
    } else {
      fail('یک بلاک پست درست نیست؛ دوباره بسازش.');
    }
  }
  if (buttonCount > CAPS.buttonsTotal) fail('دکمه‌ها خیلی زیادند؛ کمترشان کن.');

  const media = validateMedia(raw.media);
  const text = plainText({ blocks });
  if (!text && media.mode === 'none') {
    fail(
      buttonCount
        ? 'متن پیام نیست؛ پست فقط با دکمه نمی‌شود. متن را هم بنویس.'
        : 'چیزی برای انتشار نیست؛ اول متن یا رسانه بگذار.',
    );
  }
  if (media.mode !== 'none') {
    if (text.length > CAPS.captionTotal) {
      fail(`کپشن رسانه حداکثر ${CAPS.captionTotal} نویسه می‌شود؛ متن را کوتاه‌تر کن.`);
    }
    if (hasMiddleButtons({ blocks })) {
      fail('با رسانه، دکمه فقط آخر پست می‌شود؛ دکمه وسط متن را به آخر ببر.');
    }
  } else if (text.length > CAPS.textTotal) {
    fail('متن پیام خیلی بلند است؛ کوتاه‌ترش کن.');
  }
  return { blocks, media };
}

export function validateTitle(raw, { required = false } = {}) {
  const title = String(raw ?? '').trim();
  if (!title && required) fail('عنوان را بنویس.');
  if (title.length > CAPS.title) fail('عنوان خیلی بلند است؛ کوتاه‌ترش کن.');
  return title || 'بدون عنوان';
}

export function validateTemplateName(raw) {
  const name = String(raw ?? '').trim();
  if (!name) fail('اسم قالب را بنویس.');
  if (name.length > CAPS.templateName) fail('اسم قالب خیلی بلند است؛ کوتاه‌ترش کن.');
  return name;
}

export function plainText(content) {
  return (content?.blocks || [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n\n')
    .trim();
}

const isHashtagOnly = (block) =>
  block?.type === 'text' && /^#[\p{L}\p{N}_@]+$/u.test(block.text.trim());

// A row with real text after it sits in the middle. A trailing
// hashtag-only block is the post standard (hashtag at the very
// bottom), not middle text: those rows stay the normal keyboard.
export function hasMiddleButtons(content) {
  const blocks = [...(content?.blocks || [])];
  while (blocks.length && isHashtagOnly(blocks[blocks.length - 1])) blocks.pop();
  const lastText = blocks.map((b) => b.type).lastIndexOf('text');
  return blocks.some((block, i) => block.type === 'row' && i < lastText);
}

// Trailing rows (the normal-message keyboard) in order, ignoring
// a trailing hashtag-only block after them.
export function endRows(content) {
  const blocks = [...(content?.blocks || [])];
  while (blocks.length && isHashtagOnly(blocks[blocks.length - 1])) blocks.pop();
  const rows = [];
  for (let i = blocks.length - 1; i >= 0 && blocks[i].type === 'row'; i -= 1) {
    rows.unshift(blocks[i].buttons);
  }
  return rows;
}

// Every button in reading order; the flat index is what
// callback buttons encode: clk:<publicationId>:<flatIndex>.
export function flattenButtons(content) {
  const flat = [];
  for (const block of content?.blocks || []) {
    if (block.type !== 'row') continue;
    for (const button of block.buttons) flat.push(button);
  }
  return flat;
}

export const callbackData = (publicationId, flatIndex) =>
  `clk:${publicationId}:${flatIndex}`;

export function parseCallbackData(data) {
  const match = String(data ?? '').match(/^clk:(\d+):(\d+)$/);
  if (!match) return null;
  return { publicationId: Number(match[1]), flatIndex: Number(match[2]) };
}

function telegramButton(button, data) {
  const style = BUTTON_STYLES[button.color];
  const base = style ? { text: button.text, style } : { text: button.text };
  if (button.type === 'url') return { ...base, url: button.value };
  if (button.type === 'callback') return { ...base, callback_data: data };
  if (button.type === 'copy') {
    return { ...base, copy_text: { text: button.value } };
  }
  return { ...base, disabled: {} };
}

// Rows of model buttons → Telegram inline keyboard rows,
// encoding callback buttons against the publication.
function telegramRows(rows, content, publicationId) {
  // Flat index of each button object, by identity.
  const flat = flattenButtons(content);
  return rows.map((row) =>
    row.map((button) =>
      telegramButton(
        button,
        callbackData(publicationId ?? 0, flat.indexOf(button)),
      ),
    ),
  );
}

// Normal form: plain text + end rows as inline keyboard.
// Returns { text, reply_markup? } ready for sendMessage /
// editMessageText / a media caption.
export function renderNormal(content, publicationId = null) {
  const rows = endRows(content);
  const rendered = { text: plainText(content) };
  if (rows.length) {
    rendered.reply_markup = {
      inline_keyboard: telegramRows(rows, content, publicationId),
    };
  }
  return rendered;
}

export const escapeHtml = (text) =>
  String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

// Rich form, only for middle buttons: blocks keep their exact
// order. User text is plain text, never markup — escaped so no
// HTML injection can smuggle formatting or links into the post.
export function renderRich(content, publicationId = null) {
  const flat = flattenButtons(content);
  const blocks = [];
  for (const block of content.blocks) {
    if (block.type === 'row') {
      blocks.push({
        type: 'buttons',
        align: 'right',
        buttons: block.buttons.map((button) =>
          telegramButton(
            button,
            callbackData(publicationId ?? 0, flat.indexOf(button)),
          ),
        ),
      });
      continue;
    }
    // Blank line = new paragraph; a trailing hashtag line gets
    // its own paragraph at the visual bottom-left (in RTL rich
    // messages align:'right' renders on the left).
    const paragraphs = block.text.split(/\n{2,}/).filter((p) => p.trim());
    paragraphs.forEach((paragraph, i) => {
      const lines = paragraph.split('\n');
      const last = lines[lines.length - 1].trim();
      const isLast = i === paragraphs.length - 1;
      if (isLast && /^#[\p{L}\p{N}_@]+$/u.test(last)) {
        const body = lines.slice(0, -1).join('\n').trim();
        if (body) blocks.push({ type: 'paragraph', text: escapeHtml(body) });
        blocks.push({
          type: 'paragraph',
          text: escapeHtml(last),
          align: 'right',
        });
      } else {
        blocks.push({ type: 'paragraph', text: escapeHtml(paragraph) });
      }
    });
  }
  return { is_rtl: true, blocks };
}

// Which Telegram form a content publishes as.
export function contentForm(content) {
  if (content.media.mode === 'album') return 'album';
  if (content.media.mode === 'single') return content.media.items[0].kind;
  return hasMiddleButtons(content) ? 'rich' : 'text';
}

// Public link of a published message, when one exists.
export function publicationUrl(chatId, username, messageId) {
  if (!messageId) return null;
  if (username) return `https://t.me/${String(username).replace(/^@/, '')}/${messageId}`;
  const id = String(chatId ?? '');
  if (id.startsWith('-100')) return `https://t.me/c/${id.slice(4)}/${messageId}`;
  return null;
}

// Ready templates: starting points the user edits, never
// published as-is by the backend.
const template = (id, name, blocks, icon, description) => ({
  id,
  name,
  category: name,
  icon,
  description,
  content: { blocks, media: { mode: 'none', items: [], albumButtons: 'followup' } },
});
const textBlock = (text) => ({ type: 'text', text });
const rowBlock = (...buttons) => ({ type: 'row', buttons });
const btn = (text, type, value, color) => ({ text, type, value, color });

export const READY_TEMPLATES = [
  template('sale', 'فروش', [
    textBlock('🔥 [نام محصول] رسید!\n\n[توضیح کوتاه محصول و مزیت اصلی‌اش]\n\n💰 قیمت: [قیمت] تومان\n⏰ فقط تا [تاریخ]'),
    rowBlock(
      btn('🛒 خرید', 'url', 'https://example.com', 'green'),
      btn('💬 سفارش در تلگرام', 'url', 'tg://resolve?domain=username', 'blue'),
    ),
    rowBlock(btn('📋 کپی کد تخفیف', 'copy', 'OFF10', 'grey')),
    textBlock('#فروش'),
  ], '🛍️', 'محصول، قیمت و دکمه خرید'),
  template('news', 'خبر', [
    textBlock('📰 [تیتر خبر]\n\n[متن خبر؛ چه اتفاقی افتاد و چرا مهم است]\n\nمنبع: [نام منبع]'),
    rowBlock(btn('🔗 خواندن کامل خبر', 'url', 'https://example.com', 'blue')),
    textBlock('#خبر'),
  ], '📰', 'تیتر، متن خبر و منبع'),
  template('crypto', 'کریپتو', [
    textBlock('📊 [نام ارز] — [قیمت]\n\nتغییر ۲۴ ساعت: [درصد]\n[تحلیل کوتاه و نکته اصلی]'),
    rowBlock(
      btn('📈 نمودار', 'url', 'https://example.com', 'green'),
      btn('🔔 هشدار قیمت', 'callback', 'به‌زودی فعال می‌شود 🔔', 'grey'),
    ),
    textBlock('#کریپتو'),
  ], '📊', 'قیمت، تغییر و تحلیل کوتاه'),
  template('download', 'دانلود', [
    textBlock('⬇️ [نام فایل یا برنامه]\n\n[توضیح کوتاه؛ نسخه و حجم فایل]\n\n⚠️ قبل از نصب، توضیحات را بخوان.'),
    rowBlock(btn('⬇️ دانلود مستقیم', 'url', 'https://example.com', 'green')),
    rowBlock(btn('📋 کپی لینک', 'copy', 'https://example.com', 'grey')),
    textBlock('#دانلود'),
  ], '⬇️', 'فایل، نسخه و دکمه دانلود'),
  template('announcement', 'اطلاعیه', [
    textBlock('📢 اطلاعیه\n\n[متن اطلاعیه؛ چه چیزی، از کی و برای چه کسانی]\n\nبا تشکر 🙏'),
    rowBlock(btn('✅ متوجه شدم', 'callback', 'ممنون که خواندی ✅', 'green')),
    textBlock('#اطلاعیه'),
  ], '📢', 'اطلاعیه کوتاه و روشن'),
];

export function guideText() {
  return [
    'سلام 👋',
    'من پیام‌ساز کانالم: پیامت را داخل برنامه می‌سازی، من در کانال‌های خودت منتشرش می‌کنم.',
    '',
    '📖 چطور کار می‌کند؟',
    '۱. «باز کردن پیام‌ساز» را بزن.',
    '۲. کانالت را اضافه کن؛ ربات را در کانالت ادمین کن، فقط با اجازه «ارسال پیام».',
    '۳. پیام را بساز: متن، دکمه رنگی، عکس یا آلبوم؛ بعد «انتشار» را بزن.',
    '۴. پست منتشرشده را از همان‌جا می‌توانی ویرایش یا حذف کنی.',
    '',
    '📎 رسانه: عکس، ویدیو یا فایل را همین‌جا برایم بفرست تا داخل پیام‌ساز پیدایش کنی.',
    '',
    'امنیت: فقط سازنده یا ادمین کانال می‌تواند در آن منتشر کند؛ قبل از هر انتشار بررسی می‌کنم.',
  ].join('\n');
}

export const cloneContent = (content) => clone(content);
