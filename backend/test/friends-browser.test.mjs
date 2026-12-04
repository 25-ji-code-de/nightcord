/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { createRuntime } from './runtime.mjs';

test('search, request approval, cross-room DM and share cards work on desktop and mobile', { timeout: 120000 }, async t => {
  const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
  const server = createServer(async (req, res) => {
    try {
      const path = resolve(root, '.' + decodeURIComponent(new URL(req.url, 'http://local').pathname).replace(/\/$/, '/index.html'));
      if (!path.startsWith(root + sep)) return res.writeHead(403).end();
      res.setHeader('Content-Type', mime[extname(path)] || 'application/octet-stream'); res.end(await readFile(path));
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => new Promise(r => server.close(r)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const runtime = createRuntime({}, { origin, bindings: { DM_MODE: 'on', ROOMS_MODE: 'on', ROOMS_DISCOVERY: 'on' },
    identities: { 'Bearer alice': 'alice', 'Bearer bob': 'bob' },
    profiles: { alice: { name: '小夜', preferred_username: 'sayo', picture: '', bio: '在 25 点，分享喜欢的音乐。' },
      bob: { name: '遥', preferred_username: 'haru', picture: '', bio: '慢慢认识，也很好。' } } });
  t.after(() => runtime.dispose());
  const db = await runtime.getD1Database('ROOM_DIRECTORY');
  await db.exec((await readFile('migrations/0001_rooms.sql', 'utf8')).replace(/\n/g, ' '));
  await db.exec((await readFile('migrations/0002_friends.sql', 'utf8')).replace(/--[^\n]*/g, '').replace(/\n/g, ' '));
  const base = String(await runtime.ready).replace(/\/$/, '');
  const browser = await chromium.launch({ executablePath: process.env.NIGHTCORD_TEST_CHROMIUM || undefined }); t.after(() => browser.close());
  const errors = [], screenshots = resolve(root, 'backend/dist/friends-screenshots'); await mkdir(screenshots, { recursive: true });
  async function pageFor(name, width = 1280, path = '', fresh = false) {
    const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, isMobile: width < 600, hasTouch: width < 600, reducedMotion: 'reduce', serviceWorkers: 'block' });
    await context.route('**/*', route => route.request().url().startsWith(origin) || route.request().url().startsWith(base) ? route.continue() : route.abort());
    await context.addInitScript(({ base, name, fresh }) => {
      const nativeFetch = window.fetch.bind(window);
      window.fetch = (url, options) => nativeFetch(String(url).replace('https://chat.nightcord.de5.net', base), options);
      const Socket = window.WebSocket;
      window.WebSocket = class extends Socket { constructor(url, protocols) { super(String(url).replace('wss://chat.nightcord.de5.net', base.replace(/^http/, 'ws')), protocols); } };
      if (name) {
        localStorage.setItem('sekai_pass_access_token', name); localStorage.setItem('sekai_pass_expires_at', String(Date.now() + 3600000));
        localStorage.setItem('sekai_pass_user', JSON.stringify({ sub: name, name }));
      } else if (!fresh) localStorage.setItem('nightcord-username', '名片访客');
    }, { base, name, fresh });
    const page = await context.newPage(); page.setDefaultTimeout(15000); page.on('pageerror', e => errors.push(e.message));
    await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
    try { if (!fresh) await page.waitForFunction(() => typeof nightcord !== 'undefined' && nightcord.chatRoom.wsManager.ready); }
    catch (error) { console.error('Startup', errors, await page.evaluate(() => ({ app: !!window.nightcord, dialogs: [...document.querySelectorAll('dialog')].map(d => d.textContent), body: document.body.innerText.slice(-1800) }))); throw error; }
    if (name) await page.evaluate(() => nightcord.friends.ready());
    return page;
  }
  const alice = await pageFor('alice'), bob = await pageFor('bob', 390, '/?test');
  await alice.locator('#messageInput').fill('还没有发送的草稿');
  await alice.locator('#navigation-friends').click();
  assert.equal(await alice.locator('.friends-panel').isVisible(), true);
  assert.equal(await alice.locator('dialog.friends-dialog').count(), 0);
  assert.equal(await alice.locator('#direct-messages').isVisible(), false);
  assert.deepEqual(await alice.locator('.navigation-item[aria-current="page"]').evaluateAll(nodes => nodes.map(n => n.id)), ['navigation-friends']);
  await alice.getByRole('navigation', { name: '好友分类' }).getByRole('button', { name: '添加好友', exact: true }).click();
  await alice.getByLabel('SEKAI ID、用户名或昵称').fill('@HARU');
  await alice.locator('.friends-panel').getByRole('button', { name: '搜索', exact: true }).click();
  await alice.locator('[data-person-id="sekai:bob"]').waitFor();
  assert.equal(await alice.locator('.social-person').count(), 1);
  await alice.screenshot({ path: resolve(screenshots, 'search-desktop.png') });
  await alice.locator('[data-person-id="sekai:bob"]').getByRole('button', { name: '添加好友', exact: true }).click();
  await alice.getByText('请求已发送，等待对方确认', { exact: true }).waitFor();
  await bob.locator('.sidebar-toggle').click();
  await bob.locator('#navigation-friends').click();
  assert.equal(await bob.locator('.navigation-scrim').isVisible(), false);
  await bob.getByRole('button', { name: '好友请求', exact: true }).click();
  await bob.getByRole('button', { name: '接受', exact: true }).waitFor();
  await bob.screenshot({ path: resolve(screenshots, 'request-mobile.png') });
  assert.equal(await bob.evaluate(() => document.querySelector('.friends-panel').scrollWidth <= document.querySelector('.friends-panel').clientWidth), true);
  await bob.locator('.friends-header').getByRole('button', { name: '打开导航' }).click();
  assert.equal(await bob.locator('.navigation-scrim').isVisible(), true);
  await bob.keyboard.press('Escape');
  assert.equal(await bob.locator('.friends-panel').isVisible(), true);
  await bob.getByRole('button', { name: '接受', exact: true }).click();
  await bob.getByText('已是好友', { exact: true }).waitFor();
  await bob.setViewportSize({ width: 390, height: 560 });
  await bob.locator('.friends-header').getByRole('button', { name: '打开导航' }).click();
  const settingsBox = await bob.locator('#navigation-settings').boundingBox();
  assert.ok(settingsBox.y >= 0 && settingsBox.y + settingsBox.height <= 560, 'navigation fits a short screen');
  await bob.keyboard.press('Escape'); await bob.setViewportSize({ width: 390, height: 844 });
  await alice.getByRole('button', { name: '我的好友', exact: true }).click();
  await alice.getByText('已是好友', { exact: true }).waitFor();
  await alice.getByRole('button', { name: '发送私信', exact: true }).click();
  await alice.locator('#dm-input').waitFor({ state: 'visible' });
  assert.equal(await alice.locator('.friends-panel').isVisible(), false);
  assert.equal(await alice.evaluate(() => [...nightcord.directMessages.conversations.values()][0].peer.id), 'sekai:bob');
  await alice.evaluate(() => nightcord.ui.profileUI.open(nightcord.ui.currentUser));
  await alice.getByRole('button', { name: '分享我的个人资料卡', exact: true }).click();
  await alice.locator('.profile-card-preview img').waitFor();
  await alice.screenshot({ path: resolve(screenshots, 'card-desktop.png') });
  const link = await alice.getByLabel('个人资料卡链接', { exact: true }).inputValue();
  assert.equal(new URL(link).searchParams.get('profile'), 'sekai:alice');
  assert.deepEqual([...new URL(link).searchParams.keys()], ['profile']);
  const downloadWait = alice.waitForEvent('download');
  await alice.getByRole('button', { name: '保存图片', exact: true }).click();
  const download = await downloadWait; await download.saveAs(resolve(screenshots, 'card.png'));
  const png = await readFile(resolve(screenshots, 'card.png'));
  assert.equal(png.readUInt32BE(16), 960); assert.equal(png.readUInt32BE(20), 1170);
  await bob.getByRole('button', { name: '我的个人资料卡', exact: true }).click();
  await bob.locator('.profile-card-preview img').waitFor();
  await bob.screenshot({ path: resolve(screenshots, 'card-mobile.png') });
  assert.equal(await bob.evaluate(() => document.querySelector('.profile-card-dialog').scrollWidth <= document.querySelector('.profile-card-dialog').clientWidth), true);
  await bob.keyboard.press('Escape'); await bob.keyboard.press('Escape');
  await bob.goto(link, { waitUntil: 'domcontentloaded' });
  await bob.locator('.user-profile-dialog[open] #profile-title').waitFor();
  assert.equal(await bob.locator('.user-profile-dialog[open] #profile-title').textContent(), '小夜');
  await bob.getByText('已是好友', { exact: true }).waitFor();
  const guest = await pageFor(null, 390, '/?profile=sekai%3Aalice', true);
  await guest.getByRole('button', { name: '登录后即可添加好友', exact: true }).waitFor();
  assert.equal(await guest.locator('.user-profile-dialog[open] #profile-title').textContent(), '小夜');
  await guest.screenshot({ path: resolve(screenshots, 'shared-profile-mobile.png') });
  await guest.evaluate(() => { nightcord.ui.sekaiPassLoginCallback = () => { window.testLoginStarted = true; }; });
  await guest.getByRole('button', { name: '登录后即可添加好友', exact: true }).click();
  assert.equal(await guest.evaluate(() => window.testLoginStarted && sessionStorage.getItem('nightcord-shared-profile')), 'sekai:alice');
  await alice.getByRole('button', { name: '关闭个人资料卡', exact: true }).click();
  await alice.evaluate(() => nightcord.friendsView.open('search'));
  await alice.getByLabel('SEKAI ID、用户名或昵称').fill('不存在的用户名');
  await alice.locator('.friends-panel').getByRole('button', { name: '搜索', exact: true }).click();
  await alice.getByText('未找到该用户。请尝试输入完整的 SEKAI ID，或确认对方是否曾登录过 Nightcord。', { exact: true }).waitFor();
  await alice.keyboard.press('Control+k');
  assert.equal(await alice.locator('#sidebar-tools').isVisible(), true);
  assert.equal(await alice.locator('.friends-panel').isVisible(), false);
  await alice.locator('#navigation-friends').click();
  assert.equal(await alice.locator('#sidebar-tools').isVisible(), false);
  await alice.locator('#navigation-chat').click();
  assert.equal(await alice.locator('#messageInput').inputValue(), '还没有发送的草稿');
  await alice.locator('#navigation-rooms').click();
  await alice.locator('#managed-rooms').waitFor({ state: 'visible' });
  await alice.locator('#navigation-friends').click();
  assert.equal(await alice.locator('.friends-panel').isVisible(), true);
  assert.equal(await alice.locator('#managed-rooms').isVisible(), false);
  await alice.keyboard.press('Escape');
  assert.equal(await alice.locator('#managed-rooms').isVisible(), true);
  assert.deepEqual(await alice.locator('.navigation-item[aria-current="page"]').evaluateAll(nodes => nodes.map(n => n.id)), ['navigation-rooms']);
  await alice.locator('#navigation-friends').click();
  await alice.keyboard.press('Control+k');
  assert.equal(await alice.locator('#sidebar-tools').isVisible(), true);
  await alice.locator('#navigation-chat').click();
  assert.equal(await alice.locator('#managed-rooms').isVisible(), false);
  assert.equal(await alice.locator('#messageInput').isVisible(), true);
  await alice.locator('#navigation-friends').click();
  await alice.locator('#navigation-dm').click();
  assert.equal(await alice.locator('#direct-messages').isVisible(), true);
  assert.equal(await alice.locator('.friends-panel').isVisible(), false);
  await alice.locator('#navigation-friends').click();
  await alice.evaluate(() => nightcord.eventBus.emit('session:unavailable'));
  await alice.locator('.friends-panel').getByRole('button', { name: '使用 SEKAI Pass 登录', exact: true }).waitFor();
  assert.equal(await alice.locator('.friends-panel .social-person').count(), 0);
  assert.deepEqual(errors, []);
});
