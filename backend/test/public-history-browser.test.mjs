/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { createRuntime } from './runtime.mjs';

test('Pass readers page without jumping, catch up after disconnect and reload, and guests retain the old replay', { timeout: 90_000 }, async t => {
  const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
  const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' };
  const server = createServer(async (req, res) => {
    try {
      const path = resolve(root, '.' + decodeURIComponent(new URL(req.url, 'http://local').pathname).replace(/\/$/, '/index.html'));
      if (!path.startsWith(root + sep)) return res.writeHead(403).end();
      res.setHeader('Content-Type', mime[extname(path)] || 'application/octet-stream'); res.end(await readFile(path));
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const runtime = createRuntime({}, { origin, inspectDurableObjects: true }); t.after(() => runtime.dispose());
  const apiBase = String(await runtime.ready).replace(/\/$/, ''), wsBase = apiBase.replace(/^http/, 'ws');
  const ns = await runtime.getDurableObjectNamespace('ROOMS'), room = 'history-browser', id = ns.idFromName(room);
  await ns.get(id).directPeer('none', 'none');
  const storage = await runtime.unsafeGetDurableObjectStorage('nightcord-chat', 'ChatRoom', { id: id.toString() });
  const start = 1700000000000, profile = JSON.stringify({ id: 'sekai:peer', displayName: '雪', authenticated: true });
  async function seed(first, last) {
    await storage.exec(`WITH RECURSIVE numbers(n) AS (VALUES(?) UNION ALL SELECT n+1 FROM numbers WHERE n<?)
      INSERT INTO messages(name,message,timestamp,profile) SELECT '雪','历史消息 ' || n,?+n,? FROM numbers`, first, last, start, profile);
  }
  await seed(1, 350);
  const browser = await chromium.launch({ executablePath: process.env.NIGHTCORD_TEST_CHROMIUM || undefined }); t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (['/boot.js', '/pwa.js', '/version-checker.js'].includes(url.pathname)) return route.fulfill({ contentType: 'text/javascript', body: '' });
    return url.origin === origin || url.origin === apiBase ? route.continue() : route.fulfill({ contentType: 'application/json', body: '{}' });
  });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message)); t.after(() => assert.deepEqual(errors, []));
  async function load(account = true, cache = true) {
    await page.goto(origin);
    await page.evaluate(({ apiBase, wsBase, room, account, cache }) => {
      if (!cache) localStorage.clear();
      window.bus = new EventBus(); window.ui = new UIManager(bus); window.synced = 0; window.feedback = 0;
      bus.on('room:synced', () => synced++); bus.on('message:mentioned', () => feedback++); bus.on('message:replied', () => feedback++);
      window.manager = new NightcordManager({ eventBus: bus, getAccessToken: async () => account ? 'local-test-token' : null,
        loadHistoryCursor: room => Math.max(0, ...ui.storage.loadMessages(room).filter(m => m.user !== '系统').map(m => m.timestamp)),
        fetch: (url, options) => fetch(String(url).replace('https://chat.nightcord.de5.net', apiBase), options) });
      manager.wsManager.protocol.url = room => `${wsBase}/api/room/${room}/websocket`;
      bus.on('room:history-load', () => void manager.loadOlderHistory());
      bus.on('room:history-retry', () => void (manager.historySyncing ? manager.syncHistory() : manager.loadOlderHistory()));
      ui.setupChatRoom(text => manager.sendMessage(text), () => {});
      ui.setCurrentRoom(room); manager.setUser('Visitor'); manager.joinRoom(room);
    }, { apiBase, wsBase, room, account, cache });
    await page.waitForFunction(() => synced > 0);
    await settled();
  }
  const settled = () => page.waitForFunction(() => !ui.messageBuild && !ui.messageRenderPending && ui.messageRenderFrame === null);
  const count = size => page.waitForFunction(size => ui.messages.filter(m => m.user !== '系统').length === size, size);
  const historyInView = () => page.locator('.public-chat-history').evaluate(node => {
    const bounds = node.getBoundingClientRect(), log = document.querySelector('#messages').getBoundingClientRect();
    return bounds.height > 0 && bounds.bottom > log.top && bounds.top < log.bottom;
  });
  await load(); await count(100);
  assert.equal(await page.evaluate(() => manager.historyCursor), start + 350);
  assert.equal(await page.locator('#messages > .public-chat-history').count(), 1, 'history controls belong to the scrolling message list');
  assert.equal(await historyInView(), false, 'reading the latest messages does not show the history control');
  const logBounds = await page.locator('#messages').boundingBox();
  await page.locator('#messages').evaluate(log => { log.dispatchEvent(new Event('wheel')); log.scrollTop = 500; });
  await page.waitForFunction(() => !ui.isAtBottom);
  assert.equal(await historyInView(), false, 'history controls also stay out of the way midway through messages');
  await page.evaluate(() => {
    const request = manager.requestHistory.bind(manager);
    manager.requestHistory = async cursor => {
      manager.requestHistory = request;
      await new Promise(resolve => { window.releaseHistory = resolve; });
      return request(cursor);
    };
  });
  await page.locator('#messages').evaluate(log => { log.scrollTop = 0; });
  await page.waitForFunction(() => typeof releaseHistory === 'function');
  assert.equal(await historyInView(), true, 'scrolling to the start reveals the loading control');
  assert.equal(await page.getByRole('button', { name: '正在加载…', exact: true }).isDisabled(), true);
  assert.deepEqual(await page.locator('#messages').boundingBox(), logBounds, 'the history control never resizes the chat viewport');
  const anchor = await page.evaluate(() => {
    ui.publicHistory.capture(); const position = ui.publicHistory.restore; ui.publicHistory.restore = null; return position;
  });
  assert.ok(anchor);
  await page.evaluate(() => releaseHistory());
  await count(200); await settled();
  await page.waitForTimeout(150);
  const offset = await page.evaluate(timestamp => ui.messageIndex.get(timestamp).getBoundingClientRect().top - ui.elements.chatlog.getBoundingClientRect().top, anchor.timestamp);
  assert.ok(Math.abs(offset - anchor.offset) < 3, `reading anchor moved from ${anchor.offset} to ${offset}`);
  assert.equal(await historyInView(), false, 'older messages move the control above the preserved reading position');
  await page.locator('#messages').evaluate(log => { log.scrollTop = 0; });
  await count(300); await settled();
  await page.evaluate(() => manager.publishHistory({ error: '历史消息加载失败，请重试。' }));
  assert.equal(await historyInView(), false, 'a retry does not become a fixed toolbar');
  await page.locator('#messages').evaluate(log => { log.scrollTop = 0; });
  assert.equal(await historyInView(), true);
  await page.getByRole('button', { name: '重试加载', exact: true }).press('Enter'); await count(350); await settled();
  assert.equal(await page.locator('.public-chat-history').isVisible(), false);
  await page.evaluate(() => {
    manager.wsManager.pauseAutoReconnect(); manager.wsManager.disconnect(); manager.handleConnectionClose();
  });
  await seed(351, 651);
  await page.evaluate(() => manager.wsManager.connect(manager.roomname, manager.username));
  await page.waitForFunction(() => synced === 2); await count(651); await settled();
  assert.deepEqual(await page.evaluate(() => ui.messages.filter(m => m.user !== '系统').map(m => m.timestamp)), Array.from({ length: 651 }, (_, i) => start + i + 1));
  assert.equal(await page.evaluate(() => feedback + ui.alerts.unread), 0);
  await page.evaluate(() => manager.leave()); await seed(652, 801); await load(); await count(801);
  assert.equal(await page.evaluate(() => manager.historyCursor), start + 801);
  assert.deepEqual(await page.evaluate(() => ui.storage.loadMessages(manager.roomname).map(m => m.timestamp)), Array.from({ length: 801 }, (_, i) => start + i + 1));
  await page.setViewportSize({ width: 375, height: 812 });
  const width = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
  assert.ok(width.scroll <= width.width);
  await page.evaluate(() => manager.leave()); await load(false, false); await count(100);
  assert.equal(await page.locator('.public-chat-history').isVisible(), false);
  assert.equal(await page.evaluate(() => manager.historyState.available), false);
  await page.evaluate(() => manager.leave());
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Storage blocked', 'SecurityError'); } }));
  await load(); await count(100);
  assert.equal(await historyInView(), false, 'the mobile view starts with its history control offscreen');
  await page.locator('#messages').evaluate(log => { log.dispatchEvent(new Event('wheel')); log.scrollTop = 0; });
  await count(200); await settled();
  assert.equal(await historyInView(), false, 'mobile paging also preserves the reading position below the control');
  assert.equal(await page.evaluate(() => manager.historyCursor), start + 801, 'blocked storage keeps the forward cursor in memory');
  if (process.env.NIGHTCORD_SCREENSHOT_DIR) {
    await mkdir(process.env.NIGHTCORD_SCREENSHOT_DIR, { recursive: true });
    await page.screenshot({ path: resolve(process.env.NIGHTCORD_SCREENSHOT_DIR, 'public-history-mobile.png') });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.screenshot({ path: resolve(process.env.NIGHTCORD_SCREENSHOT_DIR, 'public-history-desktop.png') });
  }
});
