// Callback handler: the «انتشار» / «لغو» buttons under a preview.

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

export default async function (query, ctx) {
  await flow.handleCallback(query);
}
