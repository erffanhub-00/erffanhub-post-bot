// Public channel the bot publishes to. The bot must be a channel
// admin with only the "post messages" permission.
export const CHANNEL = '@erffan_hub';

// SHA-256 hex of the one-time setup code. The code itself is never
// stored in the repo; after the owner claims the bot it is useless.
export const SETUP_CODE_HASH =
  '4aadb7510d7fe66318e9e6c1e8e9c896515f0543fed78f479f635a7de6ab0588';

// Post-builder Mini App (GitHub Pages). Opened from inside the bot,
// it sends the finished draft back with sendData; no token in it.
export const BUILDER_URL = 'https://erffanhub-00.github.io/erffanhub-post-bot/?v=3';
