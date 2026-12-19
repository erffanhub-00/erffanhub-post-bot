import assert from 'node:assert/strict';
import test from 'node:test';

import { DraftError, parseDraft } from '../tgcloud/lib/pure.js';
import { inlineKeyboard } from '../tgcloud/lib/buttons.js';

test('parses colored buttons, one per row, after the text', () => {
  const draft = parseDraft(
    [
      'عنوان پست',
      '',
      'متن پست اینجاست.',
      'سبز | خواندن چیت‌شیت | https://example.com/cheat',
      'آبی | گیت‌هاب | https://github.com/erffanhub-00',
      'قرمز | مهم | https://example.com/important',
      'خاکستری | بایگانی | https://example.com/archive',
    ].join('\n'),
  );
  assert.equal(draft.text, 'عنوان پست\n\nمتن پست اینجاست.');
  assert.deepEqual(draft.rows, [
    [{ text: 'خواندن چیت‌شیت', url: 'https://example.com/cheat', style: 'success' }],
    [{ text: 'گیت‌هاب', url: 'https://github.com/erffanhub-00', style: 'primary' }],
    [{ text: 'مهم', url: 'https://example.com/important', style: 'danger' }],
    [{ text: 'بایگانی', url: 'https://example.com/archive' }],
  ]);
});

test('accepts English color names', () => {
  const draft = parseDraft('Title\ngreen | Read | https://example.com\ngray | Old | https://example.com/old');
  assert.equal(draft.text, 'Title');
  assert.deepEqual(draft.rows, [
    [{ text: 'Read', url: 'https://example.com', style: 'success' }],
    [{ text: 'Old', url: 'https://example.com/old' }],
  ]);
});

test('text-only draft keeps blank lines as paragraphs', () => {
  const draft = parseDraft('\n\nپاراگراف اول\n\nپاراگراف دوم\n\n');
  assert.equal(draft.text, 'پاراگراف اول\n\nپاراگراف دوم');
  assert.deepEqual(draft.rows, []);
});

test('malformed button line is an error, not post text', () => {
  assert.throws(() => parseDraft('متن\nسبز | خواندن | example.com'), DraftError);
  assert.throws(() => parseDraft('بنفش | خواندن | https://example.com'), DraftError);
  assert.throws(() => parseDraft('سبز | خواندن | ftp://example.com'), DraftError);
  assert.throws(() => parseDraft('سبز | تست | example'), DraftError);
  // Old bracket form and bare labels (URL stripped in transit) error too.
  assert.throws(() => parseDraft('[سبز: خواندن](https://example.com)'), DraftError);
  assert.throws(() => parseDraft('سبز: تست'), DraftError);
});

test('parses without a URL global, like the tgcloud runtime', () => {
  const saved = globalThis.URL;
  globalThis.URL = undefined;
  try {
    const draft = parseDraft('عنوان\nسبز | سایت | https://example.com/path?q=1');
    assert.equal(draft.rows[0][0].url, 'https://example.com/path?q=1');
    assert.throws(() => parseDraft('سبز | تست | example'), DraftError);
  } finally {
    globalThis.URL = saved;
  }
});

test('empty and over-long drafts are errors', () => {
  assert.throws(() => parseDraft('  \n\n '), DraftError);
  assert.throws(() => parseDraft('ا'.repeat(4001)), DraftError);
});

test('post text keeps its layout and hashtag last, buttons colored', () => {
  const draft = parseDraft(
    'عنوان\n\nخط اول\nخط دوم\nسبز | سایت | https://example.com\n#Tools@erffan_hub',
  );
  assert.equal(draft.text, 'عنوان\n\nخط اول\nخط دوم\n#Tools@erffan_hub');
  const keyboard = inlineKeyboard(draft.rows);
  assert.equal(keyboard.inline_keyboard[0][0].style, 'success');
});

test('buttons joined with + sit side by side in one row', () => {
  const draft = parseDraft(
    'عنوان\nسبز | کانال | https://t.me/erffan_hub + آبی | سایت | https://example.com\n#Tools@erffan_hub',
  );
  assert.equal(draft.rows.length, 1);
  assert.deepEqual(
    draft.rows[0].map((b) => b.style),
    ['success', 'primary'],
  );
});

test('buttons without post text get a clear Persian error', () => {
  assert.throws(
    () => parseDraft('سبز | کانال | https://t.me/erffan_hub'),
    /متن پست را هم بفرست/,
  );
});

test('plain button input and channel normalization', async () => {
  const { normalizeChannel, parsePlainButton } = await import(
    '../tgcloud/lib/pure.js'
  );
  assert.deepEqual(parsePlainButton('سایت | https://example.com'), {
    text: 'سایت',
    url: 'https://example.com',
  });
  assert.equal(parsePlainButton('بدون خط جدا'), null);
  assert.throws(() => parsePlainButton('سایت | example.com'), DraftError);
  assert.equal(normalizeChannel('@erffan_hub'), '@erffan_hub');
  assert.equal(normalizeChannel('erffan_hub'), '@erffan_hub');
  assert.equal(normalizeChannel('https://t.me/erffan_hub'), '@erffan_hub');
  assert.equal(normalizeChannel('not a channel!'), null);
  assert.equal(normalizeChannel('@ab'), null);
});

test('a row over the Telegram limit is a Persian error', () => {
  const row = Array.from({ length: 9 }, (_, i) => `سبز | دکمه ${i} | https://example.com`).join(' + ');
  assert.throws(() => parseDraft(`عنوان\n${row}`), DraftError);
});

test('buttons only at the end stay a normal message draft', () => {
  const draft = parseDraft('عنوان\n\nمتن\nسبز | سایت | https://example.com');
  assert.equal(draft.interleaved, false);
  assert.deepEqual(draft.blocks.map((b) => b.type), ['paragraph', 'paragraph', 'buttons']);
});

test('callback, copy and disabled buttons parse from a site draft', () => {
  const draft = parseDraft(
    'متن\nسبز | واکنش | callback:like + آبی | کپی | copy:hello%20world + خاکستری | نشان | disabled\nادامه',
  );
  const [a, b, c] = draft.rows[0];
  assert.equal(a.callback_data, 'like');
  assert.equal(b.copy_text.text, 'hello world');
  assert.deepEqual(c.disabled, {});
  assert.equal(draft.interleaved, true);
});

test('malformed copy and callback buttons are Persian errors', () => {
  assert.throws(() => parseDraft('متن\nسبز | کپی | copy:%E0%A4%A'), DraftError);
  assert.throws(() => parseDraft('متن\nسبز | کپی | copy:'), DraftError);
  assert.throws(() => parseDraft(`متن\nسبز | واکنش | callback:${'x'.repeat(65)}`), DraftError);
  assert.throws(() => parseDraft(''), DraftError);
  assert.throws(() => parseDraft('سبز | فقط دکمه | https://example.com'), DraftError);
});

test('security: dangerous URL schemes and reserved callbacks rejected', () => {
  for (const bad of [
    'متن\nسبز | x | javascript:alert(1)',
    'متن\nسبز | x | data:text/html,hi',
    'متن\nسبز | x | callback:publish',
    'متن\nسبز | x | callback:menu:ready',
    `متن\nسبز | ${'x'.repeat(65)} | https://example.com`,
    `متن\nسبز | x | copy:${'y'.repeat(300)}`,
  ]) {
    assert.throws(() => parseDraft(bad), DraftError, bad);
  }
  const ok = parseDraft('متن\nسبز | چت | tg://resolve?domain=erffan_hub');
  assert.equal(ok.rows[0][0].url, 'tg://resolve?domain=erffan_hub');
});
