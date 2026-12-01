/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (C) 2026 The 25-ji-code-de Team */
/** Loading and original-file actions, separate from the viewer's gesture state. */
class SekaiImageViewerMedia {
  constructor(viewer) {
    this.viewer = viewer;
    this.revision = 0;
    this.pending = null;
    this.downloading = false;
    this.error = false;
  }

  open(source, { resourceBaseUrl } = {}) {
    this.cancel();
    this.preview = sekaiMediaUrl(source, { resourceBaseUrl });
    this.original = sekaiMediaUrl(source, { resourceBaseUrl, original: true });
    this.viewer.originalBtn.hidden = this.preview === this.original;
    this.viewer.originalBtn.disabled = false;
    this.load(this.preview, false);
  }

  cancel() {
    this.revision++;
    if (this.pending) {
      this.pending.onload = null;
      this.pending.onerror = null;
      this.pending.removeAttribute('src');
      this.pending = null;
    }
    this.error = false;
  }

  load(source, original) {
    this.cancel();
    const revision = this.revision;
    const viewer = this.viewer;
    const next = new Image();
    this.pending = next;
    viewer.container.setAttribute('aria-busy', 'true');
    viewer.loading.style.display = 'flex';
    viewer.statusText.textContent = original ? '正在加载原图…' : '正在加载图片…';
    viewer.originalBtn.disabled = original;
    const current = () => viewer.isOpen && revision === this.revision;
    const finish = () => {
      this.pending = null;
      next.onload = null;
      next.onerror = null;
      viewer.container.setAttribute('aria-busy', 'false');
      viewer.loading.style.display = 'none';
      viewer.resetIdle();
    };
    const fail = () => {
      if (!current()) return;
      finish();
      this.error = true;
      viewer.originalBtn.disabled = false;
      viewer.statusText.textContent = original
        ? '原图暂时无法显示，可重试或下载原图。'
        : '图片加载失败，可查看或下载原图。';
    };
    next.onerror = fail;
    next.onload = async () => {
      try { if (typeof next.decode === 'function') await next.decode(); }
      catch { fail(); return; }
      if (!current()) return;
      // Keep the usable preview visible until the original is fully decoded.
      viewer.image.src = source;
      viewer.image.style.opacity = '1';
      viewer.currentImage = source;
      viewer.reset();
      viewer.originalBtn.disabled = original;
      viewer.statusText.textContent = '';
      finish();
    };
    next.src = source;
  }

  showOriginal() {
    if (!this.viewer.isOpen || this.viewer.originalBtn.disabled || !this.original) return;
    this.load(this.original, true);
  }

  async download() {
    if (!this.original || this.downloading) return;
    this.downloading = true;
    const viewer = this.viewer;
    const source = this.original;
    const externalImage = this.preview === source && /^(?:https?:)?\/\//i.test(source);
    const filename = viewer.filenameText.textContent || 'image';
    const revision = this.revision;
    viewer.downloadBtn.disabled = true;
    viewer.statusText.textContent = '正在下载原图…';
    try {
      const response = await fetch(source);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const disposition = response.headers.get('Content-Disposition') || '';
      let name = filename;
      const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i);
      const plain = disposition.match(/filename="([^"]+)"|filename=([^;]+)/i);
      try { name = encoded ? decodeURIComponent(encoded[1]) : plain ? (plain[1] || plain[2]).trim() : name; } catch { /* keep display name */ }
      if (!encoded && !plain) {
        const extension = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
          'image/gif': 'gif', 'image/heic': 'heic', 'image/heif': 'heif', 'image/avif': 'avif',
          'image/svg+xml': 'svg', 'image/bmp': 'bmp', 'image/tiff': 'tif' }[blob.type.split(';')[0].toLowerCase()];
        if (extension) name = name.replace(/\.(?:jpe?g|png|webp|gif|heic|heif|avif|svg|bmp|tiff?)$/i, '') + '.' + extension;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = name.replace(/[\\/\x00-\x1f]/g, '_');
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      if (viewer.isOpen && revision === this.revision) {
        this.error = false;
        viewer.statusText.textContent = '原图已下载';
      }
    } catch (error) {
      if (viewer.isOpen && revision === this.revision) {
        this.error = true;
        if (externalImage && error instanceof TypeError) {
          // External image hosts may allow display but not a cross-origin fetch.
          window.open(source, '_blank', 'noopener,noreferrer');
          viewer.statusText.textContent = '无法直接下载，请在新标签页保存图片。';
        } else {
          viewer.statusText.textContent = '原图下载失败，请重试。';
        }
      }
    } finally {
      this.downloading = false;
      viewer.downloadBtn.disabled = false;
      if (viewer.isOpen) viewer.resetIdle();
    }
  }
}
