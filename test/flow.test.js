import assert from 'node:assert/strict';
import test from 'node:test';

import { createFlow } from '../tgcloud/lib/flow.js';
import { sha256Hex } from '../tgcloud/lib/pure.js';

const OWNER = 111;
const STRANGER = 222;
const CODE = 'test-setup-code';

function fakeApi() {
  const calls = [];
  let nextId = 1;
  const record = (method) => async (params) => {
    calls.push({ method, params });
    return { message_id: nextId++ };
  };
  return {
    calls,
        sendMessage: record('sendMessage'),
    deleteMessage: record('deleteMessage'),
    editMessageText: record('editMessageText'),
    answerCallbackQuery: record('answerCallbackQuery'),
  };
}

function fakeStore() {
  const map = new Map();
  return {
    map,
    async getSetting(key) {
      return map.has(key) ? map.get(key) : null;
    },
    async setSetting(key, value) {
      map.set(key, value);
    },
  };
}

async function makeFlow() {
  const api = fakeApi();
  const store = fakeStore();
  const flow = createFlow({
    api,
    store,
    cfg: { channel: '@erffan_hub', setupCodeHash: await sha256Hex(CODE) },
  });
  return { api, store, flow };
}

const message = (from, text, type = 'private') => ({
  message_id: 900,
  chat: { id: from, type },
  from: { id: from },
  text,
});

const callback = (from, data) => ({
  id: 'cb1',
  from: { id: from },
  data,
  message: { message_id: 901, chat: { id: from, type: 'private' } },
});

async function claimedFlow() {
  const ctx = await makeFlow();
  await ctx.flow.handleMessage(message(OWNER, `/setup ${CODE}`));
  ctx.api.calls.length = 0;
  return ctx;
}

test('wrong setup code claims nothing and stays silent', async () => {
  const { api, store, flow } = await makeFlow();
  await flow.handleMessage(message(OWNER, '/setup wrong-code'));
  await flow.handleMessage(message(OWNER, 'سلام'));
  assert.equal(store.map.has('owner'), false);
  assert.deepEqual(api.calls, []);
});

test('right setup code claims ownership and sends the menu', async () => {
  const { api, store, flow } = await makeFlow();
  await flow.handleMessage(message(OWNER, `/setup ${CODE}`));
  assert.equal(store.map.get('owner'), String(OWNER));
  assert.equal(api.calls.length, 1);
  assert.match(api.calls[0].params.text, /پست‌ساز کانال/);
});

test('non-owner and group messages are silently ignored', async () => {
  const { api, flow } = await claimedFlow();
  await flow.handleMessage(message(STRANGER, '/start'));
  await flow.handleMessage(message(STRANGER, 'پست من'));
  await flow.handleCallback(callback(STRANGER, 'publish'));
  await flow.handleMessage(message(OWNER, 'در گروه', 'group'));
  assert.deepEqual(api.calls, []);
});

test('owner draft gets preview plus publish/cancel controls', async () => {
  const { api, store, flow } = await claimedFlow();
  await flow.handleMessage(
    message(OWNER, 'متن پست\nسبز | خواندن | https://example.com'),
  );
  assert.equal(api.calls[0].method, 'sendMessage');
  assert.equal(api.calls[0].params.chat_id, OWNER);
  assert.equal(api.calls[1].method, 'sendMessage');
  const buttons = api.calls[1].params.reply_markup.inline_keyboard[0];
  assert.deepEqual(buttons.map((b) => b.callback_data), ['publish', 'cancel']);
  const draft = JSON.parse(store.map.get('draft'));
  assert.equal(draft.text, 'متن پست');
  assert.equal(draft.rows[0][0].style, 'success');
});

test('malformed draft gets a Persian error and no preview', async () => {
  const { api, store, flow } = await claimedFlow();
  await flow.handleMessage(message(OWNER, 'سبز | خواندن | example.com'));
  const sent = api.calls.filter((c) => c.method === 'sendMessage');
  assert.equal(sent.length, 1);
  assert.match(sent[0].params.text, /درست نیست/);
  assert.equal(store.map.has('draft'), false);
});

test('publish sends to the channel, clears the draft, links the post', async () => {
  const { api, store, flow } = await claimedFlow();
  await flow.handleMessage(
    message(OWNER, 'متن پست\nآبی | لینک | https://example.com'),
  );
  api.calls.length = 0;
  await flow.handleCallback(callback(OWNER, 'publish'));

  const sent = api.calls.find((c) => c.method === 'sendMessage' && c.params.chat_id === '@erffan_hub');
  assert.equal(sent.params.chat_id, '@erffan_hub');
  assert.equal(store.map.get('draft'), '');
  const edit = api.calls.find((c) => c.method === 'editMessageText');
  assert.match(edit.params.text, /منتشر شد/);
  const url = edit.params.reply_markup.inline_keyboard[0][0].url;
  assert.match(url, /^https:\/\/t\.me\/erffan_hub\/\d+$/);
});

