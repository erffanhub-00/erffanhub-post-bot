import assert from 'node:assert/strict';
import test from 'node:test';
import { createService } from '../tgcloud/lib/service.js';
import {
  captionText,
  messageToDraft,
  readyTemplates,
  renderNormal,
  renderRich,
  validateContent,
} from '../tgcloud/lib/model.js';
import { fullGuideText, guideText } from '../tgcloud/lib/i18n.js';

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
      const old = tables.users.get(id)
        || { id, rate: {}, language: 'fa', createdAt: now };
      const row = { ...old, username, firstName, updatedAt: now };
      tables.users.set(id, row);
      return clone(row);
    },
    async getUser(id) {
      const row = tables.users.get(id);
      return row ? clone(row) : null;
    },
    async setUserLanguage(id, language) {
      tables.users.get(id).language = language;
      return clone(tables.users.get(id));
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
    deleteMedia: remove('media'),
    async findMediaByGroup(userId, groupId) {
      const row = tables.media.find(
        (r) => r.userId === userId && r.mediaGroupId === groupId,
      );
      return row ? clone(row) : null;
    },
    async listMediaByGroup(userId, groupId) {
      return clone(tables.media.filter(
        (r) => r.userId === userId && r.mediaGroupId === groupId,
      ));
    },
    async listMediaByPost(userId, postId) {
      return clone(tables.media.filter(
        (r) => r.userId === userId && r.postId === postId,
      ));
    },
    async listPostsByImportKey(userId, importKey) {
      return clone(tables.posts.filter(
        (r) => r.userId === userId && r.importKey === importKey,
      ));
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
    readyTemplates('fa').map((t) => t.name),
    ['فروش', 'خبر', 'کریپتو', 'دانلود', 'اطلاعیه'],
  );
  assert.deepEqual(
    readyTemplates('en').map((t) => t.name),
    ['Sale', 'News', 'Crypto', 'Download', 'Announcement'],
  );
  for (const template of [...readyTemplates('fa'), ...readyTemplates('en')]) {
    validateContent(template.content);
  }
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

const fwdChannel = (messageId) => ({
  forward_origin: {
    type: 'channel',
    chat: { id: -100777, type: 'channel', title: 'مبدأ', username: 'source_chan' },
    message_id: messageId,
    date: 1_700_000_000,
  },
});
const priv = (user, extra) => ({
  chat: { id: user.id, type: 'private' }, from: user, ...extra,
});

test('forwarded text keeps entities and buttons, drops attribution', async () => {
  const { api, service, user } = await setup();
  const text = 'عنوان مهم\n\nمتن با لینک و کد';
  const result = await service.handleMessage(priv(user, {
    ...fwdChannel(42),
    text,
    entities: [
      { type: 'bold', offset: 0, length: 5 },
      { type: 'text_link', offset: 17, length: 4, url: 'https://example.com' },
      { type: 'code', offset: 24, length: 2 },
      { type: 'hashtag', offset: 0, length: 5 },
    ],
    reply_markup: { inline_keyboard: [
      [
        { text: 'خرید', url: 'https://example.com/buy', style: 'success' },
        { text: 'کانال', url: 'http://t.me/source_chan', style: 'primary' },
      ],
      [
        { text: 'ثبت‌نام', callback_data: 'join:1', style: 'danger' },
        { text: 'کپی کد', copy_text: { text: 'OFF10' } },
        { text: 'برنامه', web_app: { url: 'https://example.com/app' } },
      ],
    ] },
  }));
  assert.equal(result.ok, true);
  assert.equal(result.post.source, 'فوروارد از @source_chan');
  assert.match(result.post.note, /نشان غیرفعال/);
  assert.match(result.post.note, /قابل استفاده نبود/);
  const blocks = result.post.content.blocks;
  assert.equal(blocks[0].text, text);
  assert.deepEqual(
    blocks[0].entities.map((e) => e.type),
    ['bold', 'text_link', 'code'],
  );
  assert.deepEqual(
    blocks[1].buttons.map((b) => [b.type, b.color]),
    [['url', 'green'], ['url', 'blue']],
  );
  assert.equal(blocks[1].buttons[1].value, 'https://t.me/source_chan');
  assert.deepEqual(
    blocks[2].buttons.map((b) => b.type),
    ['disabled', 'copy'],
  );
  const reply = api.calls.at(-1);
  assert.match(reply.params.text, /پیش‌نویس ساخته شد/);
  // Publishing sends a fresh message: no forward attribution.
  const { channel } = await service.dispatch(
    'addChannel', { channel: '@alpha' }, user,
  );
  const published = await service.dispatch('publish', {
    postId: result.post.id, channelIds: [channel.id],
  }, user);
  assert.equal(published.results[0].ok, true);
  const send = api.calls.filter((c) => c.method === 'sendMessage').at(-1);
  assert.equal(send.params.text, text);
  assert.equal(send.params.entities.length, 3);
  assert.equal('forward_origin' in send.params, false);
});

test('forwarded photo/video/document keep caption separate from text', async () => {
  const { api, service, user } = await setup();
  const photo = await service.handleMessage(priv(user, {
    ...fwdChannel(7),
    photo: [{ file_id: 'p-small' }, { file_id: 'p-big', file_unique_id: 'pu' }],
    caption: 'کپشن عکس',
    caption_entities: [{ type: 'italic', offset: 0, length: 4 }],
    reply_markup: { inline_keyboard: [[
      { text: 'دیدن', url: 'https://example.com', style: 'primary' },
    ]] },
  }));
  assert.equal(photo.post.content.caption.text, 'کپشن عکس');
  assert.equal(photo.post.content.caption.entities[0].type, 'italic');
  assert.equal(
    photo.post.content.blocks.some((b) => b.type === 'text'), false,
  );
  assert.equal(photo.post.content.media.items[0].fileId, 'p-big');
  assert.ok(photo.post.content.media.items[0].mediaId);

  const video = await service.handleMessage(priv(user, {
    ...fwdChannel(8),
    video: { file_id: 'v1', file_unique_id: 'vu', file_name: 'clip.mp4' },
    caption: 'کپشن ویدیو',
  }));
  assert.equal(video.post.content.media.items[0].kind, 'video');
  assert.equal(captionText(video.post.content), 'کپشن ویدیو');

  const doc = await service.handleMessage(priv(user, {
    document: { file_id: 'd1', file_unique_id: 'du', file_name: 'file.pdf' },
  }));
  assert.equal(doc.post.content.media.items[0].kind, 'document');
  assert.equal(doc.post.title, 'file.pdf');

  const { channel } = await service.dispatch(
    'addChannel', { channel: '@alpha' }, user,
  );
  await service.dispatch('publish', {
    postId: photo.post.id, channelIds: [channel.id],
  }, user);
  const send = api.calls.find((c) => c.method === 'sendPhoto');
  assert.equal(send.params.caption, 'کپشن عکس');
  assert.equal(send.params.caption_entities[0].type, 'italic');
  assert.equal(send.params.reply_markup.inline_keyboard[0][0].style, 'primary');
});

test('album forwards collect into one draft, caption from any item', async () => {
  const { api, service, user } = await setup();
  const item = (n, extra = {}) => priv(user, {
    ...fwdChannel(100 + n),
    media_group_id: 'album-1',
    photo: [{ file_id: `a${n}`, file_unique_id: `au${n}` }],
    ...extra,
  });
  const first = await service.handleMessage(item(1));
  const second = await service.handleMessage(item(2, {
    caption: 'کپشن آلبوم',
    caption_entities: [{ type: 'bold', offset: 0, length: 4 }],
  }));
  const third = await service.handleMessage(item(3));
  assert.equal(second.appended, true);
  assert.equal(third.appended, true);
  assert.equal(second.post.id, first.post.id);
  const boot = await service.dispatch('bootstrap', {}, user);
  assert.equal(boot.posts.length, 1);
  const post = boot.posts[0];
  assert.equal(post.content.media.mode, 'album');
  assert.deepEqual(
    post.content.media.items.map((i) => i.fileId),
    ['a1', 'a2', 'a3'],
  );
  assert.equal(post.content.caption.text, 'کپشن آلبوم');
  assert.equal(boot.media.length, 3);
  assert.ok(boot.media.every((m) => m.postId === post.id));
  // One confirmation only.
  const replies = api.calls.filter(
    (c) => c.method === 'sendMessage' && /پیش‌نویس/.test(c.params.text),
  );
  assert.equal(replies.length, 1);
});

test('duplicate forward makes a separate draft; users stay isolated', async () => {
  const { service, user } = await setup();
  const albumItem = (who, n) => priv(who, {
    ...fwdChannel(200 + n),
    media_group_id: 'album-dup',
    photo: [{ file_id: `d${n}`, file_unique_id: `du${n}` }],
    ...(n === 1 ? { caption: 'آلبوم' } : {}),
  });
  await service.handleMessage(albumItem(user, 1));
  await service.handleMessage(albumItem(user, 2));
  // Same album forwarded again: same group id and origin ids.
  await service.handleMessage(albumItem(user, 1));
  await service.handleMessage(albumItem(user, 2));
  let boot = await service.dispatch('bootstrap', {}, user);
  assert.equal(boot.posts.length, 2);
  assert.ok(boot.posts.every(
    (p) => p.content.media.items.length === 2,
  ));
  assert.notEqual(boot.posts[0].id, boot.posts[1].id);

  const other = { id: 2, username: 'other' };
  await service.handleMessage(priv(other, {
    ...fwdChannel(300), text: 'پست کاربر دوم',
  }));
  boot = await service.dispatch('bootstrap', {}, user);
  assert.equal(boot.posts.length, 2);
  const otherBoot = await service.dispatch('bootstrap', {}, other);
  assert.equal(otherBoot.posts.length, 1);
  assert.equal(otherBoot.media.length, 0);
  await assert.rejects(service.dispatch(
    'deleteMedia', { mediaId: boot.media[0].id }, other,
  ));
});

test('plain text/media become drafts; unsupported kinds get a clear reply', async () => {
  const { api, service, user } = await setup();
  const text = await service.handleMessage(priv(user, {
    text: 'متن خودم\n\nبدنه',
  }));
  assert.equal(text.post.title, 'متن خودم');
  assert.equal(text.post.source, null);
  const gif = await service.handleMessage(priv(user, {
    animation: { file_id: 'g1', file_unique_id: 'gu', file_name: 'x.gif' },
    caption: 'گیف',
  }));
  assert.equal(gif.post.content.media.items[0].kind, 'animation');
  const sticker = await service.handleMessage(priv(user, {
    sticker: { file_id: 's1' },
  }));
  assert.equal(sticker.ok, false);
  assert.match(api.calls.at(-1).params.text, /نمی‌توانم به پست تبدیل کنم/);
  assert.equal(messageToDraft({ poll: { question: '؟' } }), null);
});

test('media delete/detach and draft delete do not break other posts', async () => {
  const { service, user } = await setup();
  const imported = await service.handleMessage(priv(user, {
    ...fwdChannel(55),
    photo: [{ file_id: 'keep', file_unique_id: 'ku' }],
    caption: 'کپشن مهم',
  }));
  const mediaId = imported.media.id;
  // Another post attaches the same inbox item.
  const other = await service.dispatch('savePost', {
    title: 'دومی',
    content: {
      blocks: [{ type: 'row', buttons: [
        { text: 'لینک', type: 'url', value: 'https://example.com', color: 'green' },
      ] }],
      caption: { text: 'کپشن دومی' },
      media: { mode: 'single', albumButtons: 'followup',
        items: [{ kind: 'photo', mediaId }] },
    },
  }, user);
  await service.dispatch('deleteMedia', { mediaId }, user);
  const boot = await service.dispatch('bootstrap', {}, user);
  assert.equal(boot.media.length, 0);
  const own = boot.posts.find((p) => p.id === imported.post.id);
  // Consistent semantics: every post keeps its file snapshot,
  // only the inbox row and reference are gone.
  assert.equal(own.content.media.items.length, 1);
  assert.equal(own.content.media.items[0].fileId, 'keep');
  assert.equal(own.content.media.items[0].mediaId, null);
  assert.equal(own.content.caption.text, 'کپشن مهم');
  const kept = boot.posts.find((p) => p.id === other.post.id);
  assert.equal(kept.content.media.items[0].fileId, 'keep');
  assert.equal(kept.content.media.items[0].mediaId, null);

  // Deleting a draft removes its imported media from the inbox.
  const again = await service.handleMessage(priv(user, {
    photo: [{ file_id: 'gone', file_unique_id: 'gu2' }],
  }));
  await service.dispatch('deleteDraft', { postId: again.post.id }, user);
  const after = await service.dispatch('bootstrap', {}, user);
  assert.equal(after.media.length, 0);
  assert.equal(after.posts.some((p) => p.id === again.post.id), false);
});

test('caption/text mixing is rejected; legacy caption still renders', () => {
  assert.throws(() => validateContent({
    blocks: [{ type: 'text', text: 'متن جدا' }],
    caption: { text: 'کپشن' },
    media: { mode: 'single', albumButtons: 'followup',
      items: [{ kind: 'photo', fileId: 'f' }] },
  }), /قاطی/);
  const legacy = validateContent({
    blocks: [
      { type: 'text', text: 'کپشن قدیمی', entities: [
        { type: 'bold', offset: 0, length: 4 }] },
      { type: 'row', buttons: [
        { text: 'لینک', type: 'url', value: 'https://example.com', color: 'green' }] },
    ],
    media: { mode: 'single', albumButtons: 'followup',
      items: [{ kind: 'photo', fileId: 'f' }] },
  });
  const rendered = renderNormal(legacy);
  assert.equal(rendered.text, 'کپشن قدیمی');
  assert.equal(rendered.entities[0].type, 'bold');
  // Hashtag block may stay separate under a caption.
  const withTag = validateContent({
    blocks: [{ type: 'text', text: '#Tools@erffan_hub' }],
    caption: { text: 'کپشن' },
    media: { mode: 'single', albumButtons: 'followup',
      items: [{ kind: 'photo', fileId: 'f' }] },
  });
  assert.deepEqual(withTag.hashtags, { tags: ['Tools'], appendChannel: true });
  assert.equal(captionText(withTag, '@erffan_hub'), 'کپشن\n\n#Tools@erffan_hub');
  assert.equal(captionText(withTag), 'کپشن\n\n#Tools');
});

test('guide covers every job; /help and guide button send it', async () => {
  const { api, service, user } = await setup();
  for (const phrase of [
    'افزودن کانال', 'ساخت پست', 'دکمه و رنگ', 'فوروارد',
    'محتوای محافظت‌شده', 'رسانه، آلبوم و کپشن', 'قالب‌ها',
    'انتشار در چند کانال', 'ویرایش یا حذف پست منتشرشده',
  ]) {
    assert.match(fullGuideText(), new RegExp(phrase));
  }
  assert.match(guideText(), /فورواردش کن/);
  assert.ok(fullGuideText().length < 4096);
  await service.handleMessage(priv(user, { text: '/help' }));
  assert.match(api.calls.at(-1).params.text, /راهنمای پیام‌ساز/);
  await service.handleMessage(priv(user, { text: '/start' }));
  const start = api.calls.at(-1);
  assert.match(start.params.text, /سلام/);
  assert.equal(
    start.params.reply_markup.inline_keyboard[1][0].callback_data,
    'guide',
  );
  const viaButton = await service.handleCallback({
    id: 'q9', data: 'guide', from: user,
  });
  assert.equal(viaButton.ok, true);
  assert.match(api.calls.at(-1).params.text, /راهنمای پیام‌ساز/);
});

test('deleted items never come back in bootstrap', async () => {
  const { service, store, user } = await setup();
  const { channel } = await service.dispatch(
    'addChannel', { channel: '@alpha' }, user,
  );
  const { post } = await service.dispatch(
    'savePost', { title: 'حذفی', content: content() }, user,
  );
  const published = await service.dispatch('publish', {
    postId: post.id, channelIds: [channel.id],
  }, user);
  const pubId = published.results[0].publicationId;
  const deleted = await service.dispatch(
    'deletePublication', { publicationId: pubId }, user,
  );
  assert.equal(deleted.ok, true);
  assert.equal(deleted.post.status, 'draft'); // back to draft, deletable
  let boot = await service.dispatch('bootstrap', {}, user);
  assert.equal(boot.publications.length, 0);
  assert.equal(store.tables.publications.length, 0); // row really gone
  // A legacy 'deleted' row is purged and never returned.
  store.tables.publications.push({
    id: 4242, userId: user.id, postId: post.id, channelId: channel.id,
    chatId: -1005, messageId: 5, form: 'text', content: content(),
    status: 'deleted', publishedAt: 1, updatedAt: 1,
  });
  boot = await service.dispatch('bootstrap', {}, user);
  assert.equal(boot.publications.length, 0);
  assert.equal(store.tables.publications.length, 0);
  // Draft delete removes the post and its media/publications.
  await service.dispatch('deleteDraft', { postId: post.id }, user);
  boot = await service.dispatch('bootstrap', {}, user);
  assert.equal(boot.posts.length, 0);
  // Template and channel deletes are gone from bootstrap too.
  const { template } = await service.dispatch(
    'saveTemplate', { name: 'موقت', content: content() }, user,
  );
  await service.dispatch('deleteTemplate', { templateId: template.id }, user);
  await service.dispatch('removeChannel', { channelId: channel.id }, user);
  boot = await service.dispatch('bootstrap', {}, user);
  assert.equal(boot.templates.length, 0);
  assert.equal(boot.channels.length, 0);
});

test('language persists and localizes bot, templates and errors', async () => {
  const { api, service, user } = await setup();
  const switched = await service.dispatch(
    'setLanguage', { language: 'en' }, user,
  );
  assert.equal(switched.user.language, 'en');
  assert.equal(switched.readyTemplates[0].name, 'Sale');
  const boot = await service.dispatch('bootstrap', {}, user);
  assert.equal(boot.user.language, 'en');
  assert.equal(boot.readyTemplates[0].name, 'Sale');
  await service.handleMessage(priv(user, { text: '/start' }));
  const start = api.calls.at(-1);
  assert.match(start.params.text, /Hi 👋/);
  assert.match(
    start.params.reply_markup.inline_keyboard[0][0].text,
    /Open post builder/,
  );
  await service.handleMessage(priv(user, { text: '/help' }));
  assert.match(api.calls.at(-1).params.text, /Channel post builder guide/);
  assert.ok(fullGuideText('en').length < 4096);
  assert.match(guideText('en'), /Forward it to me/);
  // Errors come back in English too.
  await assert.rejects(
    service.dispatch('addChannel', { channel: '@gammaaa' }, user),
    /creator or an admin/,
  );
  await assert.rejects(
    service.dispatch('savePost', {
      title: 'x',
      content: { blocks: [{ type: 'row', buttons: [
        { text: 'a', type: 'url', value: 'http://x.com', color: 'green' }] }] },
    }, user),
    /invalid/,
  );
  // Forward import notes/source are English.
  const draft = messageToDraft({
    message_id: 5,
    forward_origin: {
      type: 'channel', chat: { id: -1009, username: 'src' }, message_id: 3,
    },
    text: 'Hello',
    reply_markup: { inline_keyboard: [[
      { text: 'Join', callback_data: 'x' },
    ]] },
  }, 'en');
  assert.match(draft.source, /Forwarded from @src/);
  assert.match(draft.note, /original bot/);
  // Back to Persian.
  await service.dispatch('setLanguage', { language: 'fa' }, user);
  await service.handleMessage(priv(user, { text: '/start' }));
  assert.match(api.calls.at(-1).params.text, /سلام/);
});

test('batch delete removes album and free media in one call', async () => {
  const { store, service, user } = await setup();
  await service.dispatch('bootstrap', {}, user);
  // Album of two + one free item sitting in the inbox.
  const a = await store.insertMedia({ userId: 1, kind: 'photo',
    fileId: 'a', mediaGroupId: 'alb', postId: null, createdAt: 1 });
  const b = await store.insertMedia({ userId: 1, kind: 'photo',
    fileId: 'b', mediaGroupId: 'alb', postId: null, createdAt: 2 });
  const free = await store.insertMedia({ userId: 1, kind: 'document',
    fileId: 'free', mediaGroupId: null, postId: null, createdAt: 3 });
  const keep = await store.insertMedia({ userId: 1, kind: 'photo',
    fileId: 'keep2', mediaGroupId: null, postId: null, createdAt: 4 });
  const res = await service.dispatch('deleteMedia',
    { mediaIds: [a.id, b.id, free.id] }, user);
  assert.deepEqual(res.mediaIds, [a.id, b.id, free.id]);
  const boot = await service.dispatch('bootstrap', {}, user);
  assert.deepEqual(boot.media.map((m) => m.id), [keep.id]);
  // Unknown id in a batch deletes nothing.
  await assert.rejects(
    service.dispatch('deleteMedia', { mediaIds: [keep.id, 424242] }, user),
    /پیدا نشد|not found/i,
  );
  const after = await service.dispatch('bootstrap', {}, user);
  assert.deepEqual(after.media.map((m) => m.id), [keep.id]);
});


test('hashtags are editable, append per channel, private stays plain', async () => {
  const { api, service, store, user } = await setup();
  // Custom tags: # optional, dedupe, spaces split, bad rejected.
  const custom = validateContent({
    blocks: [{ type: 'text', text: 'متن' }],
    hashtags: { tags: ['#Mine', 'mine', 'خبر تازه', 'Tools@other_chan'], appendChannel: true },
    media: { mode: 'none', items: [] },
  });
  assert.deepEqual(custom.hashtags.tags, ['Mine', 'خبر', 'تازه', 'Tools@other_chan']);
  assert.throws(() => validateContent({
    blocks: [{ type: 'text', text: 'متن' }],
    hashtags: { tags: ['bad-tag!'], appendChannel: false },
    media: { mode: 'none', items: [] },
  }), /هشتگ/);
  // Toggle off renders plain; on renders that channel's id.
  const off = validateContent({ ...custom, hashtags: { tags: ['Mine'], appendChannel: false } });
  assert.equal(renderNormal(off, null, '@alpha').text, 'متن\n\n#Mine');
  assert.equal(renderNormal(custom, null, '@alpha').text,
    'متن\n\n#Mine@alpha #خبر@alpha #تازه@alpha #Tools@other_chan');
  assert.equal(renderNormal(custom, null, null).text,
    'متن\n\n#Mine #خبر #تازه #Tools@other_chan');

  // Multi-channel publish: each copy gets its own channel id;
  // a private channel without username gets plain tags.
  const a = await service.dispatch('addChannel', { channel: '@alpha' }, user);
  const b = await service.dispatch('addChannel', { channel: '@betaaa' }, user);
  const priv = await store.insertChannel({
    userId: 1, chatId: -1009, username: null, title: 'خصوصی', createdAt: 1,
  });
  api.admins.set('-1009:1', 'creator');
  api.admins.set('-1009:999', 'administrator');
  const { post } = await service.dispatch('savePost', {
    title: 'تگ',
    content: {
      blocks: [{ type: 'text', text: 'پست تگ‌دار' }],
      hashtags: { tags: ['Custom'], appendChannel: true },
      media: { mode: 'none', items: [] },
    },
  }, user);
  const published = await service.dispatch('publish', {
    postId: post.id,
    channelIds: [a.channel.id, b.channel.id, priv.id],
  }, user);
  assert.ok(published.results.every((r) => r.ok));
  const texts = api.calls.filter((c) => c.method === 'sendMessage')
    .map((c) => c.params.text);
  assert.deepEqual(texts, [
    'پست تگ‌دار\n\n#Custom@alpha',
    'پست تگ‌دار\n\n#Custom@betaaa',
    'پست تگ‌دار\n\n#Custom',
  ]);

  // Edit tags + toggle off applies plain tags to every channel.
  await service.dispatch('applyEdits', {
    postId: post.id,
    title: 'تگ',
    content: {
      blocks: [{ type: 'text', text: 'پست تگ‌دار' }],
      hashtags: { tags: ['Edited'], appendChannel: false },
      media: { mode: 'none', items: [] },
    },
    publicationIds: published.publications.map((pub) => pub.id),
  }, user);
  const edits = api.calls.filter((c) => c.method === 'editMessageText')
    .map((c) => c.params.text);
  assert.deepEqual(edits, Array(3).fill('پست تگ‌دار\n\n#Edited'));

  // Caption hashtags follow the same rule on media posts.
  const mediaPost = await service.dispatch('savePost', {
    title: 'عکس',
    content: {
      blocks: [],
      caption: { text: 'کپشن عکس' },
      hashtags: { tags: ['Photo'], appendChannel: true },
      media: { mode: 'single', albumButtons: 'followup',
        items: [{ kind: 'photo', fileId: 'ph1' }] },
    },
  }, user);
  await service.dispatch('publish', {
    postId: mediaPost.post.id, channelIds: [a.channel.id],
  }, user);
  assert.equal(api.calls.at(-1).method, 'sendPhoto');
  assert.equal(api.calls.at(-1).params.caption, 'کپشن عکس\n\n#Photo@alpha');

  // Template roundtrip keeps tags and the toggle.
  const { template } = await service.dispatch('saveTemplate', {
    name: 'قالب تگ‌دار',
    content: {
      blocks: [{ type: 'text', text: 'قالب' }],
      hashtags: { tags: ['Mine'], appendChannel: true },
      media: { mode: 'none', items: [] },
    },
  }, user);
  assert.deepEqual(template.content.hashtags,
    { tags: ['Mine'], appendChannel: true });

  // Forwarded hashtags lift into the editable field.
  const draft = messageToDraft({
    text: 'پست دیگران\n\n#Old@src_chan #خبر',
    forward_origin: {
      type: 'channel',
      chat: { id: -1001, username: 'src_chan', title: 'S' },
      message_id: 7,
    },
  });
  assert.deepEqual(draft.content.hashtags,
    { tags: ['Old', 'خبر'], appendChannel: true });
  assert.equal(draft.content.blocks[0].text, 'پست دیگران');
});
