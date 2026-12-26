// Message handler: /start short guide, /help full guide, and
// import — anything forwarded or sent in private chat (text,
// photo/video/file with caption, album) becomes an editable
// draft in the Mini App.

import { api } from 'sdk';
import * as store from '../lib/store.js';
import { createService } from '../lib/service.js';

const service = createService({ api, store });

export default async function (message) {
  await service.handleMessage(message);
}
