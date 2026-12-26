// Mini App endpoint: one action dispatcher for the whole app.
// ctx.initData.user is verified by the platform; a call without
// valid init data never reaches here. The front-end calls
// Telegram.WebApp.Serverless.call('app', { action, … }, cb)
// with cb(err, result).

import { api, EndpointError } from 'sdk';
import * as store from '../lib/store.js';
import { createService } from '../lib/service.js';
import { AppError } from '../lib/model.js';

const service = createService({ api, store });

export default async function (input, ctx) {
  const user = ctx.initData?.user;
  if (!user?.id) {
    throw new EndpointError('کاربر مشخص نیست؛ برنامه را از داخل تلگرام باز کن. / User not identified; open the app inside Telegram.', {
      code: 'UNAUTHORIZED',
    });
  }
  try {
    return await service.dispatch(input?.action, input, user);
  } catch (error) {
    if (error instanceof AppError) {
      throw new EndpointError(error.message, { code: error.code });
    }
    throw error;
  }
}
