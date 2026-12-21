import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { parseDraft } from '../tgcloud/lib/pure.js';

const html = readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8');
const pure = html.match(/\/\*PURE-START\*\/([\s\S]*?)\/\*PURE-END\*\//)[1];
const api = new Function(`${pure}; return { botDraft, isInterleaved, parseFullPost };`)();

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

test('full post paste splits text, middle buttons, + row, hashtag', () => {
  const parsed = api.parseFullPost([
    'عنوان پست', '', 'متن اول', 'ادامه متن', '',
    'سبز | کانال | https://t.me/erffan_hub + شیشه‌ای | گیت‌هاب | https://github.com/erffanhub-00',
    '', 'متن دوم', '', 'آبی | سایت | https://example.com', '', '#Tools@erffan_hub',
  ].join('\n'));
  assert.deepEqual(parsed.blocks.map((b) => b.type),
    ['text', 'text', 'row', 'text', 'row', 'text']);
  assert.equal(parsed.blocks[0].text, 'عنوان پست');
  assert.equal(parsed.blocks[2].buttons.length, 2);
  assert.equal(parsed.blocks[2].buttons[0].color, 'green');
  assert.equal(parsed.blocks[2].buttons[1].color, 'glass');
  assert.equal(parsed.blocks[4].buttons[0].color, 'blue');
  assert.equal(parsed.blocks.at(-1).text, '#Tools@erffan_hub');
  assert.equal(api.isInterleaved(parsed), true);
  // Round-trip: split output parses in the bot, hashtag last.
  const bot = parseDraft(api.botDraft(parsed));
  assert.equal(bot.interleaved, true);
  assert.equal(bot.blocks.at(-1).text, '#Tools@erffan_hub');
});

test('full post paste: hashtag trailing paragraph, grey/red, types', () => {
  const parsed = api.parseFullPost(
    'متن\n#Learn@erffan_hub\n\nخاکستری | آرشیو | https://example.com\nقرمز | هشدار | disabled',
  );
  assert.deepEqual(parsed.blocks.map((b) => b.type), ['text', 'text', 'row', 'row']);
  assert.equal(parsed.blocks[1].text, '#Learn@erffan_hub');
  assert.equal(parsed.blocks[2].buttons[0].color, 'grey');
  assert.equal(parsed.blocks[3].buttons[0].color, 'red');
  assert.equal(parsed.blocks[3].buttons[0].type, 'disabled');
});

test('full post paste rejects malformed button lines in Persian', () => {
  assert.throws(() => api.parseFullPost('متن\n\nسبز | کانال | example'),
    /خط ۳.*لینک دکمه/);
  assert.throws(() => api.parseFullPost('متن\n\nبنفش | کانال | https://example.com'),
    /خط ۳.*دکمه‌اش درست نیست/);
  assert.throws(() => api.parseFullPost('متن\n\nسبز: کانال'),
    /دکمه‌اش درست نیست/);
  assert.throws(() => api.parseFullPost('سبز | کانال | https://example.com'),
    /متن پست نیست/);
  assert.throws(() => api.parseFullPost('   '), /چیزی نچسباندی/);
});

test('site explains button types and starts new buttons empty', () => {
  assert.match(html, /لینک:<\/b> با کلیک، آدرسی که می‌نویسی باز می‌شود/);
  assert.match(html, /کپی متن:<\/b> با کلیک، متنی که می‌نویسی کپی می‌شود؛ مثل کد تخفیف/);
  assert.match(html, /نشان غیرفعال:<\/b> فقط برای نمایش است و کاری نمی‌کند؛ مثل «تمام شد»/);
  assert.match(html, /واکنشی:<\/b> با کلیک، ربات واکنش نشان می‌دهد/);
  assert.match(html, /placeholder="متن دکمه را بنویس؛ مثلاً کانال من"/);
  assert.doesNotMatch(html, /text:'دکمه جدید'|value:'https:\/\/example\.com',color/);
  assert.match(html, /buttons:\[\{text:'',type:'url',value:'',color:'green'\}\]/);
});

test('site arrangement controls and clear-all are explicit', () => {
  for (const label of [
    '⬆️ بالا', '⬇️ پایین', '➡️ به راست', '⬅️ به چپ',
    '⬇️ ببر به ردیف جدید', '↔️ بیار کنار ردیف قبلی', '⬇️ ردیف جدید زیر این',
    '🗑 پاک کردن همه‌چیز و شروع از اول',
  ]) assert.ok(html.includes(label), label);
  assert.match(html, /confirm\('همه‌چیز پاک می‌شود/);
  assert.doesNotMatch(html, /🆕 پست جدید/);
});

test('site has the full-post paste box', () => {
  assert.match(html, /متن کامل پست را بچسبان/);
  assert.match(html, /id="fullText"/);
  assert.match(html, /جدا کن و بساز/);
});
