/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { setImmediate } from 'node:timers/promises';
const source = readFileSync(new URL('../js/services/friends.js', import.meta.url), 'utf8');
const busSource = readFileSync(new URL('../event-bus.js', import.meta.url), 'utf8');
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const json = value => new Response(JSON.stringify(value));
function fixture(t, fetch) {
  const context = vm.createContext({ console, AbortController, AbortSignal, fetch });
  const { Manager, Bus } = vm.runInContext(busSource + '\n' + source + '\n({ Manager: FriendsManager, Bus: EventBus })', context);
  const manager = new Manager({ eventBus: new Bus(), getAccessToken: async () => 'alice' });
  manager.user = { id: 'sekai:alice', authenticated: true }; manager.registration = Promise.resolve(true);
  t.after(() => manager.destroy()); return manager;
}
test('late friend lists and tokens cannot cross an account change', async t => {
  const pending = deferred(); let calls = 0;
  const manager = fixture(t, () => { calls++; return pending.promise; });
  const work = manager.refresh(); await setImmediate(); manager.reset();
  pending.resolve(json({ people: [{ profile: { id: 'sekai:bob' }, state: 'friends' }] }));
  await assert.rejects(work, { code: 'stale_session' }); assert.equal(manager.people.length, 0);
  const token = deferred(); manager.getAccessToken = () => token.promise;
  const search = manager.search('bob'); manager.reset(); token.resolve('old-token');
  await assert.rejects(search, { code: 'stale_session' }); assert.equal(calls, 1);
});
test('a delayed list cannot undo a confirmed acceptance, and newer refreshes win', async t => {
  const lists = [], peer = { profile: { id: 'sekai:bob' }, state: 'incoming', requestId: 'request-1' };
  const manager = fixture(t, (url, options) => {
    if (options.method === 'POST') return Promise.resolve(json({ state: 'friends', requestId: 'request-1' }));
    const pending = deferred(); lists.push(pending); return pending.promise;
  });
  const old = manager.refresh(); await setImmediate();
  await manager.act(peer, 'accept');
  lists[0].resolve(json({ people: [peer] })); await old;
  assert.equal(manager.people[0].state, 'friends');
  const first = manager.refresh(), second = manager.refresh(); await setImmediate();
  lists[2].resolve(json({ people: [] })); await second;
  lists[1].resolve(json({ people: [peer] })); await first;
  assert.equal(manager.people.length, 0);
});
