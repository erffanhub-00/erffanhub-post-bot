// Pure model for the SaaS post builder: content validation,
// ready templates and Telegram rendering helpers. No 'sdk'
// import, so it runs (and is tested) under plain Node.
//
// Content shape (the contract with the Mini App):
//   { blocks: [ { type: 'text', text, entities? }
//             | { type: 'row', buttons: [button, …] } ],
//     caption?: { text, entities? } | null,
//     hashtags: { tags: ['Tools', …], appendChannel: bool },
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

import { normalizeLang, t } from './i18n.js';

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
  hashtags: 20,
  hashtag: 64,
};

export class AppError extends Error {
  constructor(message, code = 'BAD_REQUEST') {
    super(message);
    this.code = code;
  }
}

const fail = (lang, key, params, code) => {
  throw new AppError(t(lang, key, params), code);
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

function validateButton(raw, lang) {
  if (!isObject(raw)) fail(lang, 'buttonBad');
  const text = String(raw.text ?? '').trim();
  if (!text) fail(lang, 'buttonTextEmpty');
  if (text.length > CAPS.buttonText) {
    fail(lang, 'buttonTextLong', { name: text.slice(0, 20) });
  }
  const type = BUTTON_TYPES.has(raw.type) ? raw.type : null;
  if (!type) fail(lang, 'buttonTypeBad', { name: text });
  let color = String(raw.color ?? 'grey').toLowerCase();
  if (color === 'gray') color = 'grey';
  if (!BUTTON_COLORS.has(color)) fail(lang, 'buttonColorBad', { name: text });
  let value = typeof raw.value === 'string' ? raw.value.trim() : '';
  if (type === 'url' && !isValidButtonUrl(value)) {
    fail(lang, 'buttonUrlBad', { name: text });
  }
  if (type === 'callback') {
    if (!value) fail(lang, 'buttonCallbackEmpty', { name: text });
    if (value.length > CAPS.callbackValue) {
      fail(lang, 'buttonCallbackLong', { name: text });
    }
  }
  if (type === 'copy') {
    if (!value) fail(lang, 'buttonCopyEmpty', { name: text });
    if (value.length > CAPS.copyValue) {
      fail(lang, 'buttonCopyLong', { name: text });
    }
  }
  if (type === 'disabled') value = '';
  return { text, type, value, color };
}

// 'animation' is accepted for single media (sent via
// sendAnimation); the Mini App contract kinds are the first three.
const MEDIA_KINDS = new Set(['photo', 'video', 'document', 'animation']);

function validateMediaItem(raw, lang) {
  if (!isObject(raw)) fail(lang, 'mediaBad');
  const kind = MEDIA_KINDS.has(raw.kind) ? raw.kind : null;
  if (!kind) fail(lang, 'mediaKindBad');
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
    fail(lang, 'mediaIdBad');
  }
  if (fileId && (fileId.length > CAPS.fileId || /\s/.test(fileId))) {
    fail(lang, 'mediaFileBad');
  }
  if (url && !isValidHttpsUrl(url)) {
    fail(lang, 'mediaUrlBad');
  }
  if (!fileId && !url && !mediaId) {
    fail(lang, 'mediaEmpty');
  }
  const name =
    typeof raw.name === 'string' && raw.name.trim()
      ? raw.name.trim().slice(0, 200)
      : null;
  return { kind, fileId, url, name, mediaId };
}

function validateMedia(raw, lang) {
  if (raw === undefined || raw === null) {
    return { mode: 'none', items: [], albumButtons: 'followup' };
  }
  if (!isObject(raw)) fail(lang, 'mediaSectionBad');
  const mode = ['none', 'single', 'album'].includes(raw.mode)
    ? raw.mode
    : null;
  if (!mode) fail(lang, 'mediaModeBad');
  const albumButtons = raw.albumButtons === 'none' ? 'none' : 'followup';
  const items = Array.isArray(raw.items) ? raw.items.map((item) => validateMediaItem(item, lang)) : [];
  if (mode === 'none') return { mode, items: [], albumButtons };
  if (mode === 'single' && items.length !== 1) {
    fail(lang, 'mediaSingleOne');
  }
  if (mode === 'album') {
    if (items.length < 2) fail(lang, 'albumMin');
    if (items.length > CAPS.albumItems) {
      fail(lang, 'albumMax', { n: CAPS.albumItems });
    }
    if (items.some((item) => item.kind === 'animation')) {
      fail(lang, 'albumGif');
    }
    const documents = items.filter((item) => item.kind === 'document').length;
    if (documents && documents !== items.length) {
      fail(lang, 'albumDocMix');
    }
  }
  return { mode, items, albumButtons };
}


