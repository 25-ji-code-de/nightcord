/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, resolve, sep } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { createRuntime } from './runtime.mjs';

test('browser identity, profiles, persistence, tabs, login/logout and blocked cookies', { timeout: 180_000 }, async () => {
  const state = {};
  let runtime;
  let blockedRuntime;
  const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
  const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.json': 'application/json' };
  const server = createServer(async (req, res) => {
    try {
      const path = resolve(root, '.' + decodeURIComponent(new URL(req.url, 'http://local').pathname).replace(/\/$/, '/index.html'));
      if (!path.startsWith(root + sep)) { res.writeHead(403).end(); return; }
      res.setHeader('Content-Type', mime[extname(path)] || 'application/octet-stream');
      res.end(await readFile(path));
    } catch { res.writeHead(404).end(); }
  });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    runtime = createRuntime(state, { origin });
    const apiBase = String(await runtime.ready).replace(/\/$/, '');
    browser = await chromium.launch({ executablePath: process.env.NIGHTCORD_TEST_CHROMIUM || undefined });
    // CI runners are slower; allow more time for browser actions there.
    const actionTimeout = Number(process.env.NIGHTCORD_ACTION_TIMEOUT || (process.env.CI ? 60_000 : 30_000));
    assert.ok(Number.isFinite(actionTimeout) && actionTimeout > 0, 'NIGHTCORD_ACTION_TIMEOUT must be a positive finite number');
    const errors = [];
    const room = `browser-${crypto.randomUUID().slice(0, 12)}`;
    async function pageFor(authenticated, viewport, options = {}) {
      const contextApiBase = options.apiBase || apiBase;
      const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
      await context.route('**/*', route => {
        if (route.request().url().startsWith(origin) || route.request().url().startsWith(contextApiBase)) return route.continue();
        if (route.request().url() === 'https://example.com/avatar.png') return route.fulfill({
          contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#9977dd"/></svg>',
        });
        return route.abort();
      });
      await context.addInitScript(({ wsBase, apiBase, room, authenticated, blockCookies }) => {
        const nativeFetch = window.fetch.bind(window);
        window.fetch = (url, options) => nativeFetch(String(url).replace('https://chat.nightcord.de5.net', apiBase),
          blockCookies && String(url).includes('/api/guest/session') ? { ...options, credentials: 'omit' } : options);
        const NativeWebSocket = window.WebSocket;
        window.WebSocket = class extends NativeWebSocket {
          constructor(url, protocols) { super(String(url).replace('wss://chat.nightcord.de5.net', wsBase).replace(/\/api\/room\/[^/]+\//, `/api/room/${room}/`), protocols); }
        };
        if (localStorage.getItem('nightcord-test-seeded')) return;
        localStorage.setItem('nightcord-test-seeded', '1');
        localStorage.setItem('nightcord-username', 'Shared name');
        if (authenticated) {
          localStorage.setItem('sekai_pass_access_token', 'local-test-token');
          localStorage.setItem('sekai_pass_expires_at', String(Date.now() + 3600000));
          localStorage.setItem('sekai_pass_user', JSON.stringify({ sub: 'forged-cache', name: 'Forged cached name' }));
        }
      }, { wsBase: contextApiBase.replace(/^http/, 'ws'), apiBase: contextApiBase, room, authenticated, blockCookies: options.blockCookies });
      const page = await context.newPage();
      page.setDefaultTimeout(actionTimeout);
      page.setDefaultNavigationTimeout(actionTimeout);
      page.on('pageerror', error => errors.push(error.message));
      if (options.defer) return page;
      await page.goto(origin, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => nightcord.chatRoom.wsManager.ready);
      return page;
    }
    async function assertChannelRoom(page) {
      const channel = page.locator('#navigation-channel');
      assert.equal(await channel.locator('.channel-icon svg').count(), 1, 'room initialization preserves the channel icon');
      const expected = await page.evaluate(() => nightcord.ui.officialRooms?.find(room => room.id === nightcord.ui.currentRoom)?.name
        || (nightcord.ui.currentRoom === 'nightcord-default' ? '作业' : nightcord.ui.currentRoom === 'nightcord-test' ? '测试' : nightcord.ui.currentRoom));
      assert.equal((await channel.locator('.channel-name').textContent()).trim(), expected);
      assert.equal(await page.locator('#current-channel-name').textContent(), expected);
    }
    const guest = await pageFor(false, { width: 1280, height: 900 });
    await assertChannelRoom(guest);
    const guestId = await guest.evaluate(() => nightcord.ui.currentUser.id);
    const cookies = await guest.context().cookies(apiBase);
    assert.ok(cookies.some(cookie => cookie.name === '__Host-nightcord_guest' && cookie.httpOnly && cookie.secure));
    assert.equal(await guest.evaluate(() => document.cookie.includes('nightcord_guest')), false);
    const member = await pageFor(true, { width: 390, height: 844 });
    await assertChannelRoom(member);
    await guest.waitForFunction(() => nightcord.ui.roster.length === 2);
    const profiles = await guest.evaluate(() => nightcord.ui.roster.map(u => u.profile));
    assert.equal(new Set(profiles.map(u => u.id)).size, 2);
    assert.ok(profiles.every(u => u.displayName === 'Shared name'));
    assert.equal(await member.evaluate(() => nightcord.ui.currentUser.id), 'sekai:stable-subject');
    // The reference puts the account strip under the member list, outside the rail.
    const sidebarLayout = await guest.evaluate(() => {
      const rail = document.querySelector('.navigation-rail').getBoundingClientRect();
      const account = document.querySelector('.sidebar-account').getBoundingClientRect();
      const profile = document.querySelector('#navigation-profile').getBoundingClientRect();
      const settings = document.querySelector('#navigation-settings').getBoundingClientRect();
      const help = document.querySelector('#navigation-help').getBoundingClientRect();
      return { railRight: rail.right, accountLeft: account.left, accountBottom: account.bottom, profileLeft: profile.left, settingsTop: settings.top, settingsBottom: settings.bottom, helpBottom: help.bottom, accountTop: account.top };
    });
    assert.equal(sidebarLayout.accountLeft, sidebarLayout.railRight);
    assert.equal(sidebarLayout.accountBottom, 900);
    assert.ok(sidebarLayout.profileLeft >= sidebarLayout.accountLeft);
    assert.equal(sidebarLayout.settingsTop - sidebarLayout.helpBottom, 6, 'settings follows help in the navigation stack');
    assert.ok(sidebarLayout.settingsBottom < sidebarLayout.accountTop, 'the navigation stack remains above the account strip');
    assert.equal(await guest.locator('#navigation-username').textContent(), 'Shared name');
    // The new rail preserves the draft while the desktop member panel is hidden.
    await guest.locator('#messageInput').fill('Unsent navigation draft');
    await guest.locator('#navigation-members').click();
    assert.equal(await guest.locator('.sidebar').evaluate(el => el.getBoundingClientRect().width), 56);
    assert.equal(await guest.locator('#member-list-panel').isVisible(), false);
    assert.equal(await guest.locator('.sidebar-account').isVisible(), false);
    await guest.locator('#navigation-chat').click();
    assert.equal(await guest.locator('#messageInput').inputValue(), 'Unsent navigation draft');
    assert.equal(await guest.locator('#messageInput').evaluate(el => el === document.activeElement), true);
    await guest.locator('#navigation-members').click();
    assert.equal(await guest.locator('.sidebar-account').isVisible(), true);
    await guest.locator('#messageInput').fill('');
    // The rail's @ opens a mention picker in the sidebar; choosing a member
    // inserts a SEKAI Mention at the composer caret instead of typing "@".
    await guest.locator('#messageInput').fill('请 ');
    await guest.locator('#messageInput').evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
    await guest.locator('#navigation-mentions').click();
    assert.equal(await guest.locator('#mention-picker').isVisible(), true);
    assert.equal(await guest.locator('#member-list-panel').isVisible(), false);
    assert.equal(await guest.locator('#navigation-mentions').getAttribute('aria-expanded'), 'true');
    assert.equal(await guest.locator('#navigation-mentions').evaluate(el => el.classList.contains('is-active')), true);
    assert.equal(await guest.locator('.mention-picker-group-label').first().textContent(), '所有人');
    assert.equal(await guest.locator('#mention-picker-query').evaluate(el => el === document.activeElement), true);
    await guest.locator('#mention-picker-query').fill('Shared');
    assert.equal(await guest.locator('.mention-picker-item[data-type="user"]').count(), 2);
    await guest.locator('.mention-picker-item[data-type="user"]').first().click();
    await guest.locator('#mention-picker').waitFor({ state: 'hidden' });
    assert.equal(await guest.locator('#navigation-mentions').getAttribute('aria-expanded'), 'false');
    assert.equal(await guest.locator('#navigation-mentions').evaluate(el => el.classList.contains('is-active')), false);
    assert.equal(await guest.locator('#member-list-panel').isVisible(), true);
    assert.match(await guest.locator('#messageInput').inputValue(), /^请 <\$SEKAI:Mention:type=user;.*> $/);
    assert.equal(await guest.locator('#messageInput').evaluate(el => el === document.activeElement), true);
    await guest.locator('#messageInput').fill('');
    await guest.locator('#navigation-profile').click();
    assert.equal(await guest.locator('dialog .profile-id').textContent(), guestId);
    await guest.keyboard.press('Escape');
    await guest.locator('dialog.user-profile-dialog').waitFor({ state: 'detached' });
    assert.equal(await guest.locator('#navigation-profile').evaluate(el => el === document.activeElement), true);
    async function openOwnProfile(page) {
      if (page.viewportSize().width <= 768 && !await page.locator('.sidebar').evaluate(el => el.classList.contains('show'))) {
        await page.getByRole('button', { name: '切换成员列表' }).click();
      }
      const id = await page.evaluate(() => nightcord.ui.currentUser.id);
      await page.locator(`.sidebar .voice-user[data-user-id="${id}"]`).click();
    }
    await openOwnProfile(member);
    const dialog = member.locator('dialog.user-profile-dialog');
    await dialog.waitFor({ state: 'visible' });
    assert.equal(await dialog.locator('.profile-bio').textContent(), '<img onerror=alert(1)> signature');
    assert.equal(await dialog.locator('.profile-bio img').count(), 0);
    assert.equal(await dialog.locator('a').getAttribute('href'), 'https://id.nightcord.de5.net/settings');
    assert.ok(await dialog.locator('.profile-avatar img').count());
    assert.ok(await dialog.evaluate(el => el.getBoundingClientRect().right <= innerWidth));
    await member.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await member.evaluate(() => document.activeElement.matches('.voice-user')), true);
    // Closing a profile returns to the mobile navigation drawer. Dismiss it
    // before composing; its inert background must never receive keystrokes.
    assert.equal(await member.locator('.main').evaluate(el => el.inert), true);
    await member.keyboard.press('Escape');
    assert.equal(await member.locator('.main').evaluate(el => el.inert), false);
    assert.equal(await member.locator('.sidebar').evaluate(el => el.inert), true);
    assert.equal(await member.locator('.sidebar-toggle').evaluate(el => el === document.activeElement), true);
    const text = 'Verified browser message';
    await member.locator('#messageInput').fill(text);
    await member.locator('#messageInput').press('Enter');
    await guest.waitForFunction(text => nightcord.ui.messages.some(m => m.text === text && m.profile?.authenticated), text);
    state.name = 'Updated profile';
    await openOwnProfile(member);
    await member.getByRole('button', { name: '同步资料', exact: true }).click();
    await guest.waitForFunction(() => nightcord.ui.roster.some(u => u.name === 'Updated profile'));
    assert.equal(await guest.evaluate(() => nightcord.ui.roster.length), 2);
    const oldMessage = guest.locator('.message').filter({ hasText: text });
    assert.equal(await oldMessage.locator('.message-user').textContent(), 'Shared name');
    await oldMessage.locator('.message-user').click();
    assert.equal(await guest.locator('dialog h2').textContent(), 'Updated profile');
    assert.equal(await guest.locator('dialog .profile-snapshot-note').textContent(), '发送时昵称：Shared name');
    assert.equal(await guest.locator('dialog .profile-cache-note').count(), 0);
    assert.equal(await guest.locator('dialog .profile-bio').textContent(), '<img onerror=alert(1)> signature');
    assert.equal(await guest.locator('dialog .profile-action').count(), 0);
    assert.equal(await guest.locator('dialog [data-follow]').count(), 2);
    await guest.keyboard.press('Escape');
    await guest.locator('dialog.user-profile-dialog').waitFor({ state: 'detached' });
    // Avatar and keyboard activation must resolve the same current identity.
    await oldMessage.locator('.avatar').focus();
    await guest.keyboard.press('Enter');
    assert.equal(await guest.locator('dialog h2').textContent(), 'Updated profile');
    await guest.keyboard.press('Escape');
    await guest.locator('dialog.user-profile-dialog').waitFor({ state: 'detached' });
    assert.equal(await guest.evaluate(text => nightcord.ui.messages.find(m => m.text === text).profile.displayName, text), 'Shared name');
    await guest.reload({ waitUntil: 'domcontentloaded' });
    await guest.waitForFunction(() => nightcord.chatRoom.wsManager.ready && nightcord.ui.roster.length === 2);
    await assertChannelRoom(guest);
    assert.equal(await guest.evaluate(() => nightcord.ui.currentUser.id), guestId);
    assert.equal(await guest.evaluate(text => nightcord.ui.messages.filter(m => m.text === text && m.profile?.id === 'sekai:stable-subject').length, text), 1);
    await openOwnProfile(guest);
    await guest.getByRole('button', { name: '修改访客昵称', exact: true }).click();
    assert.equal(await guest.evaluate(() => nightcord.ui.currentUser.authenticated), false);
    await guest.locator('#name-input').fill('Renamed visitor');
    await guest.locator('#name-submit').click();
    await member.waitForFunction(() => nightcord.ui.roster.some(u => u.name === 'Renamed visitor') && nightcord.ui.roster.length === 2);
    assert.equal(await guest.evaluate(() => nightcord.ui.currentUser.id), guestId);
    // The same test browser shares the IP join budget with the account tab.
    await delay(5500);
    await guest.locator('#messageInput').fill('Single send after rejoin');
    await guest.locator('#messageInput').press('Enter');
    await member.waitForFunction(() => nightcord.ui.messages.some(m => m.text === 'Single send after rejoin'));
    assert.equal(await member.evaluate(() => nightcord.ui.messages.filter(m => m.text === 'Single send after rejoin').length), 1);
    await guest.screenshot({ path: 'dist/guest-desktop.png', fullPage: true, animations: 'disabled' });
    await openOwnProfile(member);
    await member.screenshot({ path: 'dist/member-mobile.png', fullPage: true, animations: 'disabled' });
    await member.getByRole('button', { name: '关闭资料', exact: true }).click();
    await member.locator('dialog.user-profile-dialog').waitFor({ state: 'detached' });
    await member.setViewportSize({ width: 1280, height: 900 });
    await openOwnProfile(member);
    await member.screenshot({ path: 'dist/member-desktop.png', fullPage: true, animations: 'disabled' });
    // Empty card space should not dismiss; the backdrop should.
    await member.locator('.profile-header').click({ position: { x: 80, y: 12 } });
    assert.equal(await member.locator('dialog.user-profile-dialog').count(), 1);
    await member.mouse.click(4, 4);
    await member.locator('dialog.user-profile-dialog').waitFor({ state: 'detached' });
    await openOwnProfile(guest);
    await guest.screenshot({ path: 'dist/guest-profile-desktop.png', fullPage: true, animations: 'disabled' });
    assert.equal(await guest.locator('dialog .identity-badge').count(), 0);
    await guest.keyboard.press('Escape');
    await guest.locator('dialog.user-profile-dialog').waitFor({ state: 'detached' });
    // New layout must keep large names, signatures and IDs readable at small
    // widths, including when the user disables motion or rotates the device.
    const longProfile = {
      id: `sekai:${'x'.repeat(128)}`, authenticated: true,
      displayName: 'A'.repeat(50), username: 'u'.repeat(50),
      bio: '长签名 / Profile text '.repeat(12).slice(0, 200),
    };
    await member.emulateMedia({ reducedMotion: 'reduce' });
    for (const viewport of [{ width: 320, height: 568 }, { width: 375, height: 667 }, { width: 667, height: 375 }]) {
      await member.setViewportSize(viewport);
      await member.evaluate(profile => nightcord.ui.profileUI.open(profile), longProfile);
      const card = member.locator('dialog.user-profile-dialog');
      assert.equal(await card.evaluate(el => getComputedStyle(el).animationName), 'none');
      await card.locator('summary').click();
      assert.equal(await card.locator('.profile-id').textContent(), longProfile.id);
      const bounds = await card.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: innerWidth, height: innerHeight, overflow: el.scrollWidth > el.clientWidth };
      });
      assert.ok(bounds.left >= 15 && bounds.right <= bounds.width - 15);
      assert.ok(bounds.top >= 15 && bounds.bottom <= bounds.height - 15);
      assert.equal(bounds.overflow, false);
      assert.equal(await card.locator('.profile-action').count(), 0, 'other users have no account actions');
      assert.equal(await card.locator('[data-follow]').count(), 2, 'other users can be followed');
      await member.keyboard.press('Escape');
      await card.waitFor({ state: 'detached' });
    }
    await member.emulateMedia({ reducedMotion: 'no-preference' });

    await guest.evaluate(() => nightcord.chatRoom.setUser('Shared name'));
    await guest.waitForFunction(() => nightcord.chatRoom.wsManager.ready && nightcord.ui.currentUser.displayName === 'Shared name');
    await member.evaluate(() => nightcord.chatRoom.leave());
    await guest.waitForFunction(() => !nightcord.ui.roster.some(u => u.profile?.id === 'sekai:stable-subject'));
    assert.equal(await guest.locator('#offline-users [data-user-id="sekai:stable-subject"]').count(), 1);
    // A same-name online guest cannot be substituted for an offline account.
    assert.ok(await guest.evaluate(() => nightcord.ui.roster.some(u => u.name === 'Shared name' && !u.profile.authenticated)));
    await oldMessage.locator('.message-user').click();
    assert.equal(await guest.locator('dialog h2').textContent(), 'Updated profile');
    assert.equal(await guest.locator('dialog .profile-cache-note').textContent(), '最后已知资料');
    assert.equal(await guest.locator('dialog .profile-snapshot-note').textContent(), '发送时昵称：Shared name');
    assert.equal(await guest.locator('dialog .profile-bio').textContent(), '<img onerror=alert(1)> signature');
    assert.equal(await guest.locator('dialog .profile-avatar img').count(), 1);
    await guest.locator('dialog summary').click();
    assert.equal(await guest.locator('dialog .profile-id').textContent(), 'sekai:stable-subject');
    assert.equal(await oldMessage.locator('.message-user').textContent(), 'Shared name');
    await guest.keyboard.press('Escape');
    await guest.locator('dialog.user-profile-dialog').waitFor({ state: 'detached' });

    // Reload replays the old message snapshot, but must retain the newer offline profile.
    await guest.reload({ waitUntil: 'domcontentloaded' });
    await guest.waitForFunction(() => nightcord.chatRoom.wsManager.ready);
    assert.equal(await guest.locator('#offline-users [data-user-id="sekai:stable-subject"]').count(), 1);
    await oldMessage.locator('.avatar').focus();
    await guest.keyboard.press('Enter');
    assert.equal(await guest.locator('dialog h2').textContent(), 'Updated profile');
    assert.equal(await guest.locator('dialog .profile-cache-note').textContent(), '最后已知资料');
    assert.equal(await oldMessage.locator('.message-user').textContent(), 'Shared name');
    await guest.keyboard.press('Escape');
    await guest.locator('dialog.user-profile-dialog').waitFor({ state: 'detached' });

    // Without an observation for this ID, the original message remains a usable fallback.
    await guest.evaluate(() => {
      localStorage.removeItem('nightcord-known-profiles');
      nightcord.ui.storage.knownProfiles.clear();
    });
    await oldMessage.locator('.message-user').click();
    assert.equal(await guest.locator('dialog h2').textContent(), 'Shared name');
    assert.equal(await guest.locator('dialog .profile-cache-note').count(), 0);
    assert.equal(await guest.locator('dialog .profile-snapshot-note').textContent(), '发送时昵称');
    await guest.keyboard.press('Escape');
    await guest.locator('dialog.user-profile-dialog').waitFor({ state: 'detached' });

    // Two first visits with an empty cookie jar must serialize initialization.
    await delay(5500);
    const firstTab = await pageFor(false, { width: 1280, height: 900 }, { defer: true });
    const secondTab = await firstTab.context().newPage();
    secondTab.on('pageerror', error => errors.push(error.message));
    await Promise.all([firstTab.goto(origin), secondTab.goto(origin)]);
    await Promise.all([firstTab, secondTab].map(page => page.waitForFunction(() => nightcord.chatRoom.wsManager.ready)));
    const tabId = await firstTab.evaluate(() => nightcord.ui.currentUser.id);
    assert.equal(await secondTab.evaluate(() => nightcord.ui.currentUser.id), tabId);
    assert.notEqual(tabId, guestId);
    assert.equal(await firstTab.evaluate(() => nightcord.ui.roster.filter(u => u.profile?.id === nightcord.ui.currentUser.id).length), 1);
    await delay(5500);
    await firstTab.evaluate(() => nightcord.chatRoom.setUser('Shared tab visitor'));
    await Promise.all([firstTab, secondTab].map(page => page.waitForFunction(() => nightcord.chatRoom.wsManager.ready && nightcord.ui.currentUser.displayName === 'Shared tab visitor')));
    assert.equal(await secondTab.evaluate(() => nightcord.ui.currentUser.id), tabId);
    await delay(5500);
    await firstTab.locator('#messageInput').fill('Anonymous before login');
    await firstTab.locator('#messageInput').press('Enter');
    await secondTab.waitForFunction(() => nightcord.ui.messages.some(m => m.text === 'Anonymous before login'));
    // Simulate the local fixture's successful OAuth result; the real backend
    // still verifies the token rather than trusting this cached profile.
    await delay(5500);
    await firstTab.evaluate(() => {
      localStorage.setItem('sekai_pass_access_token', 'local-test-token');
      localStorage.setItem('sekai_pass_expires_at', String(Date.now() + 3600000));
      localStorage.setItem('sekai_pass_user', JSON.stringify({ sub: 'forged-cache', name: 'Forged cached name' }));
      nightcord.chatRoom.leave();
      nightcord.broadcastIdentityChange();
      nightcord.chatRoom.setUser('Forged cached name');
      nightcord.joinRoom('nightcord-default');
    });
    await Promise.all([firstTab, secondTab].map(page => page.waitForFunction(() => nightcord.chatRoom.wsManager.ready && nightcord.ui.currentUser.id === 'sekai:stable-subject')));
    assert.equal(await firstTab.evaluate(() => nightcord.ui.messages.find(m => m.text === 'Anonymous before login').profile.authenticated), false);
    await delay(5500);
    await firstTab.evaluate(() => nightcord.ui.onLogout());
    await Promise.all([firstTab, secondTab].map(page => page.waitForFunction(id => nightcord.chatRoom.wsManager.ready && nightcord.ui.currentUser.id === id, tabId)));
    assert.equal(await firstTab.evaluate(() => nightcord.ui.currentUser.displayName), 'Shared tab visitor');
    await firstTab.context().close();

    // Cookie rejection must stop instead of endlessly creating new identities.
    // Isolate its request budgets from the login/reload scenarios above.
    blockedRuntime = createRuntime({}, { origin });
    const blockedApiBase = String(await blockedRuntime.ready).replace(/\/$/, '');
    const blocked = await pageFor(false, { width: 1280, height: 900 }, { defer: true, blockCookies: true, apiBase: blockedApiBase });
    const sessionStatuses = [];
    blocked.on('response', response => {
      if (response.url() === `${blockedApiBase}/api/guest/session` && response.request().method() === 'POST') sessionStatuses.push(response.status());
    });
    await blocked.goto(origin);
    await blocked.waitForFunction(() => nightcord.chatRoom.wsManager.shouldReconnect === false);
    assert.equal(await blocked.evaluate(() => nightcord.chatRoom.wsManager.ready), false);
    assert.equal(await blocked.evaluate(() => nightcord.chatRoom.wsManager.protocol._guestRecoveries), 2);
    assert.deepEqual(sessionStatuses, [200, 200], 'cookie recovery reaches both handshakes without rate limiting');
    assert.ok(!(await blocked.context().cookies(blockedApiBase)).some(c => c.name === '__Host-nightcord_guest'));
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    await blockedRuntime?.dispose();
    await runtime?.dispose();
  }
});

