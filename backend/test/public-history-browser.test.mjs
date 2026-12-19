/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { createRuntime } from './runtime.mjs';

async function fixture(t, n = 350) {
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
  if (n) await seed(1, n);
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
      ui.messageActions = new MessageActions(ui, manager);
      ui.messageReactions = new MessageReactions(ui, manager);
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
  return { page, load, count, settled, seed, start };
}

test('live revisions keep the draft, mask history and persist the tombstone across reloads', { timeout: 45000 }, async t => {
  const { page, load, settled } = await fixture(t, 0);
  page.setDefaultTimeout(6000);
  await load();
  await page.evaluate(() => manager.sendMessage('初稿 ||隐藏内容||'));
  const row = page.locator('#messages .message').filter({ hasText: '初稿' }).last();
  await row.hover();
  await page.locator('#messageInput').fill('这是还没发的草稿');
  await row.locator('.revision-more').click();
  const option = name => page.locator('dialog[open]').getByRole('button', { name, exact: true });
  await option('编辑消息').click();
  const field = page.locator('.revision-text');
  assert.equal(await field.inputValue(), '初稿 ||隐藏内容||');
  await field.fill('更正内容');
  await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  assert.equal(await field.count(), 1);
  const screenshot = async name => {
    if (!process.env.NIGHTCORD_SCREENSHOT_DIR) return;
    await mkdir(process.env.NIGHTCORD_SCREENSHOT_DIR, { recursive: true });
    await page.screenshot({ path: resolve(process.env.NIGHTCORD_SCREENSHOT_DIR, name + '.png') });
  };
  await screenshot('editor');
  await field.press('Enter');
  await page.locator('.revision-edited').waitFor(); await settled();
  assert.equal(await page.locator('#messageInput').inputValue(), '这是还没发的草稿');
  await page.setViewportSize({ width: 375, height: 812 });
  await page.locator('.revision-edited').click();
  await page.locator('.revision-spoiler').waitFor();
  assert.doesNotMatch(await page.locator('.revision-history').innerText(), /隐藏内容/);
  assert.equal(await page.locator('.revision-version').count(), 2);
  await screenshot('versions-mobile');
  await option('关闭').click();
  const current = page.locator('#messages .message').filter({ hasText: '更正内容' }).last();
  await current.hover(); await current.locator('.revision-more').click();
  await option('撤回消息').click(); await option('撤回消息').click();
  await page.locator('.revision-placeholder').waitFor();
  assert.equal(await page.locator('#messageInput').inputValue(), '这是还没发的草稿');
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(ui.storage.loadMessages(manager.roomname))), /初稿|更正内容|隐藏内容/);
  await page.evaluate(() => manager.leave()); await load();
  assert.match(await page.locator('.revision-placeholder').innerText(), /你已撤回/);
});

test('compact attachment locks survive narrow screens and only the surrounding text changes on save', async t => {
  const { page, load, settled } = await fixture(t, 0);
  page.setDefaultTimeout(6000);
  await load();
  await page.setViewportSize({ width: 320, height: 812 });
  const name = '歌词初稿-'.repeat(8) + '00.txt';
  const image = '<$SEKAI:Image:name=四人头像.png:mock/strip.png>';
  const file = `<$SEKAI:Files:name=${name}:mock/lyrics.txt>`;
  await page.evaluate(text => manager.sendMessage(text), `这版排版${image}还有歌词${file}`);
  const row = page.locator('#messages .message').filter({ hasText: '这版排版' }).last();
  await row.hover(); await row.locator('.revision-more').click();
  const menu = page.locator('.revision-menu[open]');
  await menu.getByRole('button', { name: '关闭' }).waitFor();
  await page.keyboard.press('ArrowUp');
  assert.equal(await menu.locator(':focus').innerText(), '撤回消息');
  await menu.getByRole('button', { name: '编辑消息' }).click();
  const editor = page.locator('.revision-editor');
  assert.deepEqual(await editor.locator('.revision-filename').allTextContents(), ['四人头像.png', name]);
  assert.equal(await editor.getByRole('img', { name: '附件已锁定' }).count(), 2);
  assert.ok(await editor.evaluate(el => el.scrollWidth === el.clientWidth && [...el.querySelectorAll('.revision-lock')].every(lock => {
    const rect = lock.getBoundingClientRect();
    return rect.width > 0 && rect.right <= el.getBoundingClientRect().right;
  })));
  await editor.getByRole('button', { name: '撤回消息' }).click();
  const recall = page.locator('.revision-recall[open]');
  assert.equal(await recall.locator(':focus').innerText(), '取消');
  await recall.getByRole('button', { name: '关闭' }).click();
  const fields = editor.locator('textarea');
  await fields.nth(1).fill('改过的歌词'); await fields.nth(2).fill('再看看');
  await editor.getByRole('button', { name: '保存' }).click();
  await page.locator('.revision-edited').waitFor(); await settled();
  assert.equal(await page.evaluate(() => ui.messages.find(m => m.version === 1).text), `这版排版${image}改过的歌词${file}再看看`);
  await page.locator('.revision-edited').click();
  await page.locator('.revision-version').first().waitFor();
  assert.equal(await page.locator('.revision-history .revision-attachment').count(), 4);
  assert.equal(await page.locator('.revision-history .revision-lock').count(), 0);
});

