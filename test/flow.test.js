import assert from 'node:assert/strict';
import test from 'node:test';

import { createFlow } from '../tgcloud/lib/flow.js';

const ALICE = 111;
const BOB = 222;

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
    editMessageReplyMarkup: record('editMessageReplyMarkup'),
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

async function setChannel(flow, user, channel) {
  await flow.handleCallback(callback(user, 'menu:channel-set'));
  await flow.handleMessage(message(user, channel));
}

// One button in mode A: add → color → placement (skipped for the
// first button, which gets its own row).
async function addButton(flow, user, input, color, place) {
  await flow.handleCallback(callback(user, 'wiz:add'));
  await flow.handleMessage(message(user, input));
  await flow.handleCallback(callback(user, `wiz:color:${color}`));
  if (place) {
    await flow.handleCallback(callback(user, `wiz:place:${place}`));
  }
}

test('public bot: a new user gets the menu, no setup code', async () => {
  const { api, flow } = makeFlow();
  await flow.handleMessage(message(ALICE, '/start'));
  assert.equal(api.calls.length, 2); // menu + delete /start
  assert.match(api.calls[0].params.text, /برای همه/);
  const labels = api.calls[0].params.reply_markup.inline_keyboard
    .flat()
    .map((b) => b.text);
  assert.ok(labels.some((t) => t.includes('متن آماده')));
  assert.ok(labels.some((t) => t.includes('حالت داخل متن')));
  assert.ok(labels.some((t) => t.includes('کانال من')));
});

test('group messages are ignored', async () => {
  const { api, flow } = makeFlow();
  await flow.handleMessage(message(ALICE, 'پست من', 'group'));
  assert.deepEqual(api.calls, []);
});

test('channel setup validates the username and stores it per user', async () => {
  const { api, store, flow } = makeFlow();
  await flow.handleCallback(callback(ALICE, 'menu:channel-set'));
  await flow.handleMessage(message(ALICE, 'not a channel!'));
  assert.equal(store.map.has(`user:${ALICE}:channel`), false);
  const error = api.calls.filter((c) => c.method === 'sendMessage').at(-1);
  assert.match(error.params.text, /درست نیست/);

  await flow.handleCallback(callback(ALICE, 'wiz:resume'));
  await flow.handleMessage(message(ALICE, 'https://t.me/alice_channel'));
  assert.equal(store.map.get(`user:${ALICE}:channel`), '@alice_channel');
});

test('first use asks for the channel, then continues into mode A', async () => {
  const { api, store, flow } = makeFlow();
  await flow.handleCallback(callback(ALICE, 'menu:ready'));
  const prompt = api.calls.filter((c) => c.method === 'sendMessage').at(-1);
  assert.match(prompt.params.text, /کانال تو کدام است/);
  await flow.handleMessage(message(ALICE, '@alice_channel'));
  const next = api.calls.filter((c) => c.method === 'sendMessage').at(-1);
  assert.match(next.params.text, /متن کامل و آماده پست/);
  assert.equal(JSON.parse(store.map.get(`user:${ALICE}:wizard`)).step, 'text');
});

test('mode A: free rows — any number, any mix, any color, then publish', async () => {
  const { api, store, flow } = makeFlow();
  await setChannel(flow, ALICE, '@alice_channel');
  api.calls.length = 0;

  await flow.handleCallback(callback(ALICE, 'menu:ready'));
  await flow.handleMessage(
    message(ALICE, 'عنوان پست\n\nمتن آماده و تمیز.\n#Tools@alice_channel'),
  );
  // Live preview appears at once, with build controls under it.
  const preview = api.calls.find(
    (c) => c.method === 'sendMessage' && c.params.text?.includes('عنوان پست'),
  );
  assert.ok(preview);
  const controls = api.calls.filter((c) => c.method === 'sendMessage').at(-1);
  const labels = controls.params.reply_markup.inline_keyboard
    .flat()
    .map((b) => b.text);
  assert.ok(labels.some((t) => t.includes('افزودن دکمه')));
  assert.ok(labels.some((t) => t.includes('تمام شد')));

  // Row 1: green + glass side by side. Row 2: blue alone.
  // Row 3: red + grey + another green — rows are fully free.
  await addButton(flow, ALICE, 'کانال | https://t.me/alice_channel', 'success');
  await addButton(flow, ALICE, 'سایت | https://example.com', 'glass', 'side');
  await addButton(flow, ALICE, 'گیت‌هاب | https://github.com/x', 'primary', 'row');
  await addButton(flow, ALICE, 'هشدار | https://example.com/w', 'danger', 'row');
  await addButton(flow, ALICE, 'آرشیو | https://example.com/a', 'grey', 'side');
  await addButton(flow, ALICE, 'ادامه | https://example.com/b', 'success', 'side');

  // The live preview keyboard was edited to match the rows exactly.
  const edits = api.calls.filter((c) => c.method === 'editMessageReplyMarkup');
  assert.ok(edits.length >= 5);
  assert.deepEqual(
    edits.at(-1).params.reply_markup.inline_keyboard.map((row) =>
      row.map((b) => b.text),
    ),
    [
      ['کانال', 'سایت'],
      ['گیت‌هاب'],
      ['هشدار', 'آرشیو', 'ادامه'],
    ],
  );

  await flow.handleCallback(callback(ALICE, 'wiz:buttons-done'));
  const draft = draftOf(store, ALICE);
  assert.equal(draft.text, 'عنوان پست\n\nمتن آماده و تمیز.\n#Tools@alice_channel');
  assert.deepEqual(
    draft.rows.map((row) => row.map((b) => [b.text, b.style ?? 'glass'])),
    [
      [
        ['کانال', 'success'],
        ['سایت', 'glass'],
      ],
      [['گیت‌هاب', 'primary']],
      [
        ['هشدار', 'danger'],
        ['آرشیو', 'glass'],
        ['ادامه', 'success'],
      ],
    ],
  );
  assert.equal(store.map.get(`user:${ALICE}:wizard`), '');

  api.calls.length = 0;
  await flow.handleCallback(callback(ALICE, 'publish'));
  const sent = api.calls.find(
    (c) => c.method === 'sendMessage' && c.params.chat_id === '@alice_channel',
  );
  assert.ok(sent);
  assert.deepEqual(
    sent.params.reply_markup.inline_keyboard.map((row) => row.length),
    [2, 1, 3],
  );
  assert.equal(store.map.get(`user:${ALICE}:draft`), '');
  const edit = api.calls.find((c) => c.method === 'editMessageText');
  assert.match(edit.params.text, /منتشر شد/);
  assert.match(
    edit.params.reply_markup.inline_keyboard[0][0].url,
    /^https:\/\/t\.me\/alice_channel\/\d+$/,
  );
});

