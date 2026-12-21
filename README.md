# Erffan Hub Post Bot

[فارسی](README_fa.md)

[![Telegram Bot](https://img.shields.io/badge/Telegram-%40erffanhub__post__bot-2CA5E0?style=for-the-badge&logo=telegram)](https://t.me/erffanhub_post_bot)
[![Message Builder](https://img.shields.io/badge/Website-Message%20Builder-2ea6ff?style=for-the-badge)](https://erffanhub-00.github.io/erffanhub-post-bot/)

A public Telegram bot for channel posts with colored or glass
buttons. The website builds the complete message; the bot only
publishes it. Anyone can use it, and everyone publishes only to
their own channel.

- **Build:** [message-builder website](https://erffanhub-00.github.io/erffanhub-post-bot/)
- **Publish:** [@erffanhub_post_bot](https://t.me/erffanhub_post_bot)

## Build on the website, publish with the bot

1. Add the bot as an admin in your channel, with only the
   **post messages** permission. The bot verifies that you are
   the channel's creator or an administrator — nobody can publish
   to someone else's channel.
2. On the website, write your channel id. Fastest start: paste
   the whole post into the «متن کامل پست» box — paragraphs, the
   hashtag line and button lines (`سبز | label | https://…`,
   side-by-side buttons joined with ` + `) split into blocks by
   themselves. Then just move, recolor, delete or add. Or build
   the message block by block: text blocks and button rows in any order, so
   buttons can sit in the middle of the text. Each row holds up
   to 8 buttons; each button has its own color (green, blue,
   red, grey or glass) and type (link, callback, copy text or
   disabled badge) — the site explains each type in place, new
   buttons and text blocks start empty with only a faint hint,
   and clear move controls arrange blocks, rows and buttons.
   «🗑 پاک کردن همه‌چیز و شروع از اول» clears everything after
   a confirmation. Put the hashtag in the last text block and
   it sits at the bottom-left of the post.
3. Tap «1. copy draft», then «2. open the bot», paste and send.
   The channel travels inside the draft and the bot sets it
   automatically.
4. Check the preview: «انتشار» publishes, «ویرایش» returns you
   to the website to edit, «لغو» cancels. Nothing reaches your
   channel before you publish.

Buttons in the middle of the text publish inside the message;
buttons only at the end publish as a normal Telegram message
with colored buttons under it, exactly like a hand-written post.

## The bot only publishes

`/start` is one short menu: build on the website, «کانال من»
(your channel: view, change or remove it) and the guide. Paste
the website output any time and the exact preview appears with
«انتشار» (publish), «ویرایش در سایت» (edit on the website) and
«لغو» (cancel). The bot never builds or edits messages itself.

## Choosing colors

Green is the main action, blue the second link, grey and glass
are neutral, red is only for a real warning. Fewer buttons make
a cleaner post; every button needs one clear job.

## Preview and message management

You always see the exact preview first. The chat keeps itself
clean: one live preview, menus and warnings replace each other,
your answers are deleted once used, and after publishing only
one «منتشر شد» message with a view-post button remains.

## Run your own copy

1. Create a bot in @BotFather and switch on **Serverless**.
2. Deploy with the tgcloud CLI:

   ```sh
   npm install
   npx tgcloud login
   npx tgcloud push
   npx tgcloud migrate
   ```

3. Open your bot and follow the guide: add the bot as a
   channel admin with only the **post messages** permission,
   build on the website and paste the output to publish.
   (Your own copy publishes through your bot; the website
   output names the channel, and ownership is verified.)

## Project layout

- `docs/index.html` — message-builder website (static, no build step).
- `tgcloud/handlers/` — thin wiring from the platform `sdk` into the logic.
- `tgcloud/lib/flow.js` — all bot logic: menu, channel, preview, publish.
- `tgcloud/lib/pure.js` — site-output parsing, channel validation, texts.
- `tgcloud/lib/buttons.js` — colored-button builders and post sending.
- `tgcloud/lib/store.js` + `tgcloud/schema.js` — one `settings`
  table: each user's channel, pending draft and notice id.
- `test/` — parsing, flow and website tests.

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
