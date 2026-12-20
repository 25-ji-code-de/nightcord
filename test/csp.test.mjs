/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, test } from 'node:test';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const importFunction = (path) => import(`data:text/javascript;base64,${Buffer.from(read(path)).toString('base64')}`);
const { onRequest: middleware } = await importFunction('functions/_middleware.js');

function directives(policy) {
  return Object.fromEntries(policy.split(';').map(part => {
    const [name, ...values] = part.trim().split(/\s+/);
    return [name, values];
  }).filter(([name]) => name));
}

async function htmlResponse(headers = {}, source = '<script src="/boot.js"></script>') {
  const request = new Request('https://nightcord.de5.net/auth/callback?code=private', { headers });
  let forwarded;
  const response = await middleware({
    request,
    next: async (input) => {
      forwarded = input;
      return new Response(source, { headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "script-src 'unsafe-inline'",
        'Content-Security-Policy-Report-Only': "default-src 'none'; report-uri /csp-report",
        'ETag': '"old"',
        'Last-Modified': 'Wed, 04 Nov 2026 00:00:00 GMT',
        'X-Asset': 'retained',
      } });
    },
  });
  return { response, forwarded, request };
}

describe('HTML CSP and Cloudflare compatibility', () => {
  test('each response gets a fresh 128-bit nonce in the enforced policy', async () => {
    const responses = await Promise.all(Array.from({ length: 12 }, () => htmlResponse()));
    const nonces = responses.map(({ response }) => {
      const policy = directives(response.headers.get('Content-Security-Policy'));
      const nonce = policy['script-src'].find(value => value.startsWith("'nonce-"));
      assert.equal(Buffer.from(nonce.slice(7, -1), 'base64').length, 16);
      for (const value of ["'self'", 'https://static.cloudflareinsights.com', 'https://ajax.cloudflare.com']) {
        assert.ok(policy['script-src'].includes(value));
      }
      for (const value of ["'unsafe-inline'", "'unsafe-eval'", 'https:', '*', 'data:', 'blob:']) {
        assert.ok(!policy['script-src'].includes(value));
      }
      assert.deepEqual(policy['script-src-attr'], ["'none'"]);
      assert.deepEqual(policy['worker-src'], ["'self'"]);
      return nonce;
    });
    assert.equal(new Set(nonces).size, responses.length);
  });

  test('preserves body without authorizing injected script markup', async () => {
    const html = '<script src="/boot.js"></script><script>window.injected=1</script><img onerror="window.injected=2">';
    const { response } = await htmlResponse({}, html);
    assert.equal(await response.text(), html);
    assert.equal(response.headers.get('X-Asset'), 'retained');
  });

  test('enforces a default-deny policy without sending violation reports', async () => {
    const { response } = await htmlResponse();
    assert.ok(!response.headers.has('Reporting-Endpoints'));
    assert.ok(!response.headers.has('Content-Security-Policy-Report-Only'));
    const policy = directives(response.headers.get('Content-Security-Policy'));
    for (const name of ['report-uri', 'report-to']) {
      assert.equal(policy[name], undefined, name);
    }
    for (const name of ['default-src', 'object-src', 'base-uri', 'form-action', 'frame-ancestors']) {
      assert.deepEqual(policy[name], ["'none'"], name);
    }
    for (const name of ['style-src', 'font-src', 'manifest-src', 'worker-src', 'frame-src']) {
      assert.deepEqual(policy[name], ["'self'"], name);
    }
    assert.deepEqual(policy['style-src-attr'], ["'unsafe-inline'"]);
  });

  test('allows HTTPS chat media and local previews but restricts fetch and WebSockets to app services', async () => {
    const { response } = await htmlResponse();
    const policy = directives(response.headers.get('Content-Security-Policy'));
    assert.deepEqual(policy['img-src'], ["'self'", 'https:', 'data:', 'blob:']);
    assert.deepEqual(policy['media-src'], ["'self'", 'https:', 'blob:']);
    assert.deepEqual(new Set(policy['connect-src']), new Set([
      "'self'", 'wss://chat.nightcord.de5.net',
      ...['chat', 'id', 'api', 'nako', 'sticker', 'storage', 'upload', 'r2'].map(name => `https://${name}.nightcord.de5.net`),
    ]));
  });

  test('avoids 304 nonce mismatches and shared HTTP caching', async () => {
    const { response, forwarded, request } = await htmlResponse({ 'If-None-Match': 'old', 'If-Modified-Since': 'yesterday' });
    assert.ok(request.headers.has('If-None-Match'), 'do not mutate the incoming request');
    assert.ok(!forwarded.headers.has('If-None-Match'));
    assert.ok(!forwarded.headers.has('If-Modified-Since'));
    assert.ok(!response.headers.has('ETag'));
    assert.ok(!response.headers.has('Last-Modified'));
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(response.headers.get('Cloudflare-CDN-Cache-Control'), 'no-store');
    for (const header of ['X-Content-Type-Options', 'X-Frame-Options', 'Referrer-Policy', 'Permissions-Policy']) {
      assert.ok(response.headers.has(header), `${header} must survive Pages Functions`);
    }
  });

  test('passes redirects and non-HTML assets through', async () => {
    for (const response of [
      new Response(null, { status: 308, headers: { Location: '/' } }),
      new Response('let ok = 1;', { headers: { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-cache' } }),
    ]) {
      assert.equal(await middleware({ request: new Request('https://nightcord.de5.net/'), next: async () => response }), response);
    }
  });

  test('static fallback enforces the same policy except for the per-response nonce', async () => {
    const { response } = await htmlResponse();
    const name = 'Content-Security-Policy';
    const staticPolicy = read('_headers').split(/\r?\n/).find(line => line.trim().startsWith(`${name}:`)).trim().slice(name.length + 1);
    const live = directives(response.headers.get(name));
    live['script-src'] = live['script-src'].filter(value => !value.startsWith("'nonce-"));
    assert.deepEqual(live, directives(staticPolicy));
    assert.doesNotMatch(read('_headers'), /^\s*(?:Content-Security-Policy-Report-Only|Reporting-Endpoints):/im);
  });
});

describe('application CSP prerequisites', () => {
  const html = read('index.html').replace(/<!--[\s\S]*?-->/g, '');
  test('active scripts use existing same-origin files, including startup', () => {
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
    assert.ok(scripts.length > 10);
    for (const [, attributes, body] of scripts) {
      const src = /\bsrc\s*=\s*"([^\"]+)"/i.exec(attributes)?.[1];
      assert.match(src ?? '', /^\/(?!\/)/, `inline/cross-origin script: ${attributes}`);
      assert.equal(body.trim(), '');
      read(src.slice(1));
    }
    assert.match(html, /<script src="\/boot\.js"><\/script>/);
    assert.ok(html.indexOf('/nightcord.js') < html.indexOf('/boot.js'));
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
    assert.doesNotMatch(html, /\bnonce\s*=/i, 'a static nonce provides no protection');
  });

  test('startup preserves normal and test rooms', () => {
    for (const [search, expected] of [['', undefined], ['?test', 'nightcord-test']]) {
      let room;
      let calls = 0;
      vm.runInNewContext(read('boot.js'), { Nightcord: class { init(value) { room = value; calls++; } }, URLSearchParams, location: { search } });
      assert.equal(room, expected);
      assert.equal(calls, 1);
    }
  });

  test('browser scripts do not rely on eval or inline event attributes', () => {
    const files = [
      ...readdirSync(root).filter(name => name.endsWith('.js') && !['purify.js', 'pangu.js'].includes(name)),
      ...readdirSync(new URL('js/', root), { recursive: true }).filter(name => name.endsWith('.js'))
        .map(name => `js/${name.replaceAll('\\', '/')}`),
    ];
    for (const file of files) {
      const source = read(file);
      assert.doesNotMatch(source, /\beval\s*\(|\bnew\s+Function\s*\(|\bset(?:Timeout|Interval)\s*\(\s*['"`]/, file);
      assert.doesNotMatch(source, /\bsetAttribute\s*\(\s*['"`]on[a-z]+['"`]/i, file);
      assert.doesNotMatch(source, /<[^>]+\son[a-z]+\s*=\s*['"]/i, file);
    }
  });

  test('Pages routes run middleware for HTML while excluding static assets', () => {
    const routes = JSON.parse(read('_routes.json'));
    const matches = (pattern, path) => new RegExp(`^${pattern.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(path);
    const invokes = path => routes.include.some(rule => matches(rule, path)) && !routes.exclude.some(rule => matches(rule, path));
    for (const path of ['/', '/auth/callback', '/index.html', '/unknown-route']) assert.ok(invokes(path), path);
    for (const path of ['/boot.js', '/js/ui/composer.js', '/sw.js', '/css/renderer.css', '/vendor/sekai-auth.global.js', '/icons/icon-192.png', '/cdn-cgi/rum', '/version.json']) assert.ok(!invokes(path), path);
  });
});
