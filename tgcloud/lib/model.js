// Pure model for the SaaS post builder: content validation,
// ready templates and Telegram rendering helpers. No 'sdk'
// import, so it runs (and is tested) under plain Node.
//
// Content shape (the contract with the Mini App):
//   { blocks: [ { type: 'text', text, entities? }
//             | { type: 'row', buttons: [button, …] } ],
//     caption?: { text, entities? } | null,
//     media: { mode: 'none'|'single'|'album',
//              items: [{ kind, fileId?, url?, name?, mediaId? }],
//              albumButtons: 'followup'|'none' } }
// Caption is separate from post text: with media, the caption
// (not the text blocks) is what sits under the media. Legacy
// posts without a caption fall back to their text blocks.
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

// Formatting entities we keep (forwarded posts carry them).
// Auto-detected kinds (hashtag, mention, url, …) are dropped:
// Telegram re-detects them from the plain text on publish.
export const ENTITY_TYPES = new Set([
  'bold', 'italic', 'underline', 'strikethrough', 'spoiler',
  'code', 'pre', 'text_link', 'blockquote',
  'expandable_blockquote', 'custom_emoji',
]);

// Raw entities → canonical list clipped to the text, or [].
// Invalid entries are dropped, never fatal: formatting must
// not block importing or publishing the words themselves.
export function validateEntities(raw, text) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const entity of raw.slice(0, 200)) {
    if (!isObject(entity) || !ENTITY_TYPES.has(entity.type)) continue;
    const offset = Number(entity.offset);
    const length = Number(entity.length);
    if (!Number.isInteger(offset) || !Number.isInteger(length)) continue;
    if (offset < 0 || length <= 0 || offset >= text.length) continue;
    const clipped = Math.min(length, text.length - offset);
    const clean = { type: entity.type, offset, length: clipped };
    if (entity.type === 'text_link') {
      const url = typeof entity.url === 'string' ? entity.url.trim() : '';
      if (!isValidButtonUrl(url)) continue;
      clean.url = url;
    }
    if (entity.type === 'pre' && typeof entity.language === 'string') {
      clean.language = entity.language.slice(0, 32);
    }
    if (entity.type === 'custom_emoji') {
      const id = String(entity.custom_emoji_id ?? entity.customEmojiId ?? '');
      if (!/^\d{1,32}$/.test(id)) continue;
      clean.custom_emoji_id = id;
    }
    out.push(clean);
  }
  out.sort((a, b) => a.offset - b.offset || b.length - a.length);
  return out.filter(
    (entity, i) =>
      i === 0 || JSON.stringify(entity) !== JSON.stringify(out[i - 1]),
  );
}

