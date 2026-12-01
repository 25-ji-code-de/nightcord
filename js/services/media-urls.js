/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (C) 2026 The 25-ji-code-de Team */
/** Select storage image representations without rewriting external/signed resources. */
function sekaiMediaUrl(source, { resourceBaseUrl = 'https://r2.nightcord.de5.net', width = 1600, original = false } = {}) {
  try {
    const base = new URL(resourceBaseUrl);
    const url = new URL(source, base);
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== base.origin ||
        !/^\/(images|stickers)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/?$/i.test(url.pathname)) return source;
    if (!original && url.searchParams.get('download') === '1') return source;
    if (original) {
      for (const key of ['preview', 'w', 'format']) url.searchParams.delete(key);
      url.searchParams.set('download', '1');
    } else {
      url.searchParams.delete('download');
      url.searchParams.set('preview', '1');
      url.searchParams.set('w', String([480, 960, 1600].includes(width) ? width : 1600));
    }
    return url.href;
  } catch {
    return source;
  }
}
if (typeof module !== 'undefined' && module.exports) module.exports = { sekaiMediaUrl };
