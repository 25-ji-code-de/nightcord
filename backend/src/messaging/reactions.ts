/* SPDX-License-Identifier: AGPL-3.0-only */
import { NightcordEmojiData } from '../../../emoji-data.js';
import type { Profile } from '../identity';
import { fail, sequence } from './protocol';

export const MAX_REACTION_EMOJIS = 20;

export type ReactionUser = { id: string; name: string };
export type ReactionGroup = { emoji: string; count: number; users: ReactionUser[] };
type ReactionRow = { target: number; actor_id: string; emoji: string; actor_name: string; created_at: number };

const CANONICAL_EMOJIS = new Map<string, string>();
for (const shortcodes of Object.values(NightcordEmojiData.categories || {})) {
  if (!Array.isArray(shortcodes)) continue;
  for (const shortcode of shortcodes) CANONICAL_EMOJIS.set(shortcode.toLowerCase(), shortcode);
}

const byteSize = (text: string) => new TextEncoder().encode(text).length;

export function resolveReactionEmoji(value: unknown): string {
  if (typeof value !== 'string') return fail('invalid_emoji');
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 80) return fail('invalid_emoji');
  const canonical = CANONICAL_EMOJIS.get(trimmed.toLowerCase());
  if (!canonical) return fail('invalid_emoji');
  return canonical;
}

export function initReactions(sql: SqlStorage) {
  sql.exec(`CREATE TABLE IF NOT EXISTS message_reactions (
    target INTEGER NOT NULL,
    actor_id TEXT NOT NULL,
    emoji TEXT NOT NULL,
    actor_name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(target, actor_id)
  )`);
  sql.exec('CREATE INDEX IF NOT EXISTS message_reactions_target ON message_reactions(target, created_at)');
  sql.exec(`CREATE TABLE IF NOT EXISTS reaction_changes (
    cursor INTEGER PRIMARY KEY AUTOINCREMENT,
    target INTEGER UNIQUE NOT NULL
  )`);
}

function groupRows(rows: ReactionRow[]): ReactionGroup[] {
  const byEmoji = new Map<string, { emoji: string; firstAt: number; users: ReactionUser[] }>();
  for (const row of rows) {
    let entry = byEmoji.get(row.emoji);
    if (!entry) {
      entry = { emoji: row.emoji, firstAt: row.created_at, users: [] };
      byEmoji.set(row.emoji, entry);
    } else if (row.created_at < entry.firstAt) {
      entry.firstAt = row.created_at;
    }
    entry.users.push({ id: row.actor_id, name: row.actor_name });
  }
  return [...byEmoji.values()]
    .sort((a, b) => a.firstAt - b.firstAt || a.emoji.localeCompare(b.emoji))
    .map(entry => ({ emoji: entry.emoji, count: entry.users.length, users: entry.users }));
}

export function reactionsForTarget(sql: SqlStorage, target: number): ReactionGroup[] {
  const rows = sql.exec<ReactionRow>(
    'SELECT target, actor_id, emoji, actor_name, created_at FROM message_reactions WHERE target=? ORDER BY created_at ASC, actor_id ASC',
    target,
  ).toArray();
  return groupRows(rows);
}

export function reactionsByTargets(sql: SqlStorage, targets: number[]): Map<number, ReactionGroup[]> {
  const result = new Map<number, ReactionGroup[]>();
  const unique = [...new Set(targets.filter(t => Number.isSafeInteger(t) && t > 0))];
  if (!unique.length) return result;
  // Batch in chunks of 100 to stay well under SQLite parameter limits.
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = sql.exec<ReactionRow>(
      `SELECT target, actor_id, emoji, actor_name, created_at FROM message_reactions WHERE target IN (${placeholders}) ORDER BY target ASC, created_at ASC, actor_id ASC`,
      ...chunk,
    ).toArray();
    const perTarget = new Map<number, ReactionRow[]>();
    for (const row of rows) {
      let list = perTarget.get(row.target);
      if (!list) perTarget.set(row.target, list = []);
      list.push(row);
    }
    for (const [target, list] of perTarget) {
      const grouped = groupRows(list);
      if (grouped.length) result.set(target, grouped);
    }
  }
  return result;
}

export function reactionsSnapshot(sql: SqlStorage, oldest = 0): Record<number, ReactionGroup[]> {
  const rows = sql.exec<ReactionRow>(
    'SELECT target, actor_id, emoji, actor_name, created_at FROM message_reactions WHERE target>=? ORDER BY target ASC, created_at ASC, actor_id ASC',
    oldest,
  ).toArray();
  const perTarget = new Map<number, ReactionRow[]>();
  for (const row of rows) {
    let list = perTarget.get(row.target);
    if (!list) perTarget.set(row.target, list = []);
    list.push(row);
  }
  const snapshot: Record<number, ReactionGroup[]> = {};
  for (const [target, list] of perTarget) {
    const grouped = groupRows(list);
    if (grouped.length) snapshot[target] = grouped;
  }
  return snapshot;
}

