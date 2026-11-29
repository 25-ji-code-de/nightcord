# Nightcord chat backend

Cloudflare Worker + SQLite Durable Objects, compatible with the JSON/WebSocket
protocol used by [workers-chat-demo](https://github.com/cloudflare/workers-chat-demo).
Production hostname: `chat.nightcord.de5.net`, Worker: `nightcord-chat`.

Optional Web Push keeps device credentials in the per-account `UserInbox`.
Private messages share its alarm; room messages use bounded, coalesced room-local
tasks and the existing room alarm, with a limit of 500 delivery attempts per room
per UTC day. No polling is added. Room push is opt-in per device and message category.
Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` using Wrangler secrets;
Web Push stays disabled until all three exist and `DM_MODE=on`. No new binding or migration
is needed. See [PWA setup, endpoints and delivery limits](../docs/PWA.md).

Optional room voice uses a separate SQLite `VoiceRoom` with Cloudflare Realtime
SFU/TURN. It currently enables `nightcord-test` and `nightcord-default`, supports up to eight
members, and keeps media credentials on the server. `VOICE_REQUIRE_PASS=true`
requires SEKAI Pass; setting it to `false` explicitly allows verified cookie
guests for development tests. Start new installations with `VOICE_MODE=off`
until the four Realtime secrets exist: set `REALTIME_SFU_APP_ID`,
`REALTIME_SFU_APP_SECRET`, `REALTIME_TURN_KEY_ID` and `REALTIME_TURN_API_TOKEN`
with `wrangler secret put`. `/voice/config` stays disabled while any of them is
missing. `VOICE_ALLOWED_ROOMS` is an exact, comma-separated room allowlist.
`VOICE_MODE=drain` hides the panel from clients while calls already in progress
continue until members leave; `VOICE_MODE=off` ends them at the next
validation. `npm run test:voice:browser` runs the local media check in Chromium,
and `NIGHTCORD_VOICE_FAIL_EARLY=1` exercises the early-failure path.

Voice also uses a SQLite `VoiceQuota` to enforce 230,000 participant minutes per
UTC calendar month across this deployment and 240 minutes per verified identity
per day in Asia/Shanghai. Configure `VOICE_MONTHLY_MINUTES` and
`VOICE_DAILY_MINUTES` to change these limits. Listening and muting count as time;
unused reservations are returned after media cleanup. The voice panel reminds
participants after 120 cumulative daily minutes without interrupting the call.
The `v3-voice-quota`
migration adds its binding. These time limits do not constitute a billing cap.

Private messaging is enabled in the checked-in configuration (`DM_MODE=on`).
It uses separate SQLite `DirectRoom` and `UserInbox` objects, added by migration
`v4-direct-messages`. Setting `DM_MODE=read-only` preserves
history and personal read/hide/refusal controls while stopping new conversations,
messages and request decisions; `off` disables access without deleting data.
Only an absent or unrecognized mode falls back to `off`. VAPID credentials and
device opt-in are required for Web Push, while in-app private messaging works
without them. See [private messaging](../docs/DIRECT_MESSAGES.md) for the API, limits,
storage behavior and local verification.

## Managed rooms

Managed rooms use the `MANAGED_ROOMS` SQLite Durable Object binding and the
`ROOM_DIRECTORY` D1 database. The repository includes `v5-managed-rooms` and
`migrations/0001_rooms.sql`; preserve existing migrations and namespaces.
`ROOMS_MODE`, `ROOMS_CREATE`, and `ROOMS_DISCOVERY` control availability, while
`ROOMS_OFFICIAL` defines public channels, including the default “作业” channel.
See [room behavior, configuration and validation](../docs/ROOMS_IMPLEMENTATION.md).

## Development and deployment

```sh
cd backend
npm ci
npm run check
npm test
# Browser tests (after downloading Chromium once):
npx playwright install chromium
npm run test:browser
# Interactive development:
npm run dev
# Deploy the backend and its custom domain:
npm run deploy
```

The account ID and custom domain are in `wrangler.jsonc`. On another account,
change both before deploying. No separate identity database is required.
Set `GUEST_SIGNING_KEY` to a cryptographically random 32-byte key encoded as
64 lowercase hexadecimal characters, using `wrangler secret put GUEST_SIGNING_KEY`
before deploying. Generate the value in a password manager or write it directly
to an ignored secret file; never place it in source, shell arguments or logs.
For local development, put it in the ignored `backend/.dev.vars` file. A missing
or malformed key makes guest initialization return 503; there is no fallback key.
`GUEST_PREVIOUS_SIGNING_KEY` optionally retains the previous key during rotation.
Keep it until credentials issued with that key have expired or have been renewed;
removing it invalidates the remaining old credentials.

`CHAT_ALLOWED_ORIGINS` is an exact, comma-separated origin allowlist. The configured
origins are `https://nightcord.de5.net`, `http://localhost:8000` and
`http://127.0.0.1:8000`. Other development ports must be configured explicitly.
Both HTTP API calls and WebSocket upgrades require an
allowed `Origin`, including scripts used for smoke tests. Never use a wildcard.
Allowed HTTP localhost/127.0.0.1 origins receive a Secure, HttpOnly cookie with
`SameSite=None` so local fetch and WebSocket connections can carry it cross-site.
Browsers that block third-party cookies must allow this development use, or use
the production site instead. The production pair uses `SameSite=Lax`. Unrelated
Pages/Workers preview domains are not interchangeable with the production pair.

The `SEKAI_PASS` service binding must target the deployed
`sekai-pass` Worker in the same account. The DO classes use SQLite and support the Workers Free plan.
`wrangler types` generates the ignored `worker-configuration.d.ts` file.

The frontend is built with `node scripts/build-pages.mjs` from the repository
root. Configure Pages to run that command with output directory `dist`.
Its build publishes browser assets only; do not upload the repository root.

### Automatic backend deployment

`.github/workflows/deploy-backend.yml` deploys `nightcord-chat` after the complete
`CI` workflow passes for a push to `main`. It compares the tested commit with the
last successful `production-backend` deployment. Changes to backend source,
migrations, dependencies, Wrangler/TypeScript configuration or the deployment
workflow trigger a deployment; frontend-only, test-only and documentation-only
changes skip it. The first run deploys to establish a baseline. Using the last
successful deployment also catches changes left unpublished by a failed run.

Set the GitHub Actions secret `CLOUDFLARE_API_TOKEN` on the repository or the
`production-backend` environment. Use a dedicated Cloudflare token with Workers
Scripts Edit, D1 Edit and Account Settings Read for the account in `wrangler.jsonc`,
plus Workers Routes Edit and Zone Read for the `nightcord.de5.net` zone. Runtime
secrets stay in Cloudflare; do not copy `.dev.vars` or Wrangler OAuth credentials
into GitHub. The account ID already comes from the checked-in configuration.

Deployments run one at a time, apply pending D1 migrations before publishing,
tag the Worker version with the tested commit SHA, and check `/health` afterward.
The automated health probe uses the production Worker's `workers.dev` address
and validates the JSON response; the custom domain can reject GitHub-hosted
runners before they reach the Worker. User traffic continues through the custom domain.
An obsolete commit or a pull request cannot deploy. To retry a failed deployment,
run **Deploy backend** manually on `main`; the same CI and change checks apply.
Frontend publication continues through the existing Cloudflare Pages integration.

## API and storage

- `GET /health`: health check.
- `POST /api/guest/session`: initialize or renew the browser guest identity.
  Call with `credentials: 'include'` before opening a guest WebSocket. Returns
  only `{id,expiresAt}` and sets an HttpOnly, Secure, host-only,
  SameSite=Lax `__Host-nightcord_guest` cookie when needed. Responses are no-store.
- `POST /api/room`: create an unguessable 64-character private-room ID.
- `GET /api/room/<name-or-id>/websocket`: WebSocket upgrade.
- First client frame: `{"name":"nickname"}` for guests, or
  `{"accessToken":"..."}` for SEKAI Pass. Later frames: `{"message":"text"}`.
  Clients may include boolean `isMobile` in the first frame; Android/native apps
  should send `isMobile: true` when their WebSocket library uses a generic User-Agent.
- The backend calls SEKAI Pass `/oauth/userinfo` through a service binding;
  opaque tokens are validated by Pass against its database and expiry.
  Browser-supplied names, IDs, avatars and authentication claims are ignored.
- Server frames include `{type:"session",user,authExpiresAt,guestExpiresAt}`, messages
  `{name,message,timestamp,user}`, presence `{joined,user}` / `{quit,userId}`,
  `{type:"profile",user}`, `{ready:true}`, or `{error,code}`.
- Account ID is `sekai:<sub>` from this fixed issuer, stable across nicknames,
  devices and reconnects. Guest ID is `guest:<uuid>`, generated server-side and
  preserved by the signed cookie across refreshes, reconnects, renames and rooms.
  It identifies possession of a browser credential, not a unique human. Clearing
  cookies, using another browser or letting the credential expire creates a new ID.
  Cookies last 180 days and renew with the same ID when fewer than 30 days remain.
  Web Locks serialize initialization across tabs where available; without that
  API, simultaneous first visits can briefly receive different IDs and converge
  on the final cookie on subsequent connections.
  The badge means account identity was checked, not email or real-name verification.
- Profile carries displayName, username, HTTPS avatarUrl and bio. Pass calls bio
  “个性签名”; profiles are edited in Pass settings and synced from your own profile card.
  Historical messages retain the profile verified at send time.
- `user.isMobile` is a boolean device hint for both guests and Pass accounts.
  The browser reports mobile device information (including iPad desktop mode),
  and the server also checks the upgrade's User-Agent and Sec-CH-UA-Mobile headers.
  Missing hints default to false. It is informational, not an authentication claim.
  Session/ready frames describe that connection; messages retain the sending
  connection's flag. Presence aggregates active connections: true while any
  connection for that identity is mobile, updated when connections join or leave.
  Authentication refresh and guest rename preserve each connection's device flag.
  Historical profiles without the field are returned with false.
- Authentication leases last five minutes; clients refresh after four minutes
  with `{"type":"auth","accessToken":"..."}`. Invalid/revoked tokens close the
  connection with 4001; sending after lease expiry requires revalidation.
  Tokens are never persisted in room storage or broadcast to other users.
- Guest connections without a valid cookie receive `guest_session_required`
  and close with 4002 before receiving roster/history. Clients retry initialization
  once, then explain that cookies must be allowed or Pass used instead.
  Credential expiry is enforced when sending. Old guest IDs have no recoverable
  ownership proof and cannot be claimed using public IDs, names or cached profiles.
- Logging into Pass uses the verified account identity; logging out restores the
  browser's guest cookie and last guest nickname. Tabs synchronize explicit
  login/logout and guest-name changes. Historical guest messages retain their
  original identity and never gain an account badge after login. Signed cookies
  are never broadcast or stored in room history. Individual cookie revocation is
  not supported by this stateless design.
- Guest nicknames allow 32 UTF-16 code units, messages 256, as in the UI.
- Guests and legacy clients replay the latest 100 messages on each connection.
  Pass clients opt into paged history with `history: true` in the authenticated
  handshake: a fresh browser receives the latest 100, while reconnects or reloads
  send `after` with the last received/cached timestamp and catch up in ascending
  pages of 100. Older history uses `{ type: 'room:history', requestId, before }`;
  catch-up uses the same request with `after` instead. Both cursors are exclusive.
  Replies contain `messages`, `more`, `oldestTimestamp`, `latestTimestamp` and
  `truncated`; the initial batch also has `initial: true`. Guests cannot use this
  endpoint, expired Pass leases are rejected, and reads are paced to one per
  100 ms per connection without consuming message-send quotas. New clients still
  accept the old server replay for rolling deployments.
  Each room retains at most 1,000 messages; older rows are deleted as new messages
  arrive. A catch-up cursor older than retained history produces a visible notice.
  Timestamps remain monotonic across restarts and hibernation.
- WebSockets use the Hibernation API; connection metadata lives in attachments.
  Idle connections do not require a continuously active DO or heartbeat timer.
- Each room persists a `room_visibility` preference by verified account or cookie
  guest ID: `online` (default), `offline`, or `hidden`. The private `session` frame
  returns the saved preference. Authenticated sockets send
  `{type:"room:visibility",visibility,requestId}` to change their own preference;
  replies echo `requestId`, and other connections for the same identity receive
  the new value without it. Failures return `error` and `code`. Changes use a
  separate account control limit and require a current authentication lease.
  Hidden identities are omitted from `room:members`; offline and hidden identities
  emit no online/profile/departure broadcasts on reconnect, auth refresh or close.
  Switching preferences updates existing rosters with silent joined/quit frames
  plus a fresh member snapshot. Guests still have no offline member record.
  Messages, history and active voice participants remain visible. The table is
  created on first use without a namespace migration; deploy the backend before
  the frontend, and refresh old clients to support silent transitions correctly.
- Limits are shared across rooms and stored in SQLite, including after eviction.
  Verified account messages retain five initial actions, then one per five seconds.
  Guest limits use exact rolling windows, keyed by the signed guest identity and
  server-supplied `CF-Connecting-IP`; names and client-supplied profile IDs are ignored:
  - Guest messages: 2 per 10 seconds, 6 per minute and 120 per hour per identity;
    additionally 4 per 10 seconds, 12 per minute and 240 per hour per IP.
  - Guest joins: 6 per minute / 40 per hour per identity, and 12 per minute /
    120 per hour per IP. The existing IP authentication throttle also applies.
  - Guest session requests: 12 per minute / 120 per hour per IP. Issuing a new
    identity additionally permits only 3 per minute / 20 per hour; reusing a
    valid signed cookie does not consume the new-identity allowance.
  - Legacy anonymous room IDs: 2 per minute / 10 per hour per IP.
  - All WebSocket upgrades: 20 per minute per IP, checked before accessing the
    room because account authentication happens in the first socket frame.
  A guest/unverified socket sending more than 20 frames in 10 seconds is closed,
  including malformed frames and control requests. Repeatedly sending during a
  message cooldown also closes the socket, without further limiter RPCs.
  HTTP 429 and socket errors include `retryAfter` seconds; HTTP also returns
  `Retry-After`. Automatic reconnects honor the server's waiting time. These
  application checks reduce downstream work; an HTTP request that reaches the
  Worker still counts as a Worker request.
- `npm test` starts a disposable local runtime. Identity tests use an isolated
  userinfo fixture and cover forged claims, same-name guests, multiple tabs and
  token revocation. Browser tests exercise the real frontend and local WebSockets;
  interactive production OAuth login is outside this automated test.

## Migration and rollback

The frontend defaults in `nightcord-mgr.js` and `websocket-mgr.js` point to this
service. `_headers` allows its HTTPS endpoint for private-room creation.
Browser-local history stays in place because the frontend origin and room names
stay the same. Records stored by the old public demo are not imported.
Old private-room IDs belong to its DO namespace and must be recreated here.
Already-open pages switch servers after refreshing or accepting the update toast.
For the persistent-guest upgrade, configure the signing secret before deploying
the backend, then publish the matching frontend. Old open guest pages must refresh
to initialize their cookie; existing message history is retained without assigning
old anonymous messages to newly issued guest IDs.

For rollback, restore the old hostname `edge-chat-demo.cloudflareworkers.com` in
both frontend defaults, then rebuild/redeploy Pages. Keep the new Worker and its
namespaces so its history is preserved. **Do not delete a DO namespace or edit an
already-applied migration to roll back a frontend release.**

Run the same smoke tests against production using
`CHAT_BASE_URL=https://chat.nightcord.de5.net npm test` (shell syntax varies).
The tests create fresh test rooms and never send chat messages to the public
default room. Some checks intentionally exercise IP rate limits.
