// Business logic for the SaaS post builder, dependency-injected
// ({ api, store }) so it can be tested with fakes. The endpoint
// and the two handlers only wire the real sdk in.
//
// Every query is scoped by userId (the one exception: a callback
// on a published post looks its publication up by id, because the
// reader is not the owner). Channel ownership
// — creator or administrator — is verified when a channel is
// added and again before publish / edit / delete, so the bot
// being admin in someone else's channel can never be used by a
// stranger.

import {
  AppError,
  MINI_APP_URL,
  cloneContent,
  contentForm,
  flattenButtons,
  messageToDraft,
  normalizeChannelInput,
  parseCallbackData,
  publicationUrl,
  readyTemplates,
  renderNormal,
  renderRich,
  validateContent,
  validateTemplateName,
  validateTitle,
} from './model.js';
import { fullGuideText, guideText, normalizeLang, t } from './i18n.js';

const RATE_LIMITS = {
  publish: { limit: 30, windowMs: 3_600_000 },
  addChannel: { limit: 20, windowMs: 3_600_000 },
  save: { limit: 120, windowMs: 3_600_000 },
  media: { limit: 60, windowMs: 3_600_000 },
  import: { limit: 60, windowMs: 3_600_000 },
  guide: { limit: 10, windowMs: 60_000 },
};

const SEND_METHOD = {
  photo: 'sendPhoto',
  video: 'sendVideo',
  document: 'sendDocument',
  animation: 'sendAnimation',
};