// ---------- hashtags ----------
// Tags are stored bare ('Tools'), never as a fixed text block:
// the user adds/edits/removes them freely, and appendChannel
// sticks the publishing channel's own @username on at render
// time (#Tools@erffan_hub) so tag search stays in that channel.
// A tag may also carry an explicit @username the user typed;
// that one is kept exactly as written.
const HASHTAG_SHAPE =
  /^[\p{L}_][\p{L}\p{N}_]*(?:@[A-Za-z][A-Za-z0-9_]{4,31})?$/u;
const HASHTAG_LINE =
  /^(?:#[\p{L}_][\p{L}\p{N}_]*(?:@[A-Za-z][A-Za-z0-9_]{4,31})?)(?:[ \t]+#[\p{L}_][\p{L}\p{N}_]*(?:@[A-Za-z][A-Za-z0-9_]{4,31})?)*$/u;

export function normalizeHashtag(raw) {
  const tag = String(raw ?? '').trim().replace(/^#+/, '');
  return HASHTAG_SHAPE.test(tag) && tag.length <= CAPS.hashtag
    ? tag
    : null;
}

const hashtagLineTags = (line) =>
  HASHTAG_LINE.test(String(line ?? '').trim())
    ? String(line).trim().split(/[ \t]+/).map((tag) => tag.slice(1))
    : null;

function validateHashtags(raw, lang) {
  const source = Array.isArray(raw) ? { tags: raw } : isObject(raw) ? raw : {};
  const rawTags = Array.isArray(source.tags) ? source.tags : [];
  if (rawTags.length > CAPS.hashtags) {
    fail(lang, 'hashtagsMany', { n: CAPS.hashtags });
  }
  const tags = [];
  const seen = new Set();
  for (const rawTag of rawTags) {
    // One entry may hold several space/comma separated tags.
    for (const piece of String(rawTag ?? '').split(/[\s,،]+/).filter(Boolean)) {
      const tag = normalizeHashtag(piece);
      if (!tag) fail(lang, 'hashtagBad', { tag: piece.slice(0, 32) });
      const key = tag.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        tags.push(tag);
      }
    }
  }
  if (tags.length > CAPS.hashtags) {
    fail(lang, 'hashtagsMany', { n: CAPS.hashtags });
  }
  return { tags, appendChannel: source.appendChannel === true };
}

// Legacy posts/templates/forwards keep hashtags as a trailing
// text block or a trailing caption line. Lift those into the
// editable hashtags field so they are never stuck in the text.
function extractLegacyHashtags(blocks, caption) {
  const found = [];
  let appendChannel = false;
  const take = (tags) => {
    for (const tag of tags) {
      const at = tag.indexOf('@');
      if (at > 0) {
        appendChannel = true;
        found.push(tag.slice(0, at));
      } else found.push(tag);
    }
  };
  // Trailing hashtag-only blocks (after the buttons, or last).
  while (blocks.length) {
    const last = blocks[blocks.length - 1];
    const tags = last.type === 'text' ? hashtagLineTags(last.text) : null;
    if (!tags) break;
    take(tags);
    blocks.pop();
  }
  // Trailing hashtag line of the last text block.
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    if (blocks[i].type !== 'text') continue;
    const lines = blocks[i].text.split('\n');
    const tags = lines.length > 1
      ? hashtagLineTags(lines[lines.length - 1])
      : null;
    if (tags) {
      take(tags);
      const text = lines.slice(0, -1).join('\n').trimEnd();
      blocks[i] = {
        type: 'text',
        text,
        ...(blocks[i].entities?.length
          ? { entities: validateEntities(blocks[i].entities, text) }
          : {}),
      };
      if (!blocks[i].entities?.length) delete blocks[i].entities;
    }
    break;
  }
  // Trailing hashtag line of the caption.
  if (caption?.text) {
    const lines = caption.text.split('\n');
    const tags = hashtagLineTags(lines[lines.length - 1]);
    if (tags && (lines.length > 1 || caption.text.trim().startsWith('#'))) {
      take(tags);
      const text = lines.slice(0, -1).join('\n').trimEnd();
      caption = text
        ? {
            text,
            entities: validateEntities(caption.entities, text),
          }
        : null;
    }
  }
  return { found, appendChannel, caption };
}

