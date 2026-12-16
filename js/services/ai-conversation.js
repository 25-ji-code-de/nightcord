/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (C) 2025 The 25-ji-code-de Team */
/** Owns AI context and forwarding; all dependencies are data providers or callbacks. */
class AIConversation {
  constructor({ eventBus, loadMessages, aiConfig, settings, getUser, getUsername, getRoom, ask, send, cancel }) {
    Object.assign(this, { aiConfig, settings, getUser, getRoom });
    this.messages = [];
    this.pending = new Map();
    const waiting = new Map(), active = new Map();
    const stop = () => {
      for (const id of active.values()) cancel?.(id);
      active.clear(); waiting.clear(); this.pending.clear();
    };
    for (const name of ['room:left', 'session:unavailable', 'connection:close']) eventBus.on(name, stop);
    this.clearTimestamp = this.loadNakoClearTimestamp();
    eventBus.on('room:joining', ({ roomname }) => {
      this.messages = loadMessages(roomname);
      stop();
    });
    eventBus.on('message:received', data => {
      const question = waiting.get(data.clientMessageId);
      if (question && !data.recalled && !data.unverified && data.user?.id === getUser()?.id && data.questionId === data.timestamp) {
        waiting.delete(data.clientMessageId);
        start(question, data.questionId);
      }
      this.receive(data);
    });
    eventBus.on('messages:revised', ({ roomname, messages }) => {
      if (roomname !== getRoom()) return;
      for (const next of messages) {
        const current = this.messages.find(m => m.timestamp === next.timestamp);
        if (current) Object.assign(current, { text: next.text, version: next.version, recalled: next.recalled, unverified: next.unverified });
        if (!next.recalled && !next.unverified) continue;
        const id = active.get(next.timestamp);
        if (id) { active.delete(next.timestamp); cancel?.(id); }
        for (const [key, entry] of this.pending) if (entry.message.questionId === next.timestamp) {
          this.messages = this.messages.filter(m => m !== entry.message); this.pending.delete(key);
        }
      }
    });
    eventBus.on('room:history-page', ({ roomname, messages, before }) => {
      if (roomname !== getRoom()) return;
      for (const message of messages) this.receive(message, { historical: true, confirm: !before });
      this.messages.sort((a, b) => a.timestamp - b.timestamp);
      this.messages = this.messages.slice(-2000);
    });
    eventBus.on('nako:clear', () => {
      this.clearTimestamp = Date.now();
      this.saveNakoClearTimestamp(this.clearTimestamp);
    });
    const start = (data, questionId) => Promise.resolve(ask(data.prompt, {
      userId: getUsername() || 'Anonymous',
      history: this.getRecentHistory(15),
      ...(questionId ? { questionId } : {}),
      persona: data.persona || 'nako'
    })).catch(() => { active.delete(questionId); });
    eventBus.on('nako:ask', data => {
      if (!data.clientMessageId) return start(data);
      waiting.set(data.clientMessageId, data);
      setTimeout(() => waiting.delete(data.clientMessageId), 30000);
    });
    eventBus.on('nako:stream:start', data => { if (data.questionId) active.set(data.questionId, data.messageId); });
    eventBus.on('nako:stream:end', data => {
      if (data.questionId && active.get(data.questionId) !== data.messageId) return;
      active.delete(data.questionId);
      const message = { user: data.user, text: data.fullContent.trim(), timestamp: Date.now() };
      if (data.questionId) message.questionId = data.questionId;
      this.messages.push(message);
      this.pending.set(data.messageId, { message, senderId: getUser()?.id, room: getRoom() });
      send(`[${data.user}]${message.text}`, data.questionId ? { answerTo: data.questionId } : undefined);
    });
  }

  receive(data, { historical = false, confirm = true } = {}) {
    if (data.name === '系统') return;
    const current = this.messages.find(m => m.timestamp === data.timestamp && (data.timestamp || m.user === data.name));
    if (current) {
      if ((data.version || data.recalled || data.unverified) && MessagePolicy.newer(current, data)) {
        Object.assign(current, MessagePolicy.metadata(data), { text: data.recalled || data.unverified ? '' : data.message });
      }
      return;
    }
    if (confirm && data.isNako && data.sender?.id) {
      for (const [id, pending] of this.pending) {
        if (pending.room !== this.getRoom() || !this.messages.includes(pending.message)) {
          this.pending.delete(id);
          continue;
        }
        if (pending.message.questionId !== data.questionId || pending.senderId !== data.sender.id || pending.message.user !== data.name || pending.message.text !== data.message) continue;
        Object.assign(pending.message, { timestamp: data.timestamp, sender: data.sender });
        this.pending.delete(id);
        return;
      }
    }
    this.messages.push({ user: data.name, text: data.message, timestamp: data.timestamp, profile: data.user, sender: data.sender,
      ...(data.recalled || data.unverified || data.version || data.questionId ? MessagePolicy.metadata(data) : {}) });
    if (!historical) this.messages = this.messages.slice(-2000);
  }

  getRecentHistory(limit = 10) {
    return this.messages
      .filter(message => !message.recalled && !message.unverified && message.user !== '系统' && message.timestamp > this.clearTimestamp)
      .slice(-limit)
      .map(message => ({
        userId: message.user,
        message: message.text,
        isBot: this.aiConfig.getAllDisplayNames().includes(message.user)
      }));
  }

  loadNakoClearTimestamp() {
    try {
      const timestamp = this.settings.getItem('nightcord-nako-clear-timestamp');
      return timestamp ? Number(timestamp) : 0;
    } catch { return 0; }
  }

  saveNakoClearTimestamp(timestamp) {
    try { this.settings.setItem('nightcord-nako-clear-timestamp', String(timestamp)); }
    catch (error) { console.warn('Failed to save Nako clear timestamp:', error); }
  }
}
