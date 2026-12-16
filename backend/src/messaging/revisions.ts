/* SPDX-License-Identifier: AGPL-3.0-only */
import { MessagePolicy } from '../../../js/services/message-policy.js';
import { fail, identifier, sequence } from './protocol';

export type Metadata = {
  version?: number; editedAt?: number; recalled?: boolean; replyVersion?: number;
  questionId?: number; questionAt?: number; replyVersions?: Record<number, number>; forwardedAs?: string;
};
type Current = Metadata & { text: string; kind?: string; replyTo?: number };
type Version = { version: number; text: string; timestamp: number };
export type RevisionRow = { seq: number; sender_id: string; timestamp: number; payload: string };
export const byteSize = (text: string) => new TextEncoder().encode(text).length;

export function initRevisions(sql: SqlStorage) {
  sql.exec(`CREATE TABLE IF NOT EXISTS message_versions (
    target INTEGER NOT NULL, version INTEGER NOT NULL, text TEXT NOT NULL, timestamp INTEGER NOT NULL,
    operation TEXT NOT NULL, PRIMARY KEY(target,version), UNIQUE(target,operation))`);
  // One pointer per changed message, never a second copy of the body.
  sql.exec(`CREATE TABLE IF NOT EXISTS message_changes (
    cursor INTEGER PRIMARY KEY AUTOINCREMENT, target INTEGER UNIQUE NOT NULL, recalled INTEGER NOT NULL)`);
}

export function quoteVersion(target: Metadata | undefined, requested: unknown) {
  if (!target || target.recalled) return fail('invalid_reply');
  const version = requested === undefined ? target.version || 0 : sequence(requested);
  if (version > (target.version || 0)) return fail('invalid_reply');
  return version;
}

export function quoteVersions(input: Record<string, unknown>, text: string, get: (id: number) => Metadata | undefined, first?: number) {
  const ids = new Set<number>(first ? [first] : []);
  for (const token of MessagePolicy.layout(text).locks) {
    if (!['reply', 're'].includes(token.type)) continue;
    const id = Number(token.id);
    if (Number.isSafeInteger(id) && id > 0) ids.add(id);
  }
  const requested = input.replyVersions as Record<number, unknown> | undefined;
  const versions: Record<number, number> = {};
  const head = ids.values().next().value;
  if (!head) return {};
  for (const id of ids) {
    const target = get(id), version = requested?.[id] ?? (id === head ? input.replyVersion : undefined);
    if (target || version !== undefined || first === id) versions[id] = quoteVersion(target, version);
  }
  return { ...(versions[head] !== undefined ? { replyVersion: versions[head] } : {}), ...(ids.size > 1 ? { replyVersions: versions } : {}) };
}

export function versions(sql: SqlStorage, id: number, current: Current, timestamp: number) {
  if (current.recalled || !current.version) return fail('history_unavailable', 410);
  return { versions: [{ version: current.version, text: current.text, timestamp: current.editedAt || timestamp },
    ...sql.exec<Version>('SELECT version,text,timestamp FROM message_versions WHERE target=? ORDER BY version DESC', id).toArray()] };
}

// Invoked inside the same transaction as the current body, quotas and outbox.
export function revise(sql: SqlStorage, input: Record<string, unknown>, actor: string, owner: string,
  id: number, timestamp: number, current: Current, plain = false) {
  if (actor !== owner) return fail('not_sender', 403);
  const recall = input.action === 'recall', now = Date.now(), version = current.version || 0;
  if (!recall && input.action !== 'edit') return fail('invalid_request');
  const operation = identifier(input.operationId);
  if (current.recalled) return recall ? null : fail('message_recalled', 410);
  if (!recall && sql.exec('SELECT 1 FROM message_versions WHERE target=? AND operation=?', id, operation).toArray().length) return null;
  if (sequence(input.version) !== version) return fail('version_conflict', 409);
  if (now - (current.questionAt || timestamp) >= (recall ? MessagePolicy.RECALL_MS : MessagePolicy.EDIT_MS)) return fail('operation_expired', 409);
  let next: Current, bytes = 0;
  if (recall) {
    const old = sql.exec<Version>('SELECT text FROM message_versions WHERE target=?', id).toArray();
    for (const row of old) bytes -= byteSize(row.text) + 128;
    sql.exec('DELETE FROM message_versions WHERE target=?', id);
    next = { text: '', kind: 'text', recalled: true, version: version + 1 };
  } else {
    if (current.kind === 'sticker' || current.questionId) return fail('not_editable');
    if (version >= MessagePolicy.EDIT_LIMIT) return fail('edit_limit', 409);
    const result = MessagePolicy.edit(current.text, input.parts, plain);
    if (result.code !== undefined) return fail(result.code);
    if (result.text === current.text) return null;
    sql.exec('INSERT INTO message_versions VALUES(?,?,?,?,?)', id, version, current.text, current.editedAt || timestamp, operation);
    bytes += byteSize(current.text) + 128;
    next = { ...current, version: version + 1, editedAt: now, text: result.text };
  }
  const cursor = sql.exec<{ cursor: number }>('INSERT OR REPLACE INTO message_changes(target,recalled) VALUES(?,?) RETURNING cursor', id, Number(recall)).one().cursor;
  return { next, bytes, cursor };
}

export function changePage<T extends RevisionRow>(sql: SqlStorage, table: 'messages' | 'dm_messages', cursor: unknown) {
  const after = sequence(cursor);
  const rows = sql.exec<T & { cursor: number }>(`SELECT m.*,c.cursor FROM message_changes c JOIN ${table} m ON m.seq=c.target
    WHERE c.cursor>? ORDER BY c.cursor LIMIT 51`, after).toArray();
  const page = rows.slice(0, 50);
  return { rows: page, changeCursor: page.at(-1)?.cursor || after, moreChanges: rows.length > page.length };
}

export function revisePayload<T extends RevisionRow>(sql: SqlStorage, table: 'messages' | 'dm_messages', actor: string,
  input: Record<string, unknown>, row: T, state: { bytes: number }, limit: number) {
  const current = JSON.parse(row.payload);
  const result = revise(sql, input, actor, row.sender_id, row.seq, row.timestamp, current, table === 'dm_messages');
  if (!result) return null;
  const payload = JSON.stringify(result.next);
  state.bytes += result.bytes + byteSize(payload) - byteSize(row.payload);
  if (!result.next.recalled && state.bytes > limit) return fail(table === 'messages' ? 'room_capacity' : 'conversation_full', 507);
  sql.exec(`UPDATE ${table} SET payload=? WHERE seq=?`, payload, row.seq);
  return { row: { ...row, payload }, cursor: result.cursor };
}
