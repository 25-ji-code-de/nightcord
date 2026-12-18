/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (C) 2025 The 25-ji-code-de Team */
/** Validates outgoing chat input, repairs common syntax mistakes, and routes local AI commands. */
class MessageCommands {
  static DEFAULT_TYPE_SOURCE = '[A-Za-z][A-Za-z0-9-]*';
  static KNOWN_V2_TYPES = new Set(['format', 'image', 'stamp', 'files', 'reply', 'embed', 'mention', 'code']);
  static UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  static UUID_PREFIX_RE = /^[0-9a-f]{8}-[0-9a-f-]*$/i;

  static _protect(text, patterns) {
    const placeholders = [];
    let prefix = '__NC_SAFE_';
    while (text.includes(prefix)) prefix = `_${prefix}`;
    const stash = match => {
      const index = placeholders.length;
      placeholders.push(match);
      return `${prefix}${index}__`;
    };
    let protectedText = text;
    for (const pattern of patterns) protectedText = protectedText.replace(pattern, stash);
    return {
      text: protectedText,
      restore(value) {
        let out = value;
        for (let i = placeholders.length - 1; i >= 0; i--) {
          out = out.replace(`${prefix}${i}__`, () => placeholders[i]);
        }
        return out;
      }
    };
  }

  static _normalizeDesc(rawDesc) {
    const normalized = rawDesc.replace(/；/g, ';').replace(/＝/g, '=');
    if (!normalized.trim()) return '';
    return normalized
      .split(';')
      .map(part => {
        const trimmed = part.trim();
        if (!trimmed) return '';
        const eq = trimmed.indexOf('=');
        if (eq === -1) return trimmed;
        return `${trimmed.slice(0, eq).trim()}=${trimmed.slice(eq + 1).trim()}`;
      })
      .filter(Boolean)
      .join(';');
  }

