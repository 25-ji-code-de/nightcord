/* SPDX-License-Identifier: AGPL-3.0-only */
/** Shared, deterministic content rules for the browser and chat backend. */
class MessagePolicy {
  static WINDOW_MS = 60000;
  static PERSONAL_LIMIT = 2;
  static GROUP_MESSAGES = 8;
  static GROUP_SENDERS = 4;
  static EDIT_MS = 15 * 60000;
  static RECALL_MS = 5 * 60000;
  static EDIT_LIMIT = 5;

  // The wire representation belongs to the server. Only the gaps between
  // immutable tokens are submitted by the editor, including empty end gaps.
  static layout(text, plain = false) {
    const locks = [], parts = [''];
    const prefix = plain ? '' : /^\[(?:角色:[^\[\]\r\n]+|Nako|Asagi|Miku|汤川唯)\]/.exec(text)?.[0] || '';
    const source = text.slice(prefix.length);
    if (plain) return { parts: [source], locks, prefix, ai: false };
    let ai = !!prefix && !prefix.startsWith('[角色:') || /^\/(?:nako|asagi|miku|yui)(?:\s|$)/i.test(source);
    for (const token of this.tokens(source)) {
      const raw = token.raw ?? token.content;
      if (token.type === 'text' && /(?:^|[\s\p{P}\p{S}])@(?:Nako|Asagi|Miku|汤川唯)(?![\p{L}\p{N}_-])/iu.test(raw.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|https?:\/\/[^\s<>]+/g, ''))) ai = true;
      if (token.sekaiType === 'mention' && token.desc?.type?.toLowerCase() === 'ai') ai = true;
      if (/^(?:reply|re|stamp|sticker|img|image|file|files|audio|music|embed)$/.test(token.sekaiType)) {
        locks.push({ raw, type: token.sekaiType, name: token.desc?.name || token.metadata?.[0] || token.sekaiType, id: token.payload ?? token.data });
        parts.push('');
      } else if (token.type === 'text') {
        for (const bit of raw.split(/(\[(?:stamp\d+|[a-z0-9]+_[^\]\n]+)\])/gi)) {
          if (/^\[(?:stamp\d+|[a-z0-9]+_[^\]\n]+)\]$/i.test(bit)) {
            locks.push({ raw: bit, type: 'sticker', name: '贴纸' }); parts.push('');
          } else parts[parts.length - 1] += bit;
        }
      } else parts[parts.length - 1] += raw;
    }
    return { parts, locks, prefix, ai };
  }

  static targets(text) {
    const targets = [];
    for (const part of this.tokens(text)) {
      if (part.sekaiType === 'mention') targets.push('token:' + part.raw);
      if (part.type !== 'text') continue;
      const prose = part.content.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|https?:\/\/[^\s<>]+/g, ' ');
      for (const match of prose.matchAll(/(?:^|[\s\p{P}\p{S}])@([\p{L}\p{N}_-]+)/giu)) targets.push('@' + match[1].toLowerCase());
    }
    return targets;
  }

  static edit(text, parts, plain = false) {
    const base = this.layout(text, plain);
    if (base.ai || !base.parts.join('').trim()) return { code: 'not_editable' };
    if (!Array.isArray(parts) || parts.length !== base.parts.length || parts.some(part => typeof part !== 'string')) return { code: 'invalid_parts' };
    if (!parts.join('').trim()) return { code: 'empty_message' };
    const next = base.prefix + parts.map((part, i) => part + (base.locks[i]?.raw || '')).join('');
    if (next.length > 256) return { code: 'message_too_long' };
    const layout = this.layout(next, plain);
    if (layout.ai || layout.prefix !== base.prefix || JSON.stringify(layout.locks) !== JSON.stringify(base.locks)
      || (!plain && /^\/clear$/i.test(next.trim()))) return { code: 'invalid_parts' };
    if (plain) return { text: next };
    const allowed = this.targets(text);
    for (const target of this.targets(next)) {
      const i = allowed.indexOf(target);
      if (i < 0) return { code: 'new_mention' };
      allowed.splice(i, 1);
    }
    return { text: next };
  }

  static newer(current, next) {
    if (!current) return true;
    if (current.recalled) return false;
    // A newer cached version does not close a gap in the server's change log.
    if (current.unverified) return !!next.recalled;
    return !!next.recalled || !!next.unverified || (next.version || 0) > (current.version || 0);
  }

  static metadata(data) {
    const result = {};
    for (const key of ['version', 'recalled', 'unverified', 'editedAt', 'replyVersion', 'replyVersions', 'questionId', 'questionAt', 'isNako', 'isRoleplay']) {
      if (data?.[key] || key === 'replyVersion' && data?.replyVersion === 0) result[key] = data[key];
    }
    if (Array.isArray(data?.reactions) && data.reactions.length && !data.recalled && !data.unverified) {
      result.reactions = data.reactions;
    }
    return result;
  }
  static segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });
  static emoji = /\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]\uFE0F?\u20E3/u;

  static tokens(text) {
    const Parser = typeof module !== 'undefined' && module.exports ? require('../renderer/parser.js').SekaiParser
      : typeof SekaiParser !== 'undefined' ? SekaiParser : null;
    // The parser caches text: keep that cache local to this operation on Workers.
    return Parser ? new Parser().tokenize(String(text || '')) : [{ type: 'text', content: String(text || '') }];
  }

  static body(text) {
    // Protocol descriptors (file names, dimensions, reply IDs) are not prose.
    // Keep actual formatted/code payloads so formatting cannot bypass the rules.
    return this.tokens(text).map(token => {
      if (token.type === 'text') return token.content;
      if (/^(?:format|code|color|truecolor)$/.test(token.sekaiType)) return token.payload ?? token.data;
      if (/^(?:reply|re|mention|stamp|sticker|img|image|file|files|audio|music|embed|link)$/.test(token.sekaiType)) return '';
      return token.raw || '';
    }).join('').replace(/\[[a-z0-9]+_[^\]\n]*\]/gi, '').replace(/\\n/g, '\n').replace(/\\[rt]/g, ' ').trim();
  }

  static analyze(text) {
    const body = this.body(text);
    const visible = [...this.segmenter.segment(body)].map(part => part.segment).filter(char => !/^\s+$/u.test(char));
    const length = visible.length;
    const emojis = visible.filter(char => this.emoji.test(char)).length;
    const lines = body.split(/\r?\n/).length;
    const braille = visible.filter(char => /^[\u2800-\u28ff]+$/u.test(char)).length;
    const emojiDense = length >= 80 && (emojis / length >= 0.1 || emojis >= 15);
    const reason = emojiDense ? '表情较多的长消息' : braille >= 20 && braille / length >= 0.4
      ? '字符画' : lines > 6 || length >= 180 ? '较长的消息' : null;
    return { length, emojis, lines, reason };
  }

  static fingerprint(text) {
    let value = this.tokens(text).map(token => {
      if (token.type === 'text') return token.content;
      if (/^(?:reply|re|mention)$/.test(token.sekaiType)) return '';
      if (/^(?:format|code|color|truecolor)$/.test(token.sekaiType)) return token.payload ?? token.data;
      // Media/stickers compare their resource identity, never a user-controlled filename.
      return `${token.sekaiType}:${token.payload ?? token.data}`;
    }).join('').normalize('NFKC').toLowerCase().replace(/\\[nrt]/g, ' ');
    // Ignore decorations around prose, but distinguish emoji-only messages.
    const prose = value.replace(/[^\p{L}\p{N}]/gu, '');
    value = prose || [...this.segmenter.segment(value)].map(part => part.segment)
      .filter(char => this.emoji.test(char)).join('');
    if (!value) return '';
    // Fold repeated units such as 67 / 6767, without a keyword blacklist.
    for (let size = 1; size <= Math.min(16, Math.floor(value.length / 2)); size++) {
      if (value.length % size === 0 && value.slice(0, size).repeat(value.length / size) === value) return value.slice(0, size);
    }
    return value;
  }

  static similar(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    // Short replies must match exactly; approximate matching is for copypasta.
    if (Math.min(a.length, b.length) < 40 || Math.min(a.length, b.length) / Math.max(a.length, b.length) < 0.9) return false;
    const grams = value => new Set(Array.from({ length: value.length - 2 }, (_, i) => value.slice(i, i + 3)));
    const left = grams(a), right = grams(b);
    let overlap = 0;
    for (const gram of left) if (right.has(gram)) overlap++;
    return 2 * overlap / (left.size + right.size) >= 0.92;
  }

  static decide(recent, actor, content, now) {
    const matches = recent.filter(entry => entry.timestamp > now - this.WINDOW_MS && entry.timestamp <= now && this.similar(content, entry.content));
    const own = matches.filter(entry => entry.actor === actor).sort((a, b) => b.timestamp - a.timestamp);
    const retryAfter = own.length >= this.PERSONAL_LIMIT
      ? Math.max(1, Math.ceil((own[this.PERSONAL_LIMIT - 1].timestamp + this.WINDOW_MS - now) / 1000)) : 0;
    return { allowed: retryAfter === 0, retryAfter,
      repeated: matches.length + 1 >= this.GROUP_MESSAGES && new Set([...matches.map(entry => entry.actor), actor]).size >= this.GROUP_SENDERS };
  }
}
if (typeof module !== 'undefined' && module.exports) module.exports = { MessagePolicy };