// Trim text and shift entity offsets to match.
function trimWithEntities(rawText, rawEntities) {
  const full = String(rawText ?? '').replace(/\r\n?/g, '\n');
  const lead = full.length - full.trimStart().length;
  const text = full.trim();
  const entities = validateEntities(
    (Array.isArray(rawEntities) ? rawEntities : []).map((entity) =>
      isObject(entity)
        ? { ...entity, offset: Number(entity.offset) - lead }
        : entity,
    ),
    text,
  );
  return { text, entities };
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
      const { text, entities } = trimWithEntities(
        rawBlock.text,
        rawBlock.entities,
      );
      if (text) {
        blocks.push({
          type: 'text',
          text,
          ...(entities.length ? { entities } : {}),
        });
      }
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
  // Caption: { text, entities } or a plain string. Kept apart
  // from text blocks so a photo's caption never mixes with a
  // post body. Without media it folds back into a text block.
  let caption = null;
  if (raw.caption !== undefined && raw.caption !== null) {
    const rawCaption = isObject(raw.caption)
      ? raw.caption
      : { text: raw.caption };
    const trimmed = trimWithEntities(rawCaption.text, rawCaption.entities);
    if (trimmed.text) caption = trimmed;
  }
  if (media.mode === 'none' && caption) {
    blocks.unshift({
      type: 'text',
      text: caption.text,
      ...(caption.entities.length ? { entities: caption.entities } : {}),
    });
    caption = null;
  }
  const text = plainText({ blocks });
  if (!text && !caption && media.mode === 'none') {
    fail(
      buttonCount
        ? 'متن پیام نیست؛ پست فقط با دکمه نمی‌شود. متن را هم بنویس.'
        : 'چیزی برای انتشار نیست؛ اول متن یا رسانه بگذار.',
    );
  }
  if (media.mode !== 'none') {
    if (caption && text && !onlyHashtags({ blocks })) {
      fail('با رسانه، نوشته پست همان کپشن است؛ متن جدا را به کپشن ببر یا حذفش کن تا قاطی نشوند.');
    }
    const captionLength = caption
      ? caption.text.length + (text ? text.length + 2 : 0)
      : text.length;
    if (captionLength > CAPS.captionTotal) {
      fail(`کپشن رسانه حداکثر ${CAPS.captionTotal} نویسه می‌شود؛ کپشن را کوتاه‌تر کن.`);
    }
    if (hasMiddleButtons({ blocks })) {
      fail('با رسانه، دکمه فقط آخر پست می‌شود؛ دکمه وسط متن را به آخر ببر.');
    }
  } else if (text.length > CAPS.textTotal) {
    fail('متن پیام خیلی بلند است؛ کوتاه‌ترش کن.');
  }
  return { blocks, caption, media };
}

const onlyHashtags = (content) =>
  (content?.blocks || [])
    .filter((block) => block.type === 'text')
    .every((block) => isHashtagOnly(block));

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

// Text blocks joined exactly as published, with each block's
// entities shifted to their place in the joined text.
function joinedText(content) {
  const parts = [];
  const entities = [];
  let offset = 0;
  for (const block of content?.blocks || []) {
    if (block.type !== 'text' || !block.text) continue;
    if (parts.length) offset += 2; // the '\n\n' joiner
    parts.push(block.text);
    for (const entity of block.entities || []) {
      entities.push({ ...entity, offset: entity.offset + offset });
    }
    offset += block.text.length;
  }
  return { text: parts.join('\n\n'), entities };
}

// What sits under the media: the caption, plus a trailing
// hashtag block when one is kept separate. Legacy posts with
// no caption use their text blocks as the caption.
export function captionOf(content) {
  if (content?.caption?.text) {
    const hashtag = joinedText({
      blocks: (content.blocks || []).filter(
        (block) => block.type === 'text' && isHashtagOnly(block),
      ),
    });
    return {
      text: hashtag.text
        ? `${content.caption.text}\n\n${hashtag.text}`
        : content.caption.text,
      entities: content.caption.entities || [],
    };
  }
  return joinedText(content);
}

export const captionText = (content) => captionOf(content).text;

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

