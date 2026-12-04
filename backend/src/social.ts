/* SPDX-License-Identifier: AGPL-3.0-only */
import type { ChatEnv } from './guest';
import { corsHeaders } from './guest';
import type { Profile } from './identity';
import { account, authenticate, bearer, body, fail, reply } from './messaging/protocol';
import { primary } from './rooms/directory';

type Relationship = { low_id: string; high_id: string; initiator: string; state: string; request_id: string; updated_at: number };
type Person = { profile: string };
const pair = (a: string, b: string) => [a, b].sort();
const key = (s: string) => s.normalize('NFKC').toLowerCase();
const relationship = (r: Relationship | null, self: string) => ({
  state: !r || r.state === 'declined' ? 'none' : r.state === 'accepted' ? 'friends' : r.initiator === self ? 'outgoing' : 'incoming',
  requestId: r?.request_id || null,
});
async function find(db: D1DatabaseSession, self: string, peer: string) {
  return db.prepare('SELECT * FROM friendships WHERE low_id=? AND high_id=?').bind(...pair(self, peer)).first<Relationship>();
}
async function profile(db: D1DatabaseSession, id: string): Promise<Profile> {
  const row = await db.prepare('SELECT profile FROM social_profiles WHERE id=?').bind(id).first<Person>();
  if (!row) return fail('not_found', 404);
  return JSON.parse(row.profile);
}
export async function friendPeer(env: ChatEnv, self: string, peer: string): Promise<Profile | null> {
  const db = primary(env);
  if ((await find(db, self, peer))?.state !== 'accepted') return null;
  return profile(db, peer);
}

