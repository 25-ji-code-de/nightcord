/* SPDX-License-Identifier: AGPL-3.0-only */

// Cloudflare injects Web Analytics, Rocket Loader and JavaScript Detections
// after Pages Functions run. JSD copies the nonce from the CSP response header:
// https://developers.cloudflare.com/cloudflare-challenges/challenge-types/javascript-detections/#if-you-have-a-content-security-policy-csp
// Never add this nonce to arbitrary HTML scripts: application scripts use src,
// and injected markup must not receive authorization to execute.
/** @param {Parameters<PagesFunction>[0]} context */
export async function onRequest(context) {
  // A 304 could pair a fresh CSP nonce with a previously injected JSD script.
  // Static asset routes bypass this middleware through _routes.json.
  const request = new Request(context.request);
  request.headers.delete('If-None-Match');
  request.headers.delete('If-Modified-Since');
  const response = await context.next(request);
  if (!/^text\/html(?:\s*;|$)/i.test(response.headers.get('Content-Type') || '')) {
    return response;
  }

  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const nonce = btoa(String.fromCharCode(...bytes));
  const headers = new Headers(response.headers);
  headers.delete('Content-Security-Policy-Report-Only');
  headers.set('Content-Security-Policy', [
    "default-src 'none'",
    `script-src 'self' https://static.cloudflareinsights.com https://ajax.cloudflare.com 'nonce-${nonce}'`,
    "script-src-attr 'none'",
    "style-src 'self'",
    "style-src-attr 'unsafe-inline'",
    "font-src 'self'",
    // Chat accepts external HTTPS images and audio. Local previews use object URLs.
    "img-src 'self' https: data: blob:",
    "media-src 'self' https: blob:",
    [
      "connect-src 'self'",
      'https://chat.nightcord.de5.net', 'wss://chat.nightcord.de5.net',
      'https://id.nightcord.de5.net', 'https://api.nightcord.de5.net',
      'https://nako.nightcord.de5.net', 'https://sticker.nightcord.de5.net',
      'https://storage.nightcord.de5.net', 'https://upload.nightcord.de5.net',
      'https://r2.nightcord.de5.net',
    ].join(' '),
    "manifest-src 'self'",
    "worker-src 'self'",
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; '));
  headers.set('Cache-Control', 'private, no-store');
  headers.set('Cloudflare-CDN-Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
  headers.delete('ETag');
  headers.delete('Last-Modified');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