// Normal form: text (or caption, with media) + end rows as
// inline keyboard. Returns { text, entities?, reply_markup? }
// ready for sendMessage / editMessageText / a media caption.
export function renderNormal(content, publicationId = null) {
  const rows = endRows(content);
  const body =
    content.media?.mode && content.media.mode !== 'none'
      ? captionOf(content)
      : joinedText(content);
  const rendered = { text: body.text };
  if (body.entities.length) rendered.entities = body.entities;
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

// Entity → rich-message HTML tag pair. Text is always escaped
// first; only our own validated entities become markup.
function entityTags(entity) {
  switch (entity.type) {
    case 'bold': return ['<b>', '</b>'];
    case 'italic': return ['<i>', '</i>'];
    case 'underline': return ['<u>', '</u>'];
    case 'strikethrough': return ['<s>', '</s>'];
    case 'spoiler': return ['<tg-spoiler>', '</tg-spoiler>'];
    case 'code': return ['<code>', '</code>'];
    case 'pre': return ['<pre>', '</pre>'];
    case 'blockquote': return ['<blockquote>', '</blockquote>'];
    case 'expandable_blockquote':
      return ['<blockquote expandable>', '</blockquote>'];
    case 'text_link':
      return [`<a href="${escapeHtml(entity.url)}">`, '</a>'];
    case 'custom_emoji':
      return [
        `<tg-emoji emoji-id="${escapeHtml(entity.custom_emoji_id)}">`,
        '</tg-emoji>',
      ];
    default: return null;
  }
}

// HTML for text[start:end] with the block's entities applied.
// Overlapping entities are segmented at every boundary, so the
// output is always well-nested.
export function entitiesHtml(text, entities, start = 0, end = text.length) {
  const active = (entities || [])
    .map((entity) => ({
      ...entity,
      from: Math.max(entity.offset, start),
      to: Math.min(entity.offset + entity.length, end),
    }))
    .filter((entity) => entity.to > entity.from && entityTags(entity));
  if (!active.length) return escapeHtml(text.slice(start, end));
  const points = [...new Set([
    start, end,
    ...active.flatMap((entity) => [entity.from, entity.to]),
  ])].sort((a, b) => a - b);
  let html = '';
  for (let i = 0; i + 1 < points.length; i += 1) {
    const [from, to] = [points[i], points[i + 1]];
    if (to <= from) continue;
    const covering = active
      .filter((entity) => entity.from <= from && entity.to >= to)
      .sort((a, b) => (b.to - b.from) - (a.to - a.from));
    const opens = covering.map((entity) => entityTags(entity)[0]).join('');
    const closes = covering
      .map((entity) => entityTags(entity)[1])
      .reverse()
      .join('');
    html += opens + escapeHtml(text.slice(from, to)) + closes;
  }
  return html;
}

// Rich form, only for middle buttons: blocks keep their exact
// order. User text is plain text, never markup — escaped so no
// HTML injection can smuggle formatting or links into the post.
// Kept formatting entities become their HTML equivalents.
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
    const paragraphs = [];
    const splitter = /\n{2,}/g;
    let match;
    let lastIndex = 0;
    while ((match = splitter.exec(block.text))) {
      paragraphs.push([lastIndex, match.index]);
      lastIndex = match.index + match[0].length;
    }
    paragraphs.push([lastIndex, block.text.length]);
    const kept = paragraphs.filter(
      ([from, to]) => block.text.slice(from, to).trim(),
    );
    kept.forEach(([from, to], i) => {
      const paragraph = block.text.slice(from, to);
      const lines = paragraph.split('\n');
      const last = lines[lines.length - 1].trim();
      const isLast = i === kept.length - 1;
      if (isLast && /^#[\p{L}\p{N}_@]+$/u.test(last)) {
        const bodyEnd = from + paragraph.slice(0, paragraph.lastIndexOf(last)).trimEnd().length;
        if (bodyEnd > from) {
          blocks.push({
            type: 'paragraph',
            text: entitiesHtml(block.text, block.entities, from, bodyEnd),
          });
        }
        blocks.push({
          type: 'paragraph',
          text: escapeHtml(last),
          align: 'right',
        });
      } else {
        blocks.push({
          type: 'paragraph',
          text: entitiesHtml(block.text, block.entities, from, to),
        });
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

// ---------- forward / send-to-bot import ----------

const STYLE_COLORS = { success: 'green', primary: 'blue', danger: 'red' };

// One Telegram inline button → model button, or null (dropped,
// with a note). Callback buttons belong to the original bot and
// cannot work here, so they become a disabled badge the user
// can edit or delete — never a fake working button.
function importButton(raw, notes) {
  const text = String(raw?.text ?? '').trim().slice(0, CAPS.buttonText);
  if (!text) return null;
  const color = STYLE_COLORS[raw.style] || 'grey';
  const url = raw.url || raw.login_url?.url;
  if (url) {
    const fixed = String(url).replace(/^http:\/\/(t\.me\/)/, 'https://$1');
    if (isValidButtonUrl(fixed)) {
      return { text, type: 'url', value: fixed, color };
    }
    notes.push(`لینک دکمه «${text}» امن نبود و حذف شد.`);
    return null;
  }
  if (raw.copy_text?.text) {
    const value = String(raw.copy_text.text);
    if (value.length <= CAPS.copyValue) {
      return { text, type: 'copy', value, color };
    }
    notes.push(`متن کپی دکمه «${text}» خیلی بلند بود و حذف شد.`);
    return null;
  }
  if (raw.callback_data !== undefined || raw.disabled !== undefined) {
    if (raw.callback_data !== undefined) {
      notes.push(
        `دکمه «${text}» مال ربات مبدأ بود؛ اینجا به نشان غیرفعال تبدیل شد تا خودت عوضش کنی.`,
      );
    }
    return { text, type: 'disabled', value: '', color };
  }
  notes.push(`دکمه «${text}» اینجا قابل استفاده نبود و حذف شد.`);
  return null;
}

function importRows(message, notes) {
  const keyboard = message.reply_markup?.inline_keyboard;
  if (!Array.isArray(keyboard)) return [];
  const rows = [];
  let total = 0;
  for (const rawRow of keyboard.slice(0, CAPS.blocks)) {
    if (!Array.isArray(rawRow)) continue;
    const buttons = [];
    for (const raw of rawRow) {
      if (buttons.length >= CAPS.buttonsPerRow || total >= CAPS.buttonsTotal) {
        notes.push('بعضی دکمه‌های اضافه حذف شدند؛ سقف دکمه پر بود.');
        break;
      }
      const button = importButton(raw, notes);
      if (button) {
        buttons.push(button);
        total += 1;
      }
    }
    if (buttons.length) rows.push({ type: 'row', buttons });
  }
  return rows;
}

export function messageMedia(message) {
  if (Array.isArray(message?.photo) && message.photo.length) {
    const largest = message.photo[message.photo.length - 1];
    return {
      kind: 'photo', fileId: largest.file_id,
      fileUniqueId: largest.file_unique_id || null, name: null,
    };
  }
  const kinds = [
    ['video', 'video'], ['animation', 'animation'],
    ['document', 'document'], ['audio', 'document'],
  ];
  for (const [field, kind] of kinds) {
    const file = message?.[field];
    if (file?.file_id) {
      return {
        kind, fileId: file.file_id,
        fileUniqueId: file.file_unique_id || null,
        name: file.file_name || file.title || null,
      };
    }
  }
  return null;
}

const isForwarded = (message) =>
  Boolean(
    message?.forward_origin ||
      message?.forward_from ||
      message?.forward_from_chat ||
      message?.forward_date,
  );

// Where a forward came from, for the draft label, plus a stable
// key of the original message (duplicate-forward detection).
function forwardSource(message) {
  const origin = message.forward_origin;
  if (origin?.type === 'channel' && origin.chat) {
    const chat = origin.chat;
    return {
      label: chat.username ? `@${chat.username}` : chat.title || 'کانال',
      originKey: `c:${chat.id}:${origin.message_id}`,
    };
  }
  if (origin?.type === 'chat' && origin.sender_chat) {
    const chat = origin.sender_chat;
    return {
      label: chat.username ? `@${chat.username}` : chat.title || 'گروه',
      originKey: `c:${chat.id}:${message.message_id}`,
    };
  }
  if (origin?.type === 'user' && origin.sender_user) {
    const user = origin.sender_user;
    return {
      label: user.username
        ? `@${user.username}`
        : user.first_name || 'کاربر',
      originKey: `u:${user.id}:${origin.date || ''}:${message.message_id}`,
    };
  }
  if (origin?.type === 'hidden_user') {
    return {
      label: origin.sender_user_name || 'کاربر',
      originKey: `h:${origin.sender_user_name || ''}:${origin.date || ''}:${message.message_id}`,
    };
  }
  if (message.forward_from_chat) {
    const chat = message.forward_from_chat;
    return {
      label: chat.username ? `@${chat.username}` : chat.title || 'کانال',
      originKey: `c:${chat.id}:${message.forward_from_message_id}`,
    };
  }
  if (message.forward_from) {
    const user = message.forward_from;
    return {
      label: user.username ? `@${user.username}` : user.first_name || 'کاربر',
      originKey: `u:${user.id}:${message.forward_date || ''}:${message.message_id}`,
    };
  }
  return { label: null, originKey: null };
}

const titleFrom = (text, fallback) => {
  const line = String(text || '')
    .split('\n')
    .map((part) => part.trim())
    .find(Boolean);
  return (line || fallback).slice(0, CAPS.title);
};

// A message sent or forwarded to the bot → editable draft.
// Returns null for kinds we cannot turn into a post (sticker,
// voice, poll, …). Album items return one media item each; the
// service groups them into a single draft by media_group_id.
export function messageToDraft(message) {
  if (!isObject(message)) return null;
  const notes = [];
  const media = messageMedia(message);
  const rawText = media
    ? message.caption || ''
    : typeof message.text === 'string'
      ? message.text
      : '';
  const rawEntities = media ? message.caption_entities : message.entities;
  const { text, entities } = trimWithEntities(rawText, rawEntities);
  if (!media && !text) return null;
  if (media && (!media.fileId || media.fileId.length > CAPS.fileId)) {
    return null;
  }
  const rows = importRows(message, notes);
  const forwarded = isForwarded(message);
  const { label, originKey } = forwarded
    ? forwardSource(message)
    : { label: null, originKey: null };
  const blocks = media
    ? rows
    : [
        {
          type: 'text',
          text,
          ...(entities.length ? { entities } : {}),
        },
        ...rows,
      ];
  const content = validateContent({
    blocks,
    caption: media && text ? { text, entities } : null,
    media: media
      ? {
          mode: 'single',
          albumButtons: 'followup',
          items: [{
            kind: media.kind, fileId: media.fileId,
            name: media.name, mediaId: null,
          }],
        }
      : { mode: 'none', items: [], albumButtons: 'followup' },
  });
  return {
    content,
    title: titleFrom(
      text,
      media ? media.name || 'پست رسانه‌ای' : 'پست فورواردی',
    ),
    media,
    mediaGroupId: message.media_group_id || null,
    forwarded,
    source: forwarded
      ? `فوروارد از ${label || 'جای دیگر'}`
      : null,
    originKey,
    note: [...new Set(notes)].join('\n') || null,
  };
}

// ---------- guide ----------

// Short /start text. The full guide is /help and the in-app
// «راهنما» tab; /start stays one screen.
export function guideText() {
  return [
    'سلام 👋 من پیام‌ساز کانالم.',
    'پستت را داخل برنامه می‌سازی و من در کانال‌های خودت منتشرش می‌کنم؛ با دکمه رنگی، عکس، آلبوم و قالب آماده.',
    '',
    '📩 پستی از کانال دیگری خوشت آمد؟ همین‌جا برایم فورواردش کن؛ پیش‌نویس قابل ویرایشش را می‌سازم تا تغییرش بدهی و در کانال خودت منتشر کنی.',
    '',
    'از «باز کردن پیام‌ساز» شروع کن؛ راهنمای کامل هر کار در دکمه «راهنما» و داخل برنامه هست.',
  ].join('\n');
}

export function fullGuideText() {
  return [
    '📖 راهنمای پیام‌ساز کانال',
    '',
    'من چه کار می‌کنم؟ پست کانالت را اینجا می‌سازی (متن، دکمه رنگی، عکس، ویدیو، فایل، آلبوم) و من در یک یا چند کانال خودت منتشرش می‌کنم. بعداً هم از همین‌جا ویرایش یا حذفش می‌کنی.',
    '',
    '۱) افزودن کانال',
    '• در کانالت: تنظیمات ← ادمین‌ها ← افزودن ادمین ← @erffanhub_post_bot را اضافه کن و اجازه‌های «ارسال، ویرایش و حذف پیام» را روشن کن.',
    '• در برنامه، تب «کانال‌ها» آیدی کانال را بنویس و «افزودن کانال» را بزن.',
    '• فقط سازنده یا ادمین کانال می‌تواند در آن منتشر کند؛ قبل از هر انتشار، ویرایش و حذف دوباره بررسی می‌کنم.',
    '',
    '۲) ساخت پست',
    '• «ساخت پست جدید» را بزن. متن را بنویس، یا کل پست را در کادر بالا بچسبان تا متن، هشتگ و دکمه‌ها خودشان جدا شوند.',
    '• پیش‌نویس خودکار ذخیره می‌شود؛ در «خانه» پیدایش می‌کنی.',
    '',
    '۳) دکمه و رنگ',
    '• «افزودن دکمه» را بزن، متن و لینکش را بنویس و رنگش را انتخاب کن: سبز کار اصلی، آبی لینک دوم، خاکستری یا شیشه‌ای خنثی، قرمز فقط هشدار واقعی.',
    '• دکمه می‌تواند لینک، کپی متن، نشان غیرفعال یا واکنشی باشد؛ هرکدام همان‌جا توضیح داده شده. دکمه وسط متن هم می‌شود؛ آن‌وقت داخل خود پیام می‌نشیند.',
    '',
    '۴) فوروارد و ویرایش پست دیگران',
    '• هر پستی را همین‌جا برایم فوروارد کن؛ متن و قالب‌بندی‌اش (بولد، لینک و…)، عکس یا آلبوم، کپشن و دکمه‌های لینک‌دارش پیش‌نویس می‌شود. اسم «فوروارد شده از» در انتشار تازه نمی‌آید.',
    '• دکمه واکنشی مال ربات مبدأ کار نمی‌کند؛ به نشان غیرفعال تبدیل می‌شود تا خودت عوضش کنی.',
    '• اگر کانال مبدأ محتوای محافظت‌شده داشته باشد، خود تلگرام اجازه فوروارد نمی‌دهد و چیزی به دستم نمی‌رسد.',
    '• متن یا رسانه‌ای را هم که خودت همین‌جا بفرستی، پیش‌نویس می‌کنم.',
    '',
    '۵) رسانه، آلبوم و کپشن',
    '• عکس، ویدیو، فایل یا آلبوم را برای ربات بفرست؛ پیش‌نویسش ساخته می‌شود و خودش هم در «صندوق ورودی رسانه» می‌ماند تا به پست دیگری بچسبانی، برداری، جایگزین یا حذفش کنی.',
    '• کپشن از متن پست جداست و زیر رسانه می‌آید (حداکثر ۱۰۲۴ نویسه). ترتیب آلبوم با بالا/پایین عوض می‌شود.',
    '• روی آلبوم تلگرام دکمه نمی‌گذارد؛ انتخاب می‌کنی دکمه‌ها در پیام جدا زیر آلبوم بیایند یا اصلاً نباشند.',
    '',
    '۶) قالب‌ها',
    '• تب «قالب‌ها»: قالب آماده فروش، خبر، کریپتو، دانلود و اطلاعیه با پیش‌نمایش و استفاده با یک لمس.',
    '• پست فعلی سازنده را با یک نام ذخیره کن تا قالب شخصی‌ات شود؛ تغییر نام، کپی و حذف هم دارد.',
    '',
    '۷) انتشار در چند کانال',
    '• در قدم «انتشار» کانال‌ها را انتخاب کن و «انتشار» را بزن؛ نتیجه هر کانال جدا نشان داده می‌شود و خرابی یکی، بقیه را نگه نمی‌دارد.',
    '',
    '۸) ویرایش یا حذف پست منتشرشده',
    '• در «خانه» روی پست «ویرایش» را بزن، تغییر بده و «ذخیره و اعمال روی پست» را بزن؛ برای تغییر فقط متن، «ویرایش سریع متن» هم هست. حذف از کانال هم همان‌جاست.',
    '',
    'امنیت: هرکس فقط کانال‌ها، پست‌ها و رسانه‌های خودش را می‌بیند.',
  ].join('\n');
}

export const cloneContent = (content) => clone(content);