export function hashtagsLine(content, channelUsername = null) {
  const { tags, appendChannel } = content?.hashtags || {};
  if (!tags?.length) return '';
  const username = String(channelUsername ?? '').replace(/^@/, '');
  return tags
    .map((tag) =>
      tag.includes('@') || !appendChannel || !username
        ? `#${tag}`
        : `#${tag}@${username}`,
    )
    .join(' ');
}

// Raw Mini App content → canonical content, or AppError with a
// clear Persian message. Unknown fields are stripped; empty
// text blocks are dropped.
export function validateContent(raw, lang = 'fa') {
  if (!isObject(raw)) fail(lang, 'contentBad');
  const rawBlocks = Array.isArray(raw.blocks) ? raw.blocks : null;
  if (!rawBlocks) fail(lang, 'contentBad');
  if (rawBlocks.length > CAPS.blocks) fail(lang, 'blocksMany');

  const blocks = [];
  let buttonCount = 0;
  for (const rawBlock of rawBlocks) {
    if (!isObject(rawBlock)) fail(lang, 'blockBad');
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
      if (!rawButtons.length) fail(lang, 'rowEmpty');
      if (rawButtons.length > CAPS.buttonsPerRow) {
        fail(lang, 'rowMax', { n: CAPS.buttonsPerRow });
      }
      const buttons = rawButtons.map((button) => validateButton(button, lang));
      buttonCount += buttons.length;
      blocks.push({ type: 'row', buttons });
    } else {
      fail(lang, 'blockBad');
    }
  }
  if (buttonCount > CAPS.buttonsTotal) fail(lang, 'buttonsMany');

  const media = validateMedia(raw.media, lang);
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
  // Hashtags: the editable field wins; legacy trailing hashtag
  // blocks/lines (old posts, templates, forwards) merge into it.
  const legacy = extractLegacyHashtags(blocks, caption);
  caption = legacy.caption;
  const hashtags = validateHashtags(
    raw.hashtags === undefined
      ? { tags: legacy.found, appendChannel: legacy.appendChannel }
      : {
          tags: [
            ...(Array.isArray(raw.hashtags?.tags)
              ? raw.hashtags.tags
              : Array.isArray(raw.hashtags)
                ? raw.hashtags
                : []),
            ...legacy.found,
          ],
          appendChannel:
            raw.hashtags?.appendChannel === true || legacy.appendChannel,
        },
    lang,
  );
  const tagLine = hashtagsLine({ hashtags });
  // Worst case at publish: every tag also gains @username (<=33).
  const tagRoom = tagLine
    ? tagLine.length + 2 +
      (hashtags.appendChannel ? hashtags.tags.length * 33 : 0)
    : 0;
  const text = plainText({ blocks });
  if (!text && !caption && !tagLine && media.mode === 'none') {
    fail(lang, buttonCount ? 'emptyButtonsOnly' : 'emptyPost');
  }
  if (media.mode !== 'none') {
    if (caption && text) fail(lang, 'captionMix');
    const captionLength =
      (caption ? caption.text.length : text.length) + tagRoom;
    if (captionLength > CAPS.captionTotal) {
      fail(lang, 'captionLong', { n: CAPS.captionTotal });
    }
    if (hasMiddleButtons({ blocks })) {
      fail(lang, 'mediaMiddleButtons');
    }
  } else if (text.length + tagRoom > CAPS.textTotal) {
    fail(lang, 'textLong');
  }
  return { blocks, caption, hashtags, media };
}

export function validateTitle(raw, { required = false, lang = 'fa' } = {}) {
  const title = String(raw ?? '').trim();
  if (!title && required) fail(lang, 'titleRequired');
  if (title.length > CAPS.title) fail(lang, 'titleLong');
  return title || t(lang, 'untitled');
}

export function validateTemplateName(raw, lang = 'fa') {
  const name = String(raw ?? '').trim();
  if (!name) fail(lang, 'templateNameRequired');
  if (name.length > CAPS.templateName) fail(lang, 'templateNameLong');
  return name;
}

