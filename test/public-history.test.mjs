/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

function fixture() {
  const events = [], sent = [], listeners = new Map();
  const bus = { emit(type, data) { events.push({ type, data }); for (const fn of listeners.get(type) || []) fn(data); },
    on(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); } };
  const Manager = vm.runInNewContext(readFileSync(new URL('../nightcord-mgr.js', import.meta.url), 'utf8') + '\nNightcordManager', { setTimeout, clearTimeout });
  const manager = new Manager({ eventBus: bus, createTransport: options => ({ options, send(frame) { sent.push(frame); return true; }, connect() {}, disconnect() {} }) });
  manager.joinRoom('test'); manager.handleConnectionOpen();
  manager.handleMessage({ type: 'session', user: { id: 'sekai:me', authenticated: true, displayName: 'Me' } });
  const row = timestamp => ({ name: 'Peer', message: `Message ${timestamp}`, timestamp, user: { id: 'sekai:peer' } });
  const initial = (from, to, more, direction = 'latest') => manager.handleMessage({ type: 'room:history', initial: true, direction,
    messages: Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => row(from + i)), oldestTimestamp: 1, latestTimestamp: to, more });
  const reply = (request, from, to, more = false) => manager.handleMessage({ type: 'room:history', requestId: request.requestId,
    direction: request.after !== undefined ? 'after' : 'before', messages: Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => row(from + i)), oldestTimestamp: 1, more });
  return { manager, events, sent, initial, reply, row };
}

test('reconnect pages do not skip intervening messages when a live arrival races the catch-up', async () => {
  const f = fixture(), m = f.manager;
  f.initial(201, 300, true); m.handleMessage({ ready: true });
  assert.equal(m.historyCursor, 300); assert.equal(m.historyState.moreBefore, true);
  m.handleConnectionClose(); m.handleConnectionOpen();
  assert.equal(m.wsManager.options.getHistoryCursor(), 300);
  f.initial(301, 400, true, 'after'); m.handleMessage({ ready: true });
  m.handleMessage(f.row(650));
  assert.equal(m.historyCursor, 400);
  for (const [after, from, to, more] of [[400, 401, 500, true], [500, 501, 600, true], [600, 601, 650, false]]) {
    await delay(170);
    const request = f.sent.at(-1); assert.equal(request.after, after);
    f.reply(request, from, to, more);
  }
  await delay(0);
  assert.equal(m.historyCursor, 650); assert.equal(m.historyState.syncing, false);
  assert.equal(f.events.filter(e => e.type === 'message:received').length, 0, 'replay and the raced arrival stay silent');
  const timestamps = new Set(f.events.filter(e => e.type === 'room:history-page').flatMap(e => e.data.messages.map(m => m.timestamp)));
  assert.deepEqual([...timestamps].sort((a, b) => a - b), Array.from({ length: 450 }, (_, i) => i + 201));
  m.handleMessage(f.row(651));
  assert.equal(f.events.filter(e => e.type === 'message:received').length, 1);
  assert.equal(m.historyCursor, 651);
});

test('older pages keep the forward cursor, and switching rooms cancels an in-flight page', async () => {
  const f = fixture(), m = f.manager;
  f.initial(201, 300, true); m.handleMessage({ ready: true });
  const older = m.loadOlderHistory(); await delay(170);
  m.handleMessage(f.row(301));
  f.reply(f.sent.at(-1), 101, 200, true); await older;
  assert.equal(m.historyBefore, 101); assert.equal(m.historyCursor, 301);
  const stale = m.loadOlderHistory(); await delay(170);
  const request = f.sent.at(-1), pages = f.events.filter(e => e.type === 'room:history-page').length;
  m.joinRoom('elsewhere'); f.reply(request, 1, 100); await stale;
  assert.equal(f.events.filter(e => e.type === 'room:history-page').length, pages);
  assert.equal(m.historyState.available, false); assert.equal(m.historyCursor, undefined);
});

test('a failed catch-up keeps its checkpoint and retry completes without treating the gap as live', async () => {
  const f = fixture(), m = f.manager;
  f.initial(1, 100, true, 'after'); m.handleMessage({ ready: true }); await delay(170);
  m.handleMessage({ type: 'room:history', requestId: f.sent.at(-1).requestId, code: 'rate_limited' }); await delay(0);
  m.handleMessage(f.row(250));
  assert.equal(m.historyCursor, 100); assert.ok(m.historyState.error);
  const retry = m.syncHistory(); await delay(170);
  assert.equal(f.sent.at(-1).after, 100); f.reply(f.sent.at(-1), 101, 250); await retry;
  assert.equal(m.historyCursor, 250); assert.equal(m.historyState.error, '');
  assert.equal(f.events.filter(e => e.type === 'room:synced').length, 1);
});