test('discarding edits uses an in-app dialog and only resumes navigation on explicit discard', async t => {
  const { page, load } = await fixture(t, 0);
  page.setDefaultTimeout(6000);
  const nativeDialogs = [];
  page.on('dialog', dialog => { nativeDialogs.push(dialog.type()); void dialog.dismiss(); });
  await load();
  const edit = async text => {
    const row = page.locator('#messages .message').filter({ hasText: text }).last();
    await row.hover(); await row.locator('.revision-more').click();
    await page.getByRole('button', { name: '编辑消息', exact: true }).click();
  };
  await page.evaluate(() => manager.sendMessage('第一条原文'));
  await edit('第一条原文');
  const field = page.locator('.revision-text');
  const dialog = page.getByRole('dialog', { name: '放弃这次修改？' });
  await field.fill('正在修改的内容');
  await field.evaluate(node => node.setSelectionRange(1, 4));
  await field.press('Escape');
  await dialog.waitFor();
  assert.equal(await dialog.getByRole('button', { name: '继续编辑' }).evaluate(node => node === document.activeElement), true);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.revision-text:focus');
  assert.deepEqual(await field.evaluate(node => [node.value, node.selectionStart, node.selectionEnd]), ['正在修改的内容', 1, 4]);
  await page.locator('.revision-editor').getByRole('button', { name: '取消' }).click();
  await dialog.waitFor(); await page.mouse.click(1, 1);
  await page.waitForSelector('.revision-text:focus');
  assert.equal(await field.inputValue(), '正在修改的内容');
  await page.evaluate(() => manager.sendMessage('第二条原文'));
  await edit('第二条原文');
  await dialog.getByRole('button', { name: '继续编辑' }).click();
  await page.waitForSelector('.revision-text:focus');
  assert.equal(await field.inputValue(), '正在修改的内容');
  await edit('第二条原文');
  await dialog.getByRole('button', { name: '放弃修改' }).click();
  assert.equal(await field.inputValue(), '第二条原文');
  await field.press('Escape');
  assert.equal(await field.count(), 0);
  assert.equal(await dialog.count(), 0);
  assert.deepEqual(nativeDialogs, []);
});

test('an interrupted edit is checked without resending, and a competing edit keeps the local draft', async t => {
  const { page, load, settled } = await fixture(t, 0);
  page.setDefaultTimeout(6000);
  await load();
  await page.evaluate(() => manager.sendMessage('初始内容'));
  const row = page.locator('#messages .message').filter({ hasText: '初始内容' }).last();
  await row.hover(); await row.locator('.revision-more').click();
  await page.getByRole('button', { name: '编辑消息', exact: true }).click();
  const field = page.locator('.revision-text');
  await field.fill('本机修改');
  await page.evaluate(() => {
    const actions = ui.messageActions, request = actions.request.bind(actions);
    window.attempts = []; window.targetId = actions.editor.ctx.target;
    actions.request = (ctx, input) => {
      attempts.push(input.action);
      if (input.action === 'edit') throw new Error('connection interrupted');
      return request(ctx, input);
    };
  });
  await field.press('Enter');
  await page.getByText('修改尚未保存。', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => attempts), ['edit', 'status']);
  assert.equal(await field.inputValue(), '本机修改');
  assert.ok(await page.locator('.revision-save').isEnabled());
  await page.waitForTimeout(120);
  await page.evaluate(() => manager.revision({ action: 'edit', target: targetId, version: 0,
    parts: ['另一端的内容'], operationId: crypto.randomUUID() }));
  await page.locator('.revision-error').filter({ hasText: '另一端的内容' }).waitFor(); await settled();
  assert.equal(await field.inputValue(), '本机修改');
  assert.ok(await page.locator('.revision-save').isDisabled());
  await page.waitForTimeout(120);
  await page.evaluate(() => manager.revision({ action: 'recall', target: targetId, version: 1, operationId: crypto.randomUUID() }));
  await page.locator('.revision-placeholder').waitFor();
  assert.equal(await field.count(), 0);
  assert.doesNotMatch(await page.locator('#messages').innerText(), /初始内容|本机修改|另一端的内容/);
});

