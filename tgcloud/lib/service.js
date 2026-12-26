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
  READY_TEMPLATES,
  callbackData,
  cloneContent,
  contentForm,
  endRows,
  flattenButtons,
  guideText,
  normalizeChannelInput,
  parseCallbackData,
  plainText,
  publicationUrl,
  renderNormal,
  renderRich,
  validateContent,
  validateTemplateName,
  validateTitle,
} from './model.js';

const RATE_LIMITS = {
  publish: { limit: 30, windowMs: 3_600_000 },
  addChannel: { limit: 20, windowMs: 3_600_000 },
  save: { limit: 120, windowMs: 3_600_000 },
  media: { limit: 60, windowMs: 3_600_000 },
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
    if (!user?.id) throw new AppError('کاربر مشخص نیست؛ دوباره وارد برنامه شو.', 'UNAUTHORIZED');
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

  async function checkRate(userId, kind, message) {
    if (await rateLimited(userId, kind)) {
      throw new AppError(message, 'RATE_LIMITED');
    }
  }

  // ---------- channel ownership ----------

  async function isChannelAdmin(userId, chatId) {
    try {
      const member = await api.getChatMember({ chat_id: chatId, user_id: userId });
      return member?.status === 'creator' || member?.status === 'administrator';
    } catch {
      return false;
    }
  }

  const ownerError = (label) =>
    `فقط سازنده یا ادمین ${label} می‌تواند در آن منتشر کند. مطمئن شو خودت ادمین همان کانالی و ربات هم در آن ادمین است (فقط اجازه «ارسال پیام» کافی است)، بعد دوباره تلاش کن.`;

  async function requireOwner(userId, chatId, label) {
    if (!(await isChannelAdmin(userId, chatId))) {
      throw new AppError(ownerError(label), 'NOT_CHANNEL_ADMIN');
    }
  }

  // The bot itself must be able to post; checked at add time so
  // the user hears it before building a post. Best-effort: if
  // the check itself is unavailable, publishing will surface it.
  async function requireBotCanPost(chatId, label) {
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
      const botName = me.username ? `@${me.username}` : 'ربات';
      throw new AppError(
        `ربات هنوز در ${label} ادمین نیست. در کانالت ← ادمین‌ها ← افزودن ادمین ← ${botName} را اضافه کن (فقط اجازه «ارسال پیام»)، بعد دوباره تلاش کن.`,
        'BOT_NOT_ADMIN',
      );
    }
  }

  // ---------- shapes returned to the Mini App ----------

  const publicUser = (user) => ({
    id: user.id,
    username: user.username || null,
    firstName: user.firstName || null,
  });

  const publicChannel = (channel) => ({
    id: channel.id,
    chatId: channel.chatId,
    username: channel.username || null,
    channel: channel.username || null,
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
  });

  const publicPublication = (pub) => ({
    id: pub.id,
    postId: pub.postId,
    channelId: pub.channelId,
    chatId: pub.chatId,
    channelUsername: pub.channelUsername || null,
    channelTitle: pub.channelTitle || pub.channelUsername || String(pub.chatId),
    channel: pub.channelUsername || pub.channelTitle || String(pub.chatId),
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
    createdAt: item.createdAt,
  });

  // Media items may reference the inbox by mediaId. Resolve each
  // one scoped to the user: the stored fileId/kind/name win over
  // whatever the client sent, and an unknown id is rejected.
  // Runs before save/publish/edit so stored content is canonical.
  async function resolveMedia(userId, content) {
    for (const item of content.media.items) {
      if (!item.mediaId) continue;
      const stored = await store.getMedia(userId, item.mediaId);
      if (!stored) {
        throw new AppError(
          'یک رسانه پیدا نشد؛ شاید حذف شده باشد. دوباره برای ربات بفرستش و انتخابش کن.',
          'MEDIA_NOT_FOUND',
        );
      }
      item.kind = stored.kind;
      item.fileId = stored.fileId;
      item.url = null;
      item.name = stored.name || item.name || null;
    }
    // Kind may have changed under us (e.g. inbox animation in an
    // album): re-validate the resolved content as a whole.
    return validateContent(content);
  }

  // ---------- sending / editing one post ----------

  // Sends content to a chat; returns { messageId,
  // followupMessageId, mediaMessageIds, warning? }.
  // Callback buttons encode the publication id, so the
  // publication row exists before this is called.
  async function sendContent(chatId, content, publicationId) {
    const form = contentForm(content);
    const { text, reply_markup } = renderNormal(content, publicationId);

    if (form === 'text') {
      const sent = await api.sendMessage({
        chat_id: chatId,
        text,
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
          warning = 'آلبوم منتشر شد ولی پیام دکمه‌ها فرستاده نشد.';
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
  async function editContent(pub, content) {
    const form = contentForm(content);
    const { text, reply_markup } = renderNormal(content, pub.id);
    const chatId = pub.chatId;
    const messageId = pub.messageId;
    const formChanged = () => {
      throw new AppError(
        'نوع رسانه این پست عوض شده و تلگرام اجازه ویرایشش را نمی‌دهد؛ پست را حذف کن و دوباره منتشرش کن.',
        'FORM_CHANGED',
      );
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
  function botErrorMessage(error, label) {
    const description = String(error?.description || error?.message || '');
    if (error?.code === 403 || /not enough rights|chat_write_forbidden|bot was kicked|bot is not a member/i.test(description)) {
      return `در ${label} اجازه انتشار ندارم. ربات را در کانال ادمین کن (فقط اجازه «ارسال پیام») و مطمئن شو خودت هم ادمین همان کانالی.`;
    }
    if (/chat not found/i.test(description)) {
      return `${label} پیدا نشد؛ آیدی کانال را بررسی کن و ربات را در آن ادمین کن.`;
    }
    if (/message to (edit|delete) not found|message_id_invalid/i.test(description)) {
      return 'این پیام دیگر در کانال نیست؛ شاید قبلاً حذف شده باشد.';
    }
    if (error?.code === 429) {
      return 'تلگرام موقتاً محدودم کرده؛ کمی صبر کن و دوباره تلاش کن.';
    }
    return `انجام نشد؛ دوباره تلاش کن.${description ? ` (${description})` : ''}`;
  }

  // ---------- endpoint actions ----------

  async function bootstrap(user) {
    const me = await ensureUser(user);
    const [channels, posts, publications, templates, media] =
      await Promise.all([
        store.listChannels(me.id),
        store.listPosts(me.id),
        store.listPublications(me.id),
        store.listTemplates(me.id),
        store.listMedia(me.id),
      ]);
    return {
      user: publicUser(me),
      channels: channels.map(publicChannel),
      posts: posts.map(publicPost),
      publications: publications.map(publicPublication),
      templates: templates.map(publicTemplate),
      readyTemplates: READY_TEMPLATES,
      media: media.map(publicMedia),
    };
  }

  async function addChannel(user, input) {
    const me = await ensureUser(user);
    await checkRate(me.id, 'addChannel', 'کانال‌های زیادی پشت سر هم اضافه کردی؛ کمی صبر کن.');
    const target = normalizeChannelInput(input?.channel);
    if (!target) {
      throw new AppError('آیدی کانال درست نیست؛ مثلاً @erffan_hub بفرست.');
    }
    const chatRef = target.username || target.chatId;
    let chat;
    try {
      chat = await api.getChat({ chat_id: chatRef });
    } catch (error) {
      throw new AppError(botErrorMessage(error, String(chatRef)), 'CHANNEL_NOT_FOUND');
    }
    if (chat?.type !== 'channel') {
      throw new AppError('این یک کانال نیست؛ آیدی کانال خودت را بفرست.', 'NOT_A_CHANNEL');
    }
    const label = chat.username ? `@${chat.username}` : chat.title || 'این کانال';
    await requireOwner(me.id, chat.id, label);
    await requireBotCanPost(chat.id, label);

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
    const channelId = Number(input?.channelId);
    const channel = await store.getChannel(me.id, channelId);
    if (!channel) throw new AppError('این کانال در فهرست تو نیست.', 'NOT_FOUND');
    await store.deleteChannel(me.id, channelId);
    return { ok: true, channelId };
  }

  async function savePost(user, input) {
    const me = await ensureUser(user);
    await checkRate(me.id, 'save', 'ذخیره‌های زیادی پشت سر هم انجام شد؛ کمی صبر کن.');
    const title = validateTitle(input?.title);
    const content = await resolveMedia(me.id, validateContent(input?.content));
    if (input?.postId) {
      const post = await store.getPost(me.id, Number(input.postId));
      if (!post) throw new AppError('این پیش‌نویس پیدا نشد.', 'NOT_FOUND');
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
    const postId = Number(input?.postId);
    const post = await store.getPost(me.id, postId);
    if (!post) throw new AppError('این پیش‌نویس پیدا نشد.', 'NOT_FOUND');
    await store.deletePost(me.id, postId);
    return { ok: true, postId };
  }

  // Sequential per channel: one channel failing never blocks
  // the others, and every result is reported back.
  async function publish(user, input) {
    const me = await ensureUser(user);
    await checkRate(me.id, 'publish', 'در یک ساعت گذشته پست‌های زیادی منتشر کردی؛ کمی صبر کن و دوباره تلاش کن.');
    const post = await store.getPost(me.id, Number(input?.postId));
    if (!post) throw new AppError('این پیش‌نویس پیدا نشد.', 'NOT_FOUND');
    const content = await resolveMedia(me.id, validateContent(post.content));
    const channelIds = Array.isArray(input?.channelIds)
      ? [...new Set(input.channelIds.map(Number).filter(Number.isInteger))]
      : [];
    if (!channelIds.length) {
      throw new AppError('حداقل یک کانال برای انتشار انتخاب کن.');
    }
    if (channelIds.length > 20) {
      throw new AppError('در هر انتشار حداکثر ۲۰ کانال می‌شود.');
    }

    const results = [];
    for (const channelId of channelIds) {
      const channel = await store.getChannel(me.id, channelId);
      if (!channel) {
        results.push({ channelId, ok: false, error: 'این کانال در فهرست تو نیست.' });
        continue;
      }
      const label =
        channel.username || channel.title || String(channel.chatId);
      // The publication row comes first: callback buttons encode
      // its id. A failed send removes the row again.
      let pub = null;
      try {
        await requireOwner(me.id, channel.chatId, label);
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
        const sent = await sendContent(channel.chatId, content, pub.id);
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
              : botErrorMessage(error, label),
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
      publications: publications.map(publicPublication),
    };
  }

  async function loadPublication(user, input) {
    const me = await ensureUser(user);
    const pub = await store.getPublication(me.id, Number(input?.publicationId));
    if (!pub) throw new AppError('این پست منتشرشده پیدا نشد.', 'NOT_FOUND');
    return { me, pub };
  }

  async function applyEdit(user, input) {
    const { me, pub } = await loadPublication(user, input);
    if (pub.status !== 'published') {
      throw new AppError('این پست حذف شده و دیگر قابل ویرایش نیست.', 'NOT_PUBLISHED');
    }
    const post = await store.getPost(me.id, pub.postId);
    if (!post) {
      throw new AppError('پیش‌نویس این پست حذف شده؛ ویرایش ممکن نیست.', 'NOT_FOUND');
    }
    const content = await resolveMedia(me.id, validateContent(post.content));
    const label = pub.channelUsername || pub.channelTitle || String(pub.chatId);
    await requireOwner(me.id, pub.chatId, label);
    let edited;
    try {
      edited = await editContent(pub, content);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(botErrorMessage(error, label), 'EDIT_FAILED');
    }
    const updated = await store.updatePublication(me.id, pub.id, {
      content: cloneContent(content),
      form: contentForm(content),
      followupMessageId: edited.followupMessageId,
      updatedAt: now(),
    });
    return { publication: publicPublication(updated) };
  }

  async function deletePublication(user, input) {
    const { me, pub } = await loadPublication(user, input);
    if (pub.status === 'deleted') {
      return { publication: publicPublication(pub) };
    }
    const label = pub.channelUsername || pub.channelTitle || String(pub.chatId);
    await requireOwner(me.id, pub.chatId, label);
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
      throw new AppError(
        `حذف از ${label} انجام نشد. برای حذف، ربات باید در کانال اجازه «حذف پیام» داشته باشد و خودت هم ادمین همان کانال باشی.`,
        'DELETE_FAILED',
      );
    }
    const updated = await store.updatePublication(me.id, pub.id, {
      status: 'deleted',
      updatedAt: now(),
    });
    return { publication: publicPublication(updated) };
  }

  async function saveTemplate(user, input) {
    const me = await ensureUser(user);
    await checkRate(me.id, 'save', 'ذخیره‌های زیادی پشت سر هم انجام شد؛ کمی صبر کن.');
    const name = validateTemplateName(input?.name);
    const content = await resolveMedia(me.id, validateContent(input?.content));
    if (input?.templateId) {
      const existing = await store.getTemplate(me.id, Number(input.templateId));
      if (!existing) throw new AppError('این قالب پیدا نشد.', 'NOT_FOUND');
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
    await checkRate(me.id, 'publish', 'ویرایش‌های زیادی پشت سر هم انجام شد؛ کمی صبر کن.');
    const post = await store.getPost(me.id, Number(input?.postId));
    if (!post) throw new AppError('این پست پیدا نشد.', 'NOT_FOUND');
    const title = validateTitle(input?.title ?? post.title);
    const content = await resolveMedia(
      me.id, validateContent(input?.content ?? post.content));
    const ids = Array.isArray(input?.publicationIds)
      ? [...new Set(input.publicationIds.map(Number).filter(Number.isInteger))]
      : [];
    if (!ids.length) throw new AppError('دست‌کم یک کانال برای اعمال ویرایش انتخاب کن.');
    const updatedPost = await store.updatePost(me.id, post.id, {
      title, content, updatedAt: now(),
    });
    const results = [];
    const publications = [];
    for (const publicationId of ids) {
      const pub = await store.getPublication(me.id, publicationId);
      if (!pub || String(pub.postId) !== String(post.id)) {
        results.push({ publicationId, ok: false, error: 'این انتشار پیدا نشد.' });
        continue;
      }
      const label = pub.channelUsername || pub.channelTitle || String(pub.chatId);
      try {
        if (pub.status !== 'published') {
          throw new AppError('این پست حذف شده و دیگر قابل ویرایش نیست.', 'NOT_PUBLISHED');
        }
        await requireOwner(me.id, pub.chatId, label);
        const edited = await editContent(pub, content);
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
            : botErrorMessage(error, label) });
      }
    }
    return { post: publicPost(updatedPost || post), publications, results };
  }

  async function renameTemplate(user, input) {
    const me = await ensureUser(user);
    const template = await store.getTemplate(me.id, Number(input?.templateId));
    if (!template) throw new AppError('این قالب پیدا نشد.', 'NOT_FOUND');
    const updated = await store.updateTemplate(me.id, template.id, {
      name: validateTemplateName(input?.name), updatedAt: now(),
    });
    return { template: publicTemplate(updated) };
  }

  async function duplicateTemplate(user, input) {
    const me = await ensureUser(user);
    const template = await store.getTemplate(me.id, Number(input?.templateId));
    if (!template) throw new AppError('این قالب پیدا نشد.', 'NOT_FOUND');
    const copy = await store.insertTemplate({
      userId: me.id,
      name: validateTemplateName(`${template.name} (کپی)`),
      content: cloneContent(template.content),
      createdAt: now(), updatedAt: now(),
    });
    return { template: publicTemplate(copy) };
  }

  async function deleteTemplate(user, input) {
    const me = await ensureUser(user);
    const templateId = Number(input?.templateId);
    const template = await store.getTemplate(me.id, templateId);
    if (!template) throw new AppError('این قالب پیدا نشد.', 'NOT_FOUND');
    await store.deleteTemplate(me.id, templateId);
    return { ok: true, templateId };
  }

  const ACTIONS = {
    bootstrap: (user) => bootstrap(user),
    addChannel,
    removeChannel,
    savePost,
    deleteDraft,
    publish,
    applyEdit,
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
      throw new AppError('این درخواست شناخته نشد؛ برنامه را دوباره باز کن.', 'UNKNOWN_ACTION');
    }
    return handler(user, input || {});
  }

  // ---------- bot chat ----------

  const appKeyboard = {
    inline_keyboard: [
      [{ text: '🚀 باز کردن پیام‌ساز', web_app: { url: MINI_APP_URL } }],
    ],
  };

  async function sendGuide(chatId) {
    try {
      await api.sendMessage({
        chat_id: chatId,
        text: guideText(),
        reply_markup: appKeyboard,
        link_preview_options: { is_disabled: true },
      });
    } catch {
      // The user blocked the bot; nothing to do.
    }
  }

  function messageMedia(message) {
    if (Array.isArray(message.photo) && message.photo.length) {
      const largest = message.photo[message.photo.length - 1];
      return { kind: 'photo', fileId: largest.file_id, fileUniqueId: largest.file_unique_id, name: null };
    }
    if (message.video) {
      return { kind: 'video', fileId: message.video.file_id, fileUniqueId: message.video.file_unique_id, name: message.video.file_name || null };
    }
    if (message.animation) {
      return { kind: 'animation', fileId: message.animation.file_id, fileUniqueId: message.animation.file_unique_id, name: message.animation.file_name || null };
    }
    if (message.document) {
      return { kind: 'document', fileId: message.document.file_id, fileUniqueId: message.document.file_unique_id, name: message.document.file_name || null };
    }
    return null;
  }

  async function handleMessage(message) {
    if (message?.chat?.type !== 'private') return { ok: false, ignored: true };
    const user = message.from;
    if (!user?.id) return { ok: false, ignored: true };
    const chatId = message.chat.id;
    await ensureUser(user);

    const text = typeof message.text === 'string' ? message.text.trim() : '';
    if (/^\/(start|help)(@\S+)?(\s|$)/.test(text)) {
      await sendGuide(chatId);
      return { ok: true, action: 'guide' };
    }

    const media = messageMedia(message);
    if (media?.fileId) {
      if (await rateLimited(user.id, 'media')) {
        try {
          await api.sendMessage({
            chat_id: chatId,
            text: 'رسانه‌های زیادی پشت سر هم فرستادی؛ کمی صبر کن و دوباره بفرست.',
            reply_markup: appKeyboard,
          });
        } catch { /* blocked */ }
        return { ok: false, action: 'media', rateLimited: true };
      }
      const mediaGroupId = message.media_group_id || null;
      // Album: every item is stored, only the first confirms.
      const groupSeen = mediaGroupId
        ? await store.findMediaByGroup(user.id, mediaGroupId)
        : null;
      const saved = await store.insertMedia({
        userId: user.id,
        kind: media.kind,
        fileId: media.fileId,
        fileUniqueId: media.fileUniqueId || null,
        name: media.name,
        mediaGroupId,
        createdAt: now(),
      });
      if (!groupSeen) {
        try {
          await api.sendMessage({
            chat_id: chatId,
            text: mediaGroupId
              ? 'آلبوم ذخیره شد ✅\nداخل پیام‌ساز، در بخش رسانه پیدایش می‌کنی.'
              : 'رسانه ذخیره شد ✅\nداخل پیام‌ساز، در بخش رسانه پیدایش می‌کنی.',
            reply_markup: appKeyboard,
          });
        } catch { /* blocked */ }
      }
      return { ok: true, action: 'media', media: publicMedia(saved) };
    }

    // Anything else: the short guide, rate-limited so a chatty
    // user (or a loop) cannot spam themselves.
    if (!(await rateLimited(user.id, 'guide'))) {
      await sendGuide(chatId);
    }
    return { ok: true, action: 'guide' };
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
    const parsed = parseCallbackData(query?.data);
    if (!parsed || !query?.from?.id) {
      if (query?.id) await answer(null);
      return { ok: false, ignored: true };
    }
    const pub = await store.getPublicationById(parsed.publicationId);
    const button = pub ? flattenButtons(pub.content)[parsed.flatIndex] : null;
    if (!pub || pub.status !== 'published' || button?.type !== 'callback') {
      await answer('این دکمه دیگر فعال نیست.');
      return { ok: false, ignored: true };
    }
    await answer(button.value || button.text);
    return { ok: true, publicationId: pub.id, buttonIndex: parsed.flatIndex };
  }

  return {
    dispatch,
    bootstrap,
    addChannel,
    removeChannel,
    savePost,
    deleteDraft,
    publish,
    applyEdit,
    applyEdits,
    deletePublication,
    saveTemplate,
    deleteTemplate,
    handleMessage,
    handleCallback,
  };
}

// Re-exported so tests can build expected callback data without
// reaching into model.js directly.
export { callbackData, plainText, endRows };
