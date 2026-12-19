import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const html = readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8');
const pure = html.match(/\/\*PURE-START\*\/([\s\S]*?)\/\*PURE-END\*\//)[1];
const api = new Function(
  `${pure}; return { botDraft, sendMessageJson, richJson, inlineKeyboard, parseImport, routeOneIssues };`,
)();

const state = {
  text: 'عنوان\n\nمتن #Tools@erffan_hub',
  dir: 'rtl', align: 'center', skip: true, mode: 'normal',
  rows: [
    [
      { text: 'کانال', type: 'url', value: 'https://t.me/erffan_hub', color: 'green' },
      { text: 'گیت‌هاب', type: 'url', value: 'https://github.com/erffanhub-00', color: 'glass' },
    ],
    [{ text: 'کپی', type: 'copy', value: 'hello', color: 'blue' }],
  ],
};

test('site exports bot draft with rows and + joins', () => {
  const draft = api.botDraft(state);
  assert.match(draft, /سبز \| کانال \| https:\/\/t\.me\/erffan_hub \+ خاکستری \| گیت‌هاب/);
});

test('site exports sendMessage and rich JSON with styles', () => {
  const msg = api.sendMessageJson(state);
  assert.equal(msg.skip_entity_detection, true);
  assert.equal(msg.reply_markup.inline_keyboard[0][0].style, 'success');
  assert.equal(msg.reply_markup.inline_keyboard[0][1].style, undefined);
  const rich = api.richJson(state);
  assert.equal(rich.rich_message.is_rtl, true);
  assert.equal(rich.rich_message.blocks.at(-1).align, 'center');
});

test('site import round-trips a bot draft', () => {
  const parsed = api.parseImport(api.botDraft(state));
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].length, 2);
  assert.match(parsed.text, /#Tools@erffan_hub/);
});

test('route one warns about non-link buttons, rich mode and formatting', () => {
  const issues = api.routeOneIssues(state);
  assert.deepEqual(issues.nonLink, ['کپی (کپی متن)']);
  assert.equal(issues.rich, false);
  assert.equal(issues.formatting, false);
  const rich = api.routeOneIssues({ ...state, mode: 'rich', text: '<b>عنوان</b>' });
  assert.equal(rich.rich, true);
  assert.equal(rich.formatting, true);
  assert.match(html, /کپی پیش‌نویس و باز کردن ربات/);
  assert.match(html, /انتشار در کانال من/);
});
