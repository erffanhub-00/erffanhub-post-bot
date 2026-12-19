import { table, text } from 'sdk/db';

// The only table: settings holds the claimed owner id and the one
// pending draft. Nothing else is stored.
export const settings = table('settings', {
  key: text('key').primaryKey(),
  value: text('value'),
});
