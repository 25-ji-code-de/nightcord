/* SPDX-License-Identifier: AGPL-3.0-only */
(function (global) {
  'use strict';

  class NightcordMentions {
    /** 预览里替代剧透内容的统一文案。 */
    static SPOILER_PLACEHOLDER = '[剧透内容]';

    constructor(renderer) {
      this.renderer = renderer;
    }

    /**
     * 行内剧透 `||…||`，与文本渲染器同一规则：只认闭合、不跨行，行内代码里的
     * 竖线不参与配对。
     * 预览必须先遮住再交给纯文本化，否则 Format 的 payload（含 base64）会被解码出来。
     */
    static maskInlineSpoilers(text, placeholder = NightcordMentions.SPOILER_PLACEHOLDER) {
      return String(text == null ? '' : text)
        .split(/(`[^`\n]*`)/g)
        .map((part, index) => index % 2 ? part : part.replace(/\|\|(.*?)\|\|/g, placeholder))
        .join('');
    }

    /** Format / Image 等带 spoiler 描述的结构化 token。 */
    isSpoiler(part) {
      return part?.type === 'sekai'
        && !!this.renderer?._descBool(part.desc || {}, 'spoiler', false);
    }

    /**
     * 用占位符换掉剧透内容（行内与结构化），其余 token 保留原文。
     * 调用方之后再按自己的方式纯文本化或摘要；必须先遮后解码。
     */
    maskSpoilers(text) {
      return this.parts(text).map(part => {
        if (part.type === 'text') return NightcordMentions.maskInlineSpoilers(part.content);
        return this.isSpoiler(part) ? NightcordMentions.SPOILER_PLACEHOLDER : part.raw || '';
      }).join('');
    }

    parts(text) {
      if (typeof text !== 'string' || !text) return [];
      return this.renderer ? this.renderer.tokenize(text) : [{ type: 'text', content: text }];
    }

    isMention(part) {
      return part.type === 'sekai' && part.version === 2 && part.sekaiType === 'mention';
    }

    display(part) {
      return part.desc.type?.toLowerCase() === 'all' ? 'everyone' : part.desc.display || part.payload;
    }

    // Preserve full IDs and names. Only description delimiters need escaping.
    format({ type = 'user', id = '', name = '' }) {
      if (!['user', 'ai', 'all'].includes(type) || /[<>\r\n]/.test(id)) return null;
      if (type !== 'all' && !id) return `@${name}`; // Legacy messages without identity.
      const display = String(name).replace(/[%:;=<>+\s]/gu, ch => encodeURIComponent(ch));
      return `<$SEKAI:Mention:type=${type}${display && type !== 'all' ? `;display=${display}` : ''}:${id}>`;
    }

    replaceText(text, name, replacement) {
      if (!name) return text;
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp(`(^|[\\s\\p{P}\\p{S}])@${escaped}(?![\\p{L}\\p{N}_-])`, 'giu');
      // Code examples and URLs are not calls or notifications.
      return text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`|https?:\/\/[^\s<>]+)/g)
        .map((part, index) => index % 2 ? part : part.replace(pattern, (_, prefix) => prefix + replacement))
        .join('');
    }

    containsText(text, name) {
      return !!name && this.replaceText(text, name, '') !== text;
    }

    isMentioned(text, user) {
      return this.parts(text).some(part => {
        if (this.isMention(part)) {
          const type = (part.desc.type || 'user').toLowerCase();
          return type === 'all' || (type === 'user' && !!user?.id && part.payload === user.id);
        }
        return part.type === 'text' && (this.containsText(part.content, 'everyone')
          || this.containsText(part.content, user?.displayName));
      });
    }

    // Use readable names in AI prompts; never interpret labels as AI identities.
    prompt(text, aiName) {
      return this.parts(text).map(part => {
        if (this.isMention(part)) {
          return part.desc.type?.toLowerCase() === 'ai' ? '' : `@${this.display(part)}`;
        }
        if (part.type === 'text') return aiName ? this.replaceText(part.content, aiName, '') : part.content;
        if (part.sekaiType === 'reply' || part.sekaiType === 're') return '';
        return part.raw;
      }).join('').trim();
    }
  }

  global.NightcordMentions = NightcordMentions;
})(window);
