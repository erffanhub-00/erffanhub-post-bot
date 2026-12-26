// sdk db implementation of the store interface lib/service.js
// depends on. Every query is scoped by userId; the single
// exception is getPublicationById, used by the callback handler
// where the caller is a channel reader, not the owner.

import { db } from 'sdk';
import { and, desc, eq } from 'sdk/db';
import {
  channels,
  media,
  posts,
  publications,
  templates,
  users,
} from '../schema.js';

const first = (rows) => (Array.isArray(rows) ? rows[0] || null : rows || null);

// ---------- users ----------

export async function upsertUser({ id, username, firstName, now }) {
  const existing = await db.select().from(users).where(eq(users.id, id)).get();
  if (!existing) {
    const rows = await db
      .insert(users)
      .values({ id, username, firstName, language: 'fa', rate: {}, createdAt: now, updatedAt: now })
      .returning()
      .run();
    return first(rows);
  }
  if (existing.username !== username || existing.firstName !== firstName) {
    const rows = await db
      .update(users)
      .set({ username, firstName, updatedAt: now })
      .where(eq(users.id, id))
      .returning()
      .run();
    return first(rows) || existing;
  }
  return existing;
}

export const getUser = (userId) =>
  db.select().from(users).where(eq(users.id, userId)).get();

export async function setUserLanguage(userId, language, now) {
  const rows = await db
    .update(users)
    .set({ language, updatedAt: now })
    .where(eq(users.id, userId))
    .returning()
    .run();
  return first(rows);
}

export async function getUserRate(userId) {
  const row = await db
    .select({ rate: users.rate })
    .from(users)
    .where(eq(users.id, userId))
    .get();
  return row?.rate || {};
}

export async function setUserRate(userId, rate) {
  await db.update(users).set({ rate }).where(eq(users.id, userId)).run();
}

// ---------- channels ----------

export const listChannels = (userId) =>
  db.select().from(channels).where(eq(channels.userId, userId)).all();

export const getChannel = (userId, channelId) =>
  db
    .select()
    .from(channels)
    .where(and(eq(channels.userId, userId), eq(channels.id, channelId)))
    .get();

export const findChannelByChat = (userId, chatId) =>
  db
    .select()
    .from(channels)
    .where(and(eq(channels.userId, userId), eq(channels.chatId, chatId)))
    .get();

export async function insertChannel(values) {
  return first(await db.insert(channels).values(values).returning().run());
}

export async function updateChannel(userId, channelId, patch) {
  return first(
    await db
      .update(channels)
      .set(patch)
      .where(and(eq(channels.userId, userId), eq(channels.id, channelId)))
      .returning()
      .run(),
  );
}

export async function deleteChannel(userId, channelId) {
  await db
    .delete(channels)
    .where(and(eq(channels.userId, userId), eq(channels.id, channelId)))
    .run();
}

// ---------- posts ----------

export const listPosts = (userId) =>
  db
    .select()
    .from(posts)
    .where(eq(posts.userId, userId))
    .orderBy(desc(posts.updatedAt))
    .limit(200)
    .all();

export const getPost = (userId, postId) =>
  db
    .select()
    .from(posts)
    .where(and(eq(posts.userId, userId), eq(posts.id, postId)))
    .get();

export async function insertPost(values) {
  return first(await db.insert(posts).values(values).returning().run());
}

export async function updatePost(userId, postId, patch) {
  return first(
    await db
      .update(posts)
      .set(patch)
      .where(and(eq(posts.userId, userId), eq(posts.id, postId)))
      .returning()
      .run(),
  );
}

export async function deletePost(userId, postId) {
  await db
    .delete(posts)
    .where(and(eq(posts.userId, userId), eq(posts.id, postId)))
    .run();
}

// ---------- publications ----------

export const listPublications = (userId) =>
  db
    .select()
    .from(publications)
    .where(eq(publications.userId, userId))
    .orderBy(desc(publications.publishedAt))
    .limit(200)
    .all();

export const getPublication = (userId, publicationId) =>
  db
    .select()
    .from(publications)
    .where(
      and(eq(publications.userId, userId), eq(publications.id, publicationId)),
    )
    .get();

// Callback handler only: the clicker is not the owner, so this
// lookup cannot be user-scoped. The row's own userId scopes
// everything written from it.
export const getPublicationById = (publicationId) =>
  db.select().from(publications).where(eq(publications.id, publicationId)).get();

export async function insertPublication(values) {
  return first(await db.insert(publications).values(values).returning().run());
}

export async function updatePublication(userId, publicationId, patch) {
  return first(
    await db
      .update(publications)
      .set(patch)
      .where(
        and(eq(publications.userId, userId), eq(publications.id, publicationId)),
      )
      .returning()
      .run(),
  );
}

export async function deletePublicationRow(userId, publicationId) {
  await db
    .delete(publications)
    .where(
      and(eq(publications.userId, userId), eq(publications.id, publicationId)),
    )
    .run();
}

// ---------- templates ----------

export const listTemplates = (userId) =>
  db
    .select()
    .from(templates)
    .where(eq(templates.userId, userId))
    .orderBy(desc(templates.updatedAt))
    .limit(100)
    .all();

export const getTemplate = (userId, templateId) =>
  db
    .select()
    .from(templates)
    .where(and(eq(templates.userId, userId), eq(templates.id, templateId)))
    .get();

export async function insertTemplate(values) {
  return first(await db.insert(templates).values(values).returning().run());
}

export async function updateTemplate(userId, templateId, patch) {
  return first(
    await db
      .update(templates)
      .set(patch)
      .where(and(eq(templates.userId, userId), eq(templates.id, templateId)))
      .returning()
      .run(),
  );
}

export async function deleteTemplate(userId, templateId) {
  await db
    .delete(templates)
    .where(and(eq(templates.userId, userId), eq(templates.id, templateId)))
    .run();
}

// ---------- media inbox ----------

export const listMedia = (userId) =>
  db
    .select()
    .from(media)
    .where(eq(media.userId, userId))
    .orderBy(desc(media.createdAt))
    .limit(100)
    .all();

export const getMedia = (userId, mediaId) =>
  db
    .select()
    .from(media)
    .where(and(eq(media.userId, userId), eq(media.id, mediaId)))
    .get();

export async function insertMedia(values) {
  return first(await db.insert(media).values(values).returning().run());
}

export const findMediaByGroup = (userId, mediaGroupId) =>
  db
    .select()
    .from(media)
    .where(and(eq(media.userId, userId), eq(media.mediaGroupId, mediaGroupId)))
    .get();

export const listMediaByGroup = (userId, mediaGroupId) =>
  db
    .select()
    .from(media)
    .where(and(eq(media.userId, userId), eq(media.mediaGroupId, mediaGroupId)))
    .all();

export const listMediaByPost = (userId, postId) =>
  db
    .select()
    .from(media)
    .where(and(eq(media.userId, userId), eq(media.postId, postId)))
    .all();

export async function deleteMedia(userId, mediaId) {
  await db
    .delete(media)
    .where(and(eq(media.userId, userId), eq(media.id, mediaId)))
    .run();
}

// Drafts collecting one forwarded album (usually one row; a
// duplicate forward of the same album gets its own draft).
export const listPostsByImportKey = (userId, importKey) =>
  db
    .select()
    .from(posts)
    .where(and(eq(posts.userId, userId), eq(posts.importKey, importKey)))
    .all();

