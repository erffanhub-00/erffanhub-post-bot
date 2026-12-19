# Erffan Hub Post Bot

[فارسی](README_fa.md)

A public Telegram bot, running on Telegram Serverless, that builds
channel posts with colored or glass buttons under the post. Anyone
can use it: each user registers their own channel and publishes
only there. The post itself is a normal Telegram message, so it
looks exactly like a hand-written channel post and comments stay
open.

## First: your channel

1. Add the bot as an admin in your channel, with only the
   **post messages** permission.
2. Open the bot, tap «کانال من» (my channel) and send your channel
   username, e.g. `@erffan_hub`.

## Tutorial: making a post

`/start` opens the menu. There are two modes:

### Mode 1 — Ready text + button management (main)

1. Send the complete, clean post text — title, body and hashtag
   all inside it. Your message appears at once as the live
   preview, with button controls under it.
2. Tap «افزودن دکمه» (add button) and send the button:
   `button text | https://example.com`
3. Pick its color: green, blue, red, grey or glass.
4. Pick its place: beside the previous button (same row — keep
   adding to that row as much as you like) or a new row. Rows are
   fully free: any number of buttons, any arrangement, any mix
   of colors. The preview under your message updates live, and
   «حذف آخرین دکمه» removes the last one. No buttons is fine too.
5. Tap «تمام شد» (done), see the final preview, then
   «انتشار» (publish).

### Mode 2 — Buttons inside the text

Send the whole draft in one message, one button per line:

```text
🧰 Post title

Simple, short body text.
A blank line starts a new paragraph.

سبز | Main action | https://example.com
آبی | Second link | https://github.com/erffanhub-00
#Tools@erffan_hub
```

- A button line is `color | button text | link`. Colors: سبز
  (green), آبی (blue), قرمز (red), خاکستری (grey), شیشه‌ای
  (glass) — the English names work too.
- One button per line stacks them; buttons joined with ` + ` on
  one line sit side by side in one row.
- Green is the main action, blue the second link, red only for a
  real warning, grey and glass neutral.
- A malformed button line is a Persian error message, never
  silent post text — fix it and resend.

In both modes nothing reaches your channel until you tap publish;
cancel deletes the preview and publishes nothing. The chat stays
clean by itself: one live preview at a time, menus and warnings
replace each other instead of piling up, your answers are deleted
once used, and after publishing only one «منتشر شد» message with a
view-post button remains.

## Setup (your own copy)

1. Create the bot in @BotFather and switch on **Serverless** for
   it.
2. Deploy:

   ```powershell
   npx tgcloud login
   npx tgcloud push
   npx tgcloud migrate
   ```

3. Open the bot, register your channel from «کانال من», and add
   the bot as a channel admin with only the **post messages**
   permission. Every user does the same for their own channel —
   there is no setup code and no owner.

## Layout

- `tgcloud/handlers/` — thin wiring from the platform `sdk` into
  the bot logic.
- `tgcloud/lib/flow.js` — all the logic, dependency-injected and
  tested with fakes; per-user state keyed `user:<id>:<name>`.
- `tgcloud/lib/pure.js` — draft/button parsing, channel
  validation, menu and guide texts.
- `tgcloud/lib/rich-buttons.js` — the small colored-buttons
  helper, no dependencies.
- `tgcloud/lib/store.js` + `tgcloud/schema.js` — one small
  `settings` table holding each user's channel, wizard, pending
  draft and last notice id. Nothing else is stored.
- `test/` — tests for parsing and the full flow.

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