export function plainText(content) {
  const body = (content?.blocks || [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n\n')
    .trim();
  const tags = hashtagsLine(content);
  return [body, tags].filter(Boolean).join('\n\n');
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

// What sits under the media: the caption, then the hashtag
// line at the very bottom (own line, never mixed into a
// Persian line). Legacy posts with no caption use their text
// blocks as the caption.
export function captionOf(content, channelUsername = null) {
  const base = content?.caption?.text
    ? { text: content.caption.text, entities: content.caption.entities || [] }
    : joinedText(content);
  const tags = hashtagsLine(content, channelUsername);
  return {
    text: [base.text, tags].filter(Boolean).join('\n\n'),
    entities: base.entities,
  };
}

export const captionText = (content, channelUsername = null) =>
  captionOf(content, channelUsername).text;

// Post body exactly as published to one channel: text blocks,
// then the hashtag line with that channel's id when enabled.
function bodyOf(content, channelUsername = null) {
  const base = joinedText(content);
  const tags = hashtagsLine(content, channelUsername);
  return {
    text: [base.text, tags].filter(Boolean).join('\n\n'),
    entities: base.entities,
  };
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

// Normal form: text (or caption, with media) + end rows as
// inline keyboard. Returns { text, entities?, reply_markup? }
// ready for sendMessage / editMessageText / a media caption.
export function renderNormal(content, publicationId = null, channelUsername = null) {
  const rows = endRows(content);
  const body =
    content.media?.mode && content.media.mode !== 'none'
      ? captionOf(content, channelUsername)
      : bodyOf(content, channelUsername);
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
export function renderRich(content, publicationId = null, channelUsername = null) {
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
  const tags = hashtagsLine(content, channelUsername);
  if (tags) {
    blocks.push({ type: 'paragraph', text: escapeHtml(tags), align: 'right' });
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
  content: { blocks, caption: null, hashtags: { tags: [], appendChannel: false }, media: { mode: 'none', items: [], albumButtons: 'followup' } },
});
const textBlock = (text) => ({ type: 'text', text });
const rowBlock = (...buttons) => ({ type: 'row', buttons });
const btn = (text, type, value, color) => ({ text, type, value, color });

// Ready templates in both languages; the service serves the
// set matching the user's saved language.
const READY = {
  fa: [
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
  ],
  en: [
    template('sale', 'Sale', [
      textBlock('🔥 [Product name] is here!\n\n[Short description and its main benefit]\n\n💰 Price: [price]\n⏰ Only until [date]'),
      rowBlock(
        btn('🛒 Buy', 'url', 'https://example.com', 'green'),
        btn('💬 Order on Telegram', 'url', 'tg://resolve?domain=username', 'blue'),
      ),
      rowBlock(btn('📋 Copy discount code', 'copy', 'OFF10', 'grey')),
      textBlock('#sale'),
    ], '🛍️', 'Product, price and buy button'),
    template('news', 'News', [
      textBlock('📰 [Headline]\n\n[The story; what happened and why it matters]\n\nSource: [source name]'),
      rowBlock(btn('🔗 Read the full story', 'url', 'https://example.com', 'blue')),
      textBlock('#news'),
    ], '📰', 'Headline, story and source'),
    template('crypto', 'Crypto', [
      textBlock('📊 [Coin] — [price]\n\n24h change: [percent]\n[Short analysis and the key point]'),
      rowBlock(
        btn('📈 Chart', 'url', 'https://example.com', 'green'),
        btn('🔔 Price alert', 'callback', 'Coming soon 🔔', 'grey'),
      ),
      textBlock('#crypto'),
    ], '📊', 'Price, change and short analysis'),
    template('download', 'Download', [
      textBlock('⬇️ [File or app name]\n\n[Short description; version and file size]\n\n⚠️ Read the notes before installing.'),
      rowBlock(btn('⬇️ Direct download', 'url', 'https://example.com', 'green')),
      rowBlock(btn('📋 Copy link', 'copy', 'https://example.com', 'grey')),
      textBlock('#download'),
    ], '⬇️', 'File, version and download button'),
    template('announcement', 'Announcement', [
      textBlock('📢 Announcement\n\n[The announcement; what, from when and for whom]\n\nThank you 🙏'),
      rowBlock(btn('✅ Got it', 'callback', 'Thanks for reading ✅', 'green')),
      textBlock('#announcement'),
    ], '📢', 'A short, clear announcement'),
  ],
};

export const readyTemplates = (lang) => READY[normalizeLang(lang)];

// ---------- forward / send-to-bot import ----------

const STYLE_COLORS = { success: 'green', primary: 'blue', danger: 'red' };

// One Telegram inline button → model button, or null (dropped,
// with a note). Callback buttons belong to the original bot and
// cannot work here, so they become a disabled badge the user
// can edit or delete — never a fake working button.
function importButton(raw, notes, lang) {
  const text = String(raw?.text ?? '').trim().slice(0, CAPS.buttonText);
  if (!text) return null;
  const color = STYLE_COLORS[raw.style] || 'grey';
  const url = raw.url || raw.login_url?.url;
  if (url) {
    const fixed = String(url).replace(/^http:\/\/(t\.me\/)/, 'https://$1');
    if (isValidButtonUrl(fixed)) {
      return { text, type: 'url', value: fixed, color };
    }
    notes.push(t(lang, 'importLinkUnsafe', { name: text }));
    return null;
  }
  if (raw.copy_text?.text) {
    const value = String(raw.copy_text.text);
    if (value.length <= CAPS.copyValue) {
      return { text, type: 'copy', value, color };
    }
    notes.push(t(lang, 'importCopyLong', { name: text }));
    return null;
  }
  if (raw.callback_data !== undefined || raw.disabled !== undefined) {
    if (raw.callback_data !== undefined) {
notes.push(t(lang, 'importCallback', { name: text }));
    }
    return { text, type: 'disabled', value: '', color };
  }
  notes.push(t(lang, 'importButtonDropped', { name: text }));
  return null;
}

function importRows(message, notes, lang) {
  const keyboard = message.reply_markup?.inline_keyboard;
  if (!Array.isArray(keyboard)) return [];
  const rows = [];
  let total = 0;
  for (const rawRow of keyboard.slice(0, CAPS.blocks)) {
    if (!Array.isArray(rawRow)) continue;
    const buttons = [];
    for (const raw of rawRow) {
      if (buttons.length >= CAPS.buttonsPerRow || total >= CAPS.buttonsTotal) {
        notes.push(t(lang, 'importButtonsCapped'));
        break;
      }
      const button = importButton(raw, notes, lang);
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
function forwardSource(message, lang) {
  const origin = message.forward_origin;
  if (origin?.type === 'channel' && origin.chat) {
    const chat = origin.chat;
    return {
      label: chat.username ? `@${chat.username}` : chat.title || t(lang, 'channelWord'),
      originKey: `c:${chat.id}:${origin.message_id}`,
    };
  }
  if (origin?.type === 'chat' && origin.sender_chat) {
    const chat = origin.sender_chat;
    return {
      label: chat.username ? `@${chat.username}` : chat.title || t(lang, 'groupWord'),
      originKey: `c:${chat.id}:${message.message_id}`,
    };
  }
  if (origin?.type === 'user' && origin.sender_user) {
    const user = origin.sender_user;
    return {
      label: user.username
        ? `@${user.username}`
        : user.first_name || t(lang, 'userWord'),
      originKey: `u:${user.id}:${origin.date || ''}:${message.message_id}`,
    };
  }
  if (origin?.type === 'hidden_user') {
    return {
      label: origin.sender_user_name || t(lang, 'userWord'),
      originKey: `h:${origin.sender_user_name || ''}:${origin.date || ''}:${message.message_id}`,
    };
  }
  if (message.forward_from_chat) {
    const chat = message.forward_from_chat;
    return {
      label: chat.username ? `@${chat.username}` : chat.title || t(lang, 'channelWord'),
      originKey: `c:${chat.id}:${message.forward_from_message_id}`,
    };
  }
  if (message.forward_from) {
    const user = message.forward_from;
    return {
      label: user.username ? `@${user.username}` : user.first_name || t(lang, 'userWord'),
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
export function messageToDraft(message, lang = 'fa') {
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
  const rows = importRows(message, notes, lang);
  const forwarded = isForwarded(message);
  const { label, originKey } = forwarded
    ? forwardSource(message, lang)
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
  }, lang);
  return {
    content,
    title: titleFrom(
      text,
      media ? media.name || t(lang, 'mediaPostTitle') : t(lang, 'forwardedPostTitle'),
    ),
    media,
    mediaGroupId: message.media_group_id || null,
    forwarded,
    source: forwarded
      ? t(lang, 'forwardedFrom', { label: label || t(lang, 'elsewhere') })
      : null,
    originKey,
    note: [...new Set(notes)].join('\n') || null,
  };
}

export const cloneContent = (content) => clone(content);
