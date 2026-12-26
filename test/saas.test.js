import assert from 'node:assert/strict';
import test from 'node:test';
import { createService } from '../tgcloud/lib/service.js';
import {
  READY_TEMPLATES,
  renderRich,
  validateContent,
} from '../tgcloud/lib/model.js';

const clone = (v) => JSON.parse(JSON.stringify(v));

function fakeStore() {
  const tables = {
    users: new Map(), channels: [], posts: [], publications: [],
    templates: [], media: [],
  };
  let seq = 0;
  const insert = (table) => async (values) => {
    const row = { id: ++seq, ...clone(values) };
    tables[table].push(row);
    return clone(row);
  };
  const update = (table) => async (userId, id, patch) => {
    const row = tables[table].find((r) => r.id === id && r.userId === userId);
    if (!row) return null;
    Object.assign(row, clone(patch));
    return clone(row);
  };
  const remove = (table) => async (userId, id) => {
    tables[table] = tables[table].filter(
      (r) => !(r.id === id && r.userId === userId),
    );
  };
  const list = (table) => async (userId) =>
    clone(tables[table].filter((r) => r.userId === userId));
  const get = (table) => async (userId, id) => {
    const row = tables[table].find((r) => r.id === id && r.userId === userId);
    return row ? clone(row) : null;
  };
  return {
    tables,
    async upsertUser({ id, username, firstName, now }) {
      const old = tables.users.get(id) || { id, rate: {}, createdAt: now };
      const row = { ...old, username, firstName, updatedAt: now };
      tables.users.set(id, row);
      return clone(row);
    },
    async getUserRate(id) { return clone(tables.users.get(id)?.rate || {}); },
    async setUserRate(id, rate) { tables.users.get(id).rate = clone(rate); },
    listChannels: list('channels'), getChannel: get('channels'),
    async findChannelByChat(userId, chatId) {
      const row = tables.channels.find(
        (r) => r.userId === userId && r.chatId === chatId,
      );
      return row ? clone(row) : null;
    },
    insertChannel: insert('channels'), updateChannel: update('channels'),
    deleteChannel: remove('channels'),
    listPosts: list('posts'), getPost: get('posts'),
    insertPost: insert('posts'), updatePost: update('posts'),
    deletePost: remove('posts'),
    listPublications: list('publications'),
    getPublication: get('publications'),
    async getPublicationById(id) {
      const row = tables.publications.find((r) => r.id === id);
      return row ? clone(row) : null;
    },
    insertPublication: insert('publications'),
    updatePublication: update('publications'),
    deletePublicationRow: remove('publications'),
    listTemplates: list('templates'), getTemplate: get('templates'),
    insertTemplate: insert('templates'), updateTemplate: update('templates'),
    deleteTemplate: remove('templates'),
    listMedia: list('media'), getMedia: get('media'),
    insertMedia: insert('media'),
    async findMediaByGroup(userId, groupId) {
      const row = tables.media.find(
        (r) => r.userId === userId && r.mediaGroupId === groupId,
      );
      return row ? clone(row) : null;
    },
  };
}

function fakeApi() {
  const calls = [];
  let messageId = 100;
  const admins = new Map(); // `${chatId}:${userId}` -> status
  const api = {
    calls, admins,
    async getMe() { return { id: 999, username: 'erffanhub_post_bot' }; },
    async getChat({ chat_id }) {
      const name = String(chat_id).replace('@', '');
      return { id: -1000 - name.length, type: 'channel', title: name, username: name };
    },
    async getChatMember({ chat_id, user_id }) {
      const status = admins.get(`${chat_id}:${user_id}`) || 'member';
      return { status, can_post_messages: status !== 'member' };
    },
  };
  for (const method of [
    'sendMessage', 'sendRichMessage', 'sendPhoto', 'sendVideo',
    'sendDocument', 'sendAnimation', 'editMessageText',
    'editMessageCaption', 'editMessageMedia', 'editMessageReplyMarkup',
    'deleteMessage', 'answerCallbackQuery',
  ]) {
    api[method] = async (params) => {
      calls.push({ method, params: clone(params) });
      return { message_id: ++messageId };
    };
  }
  api.sendMediaGroup = async (params) => {
    calls.push({ method: 'sendMediaGroup', params: clone(params) });
    return params.media.map(() => ({ message_id: ++messageId }));
  };
  return api;
}

