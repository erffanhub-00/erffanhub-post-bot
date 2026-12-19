import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { parseDraft } from '../tgcloud/lib/pure.js';

const html = readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8');
const pure = html.match(/\/\*PURE-START\*\/([\s\S]*?)\/\*PURE-END\*\//)[1];
const api = new Function(`${pure}; return { botDraft, isInterleaved };`)();

const state = {
  blocks: [
    { type: 'text', text: 'عنوان\n\nمتن اول' },
    {
      type: 'row',
      buttons: [
        { text: 'کانال', type: 'url', value: 'https://t.me/erffan_hub', color: 'green' },
        { text: 'کپی', type: 'copy', value: 'hello world', color: 'glass' },
      ],
    },
    { type: 'text', text: 'متن دوم\n#Tools@erffan_hub' },
  ],
};

test('site draft keeps button rows between text blocks', () => {
  const draft = api.botDraft(state);
  assert.equal(api.isInterleaved(state), true);
  const parsed = parseDraft(draft);
  assert.equal(parsed.interleaved, true);
  assert.deepEqual(
    parsed.blocks.map((b) => b.type),
    ['paragraph', 'paragraph', 'buttons', 'paragraph', 'paragraph'],
  );
  assert.deepEqual(parsed.blocks.at(-1), { type: 'paragraph', text: '#Tools@erffan_hub', align: 'right' });
  assert.equal(parsed.rows[0][0].style, 'success');
  assert.equal(parsed.rows[0][1].copy_text.text, 'hello world');
});

test('buttons only at the end are not interleaved', () => {
  const end = { blocks: [state.blocks[0], state.blocks[1]] };
  assert.equal(api.isInterleaved(end), false);
  assert.equal(parseDraft(api.botDraft(end)).interleaved, false);
});

test('site is builder + publish only, no code exports', () => {
  assert.match(html, /انتشار در کانال من/);
  assert.match(html, /۱\. 📋 کپی پیش‌نویس/);
  assert.match(html, /۲\. 🤖 باز کردن ربات/);
  assert.match(html, /بلاک متن/);
  assert.doesNotMatch(html, /Python|Fallback|خروجی|وارد کردن|کد منبع|نه کد/);
  assert.match(html, /class="hashtag"|\.hashtag\{direction:ltr;text-align:left/);
});

test('site default sample parses with middle buttons, hashtag last', () => {
  const draft = [
    '🧰 یک ابزار خوب، اول باید ساده باشد',
    '',
    'سبز | 📣 کانال Erffan Hub | https://t.me/erffan_hub + شیشه‌ای | 💻 گیت‌هاب من | https://github.com/erffanhub-00',
    '',
    '💬 تو کدام ابزار را نگه داشتی؟',
    '',
    '#Tools@erffan_hub',
  ].join('\n');
  const parsed = parseDraft(draft);
  assert.equal(parsed.interleaved, true);
  assert.equal(parsed.blocks.at(-1).text, '#Tools@erffan_hub');
  assert.equal(parsed.blocks.at(-1).align, 'right');
});

test('site has the standard contact footer', () => {
  for (const url of [
    'https://t.me/erffan_hub',
    'https://x.com/Erffanhub_00',
    'https://github.com/erffanhub-00',
    'https://gist.github.com/erffanhub-00',
  ]) assert.ok(html.includes(`href="${url}"`), url);
  assert.match(html, /<b>Contact<\/b>/);
});