test('cancel deletes preview and controls and clears the draft', async () => {
  const { api, store, flow } = await claimedFlow();
  await flow.handleMessage(message(OWNER, 'متن پست'));
  const draft = JSON.parse(store.map.get('draft'));
  api.calls.length = 0;
  await flow.handleCallback(callback(OWNER, 'cancel'));
  const deleted = api.calls
    .filter((c) => c.method === 'deleteMessage')
    .map((c) => c.params.message_id);
  assert.deepEqual(deleted.sort(), [draft.previewId, draft.controlId].sort());
  assert.equal(store.map.get('draft'), '');
});

test('publish failure keeps the draft and shows a Persian error', async () => {
  const { api, store, flow } = await claimedFlow();
  await flow.handleMessage(message(OWNER, 'متن پست'));
  const realSend = api.sendMessage;
  api.sendMessage = async (params) => {
    if (params.chat_id === '@erffan_hub') {
      const error = new Error('Forbidden');
      error.code = 403;
      throw error;
    }
    return realSend(params);
  };
  api.calls.length = 0;
  await flow.handleCallback(callback(OWNER, 'publish'));
  assert.notEqual(store.map.get('draft'), '');
  const answer = api.calls.find((c) => c.method === 'answerCallbackQuery');
  assert.match(answer.params.text, /انتشار نشد/);
  assert.equal(answer.params.show_alert, true);
});

test('a new draft replaces the old preview and controls', async () => {
  const { api, store, flow } = await claimedFlow();
  await flow.handleMessage(message(OWNER, 'پست اول'));
  const first = JSON.parse(store.map.get('draft'));
  api.calls.length = 0;
  await flow.handleMessage(message(OWNER, 'پست دوم'));
  const deleted = api.calls
    .filter((c) => c.method === 'deleteMessage')
    .map((c) => c.params.message_id);
  assert.deepEqual(deleted.sort(), [first.previewId, first.controlId, 900].sort());
  assert.equal(JSON.parse(store.map.get('draft')).text, 'پست دوم');
});

test('notices replace each other and a good draft clears them', async () => {
  const { api, store, flow } = await claimedFlow();
  await flow.handleMessage(message(OWNER, '/start'));
  const helpId = Number(store.map.get('notice'));
  assert.ok(helpId > 0);
  api.calls.length = 0;
  await flow.handleMessage(message(OWNER, 'سبز | تست | example'));
  // Old help deleted, warning is the new notice, draft kept in chat.
  assert.ok(api.calls.some((c) => c.method === 'deleteMessage' && c.params.message_id === helpId));
  const warningId = Number(store.map.get('notice'));
  assert.notEqual(warningId, helpId);
  assert.ok(!api.calls.some((c) => c.method === 'deleteMessage' && c.params.message_id === 900));
  api.calls.length = 0;
  await flow.handleMessage(message(OWNER, 'متن پست'));
  // Preview made: warning and the owner's draft message are deleted.
  const deleted = api.calls
    .filter((c) => c.method === 'deleteMessage')
    .map((c) => c.params.message_id);
  assert.deepEqual(deleted.sort(), [warningId, 900].sort());
  assert.equal(store.map.get('notice'), '');
});

test('wizard walks title, body, buttons, layout, hashtag to preview', async () => {
  const { api, store, flow } = await claimedFlow();
  await flow.handleCallback(callback(OWNER, 'menu:wizard'));
  await flow.handleMessage(message(OWNER, 'عنوان پست'));
  await flow.handleMessage(message(OWNER, 'متن پست\nخط دوم'));
  await flow.handleMessage(message(OWNER, 'سبز | کانال | https://t.me/erffan_hub'));
  await flow.handleMessage(message(OWNER, 'آبی | سایت | https://example.com'));
  await flow.handleCallback(callback(OWNER, 'wiz:buttons-done'));
  await flow.handleCallback(callback(OWNER, 'wiz:layout:side'));
  await flow.handleCallback(callback(OWNER, 'wiz:tag:Tools'));

  const draft = JSON.parse(store.map.get('draft'));
  assert.equal(draft.text, 'عنوان پست\n\nمتن پست\nخط دوم\n\n#Tools@erffan_hub');
  assert.equal(draft.rows.length, 1);
  assert.equal(draft.rows[0].length, 2);
  assert.equal(store.map.get('wizard'), '');
  const preview = api.calls.filter((c) => c.method === 'sendMessage').at(-2);
  assert.equal(preview.params.text, draft.text);
});

test('wizard cancel returns to the menu and clears state', async () => {
  const { store, flow } = await claimedFlow();
  await flow.handleCallback(callback(OWNER, 'menu:wizard'));
  await flow.handleMessage(message(OWNER, 'عنوان'));
  await flow.handleCallback(callback(OWNER, 'wiz:cancel'));
  assert.equal(store.map.get('wizard'), '');
});
