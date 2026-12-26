import { table, integer, text, json, index, uniqueIndex } from 'sdk/db';

// SaaS schema. No foreign keys on the platform: integrity is
// enforced in lib/service.js, and every query is scoped by
// userId. Timestamps are unix milliseconds. Content is the
// canonical JSON from lib/model.js validateContent().

export const users = table('users', {
  id: integer('id').primaryKey(), // Telegram user id
  username: text('username'),
  firstName: text('first_name'),
  language: text('language').default('fa'), // 'fa' | 'en'
  rate: json('rate'), // { kind: [timestamps] } sliding windows
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const channels = table(
  'channels',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id').notNull(),
    chatId: integer('chat_id').notNull(),
    username: text('username'),
    title: text('title'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({
    userIdx: index('idx_channels_user').on(t.userId),
    userChatIdx: uniqueIndex('uidx_channels_user_chat').on(t.userId, t.chatId),
  }),
);

export const posts = table(
  'posts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id').notNull(),
    title: text('title').notNull(),
    content: json('content').notNull(),
    status: text('status').notNull().default('draft'),
    source: text('source'), // e.g. «فوروارد از @channel»
    note: text('note'), // import notes (dropped/converted buttons)
    importKey: text('import_key'), // album group being collected
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    publishedAt: integer('published_at'),
  },
  (t) => ({
    userUpdatedIdx: index('idx_posts_user_updated').on(t.userId, t.updatedAt),
    importIdx: index('idx_posts_import').on(t.userId, t.importKey),
  }),
);

// One row per (post, channel) actually published. Content is a
// snapshot of what is live in the channel right now; the chat
// id/title are snapshotted too, so removing a channel from the
// list never orphans its publications.
export const publications = table(
  'publications',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id').notNull(),
    postId: integer('post_id').notNull(),
    channelId: integer('channel_id').notNull(),
    chatId: integer('chat_id').notNull(),
    channelUsername: text('channel_username'),
    channelTitle: text('channel_title'),
    messageId: integer('message_id').notNull().default(0),
    followupMessageId: integer('followup_message_id'),
    mediaMessageIds: json('media_message_ids'),
    form: text('form').notNull(), // text|rich|photo|video|document|animation|album
    content: json('content').notNull(),
    status: text('status').notNull().default('published'), // sending|published|deleted
    clickCount: integer('click_count').deprecated('click stats removed'),
    publishedAt: integer('published_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    userPublishedIdx: index('idx_publications_user_published').on(
      t.userId,
      t.publishedAt,
    ),
    postIdx: index('idx_publications_post').on(t.postId),
  }),
);

export const templates = table(
  'templates',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id').notNull(),
    name: text('name').notNull(),
    content: json('content').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    userIdx: index('idx_templates_user').on(t.userId),
  }),
);

// Click stats removed at owner's request; deprecated so migrate drops it.
export const clicks = table('clicks', {
  id: integer('id').primaryKey(),
}).deprecated('click stats removed');

// Media inbox: file_ids users send the bot in private chat,
// picked up later inside the Mini App.
export const media = table(
  'media',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id').notNull(),
    kind: text('kind').notNull(), // photo|video|document|animation
    fileId: text('file_id').notNull(),
    fileUniqueId: text('file_unique_id'),
    name: text('name'),
    mediaGroupId: text('media_group_id'),
    postId: integer('post_id'), // draft this item was imported into
    originKey: text('origin_key'), // original message, duplicate check
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({
    userCreatedIdx: index('idx_media_user_created').on(t.userId, t.createdAt),
    groupIdx: index('idx_media_group').on(t.userId, t.mediaGroupId),
    postIdx: index('idx_media_post').on(t.userId, t.postId),
  }),
);

// The old single-table store. Kept declared with .deprecated()
// so `tgcloud migrate` drops it; deleting the declaration alone
// would not.
export const settings = table('settings', {
  key: text('key').primaryKey(),
  value: text('value'),
}).deprecated('replaced by SaaS tables');