export async function socialRoute(request: Request, env: ChatEnv, origin: string): Promise<Response> {
  const url = new URL(request.url), path = url.pathname.slice('/api/social'.length);
  const headers = { ...corsHeaders(origin), 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, Content-Type' };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  const result = await reply(async () => {
    if (!['GET', 'POST'].includes(request.method)) return fail('method_not_allowed', 405);
    const limiter = env.LIMITERS.getByName('social-ip:' + (request.headers.get('CF-Connecting-IP') || 'local'));
    if (!(await limiter.enforce('social-read')).allowed) return fail('rate_limited', 429);
    const db = primary(env);
    // Share links reveal a single public profile, never a user's relationships.
    if (path === '/profile' && request.method === 'GET') return { profile: await profile(db, account(url.searchParams.get('id'))) };
    const { user } = await authenticate(env, bearer(request));
    const input = request.method === 'POST' ? await body(request) : {};
    if (path === '/me' && request.method === 'POST') {
      const publicProfile = { ...user, isMobile: false };
      await db.prepare(`INSERT INTO social_profiles VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        username_key=excluded.username_key,name_key=excluded.name_key,profile=excluded.profile WHERE profile!=excluded.profile`)
        .bind(user.id, key(user.username), key(user.displayName), JSON.stringify(publicProfile)).run();
      return { profile: publicProfile };
    }
    if (path === '/search' && request.method === 'GET') {
      const raw = (url.searchParams.get('q') || '').trim();
      if (!raw || raw.length > 134) return fail('invalid_query');
      const q = key(raw.replace(/^@/, '')), exactId = raw.startsWith('sekai:') ? raw : 'sekai:' + raw;
      if (!q.trim()) return fail('invalid_query');
      const { results } = await db.prepare(`SELECT p.profile, f.* FROM social_profiles p LEFT JOIN friendships f
        ON f.low_id=min(?,p.id) AND f.high_id=max(?,p.id)
        WHERE p.id!=? AND (p.id=? OR p.username_key=? OR instr(p.username_key,?)>0 OR instr(p.name_key,?)>0)
        ORDER BY CASE WHEN p.id=? THEN 0 WHEN p.username_key=? THEN 1 ELSE 2 END,p.username_key,p.id LIMIT 21`)
        .bind(user.id, user.id, user.id, exactId, q, q, q, exactId, q).all<Person & Relationship>();
      return { people: results.slice(0, 20).map(row => ({ profile: JSON.parse(row.profile), ...relationship(row.request_id ? row : null, user.id) })), more: results.length > 20 };
    }
    if (path === '/friends' && request.method === 'GET') {
      const cursor = url.searchParams.get('cursor') || '';
      if (cursor && account(cursor) === user.id) return fail('invalid_cursor');
      const { results } = await db.prepare(`SELECT p.id, p.profile, f.* FROM friendships f JOIN social_profiles p
        ON p.id=CASE WHEN f.low_id=? THEN f.high_id ELSE f.low_id END
        WHERE (f.low_id=? OR f.high_id=?) AND f.state!='declined' AND p.id>?
        ORDER BY p.id LIMIT 51`).bind(user.id, user.id, user.id, cursor).all<Person & Relationship & { id: string }>();
      return { people: results.slice(0, 50).map(row => ({ profile: JSON.parse(row.profile), ...relationship(row, user.id) })), next: results.length > 50 ? results[49].id : null };
    }
    if (path === '/relationship' && request.method === 'GET') {
      return relationship(await find(db, user.id, account(url.searchParams.get('id'))), user.id);
    }
    if (path !== '/friends' || request.method !== 'POST') return fail('not_found', 404);
    const peer = account(input.peerId);
    if (peer === user.id) return fail('same_account');
    const controls = env.LIMITERS.getByName('social-control:' + user.id);
    if (!(await controls.enforce('social-write')).allowed) return fail('rate_limited', 429);
    await profile(db, user.id); await profile(db, peer);
    const [low, high] = pair(user.id, peer), now = Date.now();
    if (input.action === 'request') {
      const old = await find(db, user.id, peer);
      if (old && old.state !== 'declined') return relationship(old, user.id);
      if (old && now - old.updated_at < 86400000) return fail('request_cooldown', 429);
      if (!(await controls.enforce('social-request')).allowed) return fail('rate_limited', 429);
      await db.prepare("DELETE FROM friendships WHERE (low_id=? OR high_id=?) AND state='declined' AND updated_at<?")
        .bind(user.id, user.id, now - 86400000).run();
      // One conditional statement keeps limits and reciprocal requests atomic.
      const changed = await db.prepare(`INSERT INTO friendships SELECT ?,?,?,?,'pending',?
        WHERE (SELECT count(*) FROM friendships WHERE (low_id=? OR high_id=?) AND state!='declined')<500
          AND (SELECT count(*) FROM friendships WHERE (low_id=? OR high_id=?) AND state!='declined')<500
        ON CONFLICT(low_id,high_id) DO UPDATE SET request_id=excluded.request_id,initiator=excluded.initiator,state='pending',updated_at=excluded.updated_at
        WHERE friendships.state='declined' AND friendships.updated_at<?`)
        .bind(low, high, crypto.randomUUID(), user.id, now, user.id, user.id, peer, peer, now - 86400000).run();
      if (!changed.meta.changes) {
        const current = await find(db, user.id, peer);
        if (!current || current.state === 'declined') return fail('friends_full', 409);
      }
    } else {
      if (typeof input.requestId !== 'string') return fail('invalid_request');
      let changed;
      if (input.action === 'accept' || input.action === 'decline') {
        changed = await db.prepare(`UPDATE friendships SET state=?,updated_at=? WHERE low_id=? AND high_id=? AND request_id=? AND state='pending' AND initiator!=?`)
          .bind(input.action === 'accept' ? 'accepted' : 'declined', now, low, high, input.requestId, user.id).run();
      } else if (input.action === 'cancel' || input.action === 'remove') {
        changed = await db.prepare(`DELETE FROM friendships WHERE low_id=? AND high_id=? AND request_id=? AND
          ((?='cancel' AND state='pending' AND initiator=?) OR (?='remove' AND state='accepted'))`)
          .bind(low, high, input.requestId, input.action, user.id, input.action).run();
      } else return fail('invalid_request');
      if (!changed.meta.changes) return fail('relationship_changed', 409);
    }
    return relationship(await find(db, user.id, peer), user.id);
  });
  return Response.json(result.data, { status: result.status, headers });
}
