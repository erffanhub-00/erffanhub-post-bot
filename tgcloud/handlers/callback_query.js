// Callback handler: menu, wizard and «انتشار» / «لغو» buttons.

import { api } from 'sdk';
import * as store from '../lib/store.js';
import { createFlow } from '../lib/flow.js';

const flow = createFlow({ api, store });

export default async function (query, ctx) {
  await flow.handleCallback(query);
}
