/* SPDX-License-Identifier: AGPL-3.0-only */
import { MessagePolicy } from '../../../js/services/message-policy.js';
import { fail, sequence } from './protocol';
import { initRevisions, quoteVersions, revise, versions, type Metadata } from './revisions';
import { clearReactions, pruneReactions } from './reactions';

type Row = { timestamp: number; message: string; profile: string; name: string; meta: string };
const wire = (row: Row) => ({ timestamp: row.timestamp, message: row.message, name: row.name,
  user: JSON.parse(row.profile), ...JSON.parse(row.meta) });

export class PublicRevisions {
  constructor(private sql: SqlStorage) {
    if (!sql.exec<{ name: string }>('PRAGMA table_info(messages)').toArray().some(column => column.name === 'meta')) {
      sql.exec("ALTER TABLE messages ADD COLUMN meta TEXT NOT NULL DEFAULT '{}'");
    }
    initRevisions(sql);
    sql.exec("CREATE INDEX IF NOT EXISTS messages_question ON messages(json_extract(meta,'$.questionId'))");
    sql.exec('CREATE TABLE IF NOT EXISTS change_floor (id INTEGER PRIMARY KEY, timestamp INTEGER NOT NULL)');
  }
  private get(id: number) {
    return this.sql.exec<Row>('SELECT * FROM messages WHERE timestamp=?', id).toArray()[0];
  }
  prepare(input: Record<string, unknown>, actor: string, timestamp: number): Metadata {
    const layout = MessagePolicy.layout(input.message as string);
    const meta: Metadata = quoteVersions(input, input.message as string, id => {
      const target = this.get(id); return target && JSON.parse(target.meta);
    });
    if (input.answerTo !== undefined) {
      const id = sequence(input.answerTo), question = this.get(id);
      if (!layout.ai || !layout.prefix || !question || JSON.parse(question.profile).id !== actor || JSON.parse(question.meta).questionId !== id
          || this.sql.exec("SELECT 1 FROM messages WHERE json_extract(meta,'$.questionId')=? AND timestamp!=?", id, id).toArray().length) return fail('invalid_question');
      meta.questionId = meta.questionAt = id;
    } else if (layout.ai && !layout.prefix) meta.questionId = meta.questionAt = timestamp;
    return meta;
  }
  action(actor: string, input: Record<string, unknown>, oldest = 0) {
    const id = sequence(input.target), row = this.get(id);
    if (!row || id < oldest && JSON.parse(row.profile).id !== actor) return fail('history_unavailable', 410);
    const meta: Metadata = JSON.parse(row.meta);
    if (input.action === 'status') return { current: wire(row), changes: [] };
    if (input.action === 'versions') return versions(this.sql, id, { ...meta, text: row.message }, id);
    const group = input.action === 'recall' && meta.questionId
      ? this.sql.exec<Row>("SELECT * FROM messages WHERE json_extract(meta,'$.questionId')=?", meta.questionId).toArray() : [row];
    const changes = [];
    for (const member of group) {
      const result = revise(this.sql, input, actor, JSON.parse(member.profile).id, member.timestamp, member.timestamp,
        { ...JSON.parse(member.meta), text: member.message });
      if (!result) continue;
      const { text, kind, ...updated } = result.next;
      if (updated.recalled) {
        const prefix = MessagePolicy.layout(member.message).prefix;
        if (prefix) updated.forwardedAs = prefix;
        clearReactions(this.sql, member.timestamp);
      }
      member.message = text; member.meta = JSON.stringify(updated);
      this.sql.exec('UPDATE messages SET message=?,meta=? WHERE timestamp=?', text, member.meta, member.timestamp);
      changes.push(wire(member));
    }
    return { changes, current: changes.find(change => change.timestamp === id) || wire(row) };
  }
  prune(lastId: number) {
    if (lastId <= 0) return;
    pruneReactions(this.sql, lastId);
    this.sql.exec('DELETE FROM message_versions WHERE target IN (SELECT timestamp FROM messages WHERE id<=?)', lastId);
    this.sql.exec('DELETE FROM messages WHERE id<=?', lastId);
    // Keep non-content receipts independently of public history. Remember the
    // cutoff so an old, sparse offline cache can fail closed across a gap.
    const floor = this.sql.exec<{ target: number }>('SELECT target FROM message_changes ORDER BY target DESC LIMIT 1 OFFSET 2000').toArray()[0];
    if (floor) {
      this.sql.exec('INSERT OR REPLACE INTO change_floor VALUES(1,?)', floor.target);
      this.sql.exec('DELETE FROM message_changes WHERE target<=?', floor.target);
    }
  }
  sync(authenticated: boolean) {
    const oldest = this.sql.exec<{ timestamp: number | null }>(
      'SELECT MIN(timestamp) AS timestamp FROM (SELECT timestamp FROM messages ORDER BY id DESC LIMIT ?)', authenticated ? 1000 : 100,
    ).one().timestamp || 0;
    const rows = this.sql.exec<Row & { target: number; recalled: number }>(`SELECT c.target,c.recalled,m.* FROM message_changes c
      LEFT JOIN messages m ON m.timestamp=c.target AND m.timestamp>=? ORDER BY c.target`, oldest).toArray();
    return { type: 'room:changes', verifiedAt: Date.now(), oldest,
      floor: this.sql.exec<{ timestamp: number }>('SELECT timestamp FROM change_floor').toArray()[0]?.timestamp || 0,
      changes: rows.map(row => row.timestamp ? wire(row) : { timestamp: row.target, recalled: !!row.recalled, unverified: !row.recalled }) };
  }
}
