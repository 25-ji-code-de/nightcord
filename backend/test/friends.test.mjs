/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createRuntime } from './runtime.mjs';

async function fixture(t) {
  const profiles = { alice: { name: '同名', preferred_username: 'Alice_25', picture: '' }, bob: { name: '同名', preferred_username: 'Bob', picture: '' }, eve: { name: '路人', preferred_username: 'eve', picture: '' } };
  const state = {}, runtime = createRuntime(state, { bindings: { DM_MODE: 'on' }, identities: { 'Bearer alice': 'alice', 'Bearer bob': 'bob', 'Bearer eve': 'eve' }, profiles });
  t.after(() => runtime.dispose());
  const db = await runtime.getD1Database('ROOM_DIRECTORY');
  await db.exec((await readFile('migrations/0002_friends.sql', 'utf8')).replace(/--[^\n]*/g, '').replace(/\n/g, ' '));
  const base = String(await runtime.ready).replace(/\/$/, '');
  const api = async (who, path, data, prefix = '/api/social') => {
    const r = await fetch(base + prefix + path, { method: data === undefined ? 'GET' : 'POST',
      headers: { Origin: 'https://nightcord.de5.net', ...(who ? { Authorization: 'Bearer ' + who } : {}), 'Content-Type': 'application/json' },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    return { status: r.status, value: await r.json(), headers: r.headers };
  };
  for (const who of ['alice', 'bob', 'eve']) assert.equal((await api(who, '/me', { id: 'sekai:forged', name: 'forged' })).status, 200);
  const act = (who, peer, action, requestId) => api(who, '/friends', { peerId: 'sekai:' + peer, action, requestId });
  return { runtime, state, db, api, act, profiles };
}
test('directory verifies profiles, finds same-name accounts and exact IDs, and keeps relationships private', async t => {
  const f = await fixture(t);
  assert.equal((await f.api(null, '/search?q=bob')).status, 401);
  assert.equal((await f.api(null, '/friends')).status, 401);
  assert.equal((await f.api('wrong', '/me', {})).status, 401);
  const publicProfile = await f.api(null, '/profile?id=sekai%3Abob');
  assert.equal(publicProfile.value.profile.username, 'Bob');
  assert.equal(publicProfile.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Object.keys(publicProfile.value), ['profile']);
  assert.equal((await f.api(null, '/profile?id=guest%3Abob')).status, 400);
  assert.equal((await f.api(null, '/profile?id=sekai%3Aforged')).status, 404);
  for (const q of ['@BOB', 'bob', 'sekai:bob', '同名']) {
    const found = await f.api('alice', '/search?q=' + encodeURIComponent(q));
    assert.equal(found.status, 200); assert.equal(found.value.people[0].profile.id, 'sekai:bob');
    assert.equal(found.value.people.some(p => p.profile.id === 'sekai:alice'), false);
  }
  const same = await f.api('eve', '/search?q=' + encodeURIComponent('同名'));
  assert.equal(same.value.people.length, 2);
  assert.equal((await f.api('eve', '/search?q=%25')).value.people.length, 0, 'SQL wildcard is literal');
  assert.equal((await f.api('eve', '/search?q=')).status, 400);
  assert.equal((await f.api('eve', '/search?q=%40')).status, 400);
  f.profiles.bob.preferred_username = 'new-handle';
  await f.api('bob', '/me', {});
  assert.equal((await f.api('alice', '/search?q=new-handle')).value.people[0].profile.id, 'sekai:bob');
  assert.equal((await f.api('alice', '/search?q=%40BOB')).value.people.length, 0);
  assert.equal((await f.api('alice', '/profile?id=sekai%3Abob')).value.profile.username, 'new-handle');
  f.state.revoked = true;
  assert.equal((await f.api('alice', '/friends')).status, 401);
});
test('friend requests are reciprocal, permission checked, race safe, and enable DM without a shared room', async t => {
  const f = await fixture(t);
  assert.equal((await f.act('alice', 'alice', 'request')).status, 400);
  assert.equal((await f.act('alice', 'missing', 'request')).status, 404);
  const request = (await f.act('alice', 'bob', 'request')).value;
  assert.equal(request.state, 'outgoing'); assert.ok(request.requestId);
  const duplicate = await f.act('alice', 'bob', 'request'); assert.equal(duplicate.value.requestId, request.requestId);
  assert.equal((await f.act('bob', 'alice', 'request')).value.state, 'incoming', 'reciprocal request needs explicit acceptance');
  assert.equal((await f.act('alice', 'bob', 'accept', request.requestId)).status, 409);
  assert.equal((await f.act('eve', 'alice', 'accept', request.requestId)).status, 409);
  assert.equal((await f.api('eve', '/friends')).value.people.length, 0);
  assert.equal((await f.api('bob', '/friends')).value.people[0].state, 'incoming');
  assert.equal((await f.api('alice', '/conversations', { peerId: 'sekai:bob', sourceType: 'friend' }, '/api/dm')).status, 404);
  assert.equal((await f.act('bob', 'alice', 'accept', request.requestId)).value.state, 'friends');
  assert.equal((await f.api('alice', '/relationship?id=sekai%3Abob')).value.state, 'friends');
  const dm = await f.api('alice', '/conversations', { peerId: 'sekai:bob', sourceType: 'friend' }, '/api/dm');
  assert.equal(dm.status, 200); assert.equal(dm.value.conversation.peer.id, 'sekai:bob');
  assert.equal((await f.act('alice', 'bob', 'remove', request.requestId)).value.state, 'none');
  const next = (await f.act('alice', 'bob', 'request')).value;
  assert.notEqual(next.requestId, request.requestId);
  assert.equal((await f.act('bob', 'alice', 'accept', request.requestId)).status, 409, 'old request cannot accept a new one');
  assert.equal((await f.act('bob', 'alice', 'decline', next.requestId)).value.state, 'none');
  assert.equal((await f.act('alice', 'bob', 'request')).value.code, 'request_cooldown');
  await f.db.prepare("UPDATE friendships SET updated_at=0 WHERE low_id='sekai:alice' AND high_id='sekai:bob'").run();
  const renewed = (await f.act('alice', 'bob', 'request')).value;
  assert.equal(renewed.state, 'outgoing'); assert.notEqual(renewed.requestId, next.requestId);
  await f.act('alice', 'bob', 'cancel', renewed.requestId);
  const concurrent = await Promise.all([f.act('alice', 'eve', 'request'), f.act('eve', 'alice', 'request')]);
  assert.ok(concurrent.every(r => r.status === 200));
  assert.deepEqual(concurrent.map(r => r.value.state).sort(), ['incoming', 'outgoing']);
  const sender = concurrent[0].value.state === 'outgoing' ? 'alice' : 'eve', peer = sender === 'alice' ? 'eve' : 'alice';
  assert.equal((await f.act(sender, peer, 'cancel', concurrent[0].value.requestId)).value.state, 'none');
  assert.equal((await f.api('alice', '/friends')).value.people.length, 0);
});