const content = (extra = {}) => ({
  blocks: [
    { type: 'text', text: 'عنوان\n\nمتن پست' },
    { type: 'row', buttons: [
      { text: 'کانال', type: 'url', value: 'https://t.me/erffan_hub', color: 'green' },
      { text: 'ثبت', type: 'callback', value: 'joined', color: 'blue' },
    ] },
    { type: 'text', text: '#Tools@erffan_hub' },
  ],
  media: { mode: 'none', items: [], albumButtons: 'followup' },
  ...extra,
});

async function setup() {
  const store = fakeStore();
  const api = fakeApi();
  const service = createService({ api, store, now: () => 1_700_000_000_000 });
  const user = { id: 1, username: 'erfan', first_name: 'Erfan' };
  // Bot + user are admins of the two test channels (ids from getChat).
  for (const chatId of [-1005, -1006]) {
    api.admins.set(`${chatId}:1`, 'creator');
    api.admins.set(`${chatId}:999`, 'administrator');
  }
  return { store, api, service, user };
}

test('ready templates validate and cover the five kinds', () => {
  assert.deepEqual(
    READY_TEMPLATES.map((t) => t.name),
    ['فروش', 'خبر', 'کریپتو', 'دانلود', 'اطلاعیه'],
  );
  for (const template of READY_TEMPLATES) validateContent(template.content);
});

test('validation blocks bad urls, oversize and media middle buttons', () => {
  const bad = content();
  bad.blocks[1].buttons[0].value = 'http://example.com';
  assert.throws(() => validateContent(bad), /https/);
  const media = content({
    blocks: [...content().blocks, { type: 'text', text: 'متن بعد از دکمه' }],
    media: { mode: 'single', albumButtons: 'followup',
      items: [{ kind: 'photo', fileId: 'f1' }] },
  });
  assert.throws(() => validateContent(media), /رسانه|وسط/);
});

test('rich rendering escapes user html', () => {
  const rich = renderRich(validateContent({
    blocks: [
      { type: 'text', text: '<b>سلام</b>' },
      { type: 'row', buttons: [
        { text: 'x', type: 'url', value: 'https://example.com', color: 'green' }] },
      { type: 'text', text: 'پایان' },
    ],
    media: { mode: 'none', items: [] },
  }));
  assert.match(JSON.stringify(rich), /&lt;b&gt;/);
});

test('multi-channel publish, callback answer, edit all and delete', async () => {
  const { api, service, user } = await setup();
  const a = await service.dispatch('addChannel', { channel: '@alpha' }, user);
  const b = await service.dispatch('addChannel', { channel: '@betaaa' }, user);
  const { post } = await service.dispatch(
    'savePost', { title: 'تست', content: content() }, user,
  );
  const published = await service.dispatch('publish', {
    postId: post.id, channelIds: [a.channel.id, b.channel.id],
  }, user);
  assert.equal(published.results.filter((r) => r.ok).length, 2);
  const sends = api.calls.filter((c) => c.method === 'sendMessage');
  assert.equal(sends.length, 2);
  const callback = sends[0].params.reply_markup.inline_keyboard[0][1];
  assert.match(callback.callback_data, /^clk:\d+:1$/);

  const click = await service.handleCallback({
    id: 'q1', data: callback.callback_data, from: { id: 77 },
  });
  assert.equal(click.ok, true);
  const boot = await service.dispatch('bootstrap', {}, user);
  assert.equal('stats' in boot, false); // click stats removed

  const pubId = published.results[0].publicationId;
  const edited = await service.dispatch('applyEdits', {
    postId: post.id, title: 'تست',
    content: content({ blocks: [
      { type: 'text', text: 'متن ویرایش‌شده' },
      { type: 'row', buttons: [
        { text: 'کانال', type: 'url', value: 'https://t.me/erffan_hub', color: 'green' }] },
    ] }),
    publicationIds: published.results.map((r) => r.publicationId),
  }, user);
  assert.equal(edited.results.filter((r) => r.ok).length, 2);
  assert.equal(api.calls.filter((c) => c.method === 'editMessageText').length, 2);
  await service.dispatch('deletePublication', { publicationId: pubId }, user);
  assert.ok(api.calls.some((c) => c.method === 'deleteMessage'));
});

