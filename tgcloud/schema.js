import { table, integer, text, json, index, uniqueIndex } from 'sdk/db';

// SaaS schema. No foreign keys on the platform: integrity is
// enforced in lib/service.js, and every query is scoped by
// userId. Timestamps are unix milliseconds. Content is the
// canonical JSON from lib/model.js validateContent().

export const users = table('users', {
  id: integer('id').primaryKey(), // Telegram user id
  username: text('username'),
  firstName: text('first_name'),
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
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    publishedAt: integer('published_at'),
  },
  (t) => ({
    userUpdatedIdx: index('idx_posts_user_updated').on(t.userId, t.updatedAt),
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
    clickCount: integer('click_count').notNull().default(0),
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

// One row per callback-button click on a published post.
// userId is the post owner; clickerId is the channel reader.
export const clicks = table(
  'clicks',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id').notNull(),
    publicationId: integer('publication_id').notNull(),
    buttonIndex: integer('button_index').notNull(),
    clickerId: integer('clicker_id').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({
    userIdx: index('idx_clicks_user').on(t.userId),
    publicationIdx: index('idx_clicks_publication').on(t.publicationId),
  }),
);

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
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({
    userCreatedIdx: index('idx_media_user_created').on(t.userId, t.createdAt),
    groupIdx: index('idx_media_group').on(t.userId, t.mediaGroupId),
  }),
);

// The old single-table store. Kept declared with .deprecated()
// so `tgcloud migrate` drops it; deleting the declaration alone
// would not.
export const settings = table('settings', {
  key: text('key').primaryKey(),
  value: text('value'),
}).deprecated('replaced by SaaS tables');
