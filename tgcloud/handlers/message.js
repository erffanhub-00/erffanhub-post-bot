// Message handler: wires the real sdk into lib/flow.js.
// Config is imported as a namespace so a missing/extra key can never
// break the compile.

import { api } from 'sdk';
import * as rawConfig from '../lib/config.js';
import * as store from '../lib/store.js';
import { createFlow } from '../lib/flow.js';

const flow = createFlow({
  api,
  store,
  cfg: {
    channel: rawConfig.CHANNEL || '@erffan_hub',
    setupCodeHash: rawConfig.SETUP_CODE_HASH || '',
    builderUrl: rawConfig.BUILDER_URL || '',
  },
});

export default async function (message, ctx) {
  await flow.handleMessage(message);
}
