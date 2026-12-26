// Callback handler: clicks on published posts
// (clk:<publicationId>:<flatIndex>) are recorded and answered
// with a toast; anything else is ignored safely.

import { api } from 'sdk';
import * as store from '../lib/store.js';
import { createService } from '../lib/service.js';

const service = createService({ api, store });

export default async function (query) {
  await service.handleCallback(query);
}
