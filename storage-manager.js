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
 * StorageManager - 负责按房间管理 localStorage 中的消息存取与旧数据迁移
 */
class StorageManager {
  /**
   * @param {Object} [opts]
   * @param {string} [opts.legacyMessagesKey] 旧的 messages key
   * @param {string} [opts.legacyLastKey] 旧的 lastmsg key
   * @param {string} [opts.defaultRoom] 默认房间名
   */
  constructor(opts = {}) {
    this.legacyMessagesKey = opts.legacyMessagesKey || 'nightcord-messages';
    this.legacyLastKey = opts.legacyLastKey || 'nightcord-lastmsg';
    this.defaultRoom = opts.defaultRoom || 'nightcord-default';
    this.knownProfiles = new Map();
    this.knownProfilesRaw = undefined;
    this.pendingMessages = new Map();
    this.messageFlushTimer = null;

    // 自动执行一次旧数据迁移（如果存在旧键）
    try {
      this.migrateLegacy();
    } catch (e) {
      // 不阻塞主流程
      console.warn('StorageManager: migrateLegacy failed', e);
    }
    // A short batch keeps synchronous storage off the receive path. Flush before
    // leaving/backgrounding so a reload does not lose the last received messages.
    window.addEventListener?.('pagehide', () => this.flushMessages());
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.flushMessages();
    });
  }

  storageKeyMessages(room) { return `nightcord-messages:${room}`; }
  storageKeyLastMsg(room) { return `nightcord-lastmsg:${room}`; }

  // Only live session/presence events call rememberProfile. Message snapshots
  // remain in their messages and must never replace the last observed profile.
  normalizeProfile(profile) {
    if (!profile || typeof profile.id !== 'string' || !profile.id || profile.id.length > 256
      || typeof profile.displayName !== 'string' || !profile.displayName) return null;
    return {
      id: profile.id,
      displayName: profile.displayName.slice(0, 50),
      authenticated: profile.authenticated === true,
      issuer: typeof profile.issuer === 'string' ? profile.issuer.slice(0, 256) : null,
      sub: typeof profile.sub === 'string' ? profile.sub.slice(0, 128) : null,
      username: typeof profile.username === 'string' ? profile.username.slice(0, 50) : '',
      avatarUrl: typeof profile.avatarUrl === 'string' ? profile.avatarUrl.slice(0, 1024) : null,
      bio: typeof profile.bio === 'string' ? profile.bio.slice(0, 200) : '',
    };
  }

  loadKnownProfiles() {
    try {
      const raw = localStorage.getItem('nightcord-known-profiles');
      // Read the current value to notice other tabs, but parse/sort only changes.
      if (raw === this.knownProfilesRaw) return;
      const entries = JSON.parse(raw || '[]');
      if (Array.isArray(entries)) {
        for (const entry of entries.slice(-1000)) {
          const profile = this.normalizeProfile(entry?.profile);
          if (!profile || !Number.isFinite(entry.observedAt)) continue;
          const existing = this.knownProfiles.get(profile.id);
          if (!existing || entry.observedAt > existing.observedAt) {
            this.knownProfiles.set(profile.id, { profile, observedAt: entry.observedAt });
          }
        }
      }
      this.knownProfilesRaw = raw;
    } catch { /* Unavailable or malformed storage must not prevent profile display. */ }
    const entries = [...this.knownProfiles.values()].sort((a, b) => a.observedAt - b.observedAt).slice(-1000);
    this.knownProfiles = new Map(entries.map(entry => [entry.profile.id, entry]));
  }

  rememberProfile(value) {
    const profile = this.normalizeProfile(value);
    if (!profile) return;
    // Merge other tabs' observations before writing this tab's live update.
    this.loadKnownProfiles();
    this.knownProfiles.delete(profile.id);
    this.knownProfiles.set(profile.id, { profile, observedAt: Date.now() });
    if (this.knownProfiles.size > 1000) this.knownProfiles.delete(this.knownProfiles.keys().next().value);
    try {
      const raw = JSON.stringify([...this.knownProfiles.values()]);
      localStorage.setItem('nightcord-known-profiles', raw);
      this.knownProfilesRaw = raw;
    } catch { /* Retain the in-memory observation even if storage is full or blocked. */ }
  }

  getKnownProfile(id) {
    if (typeof id !== 'string' || !id) return null;
    this.loadKnownProfiles();
    const profile = this.knownProfiles.get(id)?.profile;
    return profile ? { ...profile } : null;
  }

  loadMessages(room) {
    this.flushMessages(room);
    try {
      const messages = JSON.parse(localStorage.getItem(this.storageKeyMessages(room)) || '[]');
      return this.normalizeAIMessages(messages, room);
    } catch (e) { return []; }
  }

  appendMessage(room, message) {
    let pending = this.pendingMessages.get(room);
    if (!pending) this.pendingMessages.set(room, pending = []);
    pending.push(message);
    if (pending.length > 2000) pending.splice(0, pending.length - 2000);
    if (this.messageFlushTimer === null) {
      this.messageFlushTimer = setTimeout(() => this.flushMessages(), 100);
    }
  }

  flushMessages(room) {
    const rooms = room === undefined ? [...this.pendingMessages.keys()] : [room];
    for (const key of rooms) {
      const pending = this.pendingMessages.get(key);
      if (!pending) continue;
      this.pendingMessages.delete(key);
      // Read at commit time, including writes from other tabs during the batch.
      const stored = this.loadMessages(key);
      this.saveMessages(key, [...(Array.isArray(stored) ? stored : []), ...pending].slice(-2000));
      this.setLastMsgTimestamp(key, Math.max(this.getLastMsgTimestamp(key), ...pending.map(message => message.timestamp)));
    }
    if (!this.pendingMessages.size && this.messageFlushTimer !== null) {
      clearTimeout(this.messageFlushTimer);
      this.messageFlushTimer = null;
    }
  }

  saveMessages(room, msgs, verified) {
    try {
      if (Array.isArray(msgs) && typeof MessagePolicy !== 'undefined') {
        const previous = JSON.parse(localStorage.getItem(this.storageKeyMessages(room)) || '[]');
        const known = new Map((Array.isArray(previous) ? previous : []).filter(m => m?.version || m?.recalled || m?.unverified).map(m => [m.timestamp, m]));
        const merged = new Map();
        for (const msg of msgs) {
          const old = merged.get(msg.timestamp) || known.get(msg.timestamp);
          const confirmed = old?.unverified && verified?.has(msg.timestamp) && !msg.unverified && (msg.version || 0) >= (old.version || 0);
          const chosen = old && !confirmed && !MessagePolicy.newer(old, msg) ? old : msg;
          merged.set(msg.timestamp, chosen);
        }
        msgs = [...merged.values()].slice(-2000);
      }
      localStorage.setItem(this.storageKeyMessages(room), JSON.stringify(msgs));
    } catch (e) {
      // QuotaExceeded: drop older half and retry once
      if (e && (e.name === 'QuotaExceededError' || e.code === 22) && Array.isArray(msgs) && msgs.length > 50) {
        try {
          const trimmed = msgs.slice(Math.floor(msgs.length / 2));
          localStorage.setItem(this.storageKeyMessages(room), JSON.stringify(trimmed));
          console.warn('StorageManager: quota exceeded, trimmed messages for', room);
        } catch (e2) {
          console.warn('StorageManager: saveMessages failed after trim', e2);
        }
      }
    }
  }

  updateReactions(room, updates) {
    if (!room || !updates?.size) return;
    try {
      this.flushMessages(room);
      const stored = JSON.parse(localStorage.getItem(this.storageKeyMessages(room)) || '[]');
      if (!Array.isArray(stored) || !stored.length) return;
      let changed = false;
      for (const msg of stored) {
        if (!msg || msg.recalled || msg.unverified || !updates.has(msg.timestamp)) continue;
        const next = updates.get(msg.timestamp);
        if (Array.isArray(next) && next.length) msg.reactions = next;
        else delete msg.reactions;
        changed = true;
      }
      if (changed) localStorage.setItem(this.storageKeyMessages(room), JSON.stringify(stored));
    } catch (e) { /* Ignore storage errors for reaction cache updates. */ }
  }

  getLastMsgTimestamp(room) {
    this.flushMessages(room);
    try { return Number(localStorage.getItem(this.storageKeyLastMsg(room)) || 0); } catch (e) { return 0; }
  }

  setLastMsgTimestamp(room, ts) {
    try { localStorage.setItem(this.storageKeyLastMsg(room), String(ts)); } catch (e) {}
  }

  /**
   * 标准化 AI 消息并去重
   * 解决旧客户端将 AI 消息存为调用者名义的问题
   * @param {Array} messages - 原始消息数组
   * @param {string} room - 房间名
   * @returns {Array} 标准化后的消息数组
   */
  normalizeAIMessages(messages, room) {
    if (!Array.isArray(messages) || messages.length === 0) {
      return messages;
    }

    // 获取所有 AI 人设列表
    const aiPersonas = window.AIConfig ? window.AIConfig.getAllDisplayNames() : [];
    if (aiPersonas.length === 0) {
      return messages; // AIConfig 未加载，跳过标准化
    }

    let modified = false;
    const normalized = [];
    const seen = new Set(); // 用于去重：timestamp_user_text

    for (const msg of messages) {
      let { user, text, timestamp } = msg;
      let isAIMessage = false;

      // 检测是否是 AI 消息（带 [Persona] 前缀）
      for (const persona of aiPersonas) {
        const prefix = `[${persona}]`;
        if (text && text.startsWith(prefix)) {
          // 这是一条 AI 消息
          isAIMessage = true;
          const cleanText = text.slice(prefix.length).trim();

          // 标准化：将 user 改为 AI 名，text 去掉前缀
          if (user !== persona || text !== cleanText) {
            user = persona;
            text = cleanText;
            modified = true;
          }
          break;
        }
      }

      // 去重：生成唯一键
      const key = `${timestamp}_${user}_${text}`;
      if (seen.has(key)) {
        // 这是重复消息，跳过
        modified = true;
        continue;
      }
      seen.add(key);

      // 添加标准化后的消息
      normalized.push({ ...msg, user, text, timestamp, profile: isAIMessage ? null : msg.profile });
    }

    // 如果有修改，保存回 localStorage
    if (modified) {
      this.saveMessages(room, normalized);
    }

    return normalized;
  }

  // 迁移旧数据到 per-room key（将旧的 nightcord-messages 移动到 defaultRoom）
  migrateLegacy() {
    // 读取旧数据
    let oldMsgs = null;
    try {
      const raw = localStorage.getItem(this.legacyMessagesKey);
      if (raw) oldMsgs = JSON.parse(raw);
    } catch (e) { oldMsgs = null; }

    // 如果没有旧消息则仅确保 lastmsg 也被迁移/清理
    if (!Array.isArray(oldMsgs) || oldMsgs.length === 0) {
      // 仍尝试迁移 lastmsg（如果存在）到 defaultRoom
      try {
        const last = localStorage.getItem(this.legacyLastKey);
        if (last) {
          localStorage.setItem(this.storageKeyLastMsg(this.defaultRoom), last);
          localStorage.removeItem(this.legacyLastKey);
        }
      } catch (e) {}
      return;
    }

    // 将旧消息合并到 defaultRoom 的现有消息中，避免重复（以 timestamp+user+text 判重）
    const existing = this.loadMessages(this.defaultRoom) || [];
    const idx = {};
    existing.forEach(m => { idx[`${m.timestamp}_${m.user}_${m.text}`] = true; });
    const toAppend = [];
    oldMsgs.forEach(m => {
      const key = `${m.timestamp}_${m.user}_${m.text}`;
      if (!idx[key]) {
        toAppend.push(m);
        idx[key] = true;
      }
    });
    // 将旧消息放在现有消息之前（保留时间顺序：旧的应该在前）
    const merged = [...existing, ...toAppend];
    // 限制长度（与 UI 使用的相同策略）
    const MAX = 2000;
    const trimmed = merged.length > MAX ? merged.slice(merged.length - MAX) : merged;
    this.saveMessages(this.defaultRoom, trimmed);

    // 迁移 lastmsg（如果存在旧的，则以旧的为准，除非已有更大的值）
    try {
      const oldLast = Number(localStorage.getItem(this.legacyLastKey) || 0);
      const curLast = this.getLastMsgTimestamp(this.defaultRoom) || 0;
      const finalLast = Math.max(curLast, oldLast);
      if (finalLast > 0) this.setLastMsgTimestamp(this.defaultRoom, finalLast);
    } catch (e) {}

    // 删除旧键
    try {
      localStorage.removeItem(this.legacyMessagesKey);
      localStorage.removeItem(this.legacyLastKey);
    } catch (e) {}
  }
}

// 使其在全局可用（兼容当前非模块化加载方式）
window.StorageManager = StorageManager;
