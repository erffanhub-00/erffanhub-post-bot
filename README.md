# Erffan Hub Post Bot

[فارسی](README_fa.md)

A public Telegram bot, running on Telegram Serverless, that turns
your ready post text into a channel post with colored or glass
buttons under it. Anyone can use it: each user registers their own
channel and publishes only there. The post itself is a normal
Telegram message, so it looks exactly like a hand-written channel
post — same font, same spacing, comments open.

## Connect your channel (once)

1. Add the bot as an admin in your channel, with only the
   **post messages** permission. It needs nothing else.
2. Open the bot, tap «کانال من» (my channel), and send your
   channel username.

That is all the setup there is. Every user does the same for their
own channel; nobody can publish to anyone else's.

## Learn to build your post

`/start` opens the menu. First decide which mode fits how you
already write:

- Your post text is ready and only needs buttons →
  **«متن آماده + دکمه‌ها»** (ready text + buttons).
- You write the text and its buttons together in one message →
  **«حالت داخل متن»** (buttons inside the text).

### Mode 1 — Ready text + button management

The bot never touches your text; it only manages the buttons
under it.

1. Send the complete post exactly as you want it seen — title,
   body and hashtag all inside it. It appears at once as a live
   preview, with button controls under it.
2. Tap «افزودن دکمه» (add button) and send one button as
   `button text | link`.
3. Pick the button's color.
4. Pick its place. This one choice builds the whole layout:
   «کنار دکمه قبلی» (beside the previous button) keeps it in the
   same row — keep choosing it to grow that row as wide as you
   like; «ردیف جدید» (new row) starts the next row. Row by row,
   any number of buttons, any arrangement, any mix of colors.
   The preview updates after every button, and
   «حذف آخرین دکمه» removes the last one if you change your mind.
5. Tap «تمام شد» (done), check the final preview, then
   «انتشار» (publish). Posting with no buttons is fine too.

### Mode 2 — Buttons inside the text

Write everything in one message: the post text as you want it
seen, and wherever a button belongs, a button line in the form
`color | button text | link`. A blank line starts a new
paragraph; put the hashtag at the end of the text.

The layout rule is the line itself: one button line is one row
under the post, and buttons joined with ` + ` on the same line
sit side by side in that row — as many as you want. Write the
color first: سبز (green), آبی (blue), قرمز (red), خاکستری
(grey) or شیشه‌ای (glass); the English names work too. If a
button line is malformed, the bot answers with a Persian warning
and publishes nothing, so fix the line and resend.

### Choosing colors

Green is the post's main action. Blue is the second link. Grey
and glass are neutral, for quieter links. Red is only for a real
warning. Fewer buttons make a cleaner post: every button should
have one clear job.

### Preview and message management

In both modes you always see the exact preview first; nothing
reaches your channel until you tap «انتشار», and «لغو» (cancel)
deletes the preview and publishes nothing. The chat keeps itself
clean: one live preview at a time, menus and warnings replace
each other instead of piling up, your answers are deleted once
used, and after publishing only one «منتشر شد» message with a
view-post button remains.

## Message-builder website

Prefer building in the browser? The
[message builder](https://erffanhub-00.github.io/erffanhub-post-bot/)
gives you the same button management: write the ready text, build
rows freely (any number of buttons per row, each with its own color
— green, blue, red, grey or glass — and type: link, callback, copy
text or disabled badge), and watch the live Telegram preview in both
forms: a normal message with buttons under it, or a Rich message
with buttons inside the bubble. The main path is publishing to your own channel: one
«copy draft and open the bot» button copies the draft and opens
@erffanhub_post_bot — paste it in the in-text mode, preview, and
publish. Register your channel once in «کانال من» and make the bot
an admin there first. That route carries link buttons in a normal
message; the site warns before skipping callback, copy-text or
disabled buttons, Rich mode, or HTML formatting, and offers
converting them instead. For your own bot there are also Bot API
JSON for
`sendMessage` or `sendRichMessage`, ready JavaScript and Python
snippets, and a fallback keyboard. Drafts and JSON import back into
the editor, your work autosaves, and a share link carries the whole
message. The site never asks for a token.

## Run your own copy

1. Create a bot in @BotFather and switch on **Serverless** for it.
2. Install dependencies and deploy with the tgcloud CLI:

   ```sh
   npm install
   npx tgcloud login
   npx tgcloud push
   npx tgcloud migrate
   ```

3. Open your bot, register your channel from «کانال من», and add
   the bot as a channel admin with only the **post messages**
   permission.

## Project layout

- `docs/index.html` — the message-builder website (static, no build step).

- `tgcloud/handlers/` — thin wiring from the platform `sdk` into
  the bot logic.
- `tgcloud/lib/flow.js` — all the logic: menu, both modes,
  preview, publish; dependency-injected and tested with fakes.
  Per-user state is keyed `user:<id>:<name>`.
- `tgcloud/lib/pure.js` — draft and button parsing, channel
  validation, menu and guide texts. No `sdk` import, so it tests
  under plain Node.
- `tgcloud/lib/buttons.js` — the small colored-buttons helper:
  button builders and sending one normal post message.
- `tgcloud/lib/store.js` + `tgcloud/schema.js` — one small
  `settings` table holding each user's channel, building state,
  pending draft and last notice id. Nothing else is stored.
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