test('legacy browsers without Popover API keep chat connected and hide voice', { timeout: 60_000 }, async () => {
  const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
  const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.json': 'application/json' };
  const server = createServer(async (req, res) => {
    try {
      const path = resolve(root, '.' + decodeURIComponent(new URL(req.url, 'http://local').pathname).replace(/\/$/, '/index.html'));
      if (!path.startsWith(root + sep)) { res.writeHead(403).end(); return; }
      res.setHeader('Content-Type', mime[extname(path)] || 'application/octet-stream');
      res.end(await readFile(path));
    } catch { res.writeHead(404).end(); }
  });
  let runtime;
  let browser;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    runtime = createRuntime({}, {
      origin,
      bindings: {
        VOICE_MODE: 'on', VOICE_ALLOWED_ROOMS: 'nightcord-default', VOICE_REQUIRE_PASS: 'false',
        REALTIME_SFU_APP_ID: 'fixture', REALTIME_SFU_APP_SECRET: 'fixture',
        REALTIME_TURN_KEY_ID: 'fixture', REALTIME_TURN_API_TOKEN: 'fixture',
      },
    });
    const apiBase = String(await runtime.ready).replace(/\/$/, '');
    browser = await chromium.launch({ executablePath: process.env.NIGHTCORD_TEST_CHROMIUM || undefined });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
    await context.route('**/*', route => (route.request().url().startsWith(origin) || route.request().url().startsWith(apiBase) ? route.continue() : route.abort()));
    await context.addInitScript(({ wsBase, apiBase }) => {
      delete HTMLElement.prototype.showPopover;
      delete HTMLElement.prototype.hidePopover;
      delete HTMLElement.prototype.togglePopover;
      const nativeSupports = CSS.supports.bind(CSS);
      CSS.supports = (...args) => (args.length === 1 && String(args[0]).includes(':popover-open') ? false : nativeSupports(...args));
      window.__popoverMatchesCalls = 0;
      const nativeMatches = Element.prototype.matches;
      Element.prototype.matches = function (selector) {
        if (String(selector).includes(':popover-open')) {
          window.__popoverMatchesCalls++;
          throw new DOMException(`Failed to execute 'matches' on 'Element': '${selector}' is not a valid selector.`, 'SyntaxError');
        }
        return nativeMatches.call(this, selector);
      };
      const nativeFetch = window.fetch.bind(window);
      window.fetch = (url, options) => nativeFetch(String(url).replace('https://chat.nightcord.de5.net', apiBase), options);
      const NativeWebSocket = window.WebSocket;
      window.WebSocket = class extends NativeWebSocket {
        constructor(url, protocols) { super(String(url).replace('wss://chat.nightcord.de5.net', wsBase), protocols); }
      };
      localStorage.setItem('nightcord-username', 'Legacy visitor');
    }, { wsBase: apiBase.replace(/^http/, 'ws'), apiBase });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof nightcord !== 'undefined' && nightcord.chatRoom.wsManager.ready && nightcord.voice.state.available);
    assert.equal(await page.evaluate(() => window.__popoverMatchesCalls), 0);
    assert.equal(await page.locator('[data-voice-toolbar]').evaluate(el => el.hidden), true);
    assert.equal(await page.locator('[data-voice-toolbar]').isVisible(), false);
    assert.equal(await page.locator('#voice-panel').evaluate(el => el.hidden), true);
    assert.equal(await page.locator('#voice-panel').isVisible(), false);
    await page.locator('#messageInput').fill('Legacy browser message');
    await page.locator('#messageInput').press('Enter');
    await page.waitForFunction(() => nightcord.ui.messages.some(m => m.text === 'Legacy browser message'));
    await page.evaluate(() => nightcord.voiceUI.destroy());
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    await runtime?.dispose();
  }
});
