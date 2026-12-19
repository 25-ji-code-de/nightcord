/* SPDX-License-Identifier: AGPL-3.0-only */
import type { Profile } from '../identity';
import type { RoomPush } from '../room-push';
import { available, fail, identifier, MessagingError, payload, positive, sequence, type RoomSettings } from './protocol';
import { RoomStore } from './schema';
import { requireMember } from './membership';
import { changePage, quoteVersions, revisePayload, versions } from '../messaging/revisions';
import { clearReactions, reactionChangePage, reactionCursor, reactionsByTargets, toggleReaction, type ReactionGroup } from '../messaging/reactions';
type Row = { seq: number; sender_id: string; client_id: string; payload: string; profile: string; timestamp: number };
const message = (row: Row, reactions?: ReactionGroup[]) => ({ ...JSON.parse(row.payload), seq: row.seq, senderId: row.sender_id, sender: JSON.parse(row.profile), clientMessageId: row.client_id, timestamp: row.timestamp, ...(reactions?.length ? { reactions } : {}) });
export function history(store: RoomStore, actor: Profile, input: Record<string, unknown>) {
  requireMember(store, actor);
  if (input.beforeSeq !== undefined && input.afterSeq !== undefined) return fail('invalid_sequence');
  const s = store.state(), forward = input.afterSeq !== undefined;
  const before = input.beforeSeq === undefined ? s.lastSeq + 1 : sequence(input.beforeSeq);
  const after = forward ? sequence(input.afterSeq) : 0, limit = Math.min(50, positive(input.limit, 50));
  const rows = store.sql.exec<Row>('SELECT * FROM messages WHERE seq>? AND seq<? ORDER BY seq ' + (forward ? 'ASC' : 'DESC') + ' LIMIT ?', after, before, limit + 1).toArray();
  const page = rows.slice(0, limit); if (!forward) page.reverse();
  const changes = input.changesAfter !== undefined ? changePage<Row>(store.sql, 'messages', input.changesAfter) : null;
  const reactionMap = reactionsByTargets(store.sql, [...page.map(row => row.seq), ...(changes ? changes.rows.map(row => row.seq) : [])]);
  const reactionUpdates = input.reactionsAfter !== undefined ? reactionChangePage(store.sql, input.reactionsAfter) : null;
  return { messages: page.map(row => message(row, reactionMap.get(row.seq))), more: rows.length > limit, latestSeq: s.lastSeq,
    ...(changes ? { changes: changes.rows.map(row => message(row, reactionMap.get(row.seq))), changeCursor: changes.changeCursor, moreChanges: changes.moreChanges }
      : { changeCursor: store.sql.exec<{ n: number }>('SELECT COALESCE(MAX(cursor),0) n FROM message_changes').one().n }),
    ...(reactionUpdates ? { reactionUpdates: reactionUpdates.updates, reactionCursor: reactionUpdates.reactionCursor, moreReactions: reactionUpdates.moreReactions }
      : { reactionCursor: reactionCursor(store.sql) }) };
}
export function revision(store: RoomStore, env: RoomSettings, actor: Profile, input: Record<string, unknown>, push: RoomPush) {
  return store.storage.transactionSync(() => {
    requireMember(store, actor);
    const row = store.sql.exec<Row>('SELECT * FROM messages WHERE seq=?', sequence(input.target)).toArray()[0];
    if (!row) return fail('history_unavailable', 410);
    if (input.action === 'status') return { current: message(row), changed: false };
    if (input.action === 'versions') return versions(store.sql, row.seq, JSON.parse(row.payload), row.timestamp);
    available(env, true);
    const state = store.state();
    if (state.status !== 'active') return fail('room_archived', 409);
    const result = revisePayload(store.sql, 'messages', actor.id, input, row, state, positive(env.ROOMS_MAX_BYTES, 8388608));
    const current = message(result?.row || row);
    if (result) {
      if (current.recalled) {
        const cleared = clearReactions(store.sql, row.seq);
        state.bytes = Math.max(0, state.bytes + cleared.bytesDelta);
      }
      store.moderation.revise(row.seq, current.recalled ? null : current.text);
      push.revise(row.seq, current.recalled ? null : current.text);
      store.save(state);
    }
    return { current, changed: !!result };
  });
}
export function react(store: RoomStore, env: RoomSettings, actor: Profile, input: Record<string, unknown>) {
  return store.storage.transactionSync(() => {
    requireMember(store, actor);
    available(env, true);
    const state = store.state();
    if (state.status !== 'active') return fail('room_archived', 409);
    const target = sequence(input.target);
    if (!target) return fail('invalid_sequence');
    const row = store.sql.exec<Row>('SELECT * FROM messages WHERE seq=?', target).toArray()[0];
    if (!row) return fail('history_unavailable', 410);
    if (JSON.parse(row.payload).recalled) return fail('message_recalled', 410);
    const capacity = { bytes: state.bytes, limit: positive(env.ROOMS_MAX_BYTES, 8388608) };
    const value = toggleReaction(store.sql, row.seq, actor, input.emoji, capacity);
    state.bytes = capacity.bytes;
    store.save(state);
    return { target: row.seq, emoji: value.emoji, active: value.active, reactions: value.reactions, reactionCursor: value.cursor };
  });
}
export function send(store: RoomStore, env: RoomSettings, actor: Profile, input: Record<string, unknown>) {
  return store.storage.transactionSync(() => {
    const member = requireMember(store, actor), s = store.state();
    const id = identifier(input.clientMessageId), content = payload(input);
    const existing = store.sql.exec<Row>('SELECT * FROM messages WHERE sender_id=? AND client_id=?', actor.id, id).toArray()[0];
    if (existing) {
      const { replyVersion, replyVersions, ...previous } = JSON.parse(existing.payload);
      if (!previous.version && JSON.stringify(previous) !== JSON.stringify(content)) return fail('message_id_conflict', 409);
      return { message: message(existing), duplicate: true };
    }
    available(env, true);
    if (s.status !== 'active') return fail('room_archived', 409);
    if (member.next_send_at > Date.now()) return fail('rate_limited', 429);
    const day = new Date().toISOString().slice(0, 10);
    if (day !== s.quotaDay) { s.quotaDay = day; s.sentToday = 0; }
    if (s.sentToday >= positive(env.ROOMS_DAILY_MESSAGES, 1000)) return fail('daily_limit', 429);
    Object.assign(content, quoteVersions(input, content.text, seq => {
      const target = store.sql.exec<Row>('SELECT payload FROM messages WHERE seq=?', seq).toArray()[0];
      return target && JSON.parse(target.payload);
    }, content.replyTo));
    const encoded = JSON.stringify(content);
    const profile = JSON.stringify(actor), bytes = new TextEncoder().encode(encoded + profile).length + 128;
    if (s.bytes + bytes > positive(env.ROOMS_MAX_BYTES, 8388608)) return fail('room_capacity', 507);
    const moderation = store.moderation.accept(actor.id, content.kind === 'sticker' ? `[sticker:${content.text}]` : content.text, s.lastSeq + 1);
    if (!moderation.allowed) throw new MessagingError('message_repeated', 429, moderation.retryAfter);
    const row = { seq: ++s.lastSeq, sender_id: actor.id, client_id: id, payload: encoded, profile, timestamp: Date.now() };
    store.sql.exec('INSERT INTO messages VALUES(?,?,?,?,?,?)', row.seq, actor.id, id, encoded, profile, row.timestamp);
    store.sql.exec('UPDATE members SET next_send_at=? WHERE account_id=?', Date.now() + 750, actor.id);
    s.bytes += bytes; s.sentToday++; store.save(s);
    return { message: { ...message(row), repeated: moderation.repeated }, duplicate: false };
  });
}