test('a gap in the change log hides only mutable messages until verified by the server', async t => {
  const { page, load, settled } = await fixture(t, 0);
  await load();
  const result = await page.evaluate(() => {
    const now = Date.now(), room = manager.roomname, target = now - 120000;
    localStorage.setItem('nightcord-verified:' + room, String(now - 60000));
    const source = { user: { id: 'peer' }, name: 'Peer', timestamp: target, message: '待核验的正文' };
    bus.emit('message:received', { ...source, timestamp: now - 1800000, message: '早已不可修改' });
    bus.emit('message:received', source);
    manager.handleMessage({ type: 'room:changes', changes: [], floor: target, verifiedAt: now, oldest: now });
    const stale = { timestamp: target, user: 'Peer', text: '另一标签页的旧文', profile: source.user, version: 1 };
    ui.storage.appendMessage(room, stale);
    ui.publicHistory.apply({ changes: [stale] }, true);
    return [ui.messages.filter(m => m.user === 'Peer'), ui.storage.loadMessages(room)];
  });
  for (const rows of result) {
    assert.equal(rows[0].text, '早已不可修改');
    assert.equal(rows[1].text, ''); assert.equal(rows[1].unverified, true);
  }
  await settled(); await page.getByText('消息状态待确认', { exact: true }).waitFor();
  const confirmed = await page.evaluate(timestamp => {
    manager.handleMessage({ type: 'room:changes', changes: [{ name: 'Peer', user: { id: 'peer' },
      timestamp, message: '核验后的正文', version: 2 }] });
    return ui.storage.loadMessages(manager.roomname).find(m => m.timestamp === timestamp);
  }, result[0][1].timestamp);
  assert.equal(confirmed.text, '核验后的正文'); assert.ok(!confirmed.unverified);
  await settled(); await page.getByText('核验后的正文', { exact: true }).waitFor();
});

test('a recall preceding a stale page or a pending tab write cannot restore the original', async t => {
  const { page, load, settled } = await fixture(t, 0);
  await load();
  const result = await page.evaluate(() => {
    const timestamp = Date.now(), room = manager.roomname;
    const source = { user: { id: 'peer' }, name: 'Peer', timestamp, message: 'expired original' };
    manager.handleMessage({ type: 'room:changes', changes: [{ timestamp, recalled: true }] });
    manager.acceptHistory({ messages: [source], direction: 'before' });
    const stale = { timestamp, user: 'Peer', text: source.message, profile: source.user };
    ui.storage.appendMessage(room, stale); ui.storage.flushMessages(room);
    ui.storage.saveMessages(room, [stale]);
    bus.emit('message:received', source);
    return [ui.messages.filter(m => m.timestamp === timestamp), ui.storage.loadMessages(room)];
  });
  for (const rows of result) {
    assert.equal(rows.length, 1); assert.equal(rows[0].recalled, true); assert.equal(rows[0].text, '');
  }
  await settled(); await page.locator('.revision-placeholder').waitFor();
});

