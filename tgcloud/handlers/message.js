// Message handler: wires the real sdk into lib/flow.js.

import { api } from 'sdk';
import * as store from '../lib/store.js';
import { createFlow } from '../lib/flow.js';

const flow = createFlow({ api, store });

export default async function (message, ctx) {
  await flow.handleMessage(message);
}
