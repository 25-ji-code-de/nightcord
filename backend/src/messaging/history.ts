/* SPDX-License-Identifier: AGPL-3.0-only */
import { reactionsByTargets } from './reactions';
type Row = { id: number; name: string; message: string; timestamp: number; profile: string; meta: string };
export const HISTORY_PAGE_SIZE = 100;

/** Timestamps are strictly increasing in ChatRoom, including across hibernation. */
export function chatHistory(sql: SqlStorage, after?: number, before?: number) {
  const first = sql.exec<Row>('SELECT id,timestamp FROM messages ORDER BY id LIMIT 1').toArray()[0];
  const latest = sql.exec<Row>('SELECT timestamp FROM messages ORDER BY id DESC LIMIT 1').toArray()[0];
  const forward = after !== undefined;
  const rows = sql.exec<Row>(
    'SELECT id,name,message,timestamp,profile,meta FROM messages WHERE timestamp ' + (forward ? '> ? ORDER BY timestamp ASC' : '< ? ORDER BY timestamp DESC') + ' LIMIT ?',
    forward ? after : before ?? Number.MAX_SAFE_INTEGER, HISTORY_PAGE_SIZE + 1,
  ).toArray();
  const page = rows.slice(0, HISTORY_PAGE_SIZE);
  if (!forward) page.reverse();
  const reactions = reactionsByTargets(sql, page.map(row => row.timestamp));
  return {
    messages: page.map(row => {
      const list = reactions.get(row.timestamp);
      return {
        name: row.name, message: row.message, timestamp: row.timestamp,
        user: { isMobile: false, ...JSON.parse(row.profile) }, ...JSON.parse(row.meta),
        ...(list ? { reactions: list } : {}),
      };
    }),
    more: rows.length > HISTORY_PAGE_SIZE,
    oldestTimestamp: first?.timestamp || 0,
    latestTimestamp: latest?.timestamp || 0,
    truncated: forward && after > 0 && !!first && first.id > 1 && after < first.timestamp,
  };
}