export function createService({ api, store, now = Date.now }) {
  // ---------- users & rate limit ----------

  async function ensureUser(user) {
    if (!user?.id) throw new AppError(t('fa', 'unauthorized'), 'UNAUTHORIZED');
    return store.upsertUser({
      id: user.id,
      username: user.username || null,
      firstName: user.first_name || user.firstName || null,
      now: now(),
    });
  }

  // Sliding-window per-user limit, kept in the users table.
  async function rateLimited(userId, kind) {
    const { limit, windowMs } = RATE_LIMITS[kind];
    const rate = (await store.getUserRate(userId)) || {};
    const cutoff = now() - windowMs;
    rate[kind] = (rate[kind] || []).filter((t) => t > cutoff);
    if (rate[kind].length >= limit) {
      await store.setUserRate(userId, rate);
      return true;
    }
    rate[kind].push(now());
    await store.setUserRate(userId, rate);
    return false;
  }

  async function checkRate(userId, kind, lang, key) {
    if (await rateLimited(userId, kind)) {
      throw new AppError(t(lang, key), 'RATE_LIMITED');
    }
  }

  const langOf = (user) => normalizeLang(user?.language);

  // ---------- channel ownership ----------

  async function isChannelAdmin(userId, chatId) {
    try {
      const member = await api.getChatMember({ chat_id: chatId, user_id: userId });
      return member?.status === 'creator' || member?.status === 'administrator';
    } catch {
      return false;
    }
  }

  async function requireOwner(userId, chatId, label, lang) {
    if (!(await isChannelAdmin(userId, chatId))) {
      throw new AppError(t(lang, 'ownerOnly', { label }), 'NOT_CHANNEL_ADMIN');
    }
  }

  // The bot itself must be able to post; checked at add time so
  // the user hears it before building a post. Best-effort: if
  // the check itself is unavailable, publishing will surface it.
  async function requireBotCanPost(chatId, label, lang) {
    if (typeof api.getMe !== 'function') return;
    let me;
    try {
      me = await api.getMe();
    } catch {
      return;
    }
    if (!me?.id) return;
    let member = null;
    try {
      member = await api.getChatMember({ chat_id: chatId, user_id: me.id });
    } catch {
      member = null;
    }
    const canPost =
      member?.status === 'administrator' && member.can_post_messages !== false;
    if (!canPost) {
      const botName = me.username ? `@${me.username}` : t(lang, 'botWord');
      throw new AppError(
        t(lang, 'botNotAdmin', { label, bot: botName }),
        'BOT_NOT_ADMIN',
      );
    }
  }

  // ---------- shapes returned to the Mini App ----------

  const publicUser = (user) => ({
    id: user.id,
    username: user.username || null,
    firstName: user.firstName || null,
    language: langOf(user),
  });

  const publicChannel = (channel) => ({
    id: channel.id,
    chatId: channel.chatId,
    username: channel.username || null,
    title: channel.title || channel.username || String(channel.chatId),
    createdAt: channel.createdAt,
  });

  const publicPost = (post) => ({
    id: post.id,
    title: post.title,
    content: post.content,
    status: post.status,
    createdAt: post.createdAt,
    updatedAt: post.updatedAt,
    publishedAt: post.publishedAt || null,
    source: post.source || null,
    note: post.note || null,
  });

  const publicPublication = (pub) => ({
    id: pub.id,
    postId: pub.postId,
    channelId: pub.channelId,
    chatId: pub.chatId,
    channelUsername: pub.channelUsername || null,
    channelTitle: pub.channelTitle || pub.channelUsername || String(pub.chatId),
    createdAt: pub.publishedAt,
    messageId: pub.messageId,
    followupMessageId: pub.followupMessageId || null,
    form: pub.form,
    content: pub.content,
    status: pub.status,
    url: publicationUrl(pub.chatId, pub.channelUsername, pub.messageId),
    publishedAt: pub.publishedAt,
    updatedAt: pub.updatedAt,
  });

  const publicTemplate = (template) => ({
    id: template.id,
    name: template.name,
    content: template.content,
    createdAt: template.createdAt,
    updatedAt: template.updatedAt,
  });

  const publicMedia = (item) => ({
    id: item.id,
    kind: item.kind,
    fileId: item.fileId,
    name: item.name || null,
    mediaGroupId: item.mediaGroupId || null,
    postId: item.postId || null,
    createdAt: item.createdAt,
  });

  // Media items may reference the inbox by mediaId. Resolve each
  // one scoped to the user: the stored fileId/kind/name win over
  // whatever the client sent, and an unknown id is rejected.
  // Runs before save/publish/edit so stored content is canonical.
  async function resolveMedia(userId, content, lang) {
    for (const item of content.media.items) {
      if (!item.mediaId) continue;
      const stored = await store.getMedia(userId, item.mediaId);
      if (!stored) {
        // Inbox row deleted after this post was built: the
        // fileId snapshot in the post still publishes fine.
        if (item.fileId) {
          item.mediaId = null;
          continue;
        }
        throw new AppError(t(lang, 'mediaNotFound'), 'MEDIA_NOT_FOUND');
      }
      item.kind = stored.kind;
      item.fileId = stored.fileId;
      item.url = null;
      item.name = stored.name || item.name || null;
    }
    // Kind may have changed under us (e.g. inbox animation in an
    // album): re-validate the resolved content as a whole.
    return validateContent(content, lang);
  }

  // ---------- sending / editing one post ----------

  // Sends content to a chat; returns { messageId,
  // followupMessageId, mediaMessageIds, warning? }.
  // Callback buttons encode the publication id, so the
  // publication row exists before this is called.
  async function sendContent(chatId, content, publicationId, lang) {
    const form = contentForm(content);
    const { text, entities, reply_markup } = renderNormal(content, publicationId);

    if (form === 'text') {
      const sent = await api.sendMessage({
        chat_id: chatId,
        text,
        ...(entities ? { entities } : {}),
        ...(reply_markup ? { reply_markup } : {}),
        link_preview_options: { is_disabled: true },
      });
      return { messageId: sent.message_id, followupMessageId: null, mediaMessageIds: [] };
    }
    if (form === 'rich') {
      const sent = await api.sendRichMessage({
        chat_id: chatId,
        rich_message: renderRich(content, publicationId),
      });
      return { messageId: sent.message_id, followupMessageId: null, mediaMessageIds: [] };
    }
    if (form === 'album') {
      const items = content.media.items;
      const sent = await api.sendMediaGroup({
        chat_id: chatId,
        media: items.map((item, i) => ({
          type: item.kind,
          media: item.fileId || item.url,
          ...(i === 0 && text ? { caption: text } : {}),
          ...(i === 0 && text && entities
            ? { caption_entities: entities }
            : {}),
        })),
      });
      const ids = (Array.isArray(sent) ? sent : [sent])
        .map((message) => message?.message_id)
        .filter(Boolean);
      let followupMessageId = null;
      let warning = null;
      if (content.media.albumButtons === 'followup' && reply_markup) {
        try {
          const followup = await api.sendMessage({
            chat_id: chatId,
            text: '👇',
            reply_markup,
          });
          followupMessageId = followup.message_id;
        } catch {
          warning = t(lang, 'albumButtonsFailed');
        }
      }
      return { messageId: ids[0], followupMessageId, mediaMessageIds: ids, warning };
    }
    // single media: caption + end buttons on the media itself
    const item = content.media.items[0];
    const sent = await api[SEND_METHOD[form]]({
      chat_id: chatId,
      [form]: item.fileId || item.url,
      ...(text ? { caption: text } : {}),
      ...(text && entities ? { caption_entities: entities } : {}),
      ...(reply_markup ? { reply_markup } : {}),
    });
    return { messageId: sent.message_id, followupMessageId: null, mediaMessageIds: [] };
  }

  const isNotModified = (error) =>
    String(error?.description || error?.message || '').includes(
      'message is not modified',
    );

  // Applies the post's current content to a published message.
  // The media form cannot change after publishing (Telegram
  // cannot turn a photo post into an album); that is a clear
  // Persian error, never a silent half-edit.
  async function editContent(pub, content, lang) {
    const form = contentForm(content);
    const { text, entities, reply_markup } = renderNormal(content, pub.id);
    const chatId = pub.chatId;
    const messageId = pub.messageId;
    const formChanged = () => {
      throw new AppError(t(lang, 'formChanged'), 'FORM_CHANGED');
    };

    try {
      if (pub.form === 'text' || pub.form === 'rich') {
        if (form !== 'text' && form !== 'rich') formChanged();
        if (form === 'rich') {
          await api.editMessageText({
            chat_id: chatId,
            message_id: messageId,
            rich_message: renderRich(content, pub.id),
          });
        } else {
          await api.editMessageText({
            chat_id: chatId,
            message_id: messageId,
            text,
            ...(entities ? { entities } : {}),
            ...(reply_markup ? { reply_markup } : {}),
            link_preview_options: { is_disabled: true },
          });
        }
        return { followupMessageId: pub.followupMessageId || null };
      }

      if (pub.form === 'album') {
        if (form !== 'album') formChanged();
        const before = (pub.content.media?.items || []).map(
          (item) => item.fileId || item.url,
        );
        const after = content.media.items.map((item) => item.fileId || item.url);
        if (JSON.stringify(before) !== JSON.stringify(after)) formChanged();
        await api.editMessageCaption({
          chat_id: chatId,
          message_id: messageId,
          caption: text,
          ...(entities ? { caption_entities: entities } : {}),
        });
        // Follow-up buttons message: create / update / remove.
        let followupMessageId = pub.followupMessageId || null;
        const wantFollowup =
          content.media.albumButtons === 'followup' && Boolean(reply_markup);
        if (wantFollowup && followupMessageId) {
          await api.editMessageReplyMarkup({
            chat_id: chatId,
            message_id: followupMessageId,
            reply_markup,
          });
        } else if (wantFollowup) {
          const followup = await api.sendMessage({
            chat_id: chatId,
            text: '👇',
            reply_markup,
          });
          followupMessageId = followup.message_id;
        } else if (followupMessageId) {
          await deleteBestEffort(chatId, followupMessageId);
          followupMessageId = null;
        }
        return { followupMessageId };
      }

      // single media
      if (form !== pub.form) formChanged();
      const item = content.media.items[0];
      await api.editMessageMedia({
        chat_id: chatId,
        message_id: messageId,
        media: {
          type: form,
          media: item.fileId || item.url,
          ...(text ? { caption: text } : {}),
          ...(text && entities ? { caption_entities: entities } : {}),
        },
        ...(reply_markup ? { reply_markup } : {}),
      });
      return { followupMessageId: null };
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (isNotModified(error)) {
        return { followupMessageId: pub.followupMessageId || null };
      }
      throw error;
    }
  }

  async function deleteBestEffort(chatId, messageId) {
    if (!chatId || !messageId) return;
    try {
      await api.deleteMessage({ chat_id: chatId, message_id: messageId });
    } catch {
      // Already gone — never fatal.
    }
  }

  // Bot API failure → clear Persian message for the user.
  function botErrorMessage(error, label, lang) {
    const description = String(error?.description || error?.message || '');
    if (error?.code === 403 || /not enough rights|chat_write_forbidden|bot was kicked|bot is not a member/i.test(description)) {
      return t(lang, 'botNoRights', { label });
    }
    if (/chat not found/i.test(description)) {
      return t(lang, 'chatNotFound', { label });
    }
    if (/message to (edit|delete) not found|message_id_invalid/i.test(description)) {
      return t(lang, 'messageGone');
    }
    if (error?.code === 429) {
      return t(lang, 'telegramRate');
    }
    return t(lang, 'failedRetry') + (description ? ` (${description})` : '');
  }

  // ---------- endpoint actions ----------

  async function bootstrap(user) {
    const me = await ensureUser(user);
    const lang = langOf(me);
    const [channels, posts, publications, templates, media] =
      await Promise.all([
        store.listChannels(me.id),
        store.listPosts(me.id),
        store.listPublications(me.id),
        store.listTemplates(me.id),
        store.listMedia(me.id),
      ]);
    // Deleted publications never come back: purge legacy
    // 'deleted' rows and only ever return live ones, so the
    // dashboard cannot show something the user deleted.
    for (const pub of publications) {
      if (pub.status === 'deleted') {
        await store.deletePublicationRow(me.id, pub.id).catch(() => {});
      }
    }
    return {
      user: publicUser(me),
      channels: channels.map(publicChannel),
      posts: posts.map(publicPost),
      publications: publications
        .filter((pub) => pub.status === 'published')
        .map(publicPublication),
      templates: templates.map(publicTemplate),
      readyTemplates: readyTemplates(lang),
      media: media.map(publicMedia),
    };
  }

  async function addChannel(user, input) {
    const me = await ensureUser(user);
    const lang = langOf(me);
    await checkRate(me.id, 'addChannel', lang, 'rateAddChannel');
    const target = normalizeChannelInput(input?.channel);
    if (!target) {
      throw new AppError(t(lang, 'channelInputBad'));
    }
    const chatRef = target.username || target.chatId;
    let chat;
    try {
      chat = await api.getChat({ chat_id: chatRef });
    } catch (error) {
      throw new AppError(botErrorMessage(error, String(chatRef), lang), 'CHANNEL_NOT_FOUND');
    }
    if (chat?.type !== 'channel') {
      throw new AppError(t(lang, 'notChannel'), 'NOT_A_CHANNEL');
    }
    const label = chat.username ? `@${chat.username}` : chat.title || t(lang, 'thisChannel');
    await requireOwner(me.id, chat.id, label, lang);
    await requireBotCanPost(chat.id, label, lang);

    const existing = await store.findChannelByChat(me.id, chat.id);
    if (existing) {
      const updated = await store.updateChannel(me.id, existing.id, {
        username: chat.username ? `@${chat.username}` : null,
        title: chat.title || null,
      });
      return { channel: publicChannel(updated || existing) };
    }
    const channel = await store.insertChannel({
      userId: me.id,
      chatId: chat.id,
      username: chat.username ? `@${chat.username}` : null,
      title: chat.title || null,
      createdAt: now(),
    });
    return { channel: publicChannel(channel) };
  }

  async function removeChannel(user, input) {
    const me = await ensureUser(user);
    const lang = langOf(me);
    const channelId = Number(input?.channelId);
    const channel = await store.getChannel(me.id, channelId);
    if (!channel) throw new AppError(t(lang, 'channelNotInList'), 'NOT_FOUND');
    await store.deleteChannel(me.id, channelId);
    return { ok: true, channelId };
  }

  async function savePost(user, input) {
    const me = await ensureUser(user);
    const lang = langOf(me);
    await checkRate(me.id, 'save', lang, 'rateSave');
    const title = validateTitle(input?.title, { lang });
    const content = await resolveMedia(me.id, validateContent(input?.content, lang), lang);
    if (input?.postId) {
      const post = await store.getPost(me.id, Number(input.postId));
      if (!post) throw new AppError(t(lang, 'draftNotFound'), 'NOT_FOUND');
      const updated = await store.updatePost(me.id, post.id, {
        title,
        content,
        updatedAt: now(),
      });
      return { post: publicPost(updated) };
    }
    const post = await store.insertPost({
      userId: me.id,
      title,
      content,
      status: 'draft',
      createdAt: now(),
      updatedAt: now(),
      publishedAt: null,
    });
    return { post: publicPost(post) };
  }

  async function deleteDraft(user, input) {
    const me = await ensureUser(user);
    const lang = langOf(me);
    const postId = Number(input?.postId);
    const post = await store.getPost(me.id, postId);
    if (!post) throw new AppError(t(lang, 'draftNotFound'), 'NOT_FOUND');
    await store.deletePost(me.id, postId);
    for (const pub of await store.listPublications(me.id)) {
      if (String(pub.postId) === String(postId)) {
        await store.deletePublicationRow(me.id, pub.id);
      }
    }
    // Media imported into this draft leaves the inbox with it,
    // so nothing orphaned mixes into later posts. Copies other
    // posts attached keep their fileId snapshot and still work.
    if (typeof store.listMediaByPost === 'function') {
      const linked = await store.listMediaByPost(me.id, postId);
      for (const item of linked) await store.deleteMedia(me.id, item.id);
    }
    return { ok: true, postId };
  }

  // Remove one inbox item. Its own imported draft loses the
  // item; other posts/templates that attached it keep the
  // fileId snapshot (only the inbox reference is cleared), so
  // deleting media never breaks an unrelated post.
  async function deleteMedia(user, input) {
    const me = await ensureUser(user);
    const lang = langOf(me);
    const mediaId = Number(input?.mediaId);
    const item = await store.getMedia(me.id, mediaId);
    if (!item) throw new AppError(t(lang, 'mediaNotFound'), 'NOT_FOUND');
    const sweep = async (rows, update) => {
      for (const row of rows) {
        const items = row.content?.media?.items || [];
        if (!items.some((entry) => Number(entry.mediaId) === mediaId)) {
          continue;
        }
        const content = cloneContent(row.content);
        content.media.items = content.media.items
          .filter(
            (entry) =>
              !(
                Number(entry.mediaId) === mediaId &&
                item.postId &&
                Number(row.id) === Number(item.postId)
              ),
          )
          .map((entry) =>
            Number(entry.mediaId) === mediaId
              ? { ...entry, mediaId: null }
              : entry,
          );
        content.media.mode =
          content.media.items.length === 0
            ? 'none'
            : content.media.items.length === 1
              ? 'single'
              : 'album';
        // Last media gone: the caption becomes plain post text
        // again instead of vanishing with the media.
        if (content.media.mode === 'none' && content.caption?.text) {
          content.blocks.unshift({
            type: 'text',
            text: content.caption.text,
            ...(content.caption.entities?.length
              ? { entities: content.caption.entities }
              : {}),
          });
          content.caption = null;
        }
        try {
          await update(row.id, {
            content: validateContent(content, lang),
            updatedAt: now(),
          });
        } catch {
          // A row that no longer validates (e.g. buttons only)
          // keeps its old content; the inbox delete still stands.
        }
      }
    };
    await sweep(await store.listPosts(me.id), (id, patch) =>
      store.updatePost(me.id, id, patch),
    );
    await sweep(await store.listTemplates(me.id), (id, patch) =>
      store.updateTemplate(me.id, id, patch),
    );
    await store.deleteMedia(me.id, mediaId);
    return { ok: true, mediaId };
  }

  // Sequential per channel: one channel failing never blocks
  // the others, and every result is reported back.
  async function publish(user, input) {
    const me = await ensureUser(user);
    const lang = langOf(me);
    await checkRate(me.id, 'publish', lang, 'ratePublish');
    const post = await store.getPost(me.id, Number(input?.postId));
    if (!post) throw new AppError(t(lang, 'draftNotFound'), 'NOT_FOUND');
    const content = await resolveMedia(me.id, validateContent(post.content, lang), lang);
    const channelIds = Array.isArray(input?.channelIds)
      ? [...new Set(input.channelIds.map(Number).filter(Number.isInteger))]
      : [];
    if (!channelIds.length) {
      throw new AppError(t(lang, 'chooseChannel'));
    }
    if (channelIds.length > 20) {
      throw new AppError(t(lang, 'maxChannels'));
    }

    const results = [];
    for (const channelId of channelIds) {
      const channel = await store.getChannel(me.id, channelId);
      if (!channel) {
        results.push({ channelId, ok: false, error: t(lang, 'channelNotInList') });
        continue;
      }
      const label =
        channel.username || channel.title || String(channel.chatId);
      // The publication row comes first: callback buttons encode
      // its id. A failed send removes the row again.
      let pub = null;
      try {
        await requireOwner(me.id, channel.chatId, label, lang);
        pub = await store.insertPublication({
          userId: me.id,
          postId: post.id,
          channelId: channel.id,
          chatId: channel.chatId,
          channelUsername: channel.username || null,
          channelTitle: channel.title || null,
          messageId: 0,
          followupMessageId: null,
          mediaMessageIds: [],
          form: contentForm(content),
          content: cloneContent(content),
          status: 'sending',
          publishedAt: now(),
          updatedAt: now(),
        });
        const sent = await sendContent(channel.chatId, content, pub.id, lang);
        pub = await store.updatePublication(me.id, pub.id, {
          messageId: sent.messageId,
          followupMessageId: sent.followupMessageId,
          mediaMessageIds: sent.mediaMessageIds,
          status: 'published',
          publishedAt: now(),
          updatedAt: now(),
        });
        results.push({
          channelId,
          ok: true,
          publicationId: pub.id,
          messageId: pub.messageId,
          url: publicationUrl(pub.chatId, pub.channelUsername, pub.messageId),
          ...(sent.warning ? { warning: sent.warning } : {}),
        });
      } catch (error) {
        if (pub) await store.deletePublicationRow(me.id, pub.id).catch(() => {});
        results.push({
          channelId,
          ok: false,
          error:
            error instanceof AppError
              ? error.message
              : botErrorMessage(error, label, lang),
        });
      }
    }

    let updatedPost = post;
    if (results.some((result) => result.ok)) {
      updatedPost =
        (await store.updatePost(me.id, post.id, {
          status: 'published',
          publishedAt: now(),
          updatedAt: now(),
        })) || post;
    }
    const publications = await store.listPublications(me.id);
    return {
      results,
      post: publicPost(updatedPost),
      publications: publications
        .filter((pub) => pub.status === 'published')
        .map(publicPublication),
    };
  }

  async function loadPublication(user, input) {
    const me = await ensureUser(user);
    const lang = langOf(me);
    const pub = await store.getPublication(me.id, Number(input?.publicationId));
    if (!pub) throw new AppError(t(lang, 'publicationNotFound'), 'NOT_FOUND');
    return { me, pub, lang };
  }

  async function deletePublication(user, input) {
    const { me, pub, lang } = await loadPublication(user, input);
    const label = pub.channelUsername || pub.channelTitle || String(pub.chatId);
    await requireOwner(me.id, pub.chatId, label, lang);
    const ids = [
      ...(pub.mediaMessageIds?.length ? pub.mediaMessageIds : [pub.messageId]),
      ...(pub.followupMessageId ? [pub.followupMessageId] : []),
    ].filter(Boolean);
    let failure = null;
    for (const messageId of ids) {
      try {
        await api.deleteMessage({ chat_id: pub.chatId, message_id: messageId });
      } catch (error) {
        const description = String(error?.description || error?.message || '');
        // Already gone counts as deleted; a permission failure
        // is reported and the publication stays published.
        if (!/message to delete not found|message_id_invalid/i.test(description)) {
          failure = error;
        }
      }
    }
    if (failure) {
      throw new AppError(t(lang, 'deleteFailed', { label }), 'DELETE_FAILED');
    }
    // The row goes away entirely: a deleted post must never
    // linger on the dashboard. If no live publication remains,
    // the post itself returns to draft so it can be deleted
    // or published again.
    await store.deletePublicationRow(me.id, pub.id);
    const remaining = (await store.listPublications(me.id)).filter(
      (row) =>
        String(row.postId) === String(pub.postId) &&
        row.status === 'published',
    );
    let post = await store.getPost(me.id, pub.postId);
    if (post && !remaining.length && post.status !== 'draft') {
      post =
        (await store.updatePost(me.id, post.id, {
          status: 'draft',
          publishedAt: null,
          updatedAt: now(),
        })) || post;
    }
    return {
      ok: true,
      publicationId: pub.id,
      ...(post ? { post: publicPost(post) } : {}),
    };
  }

  async function saveTemplate(user, input) {
    const me = await ensureUser(user);
    const lang = langOf(me);
    await checkRate(me.id, 'save', lang, 'rateSave');
    const name = validateTemplateName(input?.name, lang);
    const content = await resolveMedia(me.id, validateContent(input?.content, lang), lang);
    if (input?.templateId) {
      const existing = await store.getTemplate(me.id, Number(input.templateId));
      if (!existing) throw new AppError(t(lang, 'templateNotFound'), 'NOT_FOUND');
      const updated = await store.updateTemplate(me.id, existing.id, {
        name,
        content,
        updatedAt: now(),
      });
      return { template: publicTemplate(updated) };
    }
    const template = await store.insertTemplate({
      userId: me.id,
      name,
      content,
      createdAt: now(),
      updatedAt: now(),
    });
    return { template: publicTemplate(template) };
  }


  // Save the edited post once, then apply it to every selected
  // publication; one channel failing never blocks the others.
  async function applyEdits(user, input) {
    const me = await ensureUser(user);
    const lang = langOf(me);
    await checkRate(me.id, 'publish', lang, 'rateEdit');
    const post = await store.getPost(me.id, Number(input?.postId));
    if (!post) throw new AppError(t(lang, 'postNotFound'), 'NOT_FOUND');
    const title = validateTitle(input?.title ?? post.title, { lang });
    const content = await resolveMedia(
      me.id, validateContent(input?.content ?? post.content, lang), lang);
    const ids = Array.isArray(input?.publicationIds)
      ? [...new Set(input.publicationIds.map(Number).filter(Number.isInteger))]
      : [];
    if (!ids.length) throw new AppError(t(lang, 'chooseEditChannel'));
    const updatedPost = await store.updatePost(me.id, post.id, {
      title, content, updatedAt: now(),
    });
    const results = [];
    const publications = [];
    for (const publicationId of ids) {
      const pub = await store.getPublication(me.id, publicationId);
      if (!pub || String(pub.postId) !== String(post.id)) {
        results.push({ publicationId, ok: false, error: t(lang, 'publicationNotFound') });
        continue;
      }
      const label = pub.channelUsername || pub.channelTitle || String(pub.chatId);
      try {
        if (pub.status !== 'published') {
          throw new AppError(t(lang, 'postDeletedNoEdit'), 'NOT_PUBLISHED');
        }
        await requireOwner(me.id, pub.chatId, label, lang);
        const edited = await editContent(pub, content, lang);
        const updated = await store.updatePublication(me.id, pub.id, {
          content: cloneContent(content),
          form: contentForm(content),
          followupMessageId: edited.followupMessageId,
          updatedAt: now(),
        });
        publications.push(publicPublication(updated));
        results.push({ publicationId, channel: label, ok: true,
          url: publicationUrl(pub.chatId, pub.channelUsername, pub.messageId) });
      } catch (error) {
        results.push({ publicationId, channel: label, ok: false,
          error: error instanceof AppError ? error.message
            : botErrorMessage(error, label, lang) });
      }
    }
    return { post: publicPost(updatedPost || post), publications, results };
  }

  async function renameTemplate(user, input) {
    const me = await ensureUser(user);
    const lang = langOf(me);
    const template = await store.getTemplate(me.id, Number(input?.templateId));
    if (!template) throw new AppError(t(lang, 'templateNotFound'), 'NOT_FOUND');
    const updated = await store.updateTemplate(me.id, template.id, {
      name: validateTemplateName(input?.name, lang), updatedAt: now(),
    });
    return { template: publicTemplate(updated) };
  }

  async function duplicateTemplate(user, input) {
    const me = await ensureUser(user);
    const lang = langOf(me);
    const template = await store.getTemplate(me.id, Number(input?.templateId));
    if (!template) throw new AppError(t(lang, 'templateNotFound'), 'NOT_FOUND');
    const copy = await store.insertTemplate({
      userId: me.id,
      name: validateTemplateName(`${template.name}${t(lang, 'copySuffix')}`, lang),
      content: cloneContent(template.content),
      createdAt: now(), updatedAt: now(),
    });
    return { template: publicTemplate(copy) };
  }

  async function deleteTemplate(user, input) {
    const me = await ensureUser(user);
    const lang = langOf(me);
    const templateId = Number(input?.templateId);
    const template = await store.getTemplate(me.id, templateId);
    if (!template) throw new AppError(t(lang, 'templateNotFound'), 'NOT_FOUND');
    await store.deleteTemplate(me.id, templateId);
    return { ok: true, templateId };
  }

  async function setLanguage(user, input) {
    const me = await ensureUser(user);
    const lang = normalizeLang(input?.language);
    const updated =
      typeof store.setUserLanguage === 'function'
        ? await store.setUserLanguage(me.id, lang, now())
        : null;
    return {
      user: publicUser(updated || { ...me, language: lang }),
      readyTemplates: readyTemplates(lang),
    };
  }

  const ACTIONS = {
    bootstrap: (user) => bootstrap(user),
    setLanguage,
    addChannel,
    removeChannel,
    savePost,
    deleteDraft,
    deleteMedia,
    publish,
    applyEdits,
    deletePublication,
    saveTemplate,
    renameTemplate,
    duplicateTemplate,
    deleteTemplate,
  };

  async function dispatch(action, input, user) {
    const handler = ACTIONS[action];
    if (!handler) {
      const me = await ensureUser(user).catch(() => null);
      throw new AppError(t(langOf(me), 'unknownAction'), 'UNKNOWN_ACTION');
    }
    return handler(user, input || {});
  }

  // ---------- bot chat ----------

  const appKeyboard = (lang) => ({
    inline_keyboard: [
      [{ text: t(lang, 'openApp'), web_app: { url: MINI_APP_URL } }],
      [{ text: t(lang, 'guideButton'), callback_data: 'guide' }],
    ],
  });

  async function reply(chatId, text, lang) {
    try {
      await api.sendMessage({
        chat_id: chatId,
        text,
        reply_markup: appKeyboard(lang),
        link_preview_options: { is_disabled: true },
      });
    } catch {
      // The user blocked the bot; nothing to do.
    }
  }

  const sendGuide = (chatId, lang) => reply(chatId, guideText(lang), lang);
  const sendFullGuide = (chatId, lang) =>
    reply(chatId, fullGuideText(lang), lang);

  // Album items arrive as separate messages with one
  // media_group_id. They collect into ONE draft: the first item
  // creates it (and gets the only reply), later items append in
  // arrival order and fill the caption if theirs carries it. A
  // duplicate forward of the same album (same original messages)
  // is a new draft, never merged into the first.
  async function importAlbumItem(user, draft, lang) {
    const groupId = String(draft.mediaGroupId);
    const siblings = await store.listMediaByGroup(user.id, groupId);
    const candidates = await store.listPostsByImportKey(user.id, groupId);
    const target = candidates.find(
      (post) =>
        !siblings.some(
          (item) =>
            Number(item.postId) === Number(post.id) &&
            draft.originKey &&
            item.originKey === draft.originKey,
        ) &&
        (post.content?.media?.items || []).length < 10,
    );
    if (!target) return null;
    const saved = await store.insertMedia({
      userId: user.id,
      kind: draft.media.kind,
      fileId: draft.media.fileId,
      fileUniqueId: draft.media.fileUniqueId,
      name: draft.media.name,
      mediaGroupId: groupId,
      postId: target.id,
      originKey: draft.originKey,
      createdAt: now(),
    });
    const content = cloneContent(target.content);
    content.media.items.push({
      kind: draft.media.kind,
      fileId: draft.media.fileId,
      url: null,
      name: draft.media.name,
      mediaId: saved.id,
    });
    content.media.mode =
      content.media.items.length === 1 ? 'single' : 'album';
    if (!content.caption?.text && draft.content.caption?.text) {
      content.caption = draft.content.caption;
    }
    // Button rows can ride on any album item; keep the first set.
    if (
      !content.blocks.some((block) => block.type === 'row') &&
      draft.content.blocks.some((block) => block.type === 'row')
    ) {
      content.blocks = draft.content.blocks;
    }
    const title =
      target.title &&
      target.title !== t('fa', 'mediaPostTitle') &&
      target.title !== t('en', 'mediaPostTitle')
        ? target.title
        : draft.title;
    const updated = await store.updatePost(user.id, target.id, {
      title,
      content: validateContent(content, lang),
      updatedAt: now(),
    });
    return { post: updated || target, media: saved, appended: true };
  }

  async function importDraft(user, draft, lang) {
    if (draft.mediaGroupId) {
      const appended = await importAlbumItem(user, draft, lang);
      if (appended) return appended;
    }
    const post = await store.insertPost({
      userId: user.id,
      title: draft.title,
      content: draft.content,
      status: 'draft',
      source: draft.source,
      note: draft.note,
      importKey: draft.mediaGroupId ? String(draft.mediaGroupId) : null,
      createdAt: now(),
      updatedAt: now(),
      publishedAt: null,
    });
    let savedMedia = null;
    if (draft.media) {
      savedMedia = await store.insertMedia({
        userId: user.id,
        kind: draft.media.kind,
        fileId: draft.media.fileId,
        fileUniqueId: draft.media.fileUniqueId,
        name: draft.media.name,
        mediaGroupId: draft.mediaGroupId
          ? String(draft.mediaGroupId)
          : null,
        postId: post.id,
        originKey: draft.originKey,
        createdAt: now(),
      });
      const content = cloneContent(post.content);
      content.media.items[0].mediaId = savedMedia.id;
      await store.updatePost(user.id, post.id, {
        content,
        updatedAt: now(),
      });
      post.content = content;
    }
    return { post, media: savedMedia, appended: false };
  }

  async function handleMessage(message) {
    if (message?.chat?.type !== 'private') {
      return { ok: false, ignored: true };
    }
    const user = message.from;
    if (!user?.id) return { ok: false, ignored: true };
    const chatId = message.chat.id;
    const lang = langOf(await ensureUser(user));

    const text = typeof message.text === 'string' ? message.text.trim() : '';
    if (/^\/help(@\S+)?(\s|$)/.test(text)) {
      await sendFullGuide(chatId, lang);
      return { ok: true, action: 'help' };
    }
    if (/^\/(start|guide)(@\S+)?(\s|$)/.test(text) || /^\/\S+$/.test(text)) {
      await sendGuide(chatId, lang);
      return { ok: true, action: 'guide' };
    }

    // Anything else — forwarded or sent directly — becomes an
    // editable draft: text, photo/video/file with its caption,
    // or a whole album as one draft.
    let draft = null;
    try {
      draft = messageToDraft(message, lang);
    } catch {
      draft = null;
    }
    if (!draft) {
      if (!(await rateLimited(user.id, 'guide'))) {
        await reply(chatId, t(lang, 'unsupportedMessage'), lang);
      }
      return { ok: false, action: 'unsupported' };
    }
    if (await rateLimited(user.id, draft.media ? 'media' : 'import')) {
      // Album items after the first stay silent either way.
      const groupSeen = draft.mediaGroupId
        ? await store.findMediaByGroup(user.id, String(draft.mediaGroupId))
        : null;
      if (!groupSeen) {
        await reply(chatId, t(lang, 'rateImport'), lang);
      }
      return { ok: false, action: 'import', rateLimited: true };
    }
    const { post, media, appended } = await importDraft(user, draft, lang);
    if (!appended) {
      const lines = [
        t(lang, draft.mediaGroupId ? 'albumDraftCreated' : 'draftCreated'),
      ];
      if (draft.source) lines.push(draft.source);
      if (draft.note) lines.push(draft.note);
      lines.push(t(lang, 'openEditPublish'));
      await reply(chatId, lines.join('\n'), lang);
    }
    return {
      ok: true,
      action: 'import',
      appended,
      post: publicPost(post),
      ...(media ? { media: publicMedia(media) } : {}),
    };
  }

  // Callbacks on published posts: answer with a toast. Anything that is
  // not one of our clk: buttons is ignored safely.
  async function handleCallback(query) {
    const answer = async (text) => {
      try {
        await api.answerCallbackQuery({
          callback_query_id: query.id,
          ...(text ? { text: String(text).slice(0, 200) } : {}),
        });
      } catch {
        // Toast is best-effort.
      }
    };
    if (query?.data === 'guide' && query?.from?.id) {
      await answer(null);
      const lang = langOf(await ensureUser(query.from).catch(() => null));
      await sendFullGuide(query.from.id, lang);
      return { ok: true, action: 'guide' };
    }
    const parsed = parseCallbackData(query?.data);
    if (!parsed || !query?.from?.id) {
      if (query?.id) await answer(null);
      return { ok: false, ignored: true };
    }
    const pub = await store.getPublicationById(parsed.publicationId);
    const button = pub ? flattenButtons(pub.content)[parsed.flatIndex] : null;
    if (!pub || pub.status !== 'published' || button?.type !== 'callback') {
      const owner =
        pub && typeof store.getUser === 'function'
          ? await store.getUser(pub.userId).catch(() => null)
          : null;
      await answer(t(langOf(owner), 'buttonInactive'));
      return { ok: false, ignored: true };
    }
    await answer(button.value || button.text);
    return { ok: true, publicationId: pub.id, buttonIndex: parsed.flatIndex };
  }

  return {
    dispatch,
    bootstrap,
    setLanguage,
    addChannel,
    removeChannel,
    savePost,
    deleteDraft,
    deleteMedia,
    publish,
    applyEdits,
    deletePublication,
    saveTemplate,
    deleteTemplate,
    handleMessage,
    handleCallback,
  };
}

