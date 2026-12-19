import assert from 'node:assert/strict';
import test from 'node:test';

import { createFlow } from '../tgcloud/lib/flow.js';

const ALICE = 111;
const BOB = 222;
const SITE = 'https://erffanhub-00.github.io/erffanhub-post-bot/';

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
    sendRichMessage: record('sendRichMessage'),
    deleteMessage: record('deleteMessage'),
    editMessageText: record('editMessageText'),
    answerCallbackQuery: record('answerCallbackQuery'),
    // Default: the user is creator of their channel. Tests can
    // override api.getChatMember to simulate a stranger.
    async getChatMember(params) {
      calls.push({ method: 'getChatMember', params });
      return { status: 'creator' };
    },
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

function makeFlow() {
  const api = fakeApi();
  const store = fakeStore();
  return { api, store, flow: createFlow({ api, store }) };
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

const draftOf = (store, user) => JSON.parse(store.map.get(`user:${user}:draft`));
const lastSent = (api) =>
  api.calls.filter((c) => c.method === 'sendMessage').at(-1);
const labelsOf = (sent) =>
  sent.params.reply_markup.inline_keyboard.flat().map((b) => b.text);

async function setChannel(flow, user, channel) {
  await flow.handleCallback(callback(user, 'menu:channel-set'));
  await flow.handleMessage(message(user, channel));
}

test('/start is a short publisher menu: site, channel, guide', async () => {
  const { api, flow } = makeFlow();
  await flow.handleMessage(message(ALICE, '/start'));
  assert.equal(api.calls.length, 2); // menu + delete /start
  assert.match(api.calls[0].params.text, /در سایت می‌سازی، من در کانال خودت منتشرش می‌کنم/);
  assert.match(api.calls[0].params.text, /هنوز کانالی تنظیم نشده/);
  const buttons = api.calls[0].params.reply_markup.inline_keyboard.flat();
  assert.deepEqual(
    buttons.map((b) => b.text),
    ['🌐 ساخت پیام در سایت', '📣 کانال من', '📖 راهنما'],
  );
  assert.equal(buttons[0].url, SITE);
  // No old building modes anywhere in the menu.
  assert.doesNotMatch(labelsOf(api.calls[0]).join(' '), /متن آماده|داخل متن|نمونه/);
});

test('/start shows the current channel when set', async () => {
  const { api, flow } = makeFlow();
  await setChannel(flow, ALICE, '@alice_channel');
  api.calls.length = 0;
  await flow.handleMessage(message(ALICE, '/start'));
  assert.match(lastSent(api).params.text, /کانال تو: @alice_channel/);
});

test('guide teaches the one flow, with a back button', async () => {
  const { api, flow } = makeFlow();
  await flow.handleCallback(callback(ALICE, 'menu:guide'));
  const guide = lastSent(api);
  assert.match(guide.params.text, /کپی پیش‌نویس/);
  assert.match(guide.params.text, /ویرایش در سایت/);
  assert.match(guide.params.text, /با اجازه «ارسال پیام»/);
  assert.match(guide.params.text, /هیچ‌کس نمی‌تواند در کانال دیگری منتشر کند/);
  assert.doesNotMatch(guide.params.text, /متن آماده|حالت داخل متن|سبز \|/);
  assert.deepEqual(labelsOf(guide), ['⬅️ برگشت به منو']);
  await flow.handleCallback(callback(ALICE, 'menu:home'));
  assert.match(lastSent(api).params.text, /سلام/);
});

test('group messages are ignored', async () => {
  const { api, flow } = makeFlow();
  await flow.handleMessage(message(ALICE, 'پست من', 'group'));
  assert.deepEqual(api.calls, []);
});

test('site output sets the channel, previews, publishes', async () => {
  const { api, store, flow } = makeFlow();
  await flow.handleMessage(
    message(
      ALICE,
      'کانال: @alice_channel\n\nعنوان\nسبز | کانال | https://t.me/alice_channel\n#Tools@alice_channel',
    ),
  );
  assert.equal(store.map.get(`user:${ALICE}:channel`), '@alice_channel');
  const draft = draftOf(store, ALICE);
  assert.match(draft.text, /عنوان/);
  // Preview controls: publish / edit on the site / cancel.
  const control = lastSent(api);
  const buttons = control.params.reply_markup.inline_keyboard.flat();
  assert.deepEqual(
    buttons.map((b) => b.text),
    ['✅ انتشار', '✏️ ویرایش در سایت', '✖️ لغو'],
  );
  assert.equal(buttons[1].url, SITE);
  // The pasted output was deleted once the preview is up.
  assert.ok(
    api.calls.some(
      (c) => c.method === 'deleteMessage' && c.params.message_id === 900,
    ),
  );

  api.calls.length = 0;
  await flow.handleCallback(callback(ALICE, 'publish'));
  const sent = api.calls.find(
    (c) =>
      (c.method === 'sendMessage' || c.method === 'sendRichMessage') &&
      c.params.chat_id === '@alice_channel',
  );
  assert.ok(sent);
  assert.equal(store.map.get(`user:${ALICE}:draft`), '');
  const edit = api.calls.find((c) => c.method === 'editMessageText');
  assert.match(edit.params.text, /منتشر شد/);
  const result = edit.params.reply_markup.inline_keyboard.flat();
  assert.match(result[0].url, /^https:\/\/t\.me\/alice_channel\/\d+$/);
  assert.equal(result[1].text, '🌐 ساخت پیام بعدی');
  assert.equal(result[1].url, SITE);
});

test('legacy pipe draft pasted by hand still previews and publishes', async () => {
  const { api, store, flow } = makeFlow();
  await setChannel(flow, BOB, '@bob_channel');
  await flow.handleMessage(
    message(
      BOB,
      'عنوان\nسبز | کانال | https://t.me/bob_channel + آبی | سایت | https://example.com\n#Learn@bob_channel',
    ),
  );
  const draft = draftOf(store, BOB);
  assert.deepEqual(
    draft.rows[0].map((b) => b.style),
    ['success', 'primary'],
  );
  assert.equal(draft.interleaved, true);
  api.calls.length = 0;
  await flow.handleCallback(callback(BOB, 'publish'));
  const sent = api.calls.find(
    (c) => c.method === 'sendRichMessage' && c.params.chat_id === '@bob_channel',
  );
  assert.ok(sent);
  assert.deepEqual(
    sent.params.rich_message.blocks.map((b) => b.type),
    ['paragraph', 'buttons', 'paragraph'],
  );
});

test('channel screen: show, change, remove, back', async () => {
  const { api, store, flow } = makeFlow();
  await flow.handleCallback(callback(ALICE, 'menu:channel'));
  assert.match(lastSent(api).params.text, /هنوز کانالی ثبت نکرده‌ای/);
  assert.ok(labelsOf(lastSent(api)).includes('📣 ثبت کانال'));

  await setChannel(flow, ALICE, '@alice_channel');
  assert.equal(store.map.get(`user:${ALICE}:channel`), '@alice_channel');
  assert.match(lastSent(api).params.text, /کانال تو: @alice_channel/);
  assert.ok(labelsOf(lastSent(api)).includes('🗑 حذف کانال'));

  await flow.handleCallback(callback(ALICE, 'menu:channel-remove'));
  assert.equal(store.map.get(`user:${ALICE}:channel`), '');
  assert.match(lastSent(api).params.text, /هنوز کانالی ثبت نکرده‌ای/);
});

test('channel setup validates the username and can retry', async () => {
  const { api, store, flow } = makeFlow();
  await flow.handleCallback(callback(ALICE, 'menu:channel-set'));
  assert.match(lastSent(api).params.text, /آیدی کانالت را بفرست/);
  await flow.handleMessage(message(ALICE, 'not a channel!'));
  assert.equal(store.map.has(`user:${ALICE}:channel`), false);
  assert.match(lastSent(api).params.text, /درست نیست/);
  assert.ok(labelsOf(lastSent(api)).includes('↩️ دوباره بفرستم'));

  await flow.handleCallback(callback(ALICE, 'menu:channel-set'));
  await flow.handleMessage(message(ALICE, 'https://t.me/alice_channel'));
  assert.equal(store.map.get(`user:${ALICE}:channel`), '@alice_channel');
});

test('publish without a channel asks for one and keeps the draft', async () => {
  const { api, store, flow } = makeFlow();
  await flow.handleMessage(message(ALICE, 'متن پست'));
  await flow.handleCallback(callback(ALICE, 'publish'));
  assert.match(lastSent(api).params.text, /آیدی کانالت را بفرست/);
  assert.equal(draftOf(store, ALICE).text, 'متن پست');
  // Answering the channel returns to the waiting preview.
  await flow.handleMessage(message(ALICE, '@alice_channel'));
  assert.match(lastSent(api).params.text, /روی «انتشار» پیش‌نمایش بزن/);
  await flow.handleCallback(callback(ALICE, 'publish'));
  assert.equal(store.map.get(`user:${ALICE}:draft`), '');
});

test('publish failure keeps the draft and alerts about channel admin', async () => {
  const { api, store, flow } = makeFlow();
  await setChannel(flow, ALICE, '@alice_channel');
  await flow.handleMessage(message(ALICE, 'متن پست'));
  const realSend = api.sendMessage;
  api.sendMessage = async (params) => {
    if (params.chat_id === '@alice_channel') {
      const error = new Error('Forbidden');
      error.code = 403;
      throw error;
    }
    return realSend(params);
  };
  await flow.handleCallback(callback(ALICE, 'publish'));
  assert.equal(draftOf(store, ALICE).text, 'متن پست');
  const alert = api.calls.filter((c) => c.method === 'answerCallbackQuery').at(-1);
  assert.match(alert.params.text, /ادمین/);
  assert.equal(alert.params.show_alert, true);
});

test('cancel deletes preview and controls and returns to the menu', async () => {
  const { api, store, flow } = makeFlow();
  await setChannel(flow, ALICE, '@alice_channel');
  await flow.handleMessage(message(ALICE, 'متن پست'));
  const draft = draftOf(store, ALICE);
  api.calls.length = 0;
  await flow.handleCallback(callback(ALICE, 'cancel'));
  const deleted = api.calls
    .filter((c) => c.method === 'deleteMessage')
    .map((c) => c.params.message_id);
  assert.ok(deleted.includes(draft.previewId));
  assert.ok(deleted.includes(draft.controlId));
  assert.equal(store.map.get(`user:${ALICE}:draft`), '');
  assert.match(lastSent(api).params.text, /سلام/);
});

test('a new paste replaces the old preview', async () => {
  const { api, store, flow } = makeFlow();
  await setChannel(flow, ALICE, '@alice_channel');
  await flow.handleMessage(message(ALICE, 'عنوان اول'));
  const first = draftOf(store, ALICE);
  await flow.handleMessage(message(ALICE, 'عنوان تازه'));
  const second = draftOf(store, ALICE);
  assert.equal(second.text, 'عنوان تازه');
  assert.notEqual(second.previewId, first.previewId);
  const deleted = api.calls
    .filter((c) => c.method === 'deleteMessage')
    .map((c) => c.params.message_id);
  assert.ok(deleted.includes(first.previewId));
  assert.ok(deleted.includes(first.controlId));
});

test('malformed paste errors cleanly and stays for fixing', async () => {
  const { api, store, flow } = makeFlow();
  await flow.handleMessage(message(ALICE, 'متن\nسبز | خواندن | example.com'));
  assert.match(lastSent(api).params.text, /⚠️/);
  assert.equal(store.map.has(`user:${ALICE}:draft`), false);
  // The user's message is not deleted on error.
  assert.equal(
    api.calls.some(
      (c) => c.method === 'deleteMessage' && c.params.message_id === 900,
    ),
    false,
  );
});

test('stale buttons from the old flows land on the menu', async () => {
  const { api, flow } = makeFlow();
  for (const data of ['menu:ready', 'menu:inline', 'menu:sample', 'wiz:add', 'edit']) {
    api.calls.length = 0;
    await flow.handleCallback(callback(ALICE, data));
    assert.match(lastSent(api).params.text, /سلام/, data);
  }
});

test('per-user isolation: channels and drafts do not mix', async () => {
  const { store, flow } = makeFlow();
  await setChannel(flow, ALICE, '@alice_channel');
  await setChannel(flow, BOB, '@bob_channel');
  await flow.handleMessage(message(ALICE, 'پست آلیس'));
  await flow.handleMessage(message(BOB, 'پست باب'));
  assert.equal(draftOf(store, ALICE).text, 'پست آلیس');
  assert.equal(draftOf(store, BOB).text, 'پست باب');
  await flow.handleCallback(callback(ALICE, 'cancel'));
  assert.equal(store.map.get(`user:${ALICE}:draft`), '');
  assert.equal(draftOf(store, BOB).text, 'پست باب');
  assert.equal(store.map.get(`user:${ALICE}:channel`), '@alice_channel');
  assert.equal(store.map.get(`user:${BOB}:channel`), '@bob_channel');
});

test("security: a stranger cannot set or publish to someone else's channel", async () => {
  const { api, store, flow } = makeFlow();
  api.getChatMember = async (params) => {
    api.calls.push({ method: 'getChatMember', params });
    return { status: 'member' };
  };
  await flow.handleMessage(
    message(BOB, 'کانال: @alice_channel\n\nپست جعلی\nسبز | x | https://example.com'),
  );
  assert.equal(store.map.has(`user:${BOB}:channel`), false);
  assert.equal(store.map.has(`user:${BOB}:draft`), false);
  assert.match(lastSent(api).params.text, /فقط سازنده یا ادمین/);
  await flow.handleCallback(callback(BOB, 'menu:channel-set'));
  await flow.handleMessage(message(BOB, '@alice_channel'));
  assert.equal(store.map.has(`user:${BOB}:channel`), false);
});

test('security: ownership is rechecked at publish time', async () => {
  const { api, store, flow } = makeFlow();
  await setChannel(flow, ALICE, '@alice_channel');
  await flow.handleMessage(message(ALICE, 'متن پست'));
  api.getChatMember = async () => ({ status: 'left' });
  api.calls.length = 0;
  await flow.handleCallback(callback(ALICE, 'publish'));
  assert.equal(
    api.calls.some((c) => c.params.chat_id === '@alice_channel'),
    false,
  );
  assert.equal(draftOf(store, ALICE).text, 'متن پست');
});

test('security: callbacks outside private chat are ignored', async () => {
  const { api, store, flow } = makeFlow();
  await setChannel(flow, ALICE, '@alice_channel');
  await flow.handleMessage(message(ALICE, 'متن پست'));
  api.calls.length = 0;
  await flow.handleCallback({
    id: 'cb2',
    from: { id: ALICE },
    data: 'publish',
    message: { message_id: 5, chat: { id: -100123, type: 'channel' } },
  });
  await flow.handleCallback({
    id: 'cb3',
    from: { id: BOB },
    data: 'cancel',
    message: { message_id: 6, chat: { id: ALICE, type: 'private' } },
  });
  assert.ok(api.calls.every((c) => c.method === 'answerCallbackQuery'));
  assert.equal(draftOf(store, ALICE).text, 'متن پست');
});

test('security: draft rate limit stops flooding', async () => {
  const { api, flow } = makeFlow();
  for (let i = 0; i < 21; i += 1) {
    await flow.handleMessage(message(ALICE, `پست ${i}`));
  }
  assert.match(lastSent(api).params.text, /کمی صبر کن/);
});
