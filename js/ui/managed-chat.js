/* SPDX-License-Identifier: AGPL-3.0-only */
/** Adapts managed-room data to the existing chat surface. Never persists messages. */
class ManagedChatView {
  constructor(view) {
    this.view = view; this.ui = view.ui; this.manager = view.manager;
    this.info = view.button('房间信息', () => view.details(), 'chat-header-action');
    this.info.hidden = true;
    document.querySelector('.chat-header-actions').prepend(this.info);
    this.history = view.element('div', 'managed-chat-history'); this.history.hidden = true;
    this.older = view.button('加载更早消息', () => void view.attempt(() => this.manager.older()));
    this.sync = view.button('同步消息', () => void view.attempt(() => this.manager.sync()));
    this.history.append(this.older, this.sync);
    for (const button of [this.older, this.sync]) button.setAttribute('aria-controls', this.ui.elements.chatlog.id);
    this.policy = view.element('section', 'managed-chat-policy'); this.policy.hidden = true;
    this.policy.setAttribute('aria-label', '确认房间显示规则');
    (this.ui.readingPosition?.anchor || this.ui.elements.chatlog).before(this.policy);
    this.ui.eventBus.on('rooms:reaction', ({ roomId, target, reactions }) => {
      if (this.ui.managedChat !== this || roomId !== this.manager.room?.id) return;
      const msg = this.ui.messages.find(m => m.seq === target);
      if (!msg || msg.recalled) return;
      if (Array.isArray(reactions) && reactions.length) msg.reactions = reactions;
      else delete msg.reactions;
      this.ui.messageReactions?.syncMessage(msg);
    });
  }
  activate(id) {
    const ui = this.ui;
    ui.readingPosition?.leave();
    if (!ui.managedChat) this.previous = { room: ui.currentRoom, userId: ui.currentUser?.id, draft: ui.elements.chatInput.value, send: ui.onSendMessage };
    ui.managedChat = this;
    ui.currentRoom = id; ui.localNakoMessages.clear();
    ui.elements.main.classList.add('managed-chat');
    try { document.querySelector('#voice-panel')?.hidePopover?.(); } catch {}
    ui.uploads.setFileUploadMenuOpen(false);
    ui.setupChatRoom(text => this.send(text));
    this.clear();
    ui.eventBus.emit('room:changed', { roomname: id, source: 'managed' });
  }
  clear() {
    const ui = this.ui;
    ui.roomVisibility = { available: false, reason: 'connecting' }; ui.alerts?.view.refreshVisibility();
    this.signature = null; this.memberSignature = null; this.rendered = []; this.hadPending = false; this.wasReady = false;
    ui.clearChatInput(); ui.autocomplete?.hideList(); ui.closeMentionPicker?.({ restoreFocus: false });
    ui.eventBus.emit('chat:cleared');
    ui.sidebarFeatures?.close(false); ui.sidebarFeatures?.content?.replaceChildren();
    ui.alerts?.reset();
    if (ui.alerts) { ui.alerts.seen.clear(); ui.alerts.unread = 0; ui.alerts.renderUnread(); }
    ui.profileUI.dialog?.close(); ui.clearNotices(); ui.clearRoster();
    ui.messages = []; ui.messageIndex.clear(); ui.messageMeta.clear();
    ui.elements.chatlog.replaceChildren(); ui.renderMessages();
    ui.sidebarFeatures?.scheduleRefresh();
    ui.mentionsReady = false; ui.isAtBottom = true;
  }
  deactivate() {
    if (this.ui.managedChat !== this) return;
    this.ui.readingPosition?.leave();
    this.clear();
    const ui = this.ui;
    ui.managedChat = null; ui.currentRoom = this.previous?.room;
    ui.roomVisibility = { available: false, reason: 'disconnected' }; ui.alerts?.view.refreshVisibility();
    ui.onSendMessage = this.previous?.send;
    ui.elements.chatInput.value = this.previous?.userId === ui.currentUser?.id ? this.previous?.draft || '' : '';
    ui.elements.chatInput.disabled = false; ui.elements.chatInput.placeholder = '发送消息';
    for (const id of ['mentionBtn', 'formatBtn', 'stickerBtn']) document.getElementById(id).disabled = false;
    ui.elements.main.classList.remove('managed-chat');
    this.info.hidden = true; this.history.hidden = true; this.policy.hidden = true; this.policySignature = null;
    ui.roomView.updateHeading(); ui.setConnectionStatus('');
    ui.eventBus.emit('room:changed', { roomname: ui.currentRoom });
  }
  writable() {
    const m = this.manager;
    return this.ui.managedChat === this && m.ready && !!m.role && m.room?.status === 'active' && m.mode === 'on';
  }
  send(text) {
    if (!this.writable()) return false;
    let body = String(text || '').trim();
    if (!body) return false;
    if (typeof MessageCommands !== 'undefined') {
      const typeSource = typeof SekaiRenderer !== 'undefined' ? SekaiRenderer.V2_TYPE_SOURCE : undefined;
      const prepared = MessageCommands.prepare(body, typeSource);
      if (prepared.emptyAfterCleanup) { this.ui.clearChatInput(); return false; }
      if (prepared.error) { this.ui.showError(prepared.error); return false; }
      body = prepared.text;
    }
    const content = { kind: 'text', text: body };
    // The shared reply UI uses a room-local sequence for managed messages.
    const reply = /<\$SEKAI:Reply::(\d+)>\s*/i.exec(body);
    if (reply && this.ui.replyTargets(body).includes(Number(reply[1]))) {
      content.replyTo = Number(reply[1]);
      content.replyVersion = this.ui.replies.selected?.get(content.replyTo);
      const ids = this.ui.replyTargets(body);
      if (ids.length > 1) content.replyVersions = Object.fromEntries(ids.map(id => [id, this.ui.replies.selected?.get(id)]));
      if (ids.some(id => this.manager.messages.get(id)?.recalled)) { this.ui.showError('原消息已撤回，请移除引用后再发送。'); return false; }
      content.text = (body.slice(0, reply.index) + body.slice(reply.index + reply[0].length)).trim();
    }
    if (!content.text) return false;
    if (content.text.length > 256) { this.ui.showError('消息超过 256 字符，请缩短后重试。'); return false; }
    const code = /^\[([^\]\n]+)\]$/.exec(content.text)?.[1];
    const sticker = code && this.ui.stickerService?.getStickers().find(item => item.code === code);
    if (sticker) { content.kind = 'sticker'; content.text = sticker.category + '/' + sticker.label; }
    this.ui.clearChatInput();
    void this.manager.send(content);
    return true;
  }
  message(item, pending = false) {
    const profile = pending ? this.manager.user : item.sender;
    const message = this.ui.createMessageData(profile.displayName, item.text, item.timestamp);
    message.profile = profile;
    Object.assign(message, MessagePolicy.metadata(item), { body: item.text, replyTo: item.replyTo });
    if (item.kind === 'sticker') {
      message.sticker = 'https://sticker.nightcord.de5.net/stickers/' + item.text.split('/').map(encodeURIComponent).join('/') + '.png';
      message.text = '';
    }
    if (item.replyTo) message.text = `<$SEKAI:Reply::${item.replyTo}> ` + message.text;
    if (pending) {
      message.delivery = item.error || '发送中…';
      if (item.error) message.retry = () => {
        if (this.writable()) { delete item.error; void this.manager.send({}, item); }
      };
    } else { message.seq = item.seq; message.replyKey = item.seq; }
    return message;
  }
  update() {
    if (this.ui.managedChat !== this) return;
    const m = this.manager, ui = this.ui;
    if (!m.role) ui.messageActions?.reset(false);
    ui.roomVisibility = { ...m.visibilityState, allowed: m.allowedVisibility(), available: m.ready && m.visibilityState.available };
    this.updatePolicy();
    ui.alerts?.view.refreshVisibility();
    ui.roomView.updateHeading();
    ui.elements.chatInput.disabled = !this.writable();
    for (const id of ['mentionBtn', 'formatBtn', 'stickerBtn']) document.getElementById(id).disabled = !this.writable();
    ui.elements.chatInput.placeholder = m.room?.status === 'archived' ? '房间已归档' : m.mode !== 'on' ? '当前房间为只读模式' : '发送消息';
    ui.setConnectionStatus(m.status || (!m.ready && m.role ? '正在连接…' : ''));
    this.info.hidden = !m.room;
    ui.mentionsReady = m.ready;
    if (m.ready && !this.wasReady) ui.alerts?.synced();
    if (!m.ready && this.wasReady) { ui.alerts?.reset(); ui.clearNotices(); }
    const members = m.ready ? m.members : [];
    const memberSignature = JSON.stringify([members, m.online, m.ready]);
    if (memberSignature !== this.memberSignature) {
      this.memberSignature = memberSignature;
      ui.roomMembers = new Map(members.map(profile => [profile.id, profile]));
      ui.roster = members.filter(profile => m.online?.includes(profile.id)).map(profile => ({ ...ui.generateAvatar(profile.displayName), profile }));
      ui.voiceMembers.clear(); ui.renderVoiceUsers();
    }
    const messages = m.ready && m.role ? [...m.messages.values()].sort((a, b) => a.seq - b.seq) : [];
    const pending = m.ready && m.role ? [...m.pending.values()] : [];
    const signature = JSON.stringify([messages.map(({ reactions, ...rest }) => rest), pending]);
    if (signature !== this.signature) {
      for (const item of messages) {
        if (!item.version) continue;
        const previous = ui.messages.find(msg => msg.seq === item.seq);
        if (previous ? MessagePolicy.newer(previous, item) : !this.wasReady) ui.messageActions?.changed(this.message(item));
      }
      this.signature = signature;
      const latest = this.rendered.at(-1)?.seq || 0;
      const append = !pending.length && !this.hadPending && ui.messages.length === this.rendered.length
        && messages.length >= this.rendered.length && this.rendered.every((item, index) => item === messages[index]);
      if (append) {
        for (const item of messages.slice(this.rendered.length)) {
          const message = this.message(item); ui.messages.push(message); ui.appendMessageToDOM(message);
        }
      } else {
        ui.publicHistory?.capture();
        ui.messages = [...messages.map(item => this.message(item)), ...pending.map(item => this.message(item, true))];
        ui.renderMessages();
      }
      this.rendered = messages; this.hadPending = !!pending.length;
      if (!messages.length && !pending.length) {
        ui.elements.chatlog.replaceChildren(this.history); ui.messageIndex.clear(); ui.messageMeta.clear();
      }
      ui.sidebarFeatures?.scheduleRefresh();
      if (this.wasReady && m.ready) for (const item of messages.filter(item => !item.recalled && item.seq > latest)) {
        const message = this.message(item);
        ui.alerts?.receive({ name: message.user, user: message.profile, message: message.text, timestamp: message.timestamp, seq: message.seq, repeated: item.repeated });
      }
    }
    // Capture the old row offset before the last page hides the history bar.
    this.older.hidden = !m.ready || !m.moreBefore;
    this.sync.hidden = !m.ready || Math.max(0, ...m.messages.keys()) <= m.syncedSeq;
    this.history.hidden = this.older.hidden && this.sync.hidden;
    this.wasReady = m.ready;
  }
  updatePolicy() {
    const v = this.view, m = this.manager, state = m.visibilityState;
    this.policy.hidden = !state.required;
    if (!state.required) { this.policySignature = null; return; }
    const signature = JSON.stringify([m.room.id, m.room.visibilityPolicy]);
    if (signature !== this.policySignature) {
      this.policySignature = signature;
      const title = v.element('h3', '', '房间显示规则已变更');
      const rule = m.room.visibilityPolicy === 'online' ? '本房间现在只允许正常显示。' : '本房间现在允许正常显示或显示为离线，不允许从列表隐藏。';
      const copy = v.element('p', '', rule + ' 你的原状态尚未改变，消息收发已暂停。请选择允许的状态并确认后继续。');
      const label = v.element('label', 'room-field'), select = v.element('select'); select.setAttribute('aria-label', '继续聊天时的显示状态');
      const placeholder = v.element('option', '', '请选择显示状态'); placeholder.value = ''; placeholder.disabled = true; placeholder.selected = true; select.append(placeholder);
      for (const value of m.allowedVisibility()) {
        const option = v.element('option', '', value === 'online' ? '正常显示' : '显示为离线'); option.value = value; select.append(option);
      }
      label.append(v.element('span', '', '继续聊天时的显示状态'), select);
      const buttons = v.element('div', 'room-confirm-actions');
      this.policyConfirm = v.button('确认新状态并继续', () => {
        if (this.policySignature === signature && select.value) void m.setVisibility(select.value, m.room.visibilityPolicy);
      }, 'rooms-button rooms-primary');
      this.policySelect = select; select.addEventListener('change', () => this.updatePolicy());
      const leave = v.button('暂时离开', () => { v.close(); void v.lobby(true); });
      buttons.append(this.policyConfirm, leave);
      this.policyStatus = v.element('p', 'room-feedback'); this.policyStatus.setAttribute('role', 'status');
      this.policy.replaceChildren(title, copy, label, buttons, v.element('p', 'room-field-hint', '暂时离开会断开聊天，保留房间成员资格。'), this.policyStatus);
    }
    this.policySelect.disabled = !!state.pending || !state.available;
    this.policyConfirm.disabled = !this.policySelect.value || !!state.pending || !state.available;
    this.policyConfirm.setAttribute('aria-busy', String(!!state.pending));
    this.policyStatus.textContent = state.error || (state.pending ? '正在确认…' : '');
  }
  destroy() { this.deactivate(); this.info.remove(); this.history.remove(); this.policy.remove(); }
}