test('mode A: delete last button updates rows and live preview', async () => {
  const { api, store, flow } = makeFlow();
  await setChannel(flow, ALICE, '@alice_channel');
  await flow.handleCallback(callback(ALICE, 'menu:ready'));
  await flow.handleMessage(message(ALICE, 'متن آماده'));
  await addButton(flow, ALICE, 'یک | https://example.com/1', 'success');
  await addButton(flow, ALICE, 'دو | https://example.com/2', 'primary', 'side');
  await addButton(flow, ALICE, 'سه | https://example.com/3', 'danger', 'row');
  await flow.handleCallback(callback(ALICE, 'wiz:delete-last'));
  await flow.handleCallback(callback(ALICE, 'wiz:delete-last'));
  const wizard = JSON.parse(store.map.get(`user:${ALICE}:wizard`));
  assert.deepEqual(
    wizard.rows.map((row) => row.map((b) => b.text)),
    [['یک']],
  );
  const edit = api.calls.filter((c) => c.method === 'editMessageReplyMarkup').at(-1);
  assert.deepEqual(
    edit.params.reply_markup.inline_keyboard.map((row) => row.map((b) => b.text)),
    [['یک']],
  );
  await flow.handleCallback(callback(ALICE, 'wiz:buttons-done'));
  assert.deepEqual(
    draftOf(store, ALICE).rows.map((row) => row.map((b) => b.text)),
    [['یک']],
  );
});

test('mode A without buttons goes straight to preview', async () => {
  const { store, flow } = makeFlow();
  await setChannel(flow, ALICE, '@alice_channel');
  await flow.handleCallback(callback(ALICE, 'menu:ready'));
  await flow.handleMessage(message(ALICE, 'فقط متن آماده'));
  await flow.handleCallback(callback(ALICE, 'wiz:buttons-done'));
  const draft = draftOf(store, ALICE);
  assert.equal(draft.text, 'فقط متن آماده');
  assert.deepEqual(draft.rows, []);
});

test('mode A bad button input errors and can resume', async () => {
  const { api, store, flow } = makeFlow();
  await setChannel(flow, ALICE, '@alice_channel');
  await flow.handleCallback(callback(ALICE, 'menu:ready'));
  await flow.handleMessage(message(ALICE, 'متن آماده'));
  await flow.handleCallback(callback(ALICE, 'wiz:add'));
  await flow.handleMessage(message(ALICE, 'سایت | example.com'));
  const error = api.calls.filter((c) => c.method === 'sendMessage').at(-1);
  assert.match(error.params.text, /درست نیست/);
  await flow.handleCallback(callback(ALICE, 'wiz:resume'));
  const prompt = api.calls.filter((c) => c.method === 'sendMessage').at(-1);
  assert.match(prompt.params.text, /قالب: متن دکمه/);
  assert.equal(JSON.parse(store.map.get(`user:${ALICE}:wizard`)).step, 'add');
});

