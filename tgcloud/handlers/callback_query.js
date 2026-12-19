// Callback handler: menu, channel and «انتشار» / «لغو» buttons.

import { api } from 'sdk';
import * as store from '../lib/store.js';
import { createFlow } from '../lib/flow.js';

const flow = createFlow({ api, store });

export default async function (query) {
  await flow.handleCallback(query);
}