test('Pass readers page without jumping, catch up after disconnect and reload, and guests retain the old replay', { timeout: 90_000 }, async t => {
  const { page, load, count, settled, seed, start } = await fixture(t);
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

test('reactions default ㊗️ and distorted_face in frequent emojis, let recents displace them, switch single reaction per user, show reactors and stay read-only for guests', { timeout: 45000 }, async t => {
  const { page, load, settled } = await fixture(t, 0);
  page.setDefaultTimeout(6000);
  await load();
  await page.evaluate(() => manager.sendMessage('祝贺消息'));
  const row = page.locator('#messages .message').filter({ hasText: '祝贺消息' }).last();
  await row.waitFor();
  await row.hover();

  // Open picker from floating reaction button; ㊗️ and distorted_face must be the first quick & frequent emojis
  await row.locator('.message-react-btn').click();
  const picker = page.locator('dialog.reaction-picker-dialog[open]');
  await picker.waitFor();
  assert.equal(await picker.locator('.reaction-quick-row .reaction-quick-btn').nth(0).getAttribute('data-emoji'), 'japanese_congratulations_button');
  assert.equal(await picker.locator('.reaction-quick-row .reaction-quick-btn').nth(1).getAttribute('data-emoji'), 'distorted_face');
  assert.equal(await picker.locator('.reaction-picker-grid .reaction-grid-btn').nth(0).getAttribute('data-emoji'), 'japanese_congratulations_button');
  assert.equal(await picker.locator('.reaction-picker-grid .reaction-grid-btn').nth(1).getAttribute('data-emoji'), 'distorted_face');

  // Click ㊗️ -> chip renders with count 1 and active state
  await picker.locator('.reaction-quick-row .reaction-quick-btn').first().click();
  const congratsChip = row.locator('.reaction-chip[data-emoji="japanese_congratulations_button"]');
  await congratsChip.waitFor();
  assert.equal(await congratsChip.getAttribute('aria-pressed'), 'true');
  assert.equal(await congratsChip.locator('.reaction-count').innerText(), '1');

  // Open reactor details dialog and verify reactor name is shown
  await row.locator('.reaction-who-btn').click();
  const details = page.locator('dialog.reaction-details-dialog[open]');
  await details.waitFor();
  assert.match(await details.locator('.reaction-details-list').innerText(), /Shared name/);
  await details.getByRole('button', { name: '关闭' }).click();

  // On mobile viewports, the More menu with quick reactions must remain a full-width bottom sheet
  await page.setViewportSize({ width: 375, height: 812 });
  await row.locator('.revision-more').click({ force: true });
  const mobileMenu = page.locator('dialog.revision-menu[open]');
  await mobileMenu.waitFor();
  const mobileBox = await mobileMenu.boundingBox();
  assert.ok(mobileBox && Math.abs(mobileBox.width - 375) <= 1 && Math.abs(mobileBox.x) <= 1 && Math.abs(mobileBox.y + mobileBox.height - 812) <= 1,
    `expected full-width mobile bottom sheet, got ${JSON.stringify(mobileBox)}`);
  await mobileMenu.getByRole('button', { name: '关闭' }).click();
  await page.setViewportSize({ width: 1280, height: 900 });

  // Switch to another emoji from More menu quick bar -> replaces ㊗️ (max 1 per user per message)
  await row.hover();
  await row.locator('.revision-more').click();
  const menu = page.locator('dialog.revision-menu[open]');
  await menu.waitFor();
  await menu.locator('.reaction-menu-bar .reaction-quick-btn').nth(1).click();
  await page.waitForFunction(() => !document.querySelector('.reaction-chip[data-emoji="japanese_congratulations_button"]')
    && document.querySelectorAll('#messages .reaction-chip[data-emoji]').length === 1);
  const switchedEmoji = await row.locator('.reaction-chip[data-emoji]').first().getAttribute('data-emoji');
  assert.equal(switchedEmoji, 'distorted_face');

  // Recent reaction moves to the front of frequent emojis (not permanently pinned behind defaults)
  await row.hover();
  await row.locator('.message-react-btn').click();
  const pickerAfter = page.locator('dialog.reaction-picker-dialog[open]');
  await pickerAfter.waitFor();
  assert.equal(await pickerAfter.locator('.reaction-quick-row .reaction-quick-btn').nth(0).getAttribute('data-emoji'), 'distorted_face');
  assert.equal(await pickerAfter.locator('.reaction-quick-row .reaction-quick-btn').nth(1).getAttribute('data-emoji'), 'japanese_congratulations_button');
  await pickerAfter.getByRole('button', { name: '关闭' }).click();

  // Reload as authenticated user -> reaction persists
  await page.evaluate(() => manager.leave());
  await load(true, true);
  const reloadedRow = page.locator('#messages .message').filter({ hasText: '祝贺消息' }).last();
  await reloadedRow.locator(`.reaction-chip[data-emoji="${switchedEmoji}"]`).waitFor();

  // Load as guest -> sees reaction chip, has NO react/add buttons, clicking chip opens details dialog
  await page.evaluate(() => manager.leave());
  await load(false, false);
  const guestRow = page.locator('#messages .message').filter({ hasText: '祝贺消息' }).last();
  const guestChip = guestRow.locator(`.reaction-chip[data-emoji="${switchedEmoji}"]`);
  await guestChip.waitFor();
  assert.equal(await guestRow.locator('.message-react-btn').count(), 0);
  assert.equal(await guestRow.locator('.reaction-add-btn').count(), 0);
  await guestChip.click();
  const guestDetails = page.locator('dialog.reaction-details-dialog[open]');
  await guestDetails.waitFor();
  assert.match(await guestDetails.locator('.reaction-details-list').innerText(), /Shared name/);
  await guestDetails.getByRole('button', { name: '关闭' }).click();

  // Back as authenticated user -> clicking active chip toggles it off cleanly
  await page.evaluate(() => manager.leave());
  await load(true, false);
  const finalRow = page.locator('#messages .message').filter({ hasText: '祝贺消息' }).last();
  const activeChip = finalRow.locator(`.reaction-chip[data-emoji="${switchedEmoji}"]`);
  await activeChip.waitFor();
  await activeChip.click();
  await page.waitForFunction(() => document.querySelectorAll('#messages .message-reactions').length === 0);
  await settled();
});
