/* SPDX-License-Identifier: AGPL-3.0-only */
import { MessagePolicy, type RepeatEntry } from '../../../js/services/message-policy.js';

/** Room-scoped history survives reconnects, renames and DO hibernation. */
export class ChatModeration {
  constructor(private sql: SqlStorage) {
    sql.exec('CREATE TABLE IF NOT EXISTS chat_moderation (id INTEGER PRIMARY KEY, actor TEXT NOT NULL, content TEXT NOT NULL, timestamp INTEGER NOT NULL)');
    sql.exec('CREATE INDEX IF NOT EXISTS chat_moderation_time ON chat_moderation(timestamp)');
    if (!sql.exec<{ name: string }>('PRAGMA table_info(chat_moderation)').toArray().some(col => col.name === 'target')) {
      sql.exec('ALTER TABLE chat_moderation ADD COLUMN target INTEGER');
    }
  }

  // Call inside the same transaction that stores the accepted message. Rejected
  // attempts neither extend the waiting period nor become evidence for others.
  accept(actor: string, text: string, target: number, now = Date.now()) {
    const content = MessagePolicy.fingerprint(text);
    const recent = this.sql.exec<RepeatEntry>('SELECT actor,content,timestamp FROM chat_moderation WHERE timestamp>?', now - MessagePolicy.WINDOW_MS).toArray();
    const result = MessagePolicy.decide(recent, actor, content, now);
    if (!result.allowed) return result;
    this.sql.exec('DELETE FROM chat_moderation WHERE timestamp<=?', now - MessagePolicy.WINDOW_MS);
    if (content) this.sql.exec('INSERT INTO chat_moderation(actor,content,timestamp,target) VALUES(?,?,?,?)', actor, content, now, target);
    return result;
  }
  revise(target: number, text: string | null) {
    if (text === null) this.sql.exec('DELETE FROM chat_moderation WHERE target=?', target);
    else this.sql.exec('UPDATE chat_moderation SET content=? WHERE target=?', MessagePolicy.fingerprint(text), target);
  }
}
