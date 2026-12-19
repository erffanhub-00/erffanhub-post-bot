# Erffan Hub Post Bot

[فارسی](README_fa.md)

A private Telegram bot, running on Telegram Serverless, that builds
posts for the [Erffan Hub](https://t.me/erffan_hub) channel with
colored buttons under the post. The post itself is a normal
Telegram message, so it looks exactly like a hand-written channel
post. Only the channel owner can use it; everyone else gets
silence.

## Tutorial: making a post

`/start` opens a menu with two ways to build a post:

- **Step by step** — the bot walks you through it: title, body,
  buttons (one per message), button layout (stacked or side by
  side), hashtag shelf, then the exact preview. Every step has
  back and cancel buttons.
- **One message** — send the whole copy-ready draft at once:
  short title, simple body, hashtag on its own line, then one
  button per line:

```text
🧰 Post title

Simple, short body text.
A blank line starts a new paragraph.

سبز | Main action | https://example.com
آبی | Second link | https://github.com/erffanhub-00
#Tools@erffan_hub
```

Rules of the format:

- A button line is `color | button text | link`. Colors: سبز
  (green), آبی (blue), قرمز (red), خاکستری (grey) — the English
  names work too. You choose the layout: one button per line
  stacks them, and buttons joined with ` + ` on one line sit
  side by side in one row.
- Green is the main action, blue the second link, grey neutral or
  archive, red only for a real warning. Keep it to three buttons
  at most so the post stays clean.
- No bare links inside the text; every link becomes a button.
- The hashtag goes on its own line with the channel id attached
  (`#Tools@erffan_hub`), so it only searches inside the channel,
  never mixed into a Persian sentence. Erffan Hub shelves:
  `#Learn` `#CheatSheet` `#Tools` `#Help` `#Showcase`.
- Lines of one section stay together and a blank line starts a
  new paragraph — the same layout as a hand-written channel post.
- Every other line is post text. A malformed button line is a
  Persian error message, never silent post text — fix it and
  resend.

Then:

1. The bot shows the exact preview, plus «انتشار» (publish) and
   «لغو» (cancel). Nothing reaches the channel until publish.
2. Publish posts it to the channel as a normal message with the
   colored buttons under it, so comments stay open exactly as on
   a hand-written post.
3. Cancel deletes the preview and publishes nothing. Sending a
   new draft replaces the pending preview.

The chat stays clean by itself: one live preview at a time, help
and warnings replace each other instead of piling up, your draft
message is deleted once the preview is made (it stays if there is
an error, so you can fix it), and after publishing only one
«منتشر شد» message with a view-post button remains.

## Setup (your own copy)

1. Create the bot in @BotFather and switch on **Serverless** for
   it.
2. Add the bot as a channel admin with only the **post messages**
   permission.
3. In `tgcloud/lib/config.js`, set your channel and the SHA-256
   hash of a one-time setup code you invent:

   ```sh
   node -e "console.log(require('crypto').createHash('sha256').update('YOUR-CODE').digest('hex'))"
   ```

4. Deploy:

   ```powershell
   npx tgcloud login
   npx tgcloud push
   npx tgcloud migrate
   ```

5. Open the bot and claim it:

   ```text
   /setup YOUR-CODE
   ```

   Only the hash of the code lives in the repo; once claimed, the
   code is useless and the bot answers only its owner.

## Layout

- `tgcloud/handlers/` — thin wiring from the platform `sdk` into
  the bot logic.
- `tgcloud/lib/flow.js` — all the logic, dependency-injected and
  tested with fakes.
- `tgcloud/lib/pure.js` — draft parsing and the help text.
- `tgcloud/lib/rich-buttons.js` — the small colored-buttons helper:
  colored in-bubble buttons, send/edit with inline-keyboard
  fallback, no dependencies.
- `tgcloud/lib/store.js` + `tgcloud/schema.js` — one small
  `settings` table holding the claimed owner id, the pending
  draft and the last notice id. Nothing else is stored.
- `tgcloud/lib/config.js` — the channel and the hash of the
  one-time setup code.
- `test/` — tests for parsing and the full flow.

## Development

```sh
npm test
npm run check
```

## License

[MIT](LICENSE)

## Me
[![Telegram](https://img.shields.io/badge/Telegram-erffan__hub-blue?style=for-the-badge&logo=telegram)](https://t.me/erffan_hub)
[![Twitter](https://img.shields.io/badge/Twitter-@Erffanhub__00-000000?style=for-the-badge&logo=x&logoColor=white)](https://x.com/Erffanhub_00)
[![Gist](https://img.shields.io/badge/Gist-Profile-000000?style=for-the-badge&logo=github)](https://gist.github.com/erffanhub-00)
[![Github](https://img.shields.io/badge/Github-Profile-000000?style=for-the-badge&logo=github)](https://github.com/erffanhub-00)
