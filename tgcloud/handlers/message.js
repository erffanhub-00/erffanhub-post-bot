// Message handler: /start + /help guide with the Mini App
// button, and the media inbox (photo/video/document/animation
// sent in private chat is stored for the builder).

import { api } from 'sdk';
import * as store from '../lib/store.js';
import { createService } from '../lib/service.js';

const service = createService({ api, store });

export default async function (message) {
  await service.handleMessage(message);
}