  static _validUnclosedPayload(typeLower, desc, payload) {
    if (!payload || /[\r\n>]/.test(payload)) return false;
    if (/(?:^|;)enc=base64(?:;|$)/i.test(desc)) {
      return payload.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(payload);
    }
    switch (typeLower) {
      case 'reply':
        return /^\d+$/.test(payload);
      case 'stamp':
        return !/\s/.test(payload) && (!this.UUID_PREFIX_RE.test(payload) || this.UUID_RE.test(payload));
      case 'image':
      case 'files':
        if (/\s/.test(payload)) return false;
        if (this.UUID_PREFIX_RE.test(payload)) return this.UUID_RE.test(payload);
        return /^https?:\/\/\S+$/i.test(payload) || /^[\w-]+(?:\/[\w.-]+)+$/.test(payload);
      case 'embed':
        return /^https?:\/\/[^\s/$.?#]\S*$/i.test(payload);
      case 'mention':
        return !/\s/.test(payload);
      case 'format':
      case 'code':
        return payload.trim().length > 0;
      default:
        return false;
    }
  }

  static _splitSingleLineBody(typeLower, isKnown, body) {
    let sepIdx = -1;
    for (let i = 0; i < body.length; i++) {
      if (body[i] === ':' || body[i] === '：') { sepIdx = i; break; }
    }
    if (sepIdx === -1) {
      // Single-colon shorthand like <$SEKAI:Reply:123> or <$SEKAI:Stamp:stamp0001>.
      const trimmed = body.trim();
      if (!isKnown || !trimmed || /^[A-Za-z][A-Za-z0-9_-]*\s*[=＝]/.test(trimmed)) return null;
      return { desc: '', payload: body };
    }
    const rawDesc = body.slice(0, sepIdx);
    const rawPayload = body.slice(sepIdx + 1);
    // Missing empty desc colon before a URL, e.g. <$SEKAI:Embed:https://example.com>.
    if (isKnown && /^(?:https?)$/i.test(rawDesc.trim()) && rawPayload.startsWith('//')) {
      return { desc: '', payload: `${rawDesc.trim()}:${rawPayload}` };
    }
    return { desc: this._normalizeDesc(rawDesc), payload: rawPayload };
  }

  static _repairV2Scan(text) {
    const openerTestRe = /[<＜]\s*[$＄￥]\s*SEKAI\s*[:：]/i;
    if (!openerTestRe.test(text)) return text;

    // Normalize common multi-line closing-tag typos on their own line when SEKAI syntax is present.
    let source = text.replace(/^[ \t]*[<＜](?:&\s*sekai|\/\s*\$?\s*sekai)[>＞][ \t]*$/gmi, '<&SEKAI>');
    const openerRe = /[<＜]\s*[$＄￥]\s*SEKAI\s*[:：]/gi;
    const typeRe = new RegExp(`^\\s*(${this.DEFAULT_TYPE_SOURCE})\\s*([:：])`);
    const noSpacePayloadTypes = new Set(['reply', 'stamp', 'image', 'files', 'embed', 'mention']);

    let out = '';
    let cursor = 0;
    while (cursor < source.length) {
      openerRe.lastIndex = cursor;
      const match = openerRe.exec(source);
      if (!match) {
        out += source.slice(cursor);
        break;
      }
      const start = match.index;
      const afterOpener = start + match[0].length;
      if (start > cursor) out += source.slice(cursor, start);

      const typeMatch = typeRe.exec(source.slice(afterOpener));
      if (!typeMatch) {
        out += match[0];
        cursor = afterOpener;
        continue;
      }

      const rawType = typeMatch[1];
      const typeLower = rawType.toLowerCase();
      const isKnown = this.KNOWN_V2_TYPES.has(typeLower);
      const bodyStart = afterOpener + typeMatch[0].length;

      let lineEnd = source.indexOf('\n', bodyStart);
      if (lineEnd === -1) lineEnd = source.length;
      const rawLine = source.slice(bodyStart, lineEnd);
      const crTrimmed = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

      let closeIdx = -1;
      for (let i = 0; i < crTrimmed.length; i++) {
        if (crTrimmed[i] === '>' || crTrimmed[i] === '＞') { closeIdx = i; break; }
      }

      if (closeIdx !== -1) {
        const beforeClose = crTrimmed.slice(0, closeIdx);
        const afterClose = crTrimmed.slice(closeIdx + 1);
        const hasColon = /[:：]/.test(beforeClose);

        // Multi-line block: <$SEKAI:Type:desc>\n...\n<&SEKAI>
        if (!hasColon && afterClose.trim() === '' && lineEnd < source.length) {
          const rest = source.slice(lineEnd + 1);
          const closeLineMatch = /^[ \t]*<&SEKAI>[ \t]*(?:\r?\n|$)/m.exec(rest);
          const normDesc = this._normalizeDesc(beforeClose);
          if (closeLineMatch) {
            const blockEnd = lineEnd + 1 + closeLineMatch.index + closeLineMatch[0].length;
            const body = source.slice(lineEnd, blockEnd);
            out += `<$SEKAI:${rawType}:${normDesc}>${body}`;
            cursor = blockEnd;
            continue;
          }
          if ((typeLower === 'code' || typeLower === 'format') && rest.trim() && !openerTestRe.test(rest)) {
            const newline = rawLine.endsWith('\r') ? '\r\n' : '\n';
            const body = source.slice(lineEnd);
            out += `<$SEKAI:${rawType}:${normDesc}>${body}${body.endsWith('\n') ? '' : newline}<&SEKAI>`;
            cursor = source.length;
            continue;
          }
        }

        // Single-line token with closing '>' or '＞'.
        const split = this._splitSingleLineBody(typeLower, isKnown, beforeClose);
        if (split) {
          out += `<$SEKAI:${rawType}:${split.desc}:${split.payload}>`;
          cursor = bodyStart + closeIdx + 1;
          continue;
        }

        out += match[0];
        cursor = afterOpener;
        continue;
      }

      // Missing closing '>' on this line: only repair high-certainty known types.
      if (isKnown) {
        const split = this._splitSingleLineBody(typeLower, isKnown, crTrimmed);
        if (split) {
          let payload = split.payload;
          let trailing = '';
          if (noSpacePayloadTypes.has(typeLower)) {
            const spaceIdx = payload.search(/\s/);
            if (spaceIdx !== -1) {
              trailing = payload.slice(spaceIdx);
              payload = payload.slice(0, spaceIdx);
            }
          }
          if (this._validUnclosedPayload(typeLower, split.desc, payload)) {
            out += `<$SEKAI:${rawType}:${split.desc}:${payload}>${trailing}`;
            cursor = bodyStart + crTrimmed.length;
            continue;
          }
        }
      }

      out += match[0];
      cursor = afterOpener;
    }

    return out;
  }

  /**
   * Repairs high-certainty SEKAI v2 syntax mistakes (full-width IME punctuation,
   * $sekai casing, missing empty-description colon on known types, missing '>'
   * on valid payloads, and multi-line closer typos) while leaving code spans intact.
   */
  static repairSekaiV2(text) {
    const source = String(text || '');
    if (!/[<＜]\s*[$＄￥]\s*sekai\s*[:：]/i.test(source)) return source;
    const protectedCode = this._protect(source, [
      /```[\s\S]*?(?:```|$)/g,
      /`[^`\n]+`/g
    ]);
    return protectedCode.restore(this._repairV2Scan(protectedCode.text));
  }

  /**
   * Strips empty `[]` pairs outside code spans, SEKAI v2 tokens, and URLs.
   */
  static stripEmptyBrackets(text, typeSource = this.DEFAULT_TYPE_SOURCE) {
    const source = String(text || '');
    if (!source.includes('[]')) return source;
    const protectedParts = this._protect(source, [
      /```[\s\S]*?(?:```|$)/g,
      /`[^`\n]+`/g,
      new RegExp(`<\\$SEKAI:${typeSource}:[^\\n>]*>\\r?\\n[\\s\\S]*?^<&SEKAI>\\s*$`, 'gm'),
      new RegExp(`<\\$SEKAI:${typeSource}:[^>\\n]*>`, 'g'),
      /https?:\/\/[^\s<>]+/g
    ]);
    let cleaned = protectedParts.text;
    while (cleaned.includes('[]')) {
      cleaned = cleaned.replace(/ \[\](?= )/g, '').replace(/\[\]/g, '');
    }
    return protectedParts.restore(cleaned);
  }

  /**
   * Detects unclosed or cross-line `||` spoiler delimiters outside code spans,
   * SEKAI tokens, and URLs so spoiler contents do not accidentally leak in plaintext.
   * @returns {'unclosed'|'multiline'|null}
   */
  static unclosedSpoiler(text, typeSource = this.DEFAULT_TYPE_SOURCE) {
    const source = String(text || '');
    if (!source.includes('||')) return null;
    const stripped = source
      .replace(/```[\s\S]*?(?:```|$)/g, ' ')
      .replace(/`[^`\n]+`/g, ' ')
      .replace(new RegExp(`<\\$SEKAI:${typeSource}:[^\\n>]*>\\r?\\n[\\s\\S]*?^<&SEKAI>\\s*$`, 'gm'), ' ')
      .replace(new RegExp(`<\\$SEKAI:${typeSource}:[^>\\n]*>`, 'g'), ' ')
      .replace(/\[[A-Za-z0-9_]+:[^\]\n]+\]/g, ' ')
      .replace(/https?:\/\/[^\s<>]+/g, ' ');

    let oddLines = 0;
    let totalMarkers = 0;
    for (const line of stripped.split(/\r?\n/)) {
      const count = (line.match(/\|\|/g) || []).length;
      totalMarkers += count;
      if (count % 2 === 1) oddLines++;
    }
    if (oddLines === 0) return null;
    return totalMarkers % 2 === 0 ? 'multiline' : 'unclosed';
  }

  static spoilerErrorMessage(kind) {
    return kind === 'multiline'
      ? '剧透标记 || 不能跨行，请为每一行分别加上 ||，或用反引号 `||` 作为普通文字发送。'
      : '检测到未闭合的剧透标记 ||，请补全结尾的 ||（如发送普通文字可用反引号包裹 `||`）。';
  }

  /**
   * Runs send-side foolproofing (SEKAI v2 repair, empty [] cleanup, spoiler validation).
   */
  static prepare(input, typeSource = this.DEFAULT_TYPE_SOURCE) {
    const raw = String(input || '').trim();
    if (!raw) return { text: '', error: null, emptyAfterCleanup: false };
    let message = this.repairSekaiV2(raw);
    message = this.stripEmptyBrackets(message, typeSource).trim();
    if (!message) return { text: '', error: null, emptyAfterCleanup: true };
    const spoilerIssue = this.unclosedSpoiler(message, typeSource);
    if (spoilerIssue) return { text: message, error: this.spoilerErrorMessage(spoilerIssue), emptyAfterCleanup: false };
    return { text: message, error: null, emptyAfterCleanup: false };
  }

  constructor({ eventBus, send, aiConfig, mentions, spacing, typeSource, encode, confirmQuestion }) {
    Object.assign(this, { eventBus, send, aiConfig, mentions, spacing, typeSource, encode, confirmQuestion });
  }

  error(message) {
    this.eventBus.emit('error', { message });
    return false;
  }

  submit(input) {
    const raw = String(input || '').trim();
    if (!raw) return false;
    if (raw.length > 256) return this.error('消息超过 256 字符，请缩短后重试。');
    if (/^\/clear$/i.test(raw)) {
      this.eventBus.emit('nako:clear');
      this.eventBus.emit('message:sent', { message: raw });
      this.eventBus.emit('message:notice', { message: 'Nako 的对话上下文已清除。下次对话将不携带历史消息。' });
      return true;
    }
    const typeSource = this.typeSource || MessageCommands.DEFAULT_TYPE_SOURCE;
    const prepared = MessageCommands.prepare(raw, typeSource);
    if (prepared.emptyAfterCleanup) return false;
    if (prepared.error) return this.error(prepared.error);
    let message = prepared.text;
    if (message.length > 256) return this.error('自动修复后的消息超过 256 字符，请缩短后重试。');
    const trigger = this.aiConfig.detectAITrigger(message, this.mentions);
    if (trigger) {
      if (!trigger.prompt.trim()) return this.error(`请输入要问 ${trigger.displayName} 的问题`);
      const options = this.confirmQuestion ? { clientMessageId: crypto.randomUUID() } : {};
      if (this.send(message, options) === false) return this.error('消息发送失败，请连接聊天室后重试。');
      this.eventBus.emit('nako:ask', { prompt: trigger.prompt.trim(), persona: trigger.persona, ...options });
      return true;
    }
    message = this.format(message);
    // 语C的角色前缀也计入 256 字符上限；encode('') 即前缀本身，非角色发言时为空。
    const prefix = this.encode?.('') ?? '';
    if (message.length + prefix.length > 256) {
      return this.error(prefix
        ? `角色消息最多 ${256 - prefix.length} 个字符（角色前缀占用 ${prefix.length} 个），请缩短后重试。`
        : '格式化后的消息超过 256 字符，请缩短后重试。');
    }
    return this.send(this.encode ? this.encode(message) : message);
  }

  format(message) {
    const typeSource = this.typeSource || MessageCommands.DEFAULT_TYPE_SOURCE;
    if (this.spacing) {
      // 保护 SEKAI / Markdown 语法不被 pangu 插入空格
      const placeholders = [];
      let placeholderPrefix = '__SEKAI_';
      while (message.includes(placeholderPrefix)) placeholderPrefix = `_${placeholderPrefix}`;
      const protect = (match) => {
        const index = placeholders.length;
        placeholders.push(match);
        return `${placeholderPrefix}${index}__`;
      };

      // 0. 保护 SEKAI v2 multi-line blocks (<$SEKAI:…>\n…\n<&SEKAI>)
      message = message.replace(new RegExp(`<\\$SEKAI:${typeSource}:[^\\n>]*>\\r?\\n[\\s\\S]*?^<&SEKAI>\\s*$`, 'gm'), protect);

      // 1. 保护 SEKAI v2 single-line tokens
      message = message.replace(new RegExp(`<\\$SEKAI:${typeSource}:[^>\\n]*>`, 'g'), protect);

      // 2. 保护 SEKAI v1 [type:data] 与 legacy stickers
      message = message.replace(/\[([^\]]+)\]/g, protect);

      // 3. 保护 markdown 格式标记
      message = message.replace(/\*\*([^*]+)\*\*/g, protect);
      message = message.replace(/\*([^*\s][^*]*[^*\s])\*/g, protect);
      message = message.replace(/~~([^~]+)~~/g, protect);
      message = message.replace(/\|\|([^|]+)\|\|/g, protect);
      message = message.replace(/`([^`]+)`/g, protect);

      message = this.spacing(message);

      for (let index = placeholders.length - 1; index >= 0; index--) {
        message = message.replace(`${placeholderPrefix}${index}__`, () => placeholders[index]);
      }
    }

    // 发送侧 stamp 保持 v1 短语法（256 预算 + autocomplete 生态）
    // [stamp_0806] / [stamp0806] → [stamp:0806]；不改写成 v2
    message = message
      .replace(/\[stamp_(\d+)\]/gi, (_, n) => `[stamp:${n}]`)
      .replace(/\[stamp(\d+)\]/gi, (_, n) => `[stamp:${n}]`);

    return message;
  }
}