test('ownership and per-user isolation are enforced', async () => {
  const { service, user } = await setup();
  await assert.rejects(
    service.dispatch('addChannel', { channel: '@gammaaa' }, user),
    /سازنده یا ادمین/,
  );
  const { channel } = await service.dispatch(
    'addChannel', { channel: '@alpha' }, user,
  );
  const { post } = await service.dispatch(
    'savePost', { title: 'خصوصی', content: content() }, user,
  );
  const stranger = { id: 2, username: 'other' };
  const boot = await service.dispatch('bootstrap', {}, stranger);
  assert.equal(boot.channels.length, 0);
  assert.equal(boot.posts.length, 0);
  await assert.rejects(
    service.dispatch('publish', { postId: post.id, channelIds: [channel.id] }, stranger),
  );
  await assert.rejects(
    service.dispatch('savePost', { postId: post.id, title: 'x', content: content() }, stranger),
  );
});

test('media inbox, single media and album follow-up buttons', async () => {
  const { api, service, user } = await setup();
  await service.handleMessage({
    chat: { id: 1, type: 'private' }, from: user,
    photo: [{ file_id: 'small' }, { file_id: 'big', file_unique_id: 'u1' }],
  });
  await service.handleMessage({
    chat: { id: 1, type: 'private' }, from: user, media_group_id: 'g1',
    photo: [{ file_id: 'a1', file_unique_id: 'u2' }],
  });
  await service.handleMessage({
    chat: { id: 1, type: 'private' }, from: user, media_group_id: 'g1',
    photo: [{ file_id: 'a2', file_unique_id: 'u3' }],
  });
  const boot = await service.dispatch('bootstrap', {}, user);
  assert.equal(boot.media.length, 3);
  assert.equal(boot.media.find((m) => m.fileId === 'big').kind, 'photo');

  const { channel } = await service.dispatch(
    'addChannel', { channel: '@alpha' }, user,
  );
  const album = boot.media.filter((m) => m.mediaGroupId === 'g1');
  const { post } = await service.dispatch('savePost', {
    title: 'آلبوم',
    content: {
      blocks: [
        { type: 'text', text: 'کپشن آلبوم' },
        { type: 'row', buttons: [
          { text: 'لینک', type: 'url', value: 'https://example.com', color: 'green' }] },
      ],
      media: { mode: 'album', albumButtons: 'followup',
        items: album.map((m) => ({ kind: 'photo', mediaId: m.id, fileId: 'wrong' })) },
    },
  }, user);
  assert.deepEqual(
    post.content.media.items.map((i) => i.fileId).sort(), ['a1', 'a2'],
  );
  const result = await service.dispatch('publish', {
    postId: post.id, channelIds: [channel.id],
  }, user);
  assert.equal(result.results[0].ok, true);
  assert.ok(api.calls.some((c) => c.method === 'sendMediaGroup'));
  assert.ok(api.calls.some(
    (c) => c.method === 'sendMessage' && c.params.text === '👇',
  ));
});

test('personal templates and start guide web app button', async () => {
  const { api, service, user } = await setup();
  const { template } = await service.dispatch('saveTemplate', {
    name: 'قالب من', content: content(),
  }, user);
  const renamed = await service.dispatch('renameTemplate', {
    templateId: template.id, name: 'قالب فروش من',
  }, user);
  assert.equal(renamed.template.name, 'قالب فروش من');
  const copy = await service.dispatch('duplicateTemplate', {
    templateId: template.id,
  }, user);
  assert.match(copy.template.name, /کپی/);
  await service.dispatch('deleteTemplate', { templateId: copy.template.id }, user);
  const boot = await service.dispatch('bootstrap', {}, user);
  assert.equal(boot.templates.length, 1);
  assert.equal(boot.templates[0].id, template.id);
  assert.equal(boot.readyTemplates.length, 5);
  assert.ok(boot.readyTemplates.every((t) => t.icon && t.description && t.category));
  await service.handleMessage({
    chat: { id: 1, type: 'private' }, from: user, text: '/start',
  });
  const guide = api.calls.at(-1);
  assert.equal(guide.method, 'sendMessage');
  assert.match(
    guide.params.reply_markup.inline_keyboard[0][0].web_app.url,
    /tgcloud\.ai/,
  );
});
