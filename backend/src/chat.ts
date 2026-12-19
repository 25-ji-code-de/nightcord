/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (C) 2026 The 25-ji-code-de Team
 * Compatible with cloudflare/workers-chat-demo; identity is verified server-side.
 */
import { DurableObject } from 'cloudflare:workers';
import { AUTH_LEASE_MS, guestProfile, ISSUER, profileFromUserInfo, type Profile } from './identity';
import { allowedOrigin, corsHeaders, guestSession, verifyGuest, type ChatEnv, type GuestIdentity } from './guest';
import { isMobileRequest } from './device';
import { configuration, readJson, record, VoiceError } from './voice/protocol';
import { roomsRoute } from './rooms/routes';
export { ManagedRoom } from './rooms/room';
import { dmRoute } from './dm/routes';
import { socialRoute } from './social';
import { pushRoute } from './push';
import { RoomPush, pushDeviceKey, type RoomPushPreferences } from './room-push';
import { fail, identifier, MessagingError, reply, sequence } from './messaging/protocol';
import { PublicRevisions } from './messaging/public-revisions';
import { initReactions, reactionsByTargets, reactionsSnapshot, toggleReaction, type ReactionGroup } from './messaging/reactions';
import { consumeRate, type RateDecision, type RatePolicy } from './rate-limit';
import { ChatModeration } from './messaging/moderation';
import { chatHistory } from './messaging/history';
export { VoiceRoom } from './voice/room';
export { VoiceQuota } from './voice/quota';
export { DirectRoom } from './dm/room';
export { UserInbox } from './dm/inbox';

const HISTORY_LIMIT = 100;
const STORED_MESSAGE_LIMIT = 1000;
interface Session {
  limiterId: string;
  user: Profile | null;
  authExpiresAt: number;
  isMobile?: boolean;
  guest?: GuestIdentity | null;
  userLimiterId?: string;
  busy?: boolean;
  closed?: boolean;
  connectionId?: string;
  roomName?: string;
  voiceTicketAt?: number;
  voiceUsed?: boolean;
  pushDevice?: string;
  pushViewing?: boolean;
  guestFrames?: number[];
  guestBlockedUntil?: number;
  guestDenials?: number;
  historyNextAt?: number;
  revisionNextAt?: number;
  reactionNextAt?: number;
  reactionEvents?: number[];
  guestHistoryStart?: number;
}
type StoredMessage = { name: string; message: string; timestamp: number; profile: string; meta: string };
type ChatMessage = { name: string; message: string; timestamp: number; user: Profile; repeated?: boolean };
type Visibility = 'online' | 'offline' | 'hidden';
type VoiceSnapshot = ReturnType<import('./voice/room').VoiceRoom['getPresence']>;
type VoicePresenceLease = { observedAt: number; expiresAt: Record<string, number> };
type CachedVoicePresence = VoicePresenceLease & { snapshot: VoiceSnapshot };
type Presence = { joined: string; user: Profile; silent?: boolean } | { quit: string; userId: string; silent?: boolean }
  | { type: 'profile'; user: Profile } | { type: 'room:members'; users: Profile[] };

function response(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function limitedResponse(limit: RateDecision, headers: Record<string, string>): Response {
  return Response.json({ code: 'rate_limited', retryAfter: limit.retryAfter,
    error: `操作过于频繁，请在 ${limit.retryAfter} 秒后重试。` },
  { status: 429, headers: { ...headers, 'Retry-After': String(limit.retryAfter), 'Access-Control-Expose-Headers': 'Retry-After' } });
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/health' && request.method === 'GET') {
      return Response.json({ service: 'nightcord-chat', status: 'ok', identity: 'sekai-pass' }, { headers: { 'Cache-Control': 'no-store' } });
    }
    const origin = allowedOrigin(request, env);
    if (!origin) return response('Origin is not allowed', 403);
    if (url.pathname.startsWith('/api/push/')) return pushRoute(request, env, origin);
    if (url.pathname === '/api/rooms' || url.pathname.startsWith('/api/rooms/') || url.pathname === '/api/me/rooms') return roomsRoute(request, env, origin);
    if (url.pathname.startsWith('/api/dm/')) return dmRoute(request, env, origin);
    if (url.pathname.startsWith('/api/social/')) return socialRoute(request, env, origin);
    const voiceRoute = /^\/api\/room\/([a-z0-9-]{1,32}|[0-9a-f]{64})\/voice\/([a-z/]+)$/.exec(url.pathname);
    if (voiceRoute) {
      const headers = { ...corsHeaders(origin), 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, Content-Type' };
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      if (voiceRoute[2] === 'config' && request.method === 'GET') return Response.json(configuration(env, voiceRoute[1]), { headers });
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405, headers });
      const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('Authorization') || '')?.[1];
      if (!token) return Response.json({ code: 'invalid_token' }, { status: 401, headers });
      try {
        const input = record(await readJson(request));
        const chatId = voiceRoute[1].length === 64 ? env.ROOMS.idFromString(voiceRoute[1]) : env.ROOMS.idFromName(voiceRoute[1]);
        const result = await env.VOICE_ROOMS.getByName(`voice:${chatId}`).handle(voiceRoute[1], voiceRoute[2], token, JSON.stringify(input));
        return new Response(result.json, { status: result.status, headers: { ...headers, 'Content-Type': 'application/json' } });
      } catch (error) {
        return Response.json({ code: error instanceof VoiceError ? error.code : 'voice_unavailable' }, { status: error instanceof VoiceError ? error.status : 503, headers });
      }
    }
    if (url.pathname === '/api/guest/session' || url.pathname === '/api/room') {
      const headers = corsHeaders(origin);
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: {
        ...headers, 'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400',
      } });
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405, headers });
      if (url.pathname === '/api/guest/session') {
        const limiter = env.LIMITERS.get(env.LIMITERS.idFromName(`bootstrap:${request.headers.get('CF-Connecting-IP') || 'local'}`));
        try {
          const requestLimit = await limiter.enforce('guest-session');
          if (!requestLimit.allowed) return limitedResponse(requestLimit, headers);
          // A valid cookie can be reused without spending the new-identity budget.
          if (!await verifyGuest(request, env)) {
            const identityLimit = await limiter.enforce('guest-identity');
            if (!identityLimit.allowed) return limitedResponse(identityLimit, headers);
          }
          return await guestSession(request, env, origin);
        }
        catch { return Response.json({ error: 'Guest identity is temporarily unavailable.', code: 'guest_unavailable' }, { status: 503, headers }); }
      }
      const roomLimit = await env.LIMITERS.getByName(`room-create:${request.headers.get('CF-Connecting-IP') || 'local'}`).enforce('guest-room');
      if (!roomLimit.allowed) return limitedResponse(roomLimit, headers);
      return new Response(env.ROOMS.newUniqueId().toString(), { headers });
    }
    const match = /^\/api\/room\/([a-z0-9-]{1,32}|[0-9a-f]{64})\/websocket$/.exec(url.pathname);
    if (!match) return response('Not found', 404);
    if (request.method !== 'GET') return response('Method not allowed', 405);
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return response('Expected WebSocket upgrade', 426);
    let id: DurableObjectId;
    try {
      id = match[1].length === 64 ? env.ROOMS.idFromString(match[1]) : env.ROOMS.idFromName(match[1]);
    } catch {
      return response('Unknown private room; create a new room on this server', 404);
    }
    // Identity arrives in the first WebSocket frame. Bound all upgrades before
    // waking/creating rooms, then apply guest-specific admission after verification.
    const connectionLimit = await env.LIMITERS.getByName(`connect:${request.headers.get('CF-Connecting-IP') || 'local'}`).enforce('connection');
    if (!connectionLimit.allowed) return limitedResponse(connectionLimit, corsHeaders(origin));
    return env.ROOMS.get(id).fetch(request);
  },
} satisfies ExportedHandler<ChatEnv>;