test('mode B: inline pipe draft still works and publishes to own channel', async () => {
  const { api, store, flow } = makeFlow();
  await setChannel(flow, BOB, '@bob_channel');
  await flow.handleCallback(callback(BOB, 'menu:inline'));
  await flow.handleMessage(
    message(
      BOB,
      'عنوان\nسبز | کانال | https://t.me/bob_channel + آبی | سایت | https://example.com\n#Learn@bob_channel',
    ),
  );
  const draft = draftOf(store, BOB);
  assert.equal(draft.rows.length, 1);
  assert.deepEqual(
    draft.rows[0].map((b) => b.style),
    ['success', 'primary'],
  );
  // Buttons sit between title and hashtag: interleaved, so the
  // post publishes rich with the row in the middle.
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

test('per-user isolation: channels, drafts and wizards do not mix', async () => {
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

test('publish without a channel asks to register one and keeps the draft', async () => {
  const { api, store, flow } = makeFlow();
  await flow.handleMessage(message(ALICE, 'متن پست'));
  await flow.handleCallback(callback(ALICE, 'publish'));
  const prompt = api.calls.filter((c) => c.method === 'sendMessage').at(-1);
  assert.match(prompt.params.text, /کانال تو کدام است/);
  assert.equal(draftOf(store, ALICE).text, 'متن پست');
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
  const menu = api.calls.filter((c) => c.method === 'sendMessage').at(-1);
  assert.match(menu.params.text, /پست‌ساز کانال/);
});

test('wizard cancel clears state and returns to the menu', async () => {
  const { store, flow } = makeFlow();
  await setChannel(flow, ALICE, '@alice_channel');
  await flow.handleCallback(callback(ALICE, 'menu:ready'));
  await flow.handleMessage(message(ALICE, 'متن آماده'));
  await flow.handleCallback(callback(ALICE, 'wiz:cancel'));
  assert.equal(store.map.get(`user:${ALICE}:wizard`), '');
});

test('edit returns the full draft; resending replaces the preview', async () => {
  const { api, store, flow } = makeFlow();
  await setChannel(flow, ALICE, '@alice_channel');
  await flow.handleMessage(
    message(ALICE, 'عنوان\nسبز | کانال | https://t.me/alice_channel\n#Tools@alice_channel'),
  );
  const first = draftOf(store, ALICE);
  await flow.handleCallback(callback(ALICE, 'edit'));
  const editMsg = api.calls.filter((c) => c.method === 'sendMessage').at(-1);
  assert.match(editMsg.params.text, /<pre>عنوان/);
  assert.match(editMsg.params.text, /سبز \| کانال/);
  assert.equal(editMsg.params.parse_mode, 'HTML');
  assert.equal(
    editMsg.params.reply_markup.inline_keyboard[0][0].url,
    'https://erffanhub-00.github.io/erffanhub-post-bot/',
  );
  await flow.handleMessage(
    message(ALICE, 'عنوان تازه\nسبز | کانال | https://t.me/alice_channel\n#Tools@alice_channel'),
  );
  const second = draftOf(store, ALICE);
  assert.match(second.text, /عنوان تازه/);
  assert.notEqual(second.previewId, first.previewId);
  const deleted = api.calls.filter((c) => c.method === 'deleteMessage')
    .map((c) => c.params.message_id);
  assert.ok(deleted.includes(first.previewId));
});

test('site output sets the channel automatically, then previews', async () => {
  const { store, flow } = makeFlow();
  await flow.handleMessage(
    message(ALICE, 'کانال: @alice_channel\n\nعنوان\nسبز | کانال | https://t.me/alice_channel\n#Tools@alice_channel'),
  );
  assert.equal(store.map.get(`user:${ALICE}:channel`), '@alice_channel');
  assert.match(draftOf(store, ALICE).text, /عنوان/);
  await flow.handleCallback(callback(ALICE, 'publish'));
});


test('security: a stranger cannot set or publish to someone else\'s channel', async () => {
  const { api, store, flow } = makeFlow();
  api.getChatMember = async (params) => {
    api.calls.push({ method: 'getChatMember', params });
    return { status: 'member' };
  };
  // Via site-output channel directive.
  await flow.handleMessage(
    message(BOB, 'کانال: @alice_channel\n\nپست جعلی\nسبز | x | https://example.com'),
  );
  assert.equal(store.map.has(`user:${BOB}:channel`), false);
  assert.equal(store.map.has(`user:${BOB}:draft`), false);
  const error = api.calls.filter((c) => c.method === 'sendMessage').at(-1);
  assert.match(error.params.text, /فقط سازنده یا ادمین/);
  // Via کانال من wizard.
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
  assert.equal(draftOf(store, ALICE).text, 'متن پست'); // draft kept
});

test('security: callbacks outside private chat are ignored', async () => {
  const { api, store, flow } = makeFlow();
  await setChannel(flow, ALICE, '@alice_channel');
  await flow.handleMessage(message(ALICE, 'متن پست'));
  api.calls.length = 0;
  // A tap on the published channel post / in a group.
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
  // Only harmless toasts; no publish/cancel happened.
  assert.ok(api.calls.every((c) => c.method === 'answerCallbackQuery'));
  assert.equal(draftOf(store, ALICE).text, 'متن پست');
});

test('security: draft rate limit stops flooding', async () => {
  const { api, flow } = makeFlow();
  for (let i = 0; i < 21; i += 1) {
    await flow.handleMessage(message(ALICE, `پست ${i}`));
  }
  const last = api.calls.filter((c) => c.method === 'sendMessage').at(-1);
  assert.match(last.params.text, /کمی صبر کن/);
});
