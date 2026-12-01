/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { readBrowserScript, readBrowserStyle } from '../../scripts/browser-source.mjs';

const uuid = '01234567-89ab-4def-8123-456789abcdef';
const otherUuid = '01234567-89ab-4def-8123-456789abcdea';
const base = 'https://media.example';
const picture = width => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width / 2}"><rect width="100%" height="100%" fill="#776392"/></svg>`;

test('storage image previews and original-file actions', { timeout: 90_000 }, async t => {
  const browser = await chromium.launch({ executablePath: process.env.NIGHTCORD_TEST_CHROMIUM || undefined });
  t.after(() => browser.close());
  async function fixture(t, { width = 1280, originalFailure = false, downloadFailure = false, deferred = false, filenameHeader = true } = {}) {
    const context = await browser.newContext({ viewport: { width, height: 812 }, acceptDownloads: true, reducedMotion: 'reduce' });
    t.after(() => context.close());
    const page = await context.newPage();
    const errors = [], requests = [];
    page.on('pageerror', error => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, []));
    let release;
    const ready = deferred ? new Promise(resolve => { release = resolve; }) : Promise.resolve();
    t.after(() => release?.());
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== base) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main id="images"></main>' });
      requests.push(url.href);
      const original = url.searchParams.get('download') === '1';
      if (original) await ready;
      await route.fulfill({
        status: original && downloadFailure ? 404 : 200,
        contentType: original && originalFailure ? 'image/heic' : 'image/svg+xml',
        headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Content-Disposition', 'Content-Disposition': filenameHeader ? 'inline; filename="original.svg"' : 'inline' },
        body: original && originalFailure ? 'undecodable HEIC' : picture(original ? 3200 : Number(url.searchParams.get('w')) || 1600),
      }).catch(() => {}); // Closing/switching the viewer can cancel a delayed image request.
    });
    await page.goto('http://nightcord-images.test/');
    await page.addStyleTag({ content: readBrowserStyle('styles.css') });
    await page.addStyleTag({ content: 'body{display:block;padding:16px} #images{width:100%}' });
    for (const file of ['sekai-escape.js', 'sekai-renderer.js', 'sekai-image-viewer.js']) await page.addScriptTag({ content: readBrowserScript(file) });
    await page.evaluate(({ base, uuid }) => {
      const renderer = new SekaiRenderer({ resourceBaseUrl: base });
      window.fixtureRenderer = renderer;
      document.querySelector('#images').append(renderer.renderImageV2({ w: '3200', h: '1600', name: '测试图片.svg' }, uuid));
    }, { base, uuid });
    await page.waitForFunction(() => !document.querySelector('.sekai-image-container').classList.contains('loading'));
    const viewer = page.locator('.sekai-image-viewer');
    const thumbnail = page.locator('.sekai-image-content');
    const open = async () => {
      await thumbnail.click();
      await page.waitForFunction(() => sekaiImageViewer.media.pending === null);
    };
    return { page, viewer, thumbnail, requests, open, release };
  }

  await t.test('loads a small thumbnail and large preview, then only loads the original on request', async t => {
    const { page, viewer, thumbnail, requests, open } = await fixture(t);
    assert.equal(await thumbnail.getAttribute('src'), `${base}/images/${uuid}?preview=1&w=960`);
    await open();
    assert.equal(await viewer.locator('img').getAttribute('src'), `${base}/images/${uuid}?preview=1&w=1600`);
    assert.equal(requests.some(url => url.includes('download=1')), false);
    await viewer.getByRole('button', { name: '查看原图', exact: true }).click();
    await page.waitForFunction(() => sekaiImageViewer.image.naturalWidth === 3200);
    assert.equal(await viewer.locator('img').getAttribute('src'), `${base}/images/${uuid}?download=1`);
    assert.equal(await viewer.getByRole('button', { name: '查看原图', exact: true }).isDisabled(), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.sekai-image-container').evaluate(el => el === document.activeElement), true);
  });

  await t.test('download saves original bytes and the original extension while the preview is shown', async t => {
    const { page, viewer, open } = await fixture(t);
    await open();
    const received = page.waitForEvent('download');
    await viewer.getByRole('button', { name: '下载原图', exact: true }).click();
    const download = await received;
    assert.equal(download.suggestedFilename(), 'original.svg');
    assert.equal(readFileSync(await download.path(), 'utf8'), picture(3200));
    assert.equal(await viewer.locator('img').evaluate(el => el.naturalWidth), 1600);
  });

  await t.test('an unsupported original retains the preview and offers retry and download', async t => {
    const { page, viewer, open } = await fixture(t, { originalFailure: true });
    await open();
    await viewer.getByRole('button', { name: '查看原图', exact: true }).click();
    await page.waitForFunction(() => sekaiImageViewer.media.pending === null);
    assert.equal(await viewer.getByRole('button', { name: '查看原图', exact: true }).isEnabled(), true);
    assert.equal(await viewer.locator('img').evaluate(el => el.naturalWidth), 1600);
    assert.match(await viewer.getByRole('status').innerText(), /原图暂时无法显示/);
    assert.equal(await viewer.getByRole('button', { name: '下载原图', exact: true }).isEnabled(), true);
    assert.equal(await viewer.locator('.sekai-viewer-loading').isVisible(), false);
  });

  await t.test('original downloads use the actual file format when the CDN has no filename header', async t => {
    const { page, viewer, open } = await fixture(t, { originalFailure: true, filenameHeader: false });
    await open();
    const received = page.waitForEvent('download');
    await viewer.getByRole('button', { name: '下载原图', exact: true }).click();
    const download = await received;
    assert.match(download.suggestedFilename(), /\.heic$/);
    assert.equal(readFileSync(await download.path(), 'utf8'), 'undecodable HEIC');
  });

  await t.test('a failed download never saves the error body as an image', async t => {
    const { page, viewer, open } = await fixture(t, { downloadFailure: true });
    const downloads = [];
    page.on('download', download => downloads.push(download));
    await open();
    await viewer.getByRole('button', { name: '下载原图', exact: true }).click();
    await page.waitForFunction(() => !sekaiImageViewer.media.downloading);
    assert.deepEqual(downloads, []);
    assert.match(await viewer.getByRole('status').innerText(), /下载失败/);
  });

  await t.test('switching images cancels a pending original without replacing the next preview', async t => {
    const { page, viewer, requests, open, release } = await fixture(t, { deferred: true });
    await open();
    await viewer.getByRole('button', { name: '查看原图', exact: true }).click();
    await page.waitForFunction(() => sekaiImageViewer.media.pending !== null);
    assert.equal(await viewer.locator('img').evaluate(el => el.naturalWidth), 1600, 'preview remains visible during the original load');
    await page.evaluate(({ base, otherUuid }) => {
      sekaiImageViewer.close();
      sekaiImageViewer.open(`${base}/images/${otherUuid}`, 'next.svg', { resourceBaseUrl: base });
    }, { base, otherUuid });
    release();
    await page.waitForFunction(() => sekaiImageViewer.media.pending === null);
    assert.equal(await viewer.locator('img').getAttribute('src'), `${base}/images/${otherUuid}?preview=1&w=1600`);
    assert.ok(requests.some(url => url.includes('download=1')));
  });

  for (const width of [320, 375]) await t.test(`original action is keyboard-accessible and fits ${width}px`, async t => {
    const { page, viewer, open } = await fixture(t, { width });
    await open();
    const original = viewer.getByRole('button', { name: '查看原图', exact: true });
    await original.focus();
    await original.press('Enter');
    await page.waitForFunction(() => sekaiImageViewer.image.naturalWidth === 3200);
    const bounds = await viewer.locator('button:visible').evaluateAll(buttons => buttons.map(button => {
      const r = button.getBoundingClientRect(); return { x: r.x, right: r.right, height: r.height, width: r.width };
    }));
    assert.ok(bounds.every(r => r.x >= 0 && r.right <= width && r.width >= 44 && r.height >= 44), JSON.stringify(bounds));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (process.env.NIGHTCORD_TEST_ARTIFACTS) {
      await page.waitForFunction(() => ['.sekai-viewer-info', '.sekai-viewer-toolbar'].every(selector => getComputedStyle(document.querySelector(selector)).opacity === '1'));
      mkdirSync(process.env.NIGHTCORD_TEST_ARTIFACTS, { recursive: true });
      await page.screenshot({ path: join(process.env.NIGHTCORD_TEST_ARTIFACTS, `original-viewer-${width}.png`) });
    }
  });

  await t.test('custom stickers use bounded previews and external image links remain unchanged', async t => {
    const { page } = await fixture(t);
    const result = await page.evaluate(({ uuid }) => {
      const sticker = fixtureRenderer.renderStampV2({ custom: 'true' }, uuid, true);
      document.querySelector('#images').append(sticker);
      const external = fixtureRenderer.renderImage('https://outside.example/signed.png?token=keep', 'external');
      return { sticker: sticker.src, external: external.querySelector('img').src };
    }, { uuid });
    assert.equal(result.sticker, `${base}/stickers/${uuid}?preview=1&w=480`);
    assert.equal(result.external, 'https://outside.example/signed.png?token=keep');
    await page.getByRole('button', { name: '预览自定义表情', exact: true }).press('Enter');
    await page.getByRole('button', { name: '查看原图', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => sekaiImageViewer.media.original), `${base}/stickers/${uuid}?download=1`);
  });

  await t.test('external image downloads retain the new-tab fallback when the fetch is blocked', async t => {
    const { page, viewer } = await fixture(t);
    const source = 'https://outside.example/signed.svg?token=keep';
    const originalResponse = { contentType: 'image/svg+xml', body: picture(640) };
    await page.context().route('https://outside.example/**', route => route.fulfill(originalResponse));
    await page.route('https://outside.example/**', route => route.request().resourceType() === 'fetch'
      ? route.abort('accessdenied') : route.fulfill(originalResponse));
    await page.evaluate(source => sekaiImageViewer.open(source, 'external.svg'), source);
    await page.waitForFunction(() => sekaiImageViewer.media.pending === null);
    assert.equal(await viewer.locator('.sekai-viewer-original').isVisible(), false);
    const opened = page.waitForEvent('popup');
    await viewer.getByRole('button', { name: '下载原图', exact: true }).click();
    const popup = await opened;
    await popup.waitForURL(source);
    assert.match(await viewer.getByRole('status').innerText(), /新标签页/);
    await popup.close();
  });
});
