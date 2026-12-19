import { table, text } from 'sdk/db';

// The only table: per-user settings (channel, pending draft,
// awaiting-answer state, notice id), keyed «user:<id>:<name>». Nothing else.
export const settings = table('settings', {
  key: text('key').primaryKey(),
  value: text('value'),
});