export function toggleReaction(
  sql: SqlStorage,
  target: number,
  actor: Profile,
  rawEmoji: unknown,
  capacity?: { bytes: number; limit: number },
) {
  if (!actor.authenticated || !actor.id.startsWith('sekai:')) return fail('login_required', 401);
  const emoji = resolveReactionEmoji(rawEmoji);
  const existing = sql.exec<{ emoji: string; actor_name: string }>(
    'SELECT emoji, actor_name FROM message_reactions WHERE target=? AND actor_id=?',
    target, actor.id,
  ).toArray()[0];

  const actorName = actor.displayName.slice(0, 50);
  const rowBytes = (e: string, n: string) => byteSize(actor.id) + byteSize(e) + byteSize(n) + 64;
  let bytesDelta = 0;
  let active = false;

  if (existing && existing.emoji === emoji) {
    sql.exec('DELETE FROM message_reactions WHERE target=? AND actor_id=?', target, actor.id);
    bytesDelta = -rowBytes(existing.emoji, existing.actor_name);
    active = false;
  } else {
    const hasEmoji = !!sql.exec('SELECT 1 FROM message_reactions WHERE target=? AND emoji=? LIMIT 1', target, emoji).toArray().length;
    if (!hasEmoji) {
      const distinct = sql.exec<{ n: number }>(
        'SELECT COUNT(DISTINCT emoji) AS n FROM message_reactions WHERE target=? AND actor_id!=?',
        target, actor.id,
      ).one().n;
      if (distinct >= MAX_REACTION_EMOJIS) return fail('reaction_limit', 409);
    }
    const nextBytes = rowBytes(emoji, actorName);
    bytesDelta = existing ? nextBytes - rowBytes(existing.emoji, existing.actor_name) : nextBytes;
    if (capacity && bytesDelta > 0 && capacity.bytes + bytesDelta > capacity.limit) {
      return fail('room_capacity', 507);
    }
    const now = Date.now();
    sql.exec(
      `INSERT INTO message_reactions (target, actor_id, emoji, actor_name, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(target, actor_id) DO UPDATE SET emoji=excluded.emoji, actor_name=excluded.actor_name, created_at=excluded.created_at`,
      target, actor.id, emoji, actorName, now,
    );
    active = true;
  }

  const cursor = sql.exec<{ cursor: number }>(
    'INSERT OR REPLACE INTO reaction_changes (target) VALUES (?) RETURNING cursor',
    target,
  ).one().cursor;

  if (capacity) capacity.bytes = Math.max(0, capacity.bytes + bytesDelta);
  return { emoji, active, reactions: reactionsForTarget(sql, target), cursor, bytesDelta };
}

export function clearReactions(sql: SqlStorage, target: number) {
  const existing = sql.exec<{ actor_id: string; emoji: string; actor_name: string }>(
    'SELECT actor_id, emoji, actor_name FROM message_reactions WHERE target=?',
    target,
  ).toArray();
  if (!existing.length) return { bytesDelta: 0, cleared: false };
  let bytesDelta = 0;
  for (const row of existing) bytesDelta -= byteSize(row.actor_id) + byteSize(row.emoji) + byteSize(row.actor_name) + 64;
  sql.exec('DELETE FROM message_reactions WHERE target=?', target);
  sql.exec('INSERT OR REPLACE INTO reaction_changes (target) VALUES (?)', target);
  return { bytesDelta, cleared: true };
}

export function pruneReactions(sql: SqlStorage, lastMessageId: number) {
  if (lastMessageId <= 0) return;
  sql.exec('DELETE FROM message_reactions WHERE target IN (SELECT timestamp FROM messages WHERE id<=?)', lastMessageId);
  sql.exec('DELETE FROM reaction_changes WHERE target IN (SELECT timestamp FROM messages WHERE id<=?)', lastMessageId);
}

export function reactionCursor(sql: SqlStorage): number {
  return sql.exec<{ n: number }>('SELECT COALESCE(MAX(cursor), 0) AS n FROM reaction_changes').one().n;
}

export function reactionChangePage(sql: SqlStorage, cursor: unknown) {
  const after = sequence(cursor);
  const rows = sql.exec<{ target: number; cursor: number }>(
    'SELECT target, cursor FROM reaction_changes WHERE cursor>? ORDER BY cursor ASC LIMIT 51',
    after,
  ).toArray();
  const page = rows.slice(0, 50);
  const byTarget = reactionsByTargets(sql, page.map(row => row.target));
  return {
    updates: page.map(row => ({ target: row.target, reactions: byTarget.get(row.target) || [] })),
    reactionCursor: page.at(-1)?.cursor || after,
    moreReactions: rows.length > page.length,
  };
}
