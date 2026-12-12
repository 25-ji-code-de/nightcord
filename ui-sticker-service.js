/*
 * Nightcord - A modern, modular real-time chat application
 * Copyright (C) 2025 The 25-ji-code-de Team
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, version 3 of the License.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * StickerService - 贴纸数据与渲染模块
 * 负责：
 * 1) 拉取贴纸自动补全数据
 * 2) 将文本渲染为包含贴纸的 DOM 片段
 */
(function (global) {
  class StickerService {
    constructor({ stickerDir, widthThreshold, fetcher } = {}) {
      this.stickerDir = stickerDir || 'https://sticker.nightcord.de5.net/stickers';
      this.widthThreshold = Number.isFinite(widthThreshold) ? widthThreshold : 180;
      this.fetcher = fetcher || fetch.bind(window);
      this.stickers = [];
    }

    loadAutocompleteData(url) {
      const direct = 'https://sticker.nightcord.de5.net/autocomplete.json';
      const gateway = 'https://api.nightcord.de5.net/sekai/stickers/autocomplete.json';
      const primary = url || direct;
      // The UI starts with the gateway, so its fallback must use the direct host.
      const fallback = primary === gateway ? direct : gateway;

      const load = (targetUrl) =>
        this.fetcher(targetUrl)
          .then((res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.json();
          })
          .then((data) => {
            const stickers = [];
            if (!data || typeof data !== 'object') return stickers;
            for (const [category, items] of Object.entries(data)) {
              if (!items || typeof items !== 'object') continue;
              for (const [label, pinyin] of Object.entries(items)) {
                stickers.push({
                  label,
                  pinyin,
                  category,
                  // Search in both label and filename (pinyin)
                  searchKey: (label + pinyin).toLowerCase(),
                  code: `${category}_${String(label)}`,
                  url: `${this.stickerDir}/${category}/${encodeURIComponent(String(label))}.png`,
                });
              }
            }
            this.stickers = stickers;
            return stickers;
          });

      return load(primary).catch((e) => {
        console.warn('Sticker autocomplete primary failed, trying fallback:', e);
        return load(fallback).catch((e2) => {
          console.error('Failed to load sticker autocomplete data', e2);
          this.stickers = [];
          return [];
        });
      });
    }

    getStickers() {
      return this.stickers || [];
    }

    /** 消息是否只由一个贴纸组成（前后可有空白）；这类消息用大号显示。 */
    static isStickerOnly(text) {
      return /^\s*\[[^\]]+\]\s*$/.test(String(text ?? ''));
    }

    /**
     * 将消息文本中的 [name] 替换为 sticker 图片（如果存在）。
     * 保持其余文本做 HTML 转义并保留换行。
     * @param {string} text
     * @param {{ single?: boolean }} [options] single 为 true 时按"单贴纸消息"用大号显示；
     *   缺省时按 text 本身是否只含一个贴纸判断。富文本调用方在文本节点嵌在格式标记里时应显式传入。
     * @returns {DocumentFragment} 安全的 DOM 片段
     */
    renderTextWithStickers(text, { single = StickerService.isStickerOnly(text) } = {}) {
      const frag = document.createDocumentFragment();
      if (!text) return frag;

      const isSingleSticker = single;
      const re = /\[([^\]]+)\]/g; // 匹配 [内容]
      let lastIndex = 0;

      const appendTextWithLineBreaks = (str) => {
        if (!str) return;
        const parts = str.split('\n');
        parts.forEach((p, i) => {
          if (p.length > 0) frag.appendChild(document.createTextNode(p));
          if (i < parts.length - 1) frag.appendChild(document.createElement('br'));
        });
      };

      let m;
      while ((m = re.exec(text)) !== null) {
        const idx = m.index;
        const matched = m[0];
        const name = m[1];

        if (idx > lastIndex) {
          appendTextWithLineBreaks(text.slice(lastIndex, idx));
        }

        // 解析Sticker路径：兼容 [category_filename] 格式
        const key = String(name);
        let src;

        const underscoreIndex = name.indexOf('_');
        if (underscoreIndex !== -1) {
          const category = name.substring(0, underscoreIndex).toLowerCase();
          const filenameFragment = name.substring(underscoreIndex + 1);
          src = `${this.stickerDir}/${category}/${encodeURIComponent(filenameFragment)}.png`;
        } else {
          src = `${this.stickerDir}/${encodeURIComponent(name.toLowerCase())}.png`;
        }

        const img = document.createElement('img');
        img.classList.add('sticker', 'sticker-loading');
        if (isSingleSticker) img.classList.add('sticker-fixed'); else img.classList.add('sticker-inline');
        img.src = src;
        img.alt = `[${name}]`;
        img.title = name;
        img.loading = 'lazy';

        const onLoad = () => {
          img.classList.remove('sticker-loading');
          try {
            if (img.width > this.widthThreshold) {
              img.classList.remove('sticker-fixed');
              img.classList.add('sticker-narrow');
            }
          } catch (e) {
            console.warn('StickerService: failed to adjust sticker width', e);
          }
          img.removeEventListener('load', onLoad);
        };
        img.addEventListener('load', onLoad, { once: true });

        const onError = () => {
          const replacement = document.createElement('span');
          replacement.className = 'sticker-broken';
          replacement.textContent = img.alt || '';
          try { img.replaceWith(replacement); } catch (e) {
            console.warn('StickerService: failed to replace broken sticker image', e);
            img.style.display = 'none';
          }
          try { img.src = ''; } catch (e) {}
          img.removeEventListener('error', onError);
        };
        img.addEventListener('error', onError, { once: true });

        frag.appendChild(img);
        lastIndex = idx + matched.length;
      }

      if (lastIndex < text.length) {
        appendTextWithLineBreaks(text.slice(lastIndex));
      }

      return frag;
    }
  }

  global.StickerService = StickerService;
})(window);
