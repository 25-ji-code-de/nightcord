/* SPDX-License-Identifier: AGPL-3.0-only */
/** Public-room history pages merge silently and retain the visible reading anchor. */
class PublicChatHistory {
  constructor(ui) {
    this.ui = ui; this.state = {};
    this.element = document.createElement('div'); this.element.className = 'public-chat-history'; this.element.hidden = true;
    this.button = document.createElement('button'); this.button.type = 'button';
    this.button.className = 'chat-header-action'; this.button.setAttribute('aria-controls', ui.elements.chatlog.id);
    this.status = document.createElement('span'); this.status.setAttribute('role', 'status');
    this.element.append(this.button, this.status);
    this.mount();
    this.button.addEventListener('click', () => ui.eventBus.emit(this.state.error ? 'room:history-retry' : 'room:history-load'));
    ui.elements.chatlog.addEventListener('scroll', () => {
      const log = ui.elements.chatlog;
      if (log.scrollTop > 160) this.armed = true;
      if (this.armed && log.scrollTop < 80 && !ui.messageBuild && !ui.messageRenderPending && this.canLoad()) {
        this.armed = false; ui.eventBus.emit('room:history-load');
      }
    }, { passive: true });
    ui.eventBus.on('room:history-state', state => {
      if (ui.managedChat || state.roomname !== ui.currentRoom) return;
      this.state = state; this.render();
    });
    ui.eventBus.on('room:history-page', page => {
      if (!ui.managedChat && page.roomname === ui.currentRoom) this.merge(page.messages, page.before);
    });
    ui.eventBus.on('room:changes', page => {
      if (!ui.managedChat && page.roomname === ui.currentRoom) this.apply(page);
    });
    ui.eventBus.on('room:reaction', ({ roomname, target, reactions }) => {
      if (!ui.managedChat && roomname === ui.currentRoom) this.applyReactions(new Map([[target, reactions]]));
    });
    ui.eventBus.on('room:reactions', ({ roomname, snapshot, oldest, reactions }) => {
      if (!ui.managedChat && roomname === ui.currentRoom) this.applyReactionSnapshot(reactions, snapshot ? oldest : 0);
    });
    window.addEventListener('storage', event => {
      if (ui.managedChat || !ui.currentRoom || event.key !== ui.storage?.storageKeyMessages(ui.currentRoom)) return;
      const saved = ui.storage.loadMessages(ui.currentRoom);
      const changes = saved.filter(m => m.recalled || m.version || m.unverified);
      this.apply({ changes }, true);
      const reactions = new Map(saved.filter(m => !m.recalled && !m.unverified).map(m => [m.timestamp, m.reactions || []]));
      if (reactions.size) this.applyReactions(reactions, false);
    });
    for (const event of ['room:changed', 'session:unavailable', 'room:left']) ui.eventBus.on(event, () => {
      this.state = {}; this.restore = null; this.armed = false; this.oldest = 0; this.render();
    });
  }
  mount() {
    const log = this.ui.elements.chatlog;
    const controls = this.ui.managedChat?.history || this.element;
    if (controls.parentNode !== log) log.prepend(controls);
  }
  canLoad() { return !this.ui.managedChat && this.state.available && this.state.moreBefore && !this.state.loading && !this.state.syncing && !this.state.error; }
  render() {
    const s = this.state;
    this.element.hidden = !s.available || this.ui.managedChat || !(s.moreBefore || s.syncing || s.error || s.truncated);
    this.button.hidden = !s.moreBefore && !s.error;
    this.button.disabled = !!(s.loading || s.syncing);
    this.button.textContent = s.error ? '重试加载' : s.loading ? '正在加载…' : '加载更早消息';
    this.element.setAttribute('aria-busy', String(!!(s.loading || s.syncing)));
    this.status.textContent = s.error || (s.syncing ? '正在补齐消息…' : s.truncated ? '部分更早消息已超出服务器保留范围。' : '');
  }
  capture() {
    const ui = this.ui, log = ui.elements.chatlog;
    if (ui.isAtBottom || this.restore) return;
    const bounds = log.getBoundingClientRect();
    for (const group of log.children) {
      const rect = group.getBoundingClientRect();
      if (rect.bottom <= bounds.top || rect.top >= bounds.bottom) continue;
      for (const node of group.matches('.message') ? [group] : group.children) {
        if (!node.dataset.timestamp || node.hidden) continue;
        const row = node.getBoundingClientRect();
        if (row.bottom > bounds.top) {
          this.restore = { room: ui.currentRoom, managed: !!ui.managedChat, timestamp: Number(node.dataset.timestamp),
            seq: Number(node.dataset.seq) || undefined, offset: row.top - bounds.top, scrollTop: log.scrollTop };
          return;
        }
      }
    }
  }
  apply({ changes, floor, verifiedAt, oldest }, fromStorage = false) {
    const ui = this.ui, room = ui.currentRoom;
    if (verifiedAt) this.oldest = oldest;
    const byTime = new Map(changes.map(row => [row.timestamp, row]));
    let verified = 0;
    try { verified = Number(localStorage.getItem('nightcord-verified:' + room)) || 0; } catch {}
    const changed = [];
    for (const msg of ui.messages) {
      if (msg.localNakoMessageId || msg.user === '系统' || msg.recalled) continue;
      let data = byTime.get(msg.timestamp);
      if (!data && msg.timestamp <= floor && msg.timestamp + MessagePolicy.EDIT_MS > verified) data = { unverified: true };
      const reverified = msg.unverified && !fromStorage && data?.message !== undefined && !data.unverified && (data.version || 0) >= (msg.version || 0);
      if (!data || !reverified && !MessagePolicy.newer(msg, data)) continue;
      if (data.unverified && msg.timestamp + MessagePolicy.EDIT_MS <= verified) continue;
      Object.assign(msg, MessagePolicy.metadata(data), { text: data.recalled || data.unverified ? '' : data.message ?? data.text });
      if (data.recalled || data.unverified) delete msg.reactions;
      if (!data.unverified) delete msg.unverified;
      changed.push(msg);
    }
    if (changed.length) {
      for (const [id, local] of ui.localNakoMessages) {
        if (changed.some(msg => (msg.recalled || msg.unverified) && msg.timestamp === local.message.questionId)) {
          ui.localNakoMessages.delete(id); ui.messages = ui.messages.filter(m => m !== local.message);
        }
      }
      if (!fromStorage && ui.storage) {
        const updates = new Map(changed.map(({ avatar, color, ...msg }) => [msg.timestamp, msg]));
        ui.storage.saveMessages(room, ui.storage.loadMessages(room).map(m => updates.get(m.timestamp) || m), updates);
      }
      for (const msg of changed) ui.messageActions?.changed(msg);
      ui.eventBus.emit('messages:revised', { roomname: room, messages: changed });
      this.capture(); ui.renderMessages(); ui.sidebarFeatures?.scheduleRefresh();
    }
    if (verifiedAt > verified) try { localStorage.setItem('nightcord-verified:' + room, String(verifiedAt)); } catch {}
  }
  applyReactions(updates, persist = true) {
    const ui = this.ui, room = ui.currentRoom;
    const touched = new Map();
    for (const [target, list] of updates) {
      const msg = ui.messages.find(m => !m.localNakoMessageId && m.user !== '系统' && m.timestamp === target);
      if (!msg || msg.recalled || msg.unverified) continue;
      const next = Array.isArray(list) && list.length ? list : undefined;
      if (JSON.stringify(msg.reactions || []) === JSON.stringify(next || [])) continue;
      if (next) msg.reactions = next;
      else delete msg.reactions;
      touched.set(target, next || []);
      ui.messageReactions?.syncMessage(msg);
    }
    if (persist && touched.size && ui.storage?.updateReactions) ui.storage.updateReactions(room, touched);
  }
  applyReactionSnapshot(map, oldest = 0) {
    const updates = new Map();
    for (const [key, list] of Object.entries(map || {})) {
      const target = Number(key);
      if (Number.isSafeInteger(target) && Array.isArray(list)) updates.set(target, list);
    }
    if (oldest > 0) {
      for (const msg of this.ui.messages) {
        if (msg.localNakoMessageId || msg.user === '系统' || msg.recalled || msg.unverified) continue;
        if (msg.timestamp >= oldest && msg.reactions?.length && !updates.has(msg.timestamp)) updates.set(msg.timestamp, []);
      }
    }
    this.applyReactions(updates, true);
  }
  merge(rows, before = false) {
    const ui = this.ui;
    if (rows.some(row => row.version || row.unverified || row.recalled) || ui.messages.some(m => m.unverified)) this.apply({ changes: rows });
    const existing = new Set(ui.messages.filter(m => m.user !== '系统' && !m.localNakoMessageId).map(m => m.timestamp));
    const added = [];
    for (const data of rows) {
      if (data.name === '系统' || existing.has(data.timestamp)) continue;
      existing.add(data.timestamp);
      if (!before && data.isNako && ui.confirmLocalNakoMessage(data)) continue;
      added.push({ ...ui.createMessageData(data.name, data.message, data.timestamp), profile: data.user, sender: data.sender, ...MessagePolicy.metadata(data) });
    }
    if (!added.length) return;
    added.sort((a, b) => a.timestamp - b.timestamp);
    const append = !before && added[0].timestamp > ui.messages.at(-1)?.timestamp;
    if (append) {
      // Forward sync normally extends the existing list. Keep the reader's DOM,
      // media and selection intact; out-of-order pages still need a sorted merge.
      ui.messages.push(...added);
    } else {
      this.capture();
      ui.messages = [...ui.messages, ...added].sort((a, b) => a.timestamp - b.timestamp);
    }
    // Historical pages may arrive before already cached/live messages. Persist in
    // chronological order so neither retention nor the reconnect cursor goes backwards.
    if (ui.storage) {
      const cached = ui.storage.loadMessages(ui.currentRoom) || [];
      const merged = new Map(cached.filter(m => m.user !== '系统').map(m => [m.timestamp, m]));
      for (const m of added) merged.set(m.timestamp, { user: m.user, text: m.text, timestamp: m.timestamp, profile: m.profile, sender: m.sender, ...MessagePolicy.metadata(m) });
      const messages = [...merged.values()].sort((a, b) => a.timestamp - b.timestamp).slice(-2000);
      ui.storage.saveMessages(ui.currentRoom, messages);
      ui.storage.setLastMsgTimestamp(ui.currentRoom, Math.max(ui.storage.getLastMsgTimestamp(ui.currentRoom), messages.at(-1)?.timestamp || 0));
    }
    if (append) added.forEach(message => ui.appendMessageToDOM(message));
    else ui.renderMessages();
    ui.sidebarFeatures?.scheduleRefresh();
  }
  rendered() {
    const position = this.restore;
    this.restore = null;
    if (!position || position.room !== this.ui.currentRoom || position.managed !== !!this.ui.managedChat) return;
    const log = this.ui.elements.chatlog, node = this.ui.messageIndex.get(position.seq || position.timestamp);
    if (node?.isConnected) {
      this.ui.messageList.fillBatch(node.parentElement);
      // Account for user scrolling while the detached message list was built.
      const offset = position.offset - (log.scrollTop - position.scrollTop);
      log.scrollTop += node.getBoundingClientRect().top - log.getBoundingClientRect().top - offset;
    }
  }
}
