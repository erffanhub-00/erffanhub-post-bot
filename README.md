![Post Bot](assets/banner-jellykit.svg)

# Erffan Hub Post Bot

> [فارسی](README_fa.md)

[![Telegram Bot](https://img.shields.io/badge/Telegram-%40erffanhub__post__bot-2CA5E0?style=for-the-badge&logo=telegram)](https://t.me/erffanhub_post_bot)
[![Mini App](https://img.shields.io/badge/Telegram-Mini%20App-2ea6ff?style=for-the-badge&logo=telegram)](https://app9129146372.tgcloud.ai/)

A public SaaS post builder for Telegram channels, running
entirely on Telegram Serverless. Open the Mini App from the
bot, build the post, and publish it to your own channels with
colored or glass buttons — no copy-paste, no signup, no
password. Everyone uses the same bot; everyone sees and
publishes only their own channels and posts. The whole app
and bot speak **Persian and English**; pick your language in
Settings and it is saved to your account.

- **Bot:** [@erffanhub_post_bot](https://t.me/erffanhub_post_bot)
- **Mini App:** [app9129146372.tgcloud.ai](https://app9129146372.tgcloud.ai/)
  (open it from inside the bot so Telegram can sign you in)

## The app in four sections

- **Home** is a management dashboard: your channel, draft and
  published counts, search and filters, and every post with
  its live channel publications. Deleted posts leave the list
  for good — deleting from a channel removes the record, and
  the post returns to draft so you can delete or republish it.
- **New post** is the builder, in four managed steps:
  1 text, 2 buttons, 3 media and caption, 4 publish. Paste
  a whole post (tucked under step 1) and it splits itself
  into text, hashtag and button rows. Buttons sit in the
  middle of the text or at the end, each with its own color
  (green, blue, red, grey, glass) and type (link, callback,
  copy text, disabled badge), explained in place. The live
  preview sits beside the builder on wide screens and folds
  away on phones. Drafts autosave on the server.
- **Templates**: ready sales, news, crypto, download and
  announcement templates plus your personal ones, with
  search, an all/ready/mine filter and a real preview of the
  text and colored buttons as they will look. One tap opens
  a template in the builder; personal templates save from
  the current post and rename, duplicate and delete.
- **Settings**: appearance (dark/light theme, Persian/English
  language), your Telegram channels, pre-selected publish
  channels, the full step-by-step guide, and about/version —
  one place, no duplicate sections. On wide screens the app
  uses a sidebar; on phones a bottom bar, with an
  edit/preview toggle in the builder.

## How it works

1. Open the bot and tap “Open post builder”. The Mini App
   opens inside Telegram and the platform verifies who you are.
2. In Settings, add your channel. Make the bot an admin in
   each channel with **post, edit and delete messages**
   permission. The bot verifies that you are the channel's
   creator or an administrator — nobody can publish to
   someone else's channel, and ownership is checked again
   before every publish, edit and delete.
3. Build the post, pick the channels and publish. The same
   post goes to every selected channel, with a separate
   result per channel.
4. Manage everything later from the Home dashboard: reopen a
   draft, edit a published post and apply the edit to the
   channel message, or delete it from the channel.
5. Forward any post to the bot and it becomes an editable
   draft: text with its formatting (bold, links, code, …),
   photo/video/file or a whole album as one draft, its
   caption and its link buttons with their colors.
   Republishing sends a fresh message, so no “forwarded
   from” label appears. Callback buttons belong to the
   original bot, so they become a disabled badge you can
   edit or delete — never a fake working button. Text or
   media you send the bot directly becomes a draft too. (A
   channel with protected content cannot be forwarded at
   all; Telegram blocks it.)

Buttons in the middle of the text publish inside the message;
buttons only at the end publish as a normal Telegram message
with colored buttons under it, exactly like a hand-written
post. Hashtags are fully yours: write, edit or remove any
tag as chips under the text (suggestions are only shortcuts),
and they publish on their own line at the very bottom. Turn
on “Append channel id to hashtags” and publishing appends
that channel's own id (`#Tools@erffan_hub`) so hashtag
search stays inside the channel — each selected channel
gets its own id, and a private channel without a username
gets plain hashtags.

## Media

- Send or forward a photo, video, file or album to the bot;
  it becomes its own draft and also lands in your media
  inbox in step 3 of the builder, grouped per album in
  arrival order. Every item shows whether it is free or
  attached to which post; attach, detach, replace or delete
  it, or clear all free media at once. Deleting from the
  inbox really removes it there and never breaks posts —
  they keep their own copy. Media can also be added by URL.
- The caption is kept separate from the post text, edited in
  its own box under the media, so a photo's caption never
  mixes with a post body. A single media item carries the
  caption and buttons under it. An album cannot carry
  buttons in Telegram, so you choose: buttons in a follow-up
  message under the album, or no buttons.
- Scheduling is not in yet: Telegram Serverless has no clock
  trigger, so timed publishing needs a small external
  trigger and is a later phase — there are no fake schedule
  buttons.

## Security

- Identity comes from Telegram itself (platform-verified
  Mini App init data); every database query is scoped to the
  signed-in user.
- Channel ownership is verified when a channel is added and
  again before publish, edit and delete.
- Button and media URLs must be https (or tg:// for
  buttons); user text is never treated as markup, so no
  hidden links or formatting can be injected. Forwarded
  formatting is kept as validated Telegram entities only.
  Size caps and per-user rate limits keep abuse down. No
  token or secret lives in the Mini App or this repo.

## Run your own copy

1. Create a bot in @BotFather and switch on **Serverless**.
2. Deploy with the tgcloud CLI:

   ```sh
   npm install
   npx tgcloud login
   npx tgcloud push
   npx tgcloud migrate
   ```

3. Point `MINI_APP_URL` in `tgcloud/lib/model.js` at your own
   app address, push again, and open your bot.

## Project layout

- `app/index.html` — the bilingual Mini App (static, RTL/LTR,
  no build step), hosted by Telegram Serverless.
- `tgcloud/endpoints/app.js` — the Mini App's server
  endpoint; the platform verifies the caller before it runs.
- `tgcloud/handlers/` — bot chat: `/start` short guide,
  `/help` full guide, forward/send-to-bot draft import,
  callback button answers.
- `tgcloud/lib/service.js` — all business logic: channels,
  posts, publishing, editing, templates and language.
- `tgcloud/lib/model.js` — pure validation, rendering and
  ready templates.
- `tgcloud/lib/i18n.js` — every server/bot string in Persian
  and English, plus the bot guide.
- `tgcloud/lib/store.js` + `tgcloud/schema.js` — the
  database: users, channels, posts, publications, templates
  and media, every row owned by one user.
- `test/` — service, security, rendering and Mini App tests
  with fakes.

## Development

```sh
npm test
npm run check
```

## License

[MIT](LICENSE)

---

## Me
[![Telegram](https://img.shields.io/badge/Telegram-erffan__hub-blue?style=for-the-badge&logo=telegram)](https://t.me/erffan_hub)
[![Twitter](https://img.shields.io/badge/Twitter-@Erffanhub__00-000000?style=for-the-badge&logo=x&logoColor=white)](https://x.com/Erffanhub_00)
[![Gist](https://img.shields.io/badge/Gist-Profile-000000?style=for-the-badge&logo=github)](https://gist.github.com/erffanhub-00)
[![Github](https://img.shields.io/badge/Github-Profile-000000?style=for-the-badge&logo=github)](https://github.com/erffanhub-00)
