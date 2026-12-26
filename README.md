# Erffan Hub Post Bot

[فارسی](README_fa.md)

[![Telegram Bot](https://img.shields.io/badge/Telegram-%40erffanhub__post__bot-2CA5E0?style=for-the-badge&logo=telegram)](https://t.me/erffanhub_post_bot)
[![Mini App](https://img.shields.io/badge/Telegram-Mini%20App-2ea6ff?style=for-the-badge&logo=telegram)](https://app9129146372.tgcloud.ai/)

A public SaaS post builder for Telegram channels, running
entirely on Telegram Serverless. Open the Mini App from the
bot, build the post, and publish it to your own channels with
colored or glass buttons — no copy-paste, no signup, no
password. Everyone uses the same bot; everyone sees and
publishes only their own channels and posts.

- **Bot:** [@erffanhub_post_bot](https://t.me/erffanhub_post_bot)
- **Mini App:** [app9129146372.tgcloud.ai](https://app9129146372.tgcloud.ai/)
  (open it from inside the bot so Telegram can sign you in)

## How it works

1. Open the bot and tap «🚀 باز کردن پیام‌ساز». The Mini App
   opens inside Telegram and the platform verifies who you are.
2. First open asks for one thing only: add your channel. Make the bot an
   admin in each channel with **post, edit and delete
   messages** permission. The bot verifies that you are the
   channel's creator or an administrator — nobody can publish
   to someone else's channel, and ownership is checked again
   before every publish, edit and delete.
3. Build the post in «ساخت پست»: paste the whole post and it
   splits itself into text blocks, hashtag and button rows,
   or build block by block. Buttons can sit in the middle of
   the text or at the end, each with its own color (green,
   blue, red, grey, glass) and type (link, callback, copy
   text, disabled badge) — every type is explained in place,
   new buttons and text blocks start empty, and clear move
   controls arrange blocks, rows and buttons. Drafts autosave
   on the server.
4. Pick the channels and publish. The same post goes to every
   selected channel, with a separate result per channel.
5. Manage everything later from home («خانه»): reopen a draft,
   edit a published post and apply the edit to the channel
   message, delete it from the channel, and see callback
   button click counts.

Buttons in the middle of the text publish inside the message;
buttons only at the end publish as a normal Telegram message
with colored buttons under it, exactly like a hand-written
post. A trailing hashtag block stays at the very bottom.

## Media, templates, stats

- **Media:** send a photo, video, file or album to the bot and
  it lands in your media inbox inside the Mini App, or add
  media by URL. A single media item carries the caption and
  buttons under it. An album cannot carry buttons in
  Telegram, so you choose: buttons in a follow-up message
  under the album, or no buttons.
- **Templates:** ready templates for sales, news, crypto,
  downloads and announcements, plus your own saved templates.
- **Click stats:** callback buttons report their clicks and
  the counts show per published post. Direct link buttons do
  not report clicks to the bot, so link stats are not shown.
- **Scheduling** is not in yet: Telegram Serverless has no
  clock trigger, so timed publishing needs a small external
  trigger and is a later phase — there are no fake schedule
  buttons.

## Security

- Identity comes from Telegram itself (platform-verified Mini
  App init data); every database query is scoped to the
  signed-in user.
- Channel ownership is verified when a channel is added and
  again before publish, edit and delete.
- Button and media URLs must be https (or tg:// for buttons);
  user text is never treated as markup, so no hidden links or
  formatting can be injected. Size caps and per-user rate
  limits keep abuse down. No token or secret lives in the
  Mini App or this repo.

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

- `app/index.html` — the Mini App (static, Persian RTL, no
  build step), hosted by Telegram Serverless.
- `tgcloud/endpoints/app.js` — the Mini App's server endpoint;
  the platform verifies the caller before it runs.
- `tgcloud/handlers/` — bot chat: `/start` guide with the
  Mini App button, media inbox, callback click recording.
- `tgcloud/lib/service.js` — all business logic: channels,
  posts, publishing, editing, templates, stats.
- `tgcloud/lib/model.js` — pure validation, rendering and
  ready templates.
- `tgcloud/lib/store.js` + `tgcloud/schema.js` — the database:
  users, channels, posts, publications, templates, clicks
  and media, every row owned by one user.
- `test/` — service, security and rendering tests with fakes.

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