export class ChatRoom extends DurableObject<ChatEnv> {
  private roomPush: RoomPush;
  private moderation: ChatModeration;
  async roomPushSettings(actor: Profile, room: string, endpoint: string, preferences: RoomPushPreferences) {
    const result = await reply(async () => {
      const id = room.length === 64 ? this.env.ROOMS.idFromString(room) : this.env.ROOMS.idFromName(room);
      if (!id.equals(this.ctx.id)) throw new Error('Wrong room');
      const device = await pushDeviceKey(endpoint);
      this.ctx.storage.transactionSync(() => this.roomPush.manage(actor, room, endpoint, device, preferences));
      return {};
    });
    return { status: result.status, code: String(result.data.code || '') };
  }
  async alarm() { await this.roomPush.drain(); }
  directPeer(actorId: string, peerId: string): Profile | null {
    const rows = this.ctx.storage.sql.exec<{ id: string; profile: string }>('SELECT id,profile FROM room_members WHERE id IN (?,?)', actorId, peerId).toArray();
    if (rows.length !== 2) return null;
    const peer = rows.find(row => row.id === peerId);
    return peer ? JSON.parse(peer.profile) : null;
  }
  private revisions: PublicRevisions;
  constructor(ctx: DurableObjectState, env: ChatEnv) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, message TEXT NOT NULL,
      timestamp INTEGER NOT NULL, profile TEXT NOT NULL
    )`);
    if (!ctx.storage.sql.exec<{ name: string }>('PRAGMA table_info(messages)').toArray().some(column => column.name === 'client_id')) {
      ctx.storage.sql.exec('ALTER TABLE messages ADD COLUMN client_id TEXT');
    }
    ctx.storage.sql.exec("CREATE UNIQUE INDEX IF NOT EXISTS messages_receipt ON messages(json_extract(profile,'$.id'),client_id)");
    ctx.storage.sql.exec('CREATE INDEX IF NOT EXISTS messages_timestamp ON messages(timestamp)');
    this.revisions = new PublicRevisions(ctx.storage.sql);
    initReactions(ctx.storage.sql);
    this.moderation = new ChatModeration(ctx.storage.sql);
    const hasMembers = this.ctx.storage.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'room_members'").toArray().length;
    this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS room_members (id TEXT PRIMARY KEY, profile TEXT NOT NULL)');
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS room_visibility (
      id TEXT PRIMARY KEY, visibility TEXT NOT NULL CHECK (visibility IN ('online', 'offline', 'hidden'))
    )`);
    this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS voice_presence (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL)');
    if (!hasMembers) {
      // Retain the latest verified identity from rooms that predate the member list.
      this.ctx.storage.sql.exec(`INSERT OR IGNORE INTO room_members (id, profile)
        SELECT json_extract(profile, '$.id'), profile FROM messages
        WHERE json_extract(profile, '$.authenticated') = 1 AND json_extract(profile, '$.id') LIKE 'sekai:%'
        ORDER BY id DESC`);
    }
    this.roomPush = new RoomPush(ctx, env,
      owner => !!ctx.storage.sql.exec('SELECT 1 FROM room_members WHERE id=?', owner).toArray().length,
      () => new Set(ctx.getWebSockets().flatMap(ws => {
        const s = ws.deserializeAttachment() as Session;
        return !s.closed && s.user && s.authExpiresAt > Date.now() && s.pushDevice && s.pushViewing ? [s.user.id + '\n' + s.pushDevice] : [];
      })));
  }

  async fetch(request: Request): Promise<Response> {
    if (!allowedOrigin(request, this.env)) return response('Origin is not allowed', 403);
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return response('Expected WebSocket upgrade', 426);
    let guest: GuestIdentity | null;
    try { guest = await verifyGuest(request, this.env); }
    catch { return response('Guest identity is temporarily unavailable', 503); }
    if (this.ctx.getWebSockets().length >= 256) return response('Room is full', 503);
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({
      limiterId: this.env.LIMITERS.idFromName(`ip:${request.headers.get('CF-Connecting-IP') || 'local'}`).toString(),
      user: null, authExpiresAt: 0, guest, isMobile: isMobileRequest(request), connectionId: crypto.randomUUID(),
      roomName: /^\/api\/room\/([^/]+)\/websocket$/.exec(new URL(request.url).pathname)?.[1],
    } satisfies Session);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    let initial = ws.deserializeAttachment() as Session;
    if (initial.closed) return;
    // Count even malformed/control frames, before parsing or issuing RPCs.
    if (!initial.user?.authenticated) {
      const frameLimit = consumeRate('guest-frame', initial.guestFrames || [], Date.now());
      if (!frameLimit.allowed) { this.guestLimited(ws, frameLimit, true); return; }
      initial = { ...initial, guestFrames: frameLimit.events };
      ws.serializeAttachment(initial);
    }
    if (typeof raw !== 'string' || raw.length > 8192) return this.reject(ws, 'Invalid message frame.');
    let data: unknown;
    try { data = JSON.parse(raw); } catch { return this.reject(ws, 'Invalid JSON.'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return this.reject(ws, 'Expected a JSON object.');
    const frame = data as Record<string, unknown>;
    if (frame.type === 'room:reaction') {
      const result = await reply(() => {
        identifier(frame.requestId);
        if (!initial.user) return fail('auth_required', 401);
        if (!initial.user.authenticated) return fail('login_required', 401);
        if (initial.authExpiresAt <= Date.now()) return fail('auth_required', 401);
        const now = Date.now();
        if ((initial.reactionNextAt || 0) > now) return fail('rate_limited', 429);
        const rate = consumeRate('reaction', initial.reactionEvents || [], now);
        if (!rate.allowed) return fail('rate_limited', 429);
        ws.serializeAttachment({ ...initial, reactionNextAt: now + 80, reactionEvents: rate.events });
        const target = sequence(frame.target);
        if (!target) return fail('invalid_sequence');
        const value = this.ctx.storage.transactionSync(() => {
          const row = this.ctx.storage.sql.exec<{ meta: string }>('SELECT meta FROM messages WHERE timestamp=?', target).toArray()[0];
          if (!row) return fail('history_unavailable', 410);
          if (JSON.parse(row.meta).recalled) return fail('message_recalled', 410);
          return toggleReaction(this.ctx.storage.sql, target, initial.user!, frame.emoji);
        });
        this.broadcast({ type: 'room:reaction', target, reactions: value.reactions });
        return { target, emoji: value.emoji, active: value.active, reactions: value.reactions };
      });
      ws.send(JSON.stringify({ type: 'room:reaction', requestId: frame.requestId, ...result.data }));
      return;
    }
    if (frame.type === 'room:revision') {
      const result = await reply(() => {
        identifier(frame.requestId);
        const lease = initial.user?.authenticated ? initial.authExpiresAt : initial.guest?.expiresAt || 0;
        if (!initial.user || lease <= Date.now()) return fail('auth_required', 401);
        if ((initial.revisionNextAt || 0) > Date.now()) return fail('rate_limited', 429);
        ws.serializeAttachment({ ...initial, revisionNextAt: Date.now() + 80 });
        const actor = initial.user.id;
        const value = this.ctx.storage.transactionSync(() => {
          const result = this.revisions.action(actor, frame, initial.user!.authenticated ? 0 : initial.guestHistoryStart ?? Number.MAX_SAFE_INTEGER);
          if ('changes' in result) for (const row of result.changes) {
            this.moderation.revise(row.timestamp, row.recalled ? null : row.message);
            this.roomPush.revise(row.timestamp, row.recalled ? null : row.message);
          }
          return result;
        });
        if ('changes' in value && value.changes.length) this.broadcast({ type: 'room:changes', changes: value.changes });
        return value;
      });
      ws.send(JSON.stringify({ type: 'room:revision', requestId: frame.requestId, ...result.data }));
      return;
    }
    if (frame.type === 'room:history') return this.sendHistory(ws, initial, frame);
    if (frame.type === 'push:attention') {
      if (initial.user?.authenticated && initial.authExpiresAt > Date.now() && typeof frame.device === 'string' && /^[a-f0-9]{64}$/.test(frame.device) && typeof frame.viewing === 'boolean') {
        ws.serializeAttachment({ ...initial, pushDevice: frame.device, pushViewing: frame.viewing });
        if (frame.viewing) this.roomPush.read(initial.user.id, frame.device);
      }
      return;
    }
    if (frame.type === 'room:visibility') return this.setVisibility(ws, initial, frame);
    if (frame.type === 'voice:ticket') {
      const requestId = typeof frame.requestId === 'string' && /^[a-zA-Z0-9_-]{16,80}$/.test(frame.requestId) ? frame.requestId : null;
      if (!requestId) return;
      const send = (value: Record<string, unknown>) => { try { ws.send(JSON.stringify({ type: 'voice:ticket', requestId, ...value })); } catch { /* Socket left. */ } };
      const user = initial.user;
      const authUntil = user?.authenticated ? initial.authExpiresAt
        : user && initial.guest?.id === user.id ? initial.guest.expiresAt : 0;
      if (!user || authUntil <= Date.now() || (!user.authenticated && this.env.VOICE_REQUIRE_PASS !== 'false')) { send({ code: 'login_required' }); return; }
      if (!configuration(this.env, initial.roomName || '').enabled && this.env.VOICE_MODE !== 'drain') { send({ code: 'voice_disabled' }); return; }
      if (Date.now() - (initial.voiceTicketAt || 0) < 1000) { send({ code: 'rate_limited' }); return; }
      ws.serializeAttachment({ ...initial, voiceTicketAt: Date.now(), voiceUsed: true });
      try {
        const result = await this.env.VOICE_ROOMS.getByName(`voice:${this.ctx.id}`).issueTicket(initial.roomName || '', this.ctx.id.toString(), initial.connectionId!, user, authUntil);
        if ((ws.deserializeAttachment() as Session).closed) return;
        send({ ticket: result.ticket, code: result.code });
      } catch { send({ code: 'voice_unavailable' }); }
      return;
    }
    if (initial.busy) return this.reject(ws, 'Please wait for the previous action.');
    // Any frame with an unrecognized `type` (typo, stale client, or a type meant for a sibling
    // handler such as the managed room's 'reaction') must not silently fall through to the plain
    // chat-message validation below: that produced a confusing, context-free "message must be a
    // string" error for an action that was never actually about sending a chat message.
    if (typeof frame.type === 'string' && frame.type !== 'auth') {
      return this.reject(ws, 'Unsupported frame type.', 'invalid_frame');
    }
    if (initial.user && frame.type !== 'auth' && (typeof frame.message !== 'string' || frame.message.length > 256)) {
      return this.reject(ws, 'Message must be a string of at most 256 characters.');
    }
    if (initial.user && frame.type !== 'auth' && frame.clientMessageId !== undefined
        && (typeof frame.clientMessageId !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(frame.clientMessageId))) {
      return this.reject(ws, 'Invalid client message ID.', 'invalid_message_id');
    }
    // An acknowledged retry must not spend another rate/duplicate allowance.
    const lease = initial.user?.authenticated ? initial.authExpiresAt : initial.guest?.expiresAt || 0;
    if (initial.user && lease > Date.now() && frame.type !== 'auth' && this.replayMessage(ws, initial.user, frame)) return;
    if (initial.user && !initial.user.authenticated && frame.type !== 'auth' && (initial.guestBlockedUntil || 0) > Date.now()) {
      this.guestLimited(ws, { allowed: false, retryAfter: Math.ceil((initial.guestBlockedUntil! - Date.now()) / 1000) }); return;
    }
    ws.serializeAttachment({ ...initial, busy: true });
    try {
      if (initial.user && !initial.user.authenticated && frame.type !== 'auth') {
        const limit = await this.guestLimit(initial, initial.user.id, 'message');
        if (!limit.allowed) { this.guestLimited(ws, limit); return; }
      } else {
        const limiterId = !initial.user || frame.type === 'auth' ? initial.limiterId : initial.userLimiterId || initial.limiterId;
        if (!await this.env.LIMITERS.get(this.env.LIMITERS.idFromString(limiterId)).check()) {
          this.reject(ws, 'Your IP or account is being rate-limited, please try again later.', 'rate_limited');
          if (!initial.user || frame.type === 'auth') { this.removeSession(ws); ws.close(1013, 'Please retry later'); }
          return;
        }
      }
      if (!initial.user || frame.type === 'auth') {
        let user: Profile;
        let authExpiresAt = 0;
        // Device hints are connection metadata, independent of account identity.
        const isMobile = initial.isMobile === true || initial.user?.isMobile === true || (!initial.user && frame.isMobile === true);
        if ('accessToken' in frame) {
          if (typeof frame.accessToken !== 'string' || !frame.accessToken || frame.accessToken.length > 4096) return this.authFailure(ws);
          // Bearer tokens stay on the service-binding path and are never stored or broadcast.
          const result = await this.env.SEKAI_PASS.fetch(`${ISSUER}/oauth/userinfo`, {
            headers: { Authorization: `Bearer ${frame.accessToken}` }, signal: AbortSignal.timeout(10_000),
          });
          if (!result.ok) {
            if (result.status === 401 || result.status === 403) return this.authFailure(ws);
            return this.reject(ws, 'SEKAI Pass is temporarily unavailable.', 'auth_unavailable');
          }
          user = profileFromUserInfo(await result.json(), isMobile);
          if (initial.user?.authenticated && initial.user.id !== user.id) return this.authFailure(ws);
          authExpiresAt = Date.now() + AUTH_LEASE_MS;
        } else {
          if (frame.type === 'auth' || initial.user?.authenticated) return this.authFailure(ws);
          if (!initial.guest || initial.guest.expiresAt <= Date.now()) return this.guestFailure(ws);
          if (typeof frame.name !== 'string' || !frame.name.trim() || frame.name.length > 32) return this.reject(ws, 'Name must contain 1 to 32 characters.');
          const limit = await this.guestLimit(initial, initial.guest.id, 'join');
          if (!limit.allowed) { this.guestLimited(ws, limit, true); return; }
          user = guestProfile(frame.name.trim(), initial.guest.id, isMobile);
        }
        if ((ws.deserializeAttachment() as Session).closed) return;
        if (initial.user && initial.user.id !== user.id) this.removeSession(ws);
        ws.serializeAttachment({
          ...ws.deserializeAttachment(), user, authExpiresAt, isMobile, busy: true, closed: false,
          userLimiterId: this.env.LIMITERS.idFromName(`user:${user.id}`).toString(),
        } satisfies Session);
        if (user.authenticated) {
          this.ctx.storage.sql.exec('INSERT INTO room_members (id, profile) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET profile = excluded.profile', user.id, JSON.stringify({ ...user, isMobile: false }));
        }
        const guestExpiresAt = user.authenticated ? 0 : initial.guest!.expiresAt;
        const visibility = this.visibility(user.id);
        ws.send(JSON.stringify({ type: 'session', user, authExpiresAt, guestExpiresAt, visibility }));
        const sameIdentity = this.ctx.getWebSockets().filter(other => {
          if (other === ws) return false;
          const member = other.deserializeAttachment() as Session;
          return !member.closed && member.user?.id === user.id;
        });
        if (!user.authenticated && sameIdentity.length) {
          for (const other of sameIdentity) {
            const member = other.deserializeAttachment() as Session;
            const otherUser = { ...user, isMobile: member.user?.isMobile === true };
            other.serializeAttachment({ ...member, user: otherUser });
            other.send(JSON.stringify({ type: 'session', user: otherUser, authExpiresAt: 0, guestExpiresAt: member.guest?.expiresAt || 0, visibility }));
          }
        }
        const presenceUser = this.presenceProfile(user);
        if (initial.user) {
          if (visibility === 'online') this.broadcast(initial.user.id === user.id ? { type: 'profile', user: presenceUser } : { joined: user.displayName, user: presenceUser });
          else if (visibility === 'offline' && user.authenticated) this.broadcast({ type: 'room:members', users: this.visibleMembers() });
          return;
        }
        if (frame.revisions === true) ws.send(JSON.stringify(this.revisions.sync(user.authenticated)));
        let guestHistoryStart = 0;
        if (user.authenticated && frame.history === true) {
          const after = Number.isSafeInteger(frame.after) && Number(frame.after) >= 0 ? Number(frame.after) : undefined;
          ws.send(JSON.stringify({ type: 'room:history', initial: true, direction: after === undefined ? 'latest' : 'after',
            ...chatHistory(this.ctx.storage.sql, after) }));
        } else {
          const history = this.ctx.storage.sql.exec<StoredMessage>(
            'SELECT name, message, timestamp, profile, meta FROM messages ORDER BY id DESC LIMIT ?', HISTORY_LIMIT,
          ).toArray().reverse();
          guestHistoryStart = history[0]?.timestamp || 0;
          if (!user.authenticated) ws.serializeAttachment({ ...ws.deserializeAttachment(), guestHistoryStart });
          const reactionMap = reactionsByTargets(this.ctx.storage.sql, history.map(entry => entry.timestamp));
          for (const entry of history) {
            const list = reactionMap.get(entry.timestamp);
            ws.send(JSON.stringify({ name: entry.name, message: entry.message, timestamp: entry.timestamp, user: { isMobile: false, ...JSON.parse(entry.profile) }, ...JSON.parse(entry.meta), ...(list ? { reactions: list } : {}) }));
          }
        }
        if (frame.reactions === true) {
          const oldest = user.authenticated
            ? (this.ctx.storage.sql.exec<{ timestamp: number | null }>('SELECT MIN(timestamp) AS timestamp FROM messages').one().timestamp || 0)
            : guestHistoryStart;
          ws.send(JSON.stringify({ type: 'room:reactions', snapshot: true, oldest, reactions: oldest ? reactionsSnapshot(this.ctx.storage.sql, oldest) : {} }));
        }
        const seen = new Set<string>();
        for (const other of this.ctx.getWebSockets()) {
          const member = other.deserializeAttachment() as Session;
          if (other !== ws && member.user && !member.closed && !seen.has(member.user.id) && this.visibility(member.user.id) === 'online') {
            seen.add(member.user.id);
            ws.send(JSON.stringify({ joined: member.user.displayName, user: this.presenceProfile(member.user) }));
          }
        }
        if (visibility === 'online') this.broadcast(sameIdentity.length ? { type: 'profile', user: presenceUser } : { joined: user.displayName, user: presenceUser });
        const users = this.visibleMembers();
        if (visibility === 'offline' && user.authenticated) this.broadcast({ type: 'room:members', users });
        ws.send(JSON.stringify({ type: 'room:members', users }));
        if (configuration(this.env, initial.roomName || '').enabled || this.env.VOICE_MODE === 'drain') {
          // Voice users publish their presence here. Merely joining text chat
          // must not instantiate or wake a VoiceRoom, even when the cache is cold.
          ws.send(JSON.stringify({ type: 'voice:state', snapshot: this.cachedVoiceSnapshot() }));
        }
        ws.send(JSON.stringify({ ready: true, user, authExpiresAt, guestExpiresAt }));
        return;
      }
      if ((ws.deserializeAttachment() as Session).closed) return;
      if (initial.user.authenticated && Date.now() >= initial.authExpiresAt) return this.reject(ws, 'Please refresh your SEKAI Pass session.', 'auth_required');
      if (!initial.user.authenticated && (!initial.guest || Date.now() >= initial.guest.expiresAt)) return this.guestFailure(ws);
      // Another tab may have committed the same request while the limiter ran.
      if (this.replayMessage(ws, initial.user, frame)) return;
      const user = initial.user;
      const saved = this.ctx.storage.transactionSync(() => {
        const previous = this.ctx.storage.sql.exec<{ timestamp: number }>('SELECT timestamp FROM messages ORDER BY id DESC LIMIT 1').toArray()[0];
        const timestamp = Math.max(Date.now(), (previous?.timestamp || 0) + 1);
        const decision = this.moderation.accept(user.id, frame.message as string, timestamp);
        if (!decision.allowed) return { decision };
        const entry: ChatMessage = {
          name: user.displayName, message: frame.message as string, user: { ...user, isMobile: user.isMobile === true },
          timestamp,
          ...(decision.repeated ? { repeated: true } : {}),
        };
        const meta = this.revisions.prepare(frame, user.id, entry.timestamp);
        Object.assign(entry, meta, meta.questionId === entry.timestamp ? { clientMessageId: frame.clientMessageId } : {});
        const inserted = this.ctx.storage.sql.exec<{ id: number }>(
          'INSERT INTO messages (name, message, timestamp, profile, client_id, meta) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
          entry.name, entry.message, entry.timestamp, JSON.stringify(entry.user), frame.clientMessageId as string || null, JSON.stringify(meta),
        ).one();
        this.revisions.prune(inserted.id - STORED_MESSAGE_LIMIT);
        const push = !decision.repeated && this.roomPush.enqueue(entry.user.id, entry.message, timestamp => this.ctx.storage.sql.exec<{ owner: string }>(
          "SELECT json_extract(profile,'$.id') AS owner FROM messages WHERE timestamp=? LIMIT 1", timestamp).toArray()[0]?.owner, undefined, entry.timestamp);
        return { decision, entry, push };
      });
      if (!saved.entry) {
        ws.send(JSON.stringify({ code: 'message_repeated', retryAfter: saved.decision.retryAfter,
          error: `相似内容发送过于频繁，请在 ${saved.decision.retryAfter} 秒后再试。` }));
        return;
      }
      this.broadcast(saved.entry);
      if (saved.push) await this.roomPush.schedule();
    } catch (error) {
      if (error instanceof MessagingError) return this.reject(ws, '原消息已不可用。', error.code);
      console.error('Chat event failed', error instanceof Error ? error.message : 'Unknown error');
      this.reject(ws, 'Unable to process action; please reconnect and try again.', !initial.user || frame.type === 'auth' ? 'auth_unavailable' : undefined);
    } finally {
      ws.serializeAttachment({ ...ws.deserializeAttachment(), busy: false });
    }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    this.removeSession(ws);
    // Complete the peer's close handshake instead of leaving it waiting for a timeout.
    ws.close([1005, 1006, 1015].includes(code) ? 1000 : code, reason);
  }
  webSocketError(ws: WebSocket): void { this.removeSession(ws); ws.close(1011, 'Connection error'); }
  private reject(ws: WebSocket, error: string, code?: string): void { ws.send(JSON.stringify({ error, code })); }
  private sendHistory(ws: WebSocket, session: Session, frame: Record<string, unknown>): void {
    const requestId = typeof frame.requestId === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(frame.requestId) ? frame.requestId : undefined;
    const send = (value: Record<string, unknown>) => ws.send(JSON.stringify({ type: 'room:history', requestId, ...value }));
    if (!session.user?.authenticated) { send({ code: 'login_required' }); return; }
    if (session.authExpiresAt <= Date.now()) { send({ code: 'auth_required' }); return; }
    const forward = frame.after !== undefined, cursor = forward ? frame.after : frame.before;
    if (!requestId || (forward && frame.before !== undefined) || !Number.isSafeInteger(cursor) || Number(cursor) < 0) {
      send({ code: 'invalid_cursor' }); return;
    }
    if ((session.historyNextAt || 0) > Date.now()) { send({ code: 'rate_limited', retryAfter: 1 }); return; }
    // Paging must not spend the account's send quota.
    ws.serializeAttachment({ ...session, historyNextAt: Date.now() + 100 });
    send({ direction: forward ? 'after' : 'before', ...chatHistory(this.ctx.storage.sql,
      forward ? Number(cursor) : undefined, forward ? undefined : Number(cursor)) });
  }
  private replayMessage(ws: WebSocket, user: Profile, frame: Record<string, unknown>): boolean {
    if (!frame.clientMessageId) return false;
    const saved = this.ctx.storage.sql.exec<StoredMessage>(
      "SELECT name,message,timestamp,profile,meta FROM messages WHERE json_extract(profile,'$.id')=? AND client_id=?", user.id, frame.clientMessageId as string,
    ).toArray()[0];
    if (!saved) return false;
    if (JSON.parse(saved.meta).version) ws.send(JSON.stringify({ type: 'room:changes', changes: [{ ...JSON.parse(saved.meta), message: saved.message, timestamp: saved.timestamp, name: saved.name, user }] }));
    else if (saved.message !== frame.message) this.reject(ws, 'Message ID already used for different content.', 'message_id_conflict');
    else ws.send(JSON.stringify({ name: saved.name, message: saved.message, timestamp: saved.timestamp, user: JSON.parse(saved.profile),
      ...JSON.parse(saved.meta), ...(JSON.parse(saved.meta).questionId ? { clientMessageId: frame.clientMessageId } : {}) }));
    return true;
  }
  private async guestLimit(session: Session, id: string, action: 'join' | 'message'): Promise<RateDecision> {
    const limits = await Promise.all([
      this.env.LIMITERS.get(this.env.LIMITERS.idFromString(session.limiterId)).enforce(`guest-ip-${action}`),
      this.env.LIMITERS.getByName(`user:${id}`).enforce(`guest-${action}`),
    ]);
    return { allowed: limits.every(limit => limit.allowed), retryAfter: Math.max(...limits.map(limit => limit.retryAfter)) };
  }
  private guestLimited(ws: WebSocket, limit: RateDecision, close = false): void {
    const current = ws.deserializeAttachment() as Session;
    if (current.closed) return;
    const denials = (current.guestBlockedUntil || 0) > Date.now() ? (current.guestDenials || 0) + 1 : 0;
    const closing = close || denials >= 3;
    ws.serializeAttachment({ ...current, guestBlockedUntil: denials ? current.guestBlockedUntil : Date.now() + limit.retryAfter * 1000, guestDenials: denials });
    ws.send(JSON.stringify({ code: 'rate_limited', retryAfter: limit.retryAfter,
      ...(closing ? { reconnectAfter: limit.retryAfter } : {}),
      error: `访客操作过于频繁，请在 ${limit.retryAfter} 秒后重试，或使用 SEKAI Pass 登录。` }));
    if (closing) { this.removeSession(ws); ws.close(1013, 'Guest rate limit exceeded'); }
  }
  private authFailure(ws: WebSocket): void {
    this.reject(ws, 'SEKAI Pass session is invalid or expired. Please sign in again.', 'auth_invalid');
    this.removeSession(ws);
    ws.close(4001, 'Authentication required');
  }
  private guestFailure(ws: WebSocket): void {
    this.reject(ws, 'Please refresh this page and enable cookies to retain your guest identity, or sign in with SEKAI Pass.', 'guest_session_required');
    this.removeSession(ws);
    ws.close(4002, 'Guest credential required');
  }
  private visibility(id: string): Visibility {
    return this.ctx.storage.sql.exec<{ visibility: Visibility }>('SELECT visibility FROM room_visibility WHERE id = ?', id).toArray()[0]?.visibility || 'online';
  }
  private visibleMembers(): Profile[] {
    return this.ctx.storage.sql.exec<{ profile: string }>(`SELECT m.profile FROM room_members m
      LEFT JOIN room_visibility v ON v.id = m.id WHERE v.visibility IS NULL OR v.visibility != 'hidden'
      ORDER BY m.rowid`).toArray().map(row => JSON.parse(row.profile) as Profile);
  }
  private async setVisibility(ws: WebSocket, initial: Session, frame: Record<string, unknown>): Promise<void> {
    const requestId = typeof frame.requestId === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(frame.requestId) ? frame.requestId : undefined;
    const fail = (error: string, code: string) => ws.send(JSON.stringify({ type: 'room:visibility', requestId, error, code }));
    const user = initial.user;
    if (!user || (user.authenticated ? initial.authExpiresAt : initial.guest?.expiresAt || 0) <= Date.now()) {
      fail('连接身份已过期，请重新连接后再试。', 'auth_required'); return;
    }
    if (!requestId || !['online', 'offline', 'hidden'].includes(frame.visibility as string)) {
      fail('请选择有效的显示状态。', 'invalid_visibility'); return;
    }
    if (initial.busy) { fail('正在处理其他操作，请稍后再试。', 'busy'); return; }
    ws.serializeAttachment({ ...initial, busy: true });
    try {
      if (!await this.env.LIMITERS.getByName(`room-visibility:${user.id}`).check()) {
        fail('切换过于频繁，请稍后再试。', 'rate_limited'); return;
      }
      const current = ws.deserializeAttachment() as Session;
      if (current.closed) return;
      if (current.user?.id !== user.id || (user.authenticated ? current.authExpiresAt : current.guest?.expiresAt || 0) <= Date.now()) {
        fail('连接身份已过期，请重新连接后再试。', 'auth_required'); return;
      }
      const visibility = frame.visibility as Visibility, previous = this.visibility(user.id);
      // Scope comes from the verified identity and this room, never a supplied user ID.
      this.ctx.storage.sql.exec(`INSERT INTO room_visibility (id, visibility) VALUES (?, ?)
        ON CONFLICT(id) DO UPDATE SET visibility = excluded.visibility`, user.id, visibility);
      for (const other of this.ctx.getWebSockets()) {
        const session = other.deserializeAttachment() as Session;
        if (session.closed || session.user?.id !== user.id) continue;
        try { other.send(JSON.stringify({ type: 'room:visibility', userId: user.id, visibility, ...(other === ws ? { requestId } : {}) })); }
        catch { this.removeSession(other); }
      }
      if (previous !== visibility) {
        // Update lists without announcing a fabricated join/leave or ringing alerts.
        if (previous === 'online') this.broadcast({ quit: user.displayName, userId: user.id, silent: true });
        if (visibility === 'online') this.broadcast({ joined: user.displayName, user: this.presenceProfile(user), silent: true });
        this.broadcast({ type: 'room:members', users: this.visibleMembers() });
      }
    } catch {
      fail('保存失败，请稍后重试。', 'visibility_unavailable');
    } finally {
      ws.serializeAttachment({ ...ws.deserializeAttachment(), busy: false });
    }
  }
  private presenceProfile(user: Profile): Profile {
    return { ...user, isMobile: this.ctx.getWebSockets().some(other => {
      const member = other.deserializeAttachment() as Session;
      return !member.closed && member.user?.id === user.id && member.user.isMobile === true;
    }) };
  }
  private removeSession(ws: WebSocket): void {
    const session = ws.deserializeAttachment() as Session;
    if (session.closed) return;
    ws.serializeAttachment({ ...session, closed: true });
    if (session.voiceUsed && session.connectionId) this.ctx.waitUntil(this.env.VOICE_ROOMS.getByName(`voice:${this.ctx.id}`).disconnect(session.connectionId).catch(() => {}));
    if (!session.user) return;
    if (this.visibility(session.user.id) !== 'online') return;
    const anotherConnection = this.ctx.getWebSockets().find((other) => {
      const member = other.deserializeAttachment() as Session;
      return other !== ws && !member.closed && member.user?.id === session.user?.id;
    });
    if (!anotherConnection) this.broadcast({ quit: session.user.displayName, userId: session.user.id });
    else this.broadcast({ type: 'profile', user: this.presenceProfile((anotherConnection.deserializeAttachment() as Session).user!) });
  }
  private voicePresence(): CachedVoicePresence | undefined {
    const row = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM voice_presence WHERE id = 1').toArray()[0];
    return row ? JSON.parse(row.data) : undefined;
  }
  private cachedVoiceSnapshot(cached = this.voicePresence()): VoiceSnapshot {
    if (!cached) return { revision: 0, departures: [], members: [] };
    // Expire stale display data locally if a departure update was lost. Reading
    // an expired lease never polls the voice backend or schedules a refresh.
    return { ...cached.snapshot, members: cached.snapshot.members.filter(member => cached.expiresAt[member.memberId] > Date.now()) };
  }
  voiceChanged(snapshot: VoiceSnapshot, lease?: VoicePresenceLease): void {
    const cached = this.voicePresence();
    if (cached && (snapshot.revision < cached.snapshot.revision
      || snapshot.revision === cached.snapshot.revision && (!lease || lease.observedAt < cached.observedAt))) return;
    // The optional lease keeps rolling deployments compatible with older voice
    // instances. Unleased updates still broadcast but are not kept indefinitely.
    if (lease) this.ctx.storage.sql.exec('INSERT INTO voice_presence VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data', JSON.stringify({ snapshot, ...lease }));
    // Ordinary heartbeats only renew the lease. If it previously expired,
    // restore presence for text users who joined while the cache was stale.
    if (cached?.snapshot.revision === snapshot.revision
      && JSON.stringify(this.cachedVoiceSnapshot(cached).members) === JSON.stringify(snapshot.members)) return;
    const text = JSON.stringify({ type: 'voice:state', snapshot });
    for (const ws of this.ctx.getWebSockets()) {
      const session = ws.deserializeAttachment() as Session;
      if (!session.user || session.closed) continue;
      try { ws.send(text); } catch { this.removeSession(ws); }
    }
  }
  private broadcast(data: ChatMessage | Presence | { type: 'room:changes'; changes: { timestamp: number; recalled?: boolean }[] } | { type: 'room:reaction'; target: number; reactions: ReactionGroup[] }): void {
    const text = JSON.stringify(data);
    for (const ws of this.ctx.getWebSockets()) {
      const session = ws.deserializeAttachment() as Session;
      if (!session.user || session.closed) continue;
      if (!session.user.authenticated && 'type' in data && data.type === 'room:reaction' && data.target < (session.guestHistoryStart ?? Infinity)) continue;
      if (!session.user.authenticated && 'changes' in data && data.changes.some(row => row.timestamp < (session.guestHistoryStart ?? Infinity))) {
        const changes = data.changes.map(row => row.timestamp >= (session.guestHistoryStart ?? Infinity) ? row :
          { timestamp: row.timestamp, recalled: !!row.recalled, unverified: !row.recalled });
        try { ws.send(JSON.stringify({ type: 'room:changes', changes })); } catch { this.removeSession(ws); }
        continue;
      }
      try { ws.send(text); } catch { this.removeSession(ws); }
    }
  }
}

export class RateLimiter extends DurableObject<ChatEnv> {
  constructor(ctx: DurableObjectState, env: ChatEnv) {
    super(ctx, env);
    this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS rate_limit (id INTEGER PRIMARY KEY CHECK (id = 1), next_allowed INTEGER NOT NULL)');
    this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS rate_windows (policy TEXT PRIMARY KEY, events TEXT NOT NULL)');
  }
  enforce(policy: RatePolicy): RateDecision {
    const row = this.ctx.storage.sql.exec<{ events: string }>('SELECT events FROM rate_windows WHERE policy=?', policy).toArray()[0];
    const result = consumeRate(policy, row ? JSON.parse(row.events) : [], Date.now());
    // Synchronous read/check/write: concurrent connections cannot overspend.
    // Rejected attempts neither write nor extend the original waiting time.
    if (result.allowed) this.ctx.storage.sql.exec('INSERT INTO rate_windows VALUES (?,?) ON CONFLICT(policy) DO UPDATE SET events=excluded.events', policy, JSON.stringify(result.events));
    return { allowed: result.allowed, retryAfter: result.retryAfter };
  }
  check(): boolean {
    const now = Date.now();
    const row = this.ctx.storage.sql.exec<{ next_allowed: number }>('SELECT next_allowed FROM rate_limit WHERE id = 1').toArray()[0];
    const nextAllowed = Math.max(now, row?.next_allowed || 0);
    if (nextAllowed > now + 20_000) return false;
    this.ctx.storage.sql.exec('INSERT INTO rate_limit (id, next_allowed) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET next_allowed = excluded.next_allowed', nextAllowed + 5000);
    return true;
  }
}
