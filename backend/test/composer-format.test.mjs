/* SPDX-License-Identifier: AGPL-3.0-only */
import { readBrowserScript } from '../../scripts/browser-source.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';

const root = new URL('../../', import.meta.url);
const origin = 'http://composer.nightcord.test';
const scripts = ['purify.js', 'sekai-escape.js', 'event-bus.js', 'ai-config.js', 'storage-manager.js',
  'file-upload-service.js', 'ui-sticker-service.js', 'sekai-renderer.js', 'sekai-image-viewer.js', 'mention-service.js', 'ui-autocomplete.js', 'composer-format.js',
  'user-profile.js', 'ui-manager.js', 'js/services/message-commands.js', 'pangu.js'];

test('text tools insert into the draft and round-trip through the message renderer', async t => {
  const browser = await chromium.launch({ executablePath: process.env.NIGHTCORD_TEST_CHROMIUM || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const html = (await readFile(new URL('index.html', root), 'utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    return route.fulfill({ contentType: url.pathname.endsWith('.css') ? 'text/css' : 'image/svg+xml', body: await readFile(new URL('.' + url.pathname, root)) });
  });
  await page.goto(origin);
  for (const file of scripts) await page.addScriptTag({ content: readBrowserScript(file) });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.evaluate(() => {
    window.ui = new UIManager(new EventBus());
    window.sent = [];
    const commands = new MessageCommands({ eventBus: ui.eventBus, send: message => sent.push(message),
      aiConfig: window.AIConfig, mentions: ui.mentions, spacing: text => pangu.spacingText(text),
      typeSource: SekaiRenderer.V2_TYPE_SOURCE });
    ui.setupChatRoom(message => commands.submit(message));
  });

  const stickerSizing = await page.evaluate(() => {
    const renderer = new SekaiRenderer({ stickerService: new StickerService({ stickerDir: '/stickers' }) });
    const size = image => image?.classList.contains('sticker-fixed') || image?.classList.contains('sekai-sticker-single') ? 'fixed'
      : image?.classList.contains('sticker-inline') || image?.classList.contains('sekai-sticker-inline') ? 'inline' : 'other';
    const read = text => [...renderer.render(text).querySelectorAll('img')].map(size);
    return [
      // A standalone sticker is large; inside formatting or a spoiler it is inline.
      ['[mzk_笑]', ['fixed']], ['||[mzk_笑]||', ['inline']], ['**[mzk_笑]**', ['inline']],
      ['[stamp:0042]', ['fixed']], ['||[stamp:0042]||', ['inline']],
      // Several stickers never contain a standalone one, whatever the line or wrapper.
      ['[mzk_笑]\n[mzk_笑]', ['inline', 'inline']], ['**[mzk_笑]**\n[mzk_笑]', ['inline', 'inline']],
      ['[mzk_笑] 和 [mzk_哭]', ['inline', 'inline']], ['[mzk_笑]\n[mzk_哭]\n[mzk_笑]', ['inline', 'inline', 'inline']],
      ['[mzk_笑]\n文字\n[mzk_笑]', ['inline', 'inline']],
    ].map(([text, expected]) => ({ text, actual: read(text), expected }));
  });
  assert.deepEqual(stickerSizing.map(({ actual }) => actual), stickerSizing.map(({ expected }) => expected));

  const input = page.locator('#messageInput');
  const trigger = page.locator('#formatBtn');
  const panel = page.locator('#formatPanel');
  const field = name => panel.locator('[name="' + name + '"]');
  async function open(text = '', start = 0, end = text.length) {
    await input.fill(text);
    await input.evaluate((el, range) => el.setSelectionRange(...range), [start, end]);
    await trigger.click();
  }
  async function sendAndRender(selector) {
    await input.press('Enter');
    return page.evaluate(selector => {
      const fragment = ui.sekaiRenderer.render(sent.at(-1));
      const el = fragment.querySelector(selector);
      return el?.textContent ?? null;
    }, selector);
  }

  await t.test('browsing stickers restores the draft while typing or picking keeps the sticker', async () => {
    await page.evaluate(() => {
      ui.autocomplete.getStickers = () => ['ick', 'mzk'].map(category => ({
        category, code: category + '_笑', label: '笑', searchKey: 'xiao', url: '/icons/composer-tools.svg',
      }));
    });
    const button = page.getByRole('button', { name: '表情', exact: true });
    const list = page.locator('#mention-list');
    const draft = '已有[]，前后';
    const start = draft.indexOf('后');
    await input.fill(draft);
    await input.evaluate((el, pos) => el.setSelectionRange(pos, pos), start);

    for (const close of [
      () => button.click(),
      () => page.keyboard.press('Escape'),
      () => page.locator('#messages').click(),
    ]) {
      await button.click();
      assert.equal(await input.inputValue(), '已有[]，前[]后');
      await list.getByRole('tab', { name: '晓山瑞希' }).click();
      await close();
      assert.equal(await list.isVisible(), false);
      assert.equal(await input.inputValue(), draft);
      assert.equal(await input.evaluate(el => el.selectionStart), start);
    }

    await button.click();
    await trigger.click();
    await panel.locator('[data-mark=bold]').click();
    assert.equal(await input.inputValue(), '已有[]，前****后');

    await input.fill('');
    await button.click();
    await page.keyboard.insertText('笑');
    await input.press('Escape');
    assert.equal(await input.inputValue(), '[笑]');

    await input.fill('');
    await button.click();
    await list.locator('[data-code="mzk_笑"]').click();
    assert.equal(await input.inputValue(), '[mzk_笑]');

    await input.fill('');
    await input.press('[');
    await input.press('Escape');
    assert.equal(await input.inputValue(), '[]');

    const desktop = page.viewportSize();
    await page.setViewportSize({ width: 375, height: 812 });
    await input.fill('');
    await button.click();
    await button.click();
    assert.equal(await input.inputValue(), '');
    assert.equal(await list.isVisible(), false);
    assert.equal(await input.evaluate(el => el === document.activeElement), false);
    await page.setViewportSize(desktop);
  });

  for (const [mark, selector] of Object.entries({ bold: 'strong', italic: 'em', strike: 'del', spoiler: '.sekai-spoiler', inline: 'code', quote: 'blockquote' })) {
    await open('前文字后', 1, 3);
    await panel.locator('[data-mark="' + mark + '"]').click();
    assert.equal(await panel.isVisible(), false);
    assert.equal(await sendAndRender(selector), '文字', mark);
    const wire = await page.evaluate(() => sent.at(-1));
    assert.ok(wire.startsWith('前') && wire.endsWith('后'));
  }
  await open('前后', 1, 1);
  await panel.locator('[data-mark=bold]').click();
  await page.keyboard.insertText('新');
  assert.equal(await input.inputValue(), '前**新**后');

  const code = 'if (a > b) {\n  // 🎵 [stamp0042]\n}';
  await open(code);
  await panel.locator('[data-editor=code]').click();
  assert.equal(await field('content').inputValue(), code);
  await field('lang').fill('C++');
  await field('collapse').check();
  await panel.locator('summary').click();
  await field('codeName').fill('Main.cpp');
  await panel.locator('[type=submit]').click();
  assert.equal(await sendAndRender('.collapsed code[data-lang="C++"]'), code);

  await open('一段文字');
  await panel.locator('[data-editor=color]').click();
  await field('ink').fill('#eab0dc');
  const preserve = panel.getByRole('checkbox', { name: 'TrueColor 原色模式' });
  const tip = panel.getByRole('tooltip');
  await panel.locator('.format-truecolor-mark').hover();
  assert.ok(await tip.isVisible());
  await preserve.focus();
  await preserve.press('Escape');
  assert.ok(await panel.isVisible());
  assert.equal(await tip.isVisible(), false);
  await preserve.press('Space');
  assert.ok(await preserve.isChecked());
  await panel.locator('summary').press('Enter');
  assert.ok(await field('spoiler').isVisible());
  await field('spoiler').check();
  await panel.locator('[type=submit]').click();
  assert.equal(await sendAndRender('.sekai-spoiler .sekai-truecolor'), '一段文字');

  // The spoiler must mask TrueColor ink until revealed: color/glow travel as
  // custom properties consumed by CSS, so the unrevealed override can win.
  const ink = await page.evaluate(() => {
    const host = document.createElement('div');
    host.appendChild(ui.sekaiRenderer.render(sent.at(-1)));
    document.body.appendChild(host);
    const spoiler = host.querySelector('.sekai-spoiler');
    const inkEl = spoiler.querySelector('.sekai-truecolor');
    const before = {
      color: getComputedStyle(inkEl).color,
      textShadow: getComputedStyle(inkEl).textShadow,
      marker: getComputedStyle(inkEl, '::before').content,
    };
    spoiler.classList.add('revealed');
    const after = {
      color: getComputedStyle(inkEl).color,
      textShadow: getComputedStyle(inkEl).textShadow,
      marker: getComputedStyle(inkEl, '::before').content,
    };
    host.remove();
    return { before, after };
  });
  assert.equal(ink.before.color, 'rgba(0, 0, 0, 0)');
  assert.equal(ink.before.textShadow, 'none');
  assert.equal(ink.before.marker, 'none');
  assert.equal(ink.after.color, 'rgb(234, 176, 220)');
  assert.notEqual(ink.after.textShadow, 'none');
  assert.notEqual(ink.after.marker, 'none');

  // Bold and italic bring their own color, so the cover has to mask them too.
  const formattedInk = await page.evaluate(() => {
    const host = document.createElement('div');
    host.appendChild(ui.sekaiRenderer.render('||**加粗剧透** *斜体剧透*||'));
    document.body.appendChild(host);
    const spoiler = host.querySelector('.sekai-spoiler');
    const read = () => [...spoiler.querySelectorAll('strong, em')].map(node => getComputedStyle(node).color);
    const before = read();
    spoiler.classList.add('revealed');
    const after = read();
    host.remove();
    return { before, after };
  });
  assert.deepEqual(formattedInk.before, ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)']);
  assert.deepEqual(formattedInk.after, ['rgb(255, 255, 255)', 'rgb(224, 212, 247)']);

  // A URL inside a spoiler stays plain text, so the cover cannot expose it
  // through the status bar, the context menu or a stray click; outside it links.
  const spoilerLink = await page.evaluate(() => {
    const host = document.createElement('div');
    host.appendChild(ui.sekaiRenderer.render('||看 https://secret.example/x 这个|| 和 https://example.com/open'));
    document.body.appendChild(host);
    const spoiler = host.querySelector('.sekai-spoiler');
    const read = () => ({
      inside: spoiler.querySelectorAll('a').length,
      text: spoiler.textContent,
      outside: [...host.querySelectorAll('a')].map(node => node.getAttribute('href')),
    });
    const before = read();
    spoiler.classList.add('revealed');
    const after = read();
    host.remove();
    return { before, after };
  });
  assert.deepEqual(spoilerLink.before, { inside: 0, text: '看 https://secret.example/x 这个', outside: ['https://example.com/open'] });
  assert.deepEqual(spoilerLink.after, spoilerLink.before);

  // A marker inside inline code never pairs with one outside it, and the
  // derived preview keeps showing what the message still shows.
  const codePairing = await page.evaluate(() => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const read = (text) => {
      host.replaceChildren(ui.sekaiRenderer.render(text));
      return {
        code: [...host.querySelectorAll('.sekai-code-inline')].map(node => node.textContent),
        strong: [...host.querySelectorAll('strong')].map(node => node.textContent),
        spoilers: [...host.querySelectorAll('.sekai-spoiler')].map(node => node.textContent),
        preview: ui.maskSpoilers(text),
      };
    };
    const marker = read('`a || b` 然后 ||剧透||');
    const emphasis = read('`**粗** *斜* ~~删~~` 和 **粗**');
    host.remove();
    return { marker, emphasis };
  });
  assert.deepEqual(codePairing.marker,
    { code: ['a || b'], strong: [], spoilers: ['剧透'], preview: '`a || b` 然后 [剧透内容]' });
  assert.deepEqual(codePairing.emphasis,
    { code: ['**粗** *斜* ~~删~~'], strong: ['粗'], spoilers: [], preview: '`**粗** *斜* ~~删~~` 和 **粗**' });

  const codeInk = await page.evaluate(() => {
    const host = document.createElement('div');
    host.appendChild(ui.sekaiRenderer.render('||`隐藏代码`||'));
    document.body.appendChild(host);
    const spoiler = host.querySelector('.sekai-spoiler');
    const code = spoiler.querySelector('.sekai-code-inline');
    const before = {
      color: getComputedStyle(code).color,
      textShadow: getComputedStyle(code).textShadow,
      backgroundColor: getComputedStyle(code).backgroundColor,
      borderTopColor: getComputedStyle(code).borderTopColor,
    };
    spoiler.classList.add('revealed');
    const after = {
      color: getComputedStyle(code).color,
      textShadow: getComputedStyle(code).textShadow,
    };
    host.remove();
    return { before, after };
  });
  assert.equal(codeInk.before.color, 'rgba(0, 0, 0, 0)');
  assert.equal(codeInk.before.textShadow, 'none');
  assert.equal(codeInk.before.backgroundColor, 'rgba(0, 0, 0, 0)');
  assert.equal(codeInk.before.borderTopColor, 'rgba(0, 0, 0, 0)');
  assert.equal(codeInk.after.color, 'rgb(248, 197, 85)');
  assert.equal(codeInk.after.textShadow, 'none');

  const stickerVisibility = await page.evaluate(() => {
    const host = document.createElement('div');
    const spoiler = document.createElement('span');
    spoiler.className = 'sekai-spoiler';
    const sticker = document.createElement('img');
    sticker.className = 'sticker sticker-inline';
    spoiler.appendChild(sticker);
    host.appendChild(spoiler);
    document.body.appendChild(host);
    const before = getComputedStyle(sticker).visibility;
    spoiler.classList.add('revealed');
    const after = getComputedStyle(sticker).visibility;
    host.remove();
    return { before, after };
  });
  assert.equal(stickerVisibility.before, 'hidden');
  assert.equal(stickerVisibility.after, 'visible');

  await open('曲名 + 🎵');
  await panel.locator('[data-editor=link]').click();
  assert.equal(await field('collapse').isVisible(), false);
  assert.equal(await field('hideImage').isVisible(), false);
  await field('url').fill('ftp://example.org');
  await panel.locator('[type=submit]').click();
  assert.match(await panel.locator('[role=status]').innerText(), /https/);
  await field('url').fill('https://example.org/song');
  await panel.locator('summary').click();
  await field('description').fill('新歌');
  await field('source').fill('作品库');
  await field('tint').check();
  await field('accent').fill('#eeaa99');
  await panel.locator('[type=submit]').click();
  assert.equal(await sendAndRender('a[href="https://example.org/song"] .sekai-link-title'), '曲名 + 🎵');
  assert.deepEqual(await page.evaluate(() => {
    const node = ui.sekaiRenderer.render(sent.at(-1));
    return [node.querySelector('.sekai-link-desc').textContent, node.querySelector('.sekai-link-site').textContent, node.querySelector('.sekai-link-accent').style.backgroundColor];
  }), ['新歌', '作品库', 'rgb(238, 170, 153)']);

  for (const [kind, selector] of Object.entries({ image: '.sekai-image-spoiler img[alt="封面"]', sticker: 'img.sekai-sticker',
    file: '.sekai-file-card', audio: '.sekai-audio-player-simple', music: '.sekai-audio-player' })) {
    await open('https://example.org/track.ogg');
    await panel.locator('[data-editor=media]').click();
    await field('kind').selectOption(kind);
    if (kind === 'image') {
      await field('alt').fill('封面');
      await field('hideImage').check();
    }
    if (kind === 'music') await field('track').fill('曲目');
    await panel.locator('[type=submit]').click();
    assert.notEqual(await sendAndRender(selector), null, kind);
  }
  const full = '满'.repeat(255);
  await open(full, 100, 100);
  await panel.locator('[data-mark=bold]').click();
  assert.match(await panel.locator('[role=status]').innerText(), /256/);
  assert.equal(await input.inputValue(), full);
  await page.keyboard.press('Escape');
  assert.equal(await trigger.evaluate(el => el === document.activeElement), true);
  await page.setViewportSize({ width: 360, height: 640 });
  await open('草稿');
  const box = await panel.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 360 && box.y >= 0);
  await panel.locator('[data-editor=color]').click();
  await panel.locator('[data-back]').click();
  await page.locator('#attachmentBtn').click();
  assert.equal(await panel.isVisible(), false);
  assert.equal(await input.inputValue(), '草稿');
  assert.equal(await page.evaluate(() => sent.length), 14);

  await t.test('composer controls expose their state and support keyboard selection', async () => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const attachment = page.locator('#attachmentBtn');
    assert.equal(await attachment.getAttribute('aria-expanded'), 'true');
    await page.locator('#fileUploadMenu button').first().press('Escape');
    assert.equal(await attachment.getAttribute('aria-expanded'), 'false');
    assert.equal(await attachment.evaluate(el => el === document.activeElement), true);
    await attachment.click();
    await trigger.click();
    assert.equal(await attachment.getAttribute('aria-expanded'), 'false');
    await panel.locator('[data-close]').click();

    await input.fill('');
    await page.locator('#stickerBtn').click();
    assert.equal(await page.locator('#stickerBtn').getAttribute('aria-expanded'), 'true');
    const tabs = page.getByRole('tab');
    await tabs.first().focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await tabs.nth(1).getAttribute('aria-selected'), 'true');
    assert.equal(await tabs.first().getAttribute('tabindex'), '-1');
    assert.equal(await page.getByRole('tabpanel').getAttribute('aria-labelledby'), await tabs.nth(1).getAttribute('id'));
    await page.keyboard.press('Tab');
    assert.equal(await page.locator('.picker-grid-item').evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('Space');
    assert.match(await input.inputValue(), /mzk_/);
    assert.equal(await page.locator('#stickerBtn').getAttribute('aria-expanded'), 'false');

    await page.evaluate(() => {
      ui.autocomplete.getAllUsers = () => [];
      ui.autocomplete.mentionGroups = () => [{ members: [{ name: '测试成员', id: 'guest:test', type: 'user', avatar: '测', color: '' }] }];
    });
    await input.fill('');
    await page.locator('#mentionBtn').click();
    assert.equal(await page.locator('#mentionBtn').getAttribute('aria-expanded'), 'true');
    await page.locator('.mention-item').press('Enter');
    assert.equal(await page.locator('#mentionBtn').getAttribute('aria-expanded'), 'false');
    assert.match(await input.inputValue(), /测试成员/);
  });

  await t.test('modal dialogs contain focus, restore it and preserve image spoiler behavior', async () => {
    await page.evaluate(() => {
      const image = ui.sekaiRenderer.renderImageV2({ spoiler: 'true', alt: '测试图片' }, `${location.origin}/icons/favicon.svg`);
      document.querySelector('#messages').append(image);
    });
    const image = page.locator('.sekai-image-spoiler');
    await image.scrollIntoViewIfNeeded();
    // Keyboard activation is intentionally ignored until the thumbnail is decoded.
    await page.waitForFunction(() => {
      const image = document.querySelector('.sekai-image-spoiler');
      return !image.classList.contains('loading') && image.querySelector('img')?.naturalWidth > 0;
    });
    await image.press('Enter');
    assert.equal(await image.evaluate(el => el.classList.contains('revealed')), true);
    assert.equal(await page.getByRole('dialog', { name: '图片预览' }).count(), 0);
    await image.press('Enter');
    const viewer = page.getByRole('dialog', { name: '图片预览' });
    assert.equal(await viewer.evaluate(el => el.contains(document.activeElement)), true);
    assert.equal(await viewer.locator('img').getAttribute('alt'), '测试图片');
    await viewer.locator('button').last().focus();
    await page.keyboard.press('Tab');
    assert.equal(await viewer.locator('button').first().evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('Shift+Tab');
    assert.equal(await viewer.locator('button').last().evaluate(el => el === document.activeElement), true);
    await viewer.getByRole('button', { name: '放大', exact: true }).press('Space');
    assert.ok(await page.evaluate(() => sekaiImageViewer.scale > 1));
    await page.keyboard.press('Escape');
    assert.equal(await image.evaluate(el => el === document.activeElement), true);

    await input.focus();
    await page.evaluate(() => ui.showAuthError({ code: 'TEST', title: '测试错误' }));
    const error = page.getByRole('alertdialog', { name: '测试错误' });
    await page.keyboard.press('Tab');
    assert.equal(await error.evaluate(el => el.contains(document.activeElement)), true);
    await page.evaluate(() => ui.showAuthError({ code: 'TEST', title: '替换错误' }));
    assert.equal(await page.locator('#auth-error-overlay').count(), 1);
    await page.keyboard.press('Escape');
    assert.equal(await input.evaluate(el => el === document.activeElement), true);
    await page.locator('#auth-error-overlay').waitFor({ state: 'detached' });

    await page.evaluate(() => {
      window.replyJumps = 0;
      document.addEventListener('reply-jump', () => replyJumps++);
      document.querySelector('#messages').append(ui.sekaiRenderer.renderReply(123, '原消息'));
    });
    await page.locator('.sekai-reply-chip').press('Space');
    assert.equal(await page.evaluate(() => replyJumps), 1);
    assert.equal(await page.locator('button:not([type])').count(), 0);
  });

  await t.test('Ctrl+Z and Ctrl+Y cleanly undo and redo typing, brackets, format tools and stickers', async () => {
    const stickerBtn = page.getByRole('button', { name: '表情', exact: true });
    const list = page.locator('#mention-list');
    await page.evaluate(() => { ui.clearChatInput(); });
    await input.focus();

    // 1. Typing words, auto-paired brackets, and backspace pair deletion
    await page.keyboard.type('hello ');
    await page.keyboard.type('world');
    await input.press('[');
    assert.equal(await input.inputValue(), 'hello world[]');
    await input.press('Backspace');
    assert.equal(await input.inputValue(), 'hello world');

    await input.press('Control+z');
    assert.equal(await input.inputValue(), 'hello world[]');
    await input.press('Control+z');
    assert.equal(await input.inputValue(), 'hello world');
    await input.press('Control+z');
    assert.equal(await input.inputValue(), 'hello ');
    await input.press('Control+y');
    assert.equal(await input.inputValue(), 'hello world');
    await input.press('Control+Shift+Z');
    assert.equal(await input.inputValue(), 'hello world[]');
    await input.press('Control+z');
    assert.equal(await input.inputValue(), 'hello world');

    // 2. Format panel wrapping restores original text and selection on Ctrl+Z
    await input.evaluate(el => el.setSelectionRange(6, 11));
    await trigger.click();
    await panel.locator('[data-mark=bold]').click();
    assert.equal(await input.inputValue(), 'hello **world**');
    await input.press('Control+z');
    assert.equal(await input.inputValue(), 'hello world');
    assert.deepEqual(await input.evaluate(el => [el.selectionStart, el.selectionEnd]), [6, 11]);
    await input.press('Control+y');
    assert.equal(await input.inputValue(), 'hello **world**');

    // 3. Sticker button cancel leaves no phantom [] in undo or redo; picking undoes cleanly
    await stickerBtn.click();
    assert.equal(await input.inputValue(), 'hello **world**[]');
    await page.keyboard.press('Escape');
    assert.equal(await input.inputValue(), 'hello **world**');
    await input.press('Control+y');
    assert.equal(await input.inputValue(), 'hello **world**');

    await stickerBtn.click();
    await list.locator('[data-code="mzk_笑"]').click();
    assert.equal(await input.inputValue(), 'hello **world**[mzk_笑]');
    await input.press('Control+z');
    assert.equal(await input.inputValue(), 'hello **world**');
    await input.press('Control+y');
    assert.equal(await input.inputValue(), 'hello **world**[mzk_笑]');

    // 4. Sending resets undo history so Ctrl+Z never resurrects sent messages
    await input.press('Enter');
    await page.evaluate(() => ui.eventBus.emit('message:sent', { message: sent.at(-1) }));
    assert.equal(await input.inputValue(), '');
    await input.press('Control+z');
    assert.equal(await input.inputValue(), '');
  });
  assert.deepEqual(errors, []);
});
