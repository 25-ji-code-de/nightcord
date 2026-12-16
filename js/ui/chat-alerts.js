/* SPDX-License-Identifier: AGPL-3.0-only */
/** Coordinates chat feedback; message classification is shared with the inbox. */
class ChatAlerts {
  constructor(ui) {
    this.ui = ui;
    this.classifier = new MessageAlerts(ui.mentions, ui.replyTargets ? text => ui.replyTargets(text) : undefined);
    this.preferences = new AlertPreferences(() => ({ room: ui.currentRoom, userId: ui.currentUser?.id }));
    this.sounds = new AlertSounds();
    this.banner = new AlertBanner(this);
    this.scope = this.preferences.key();
    this.unreadMessages = new Map();
    this.seen = new Set(); this.presence = new Map(); this.transitions = new Map();
    this.recent = []; this.unread = 0; this.generation = 0; this.lastSound = 0;
    this.delivery = new AlertDelivery(() => ({ scope: this.preferences.key(), viewing: this.viewing() }));
    this.view = new AlertSettingsView(this);
    const bus = ui.eventBus;
    this.off = [
      ...['roster:clear', 'connection:close', 'room:left', 'room:joining', 'session:unavailable', 'auth:required', 'guest:required'].map(event => bus.on(event, () => this.reset())),
      bus.on('session:updated', () => { if (this.scope !== this.preferences.key()) this.reset(); }),
      bus.on('room:changed', () => this.reset()),
      bus.on('room:synced', () => this.synced()), bus.on('room:ready', () => this.synced()),
      bus.on('user:joined', data => this.member(data.user?.id, data.username, true, data.silent)),
      bus.on('user:quit', data => this.member(data.userId, data.username, false, data.silent))
    ];
    this.attention = () => {
      if (this.viewing()) {
        this.unread = 0;
        if (this.banner.kindName === 'message' && this.preferences.read().messageNotice !== 'always'
          && !this.banner.node?.contains(document.activeElement)) this.banner.dismiss();
      }
      this.renderUnread();
      this.delivery.announce();
      void this.ui.pushNotifications?.roomAttention();
    };
    for (const event of ['focus', 'blur']) window.addEventListener(event, this.attention);
    document.addEventListener('visibilitychange', this.attention);
    document.addEventListener('focusin', this.attention);
    this.storageChanged = event => {
      if (event.key !== null && event.key !== this.preferences.key()) return;
      this.preferences.invalidate(event.key); this.settingsChanged(); this.view.refresh();
    };
    window.addEventListener('storage', this.storageChanged);
  }
  viewing() {
    return !document.hidden && document.hasFocus() && this.ui.isAtBottom
      && !this.ui.elements.main?.classList.contains('tool-view')
      && !this.ui.elements.main?.classList.contains('dm-view') && !this.ui.elements.main?.classList.contains('friends-view') && !document.querySelector('dialog[open]');
  }
  reasons(message, lookup) {
    return this.classifier.classify(message, this.ui.currentUser,
      lookup || (ts => this.ui.messages.find(item => Number(item.replyKey || item.timestamp) === ts)));
  }
  paused(prefs = this.preferences.read()) { return prefs.pausedUntil > Date.now(); }
  reset() {
    this.ready = false; this.generation++;
    for (const transition of this.transitions.values()) clearTimeout(transition.timer);
    this.transitions.clear(); this.presence.clear();
    this.sounds.stop(); this.dismiss();
    const scope = this.preferences.key();
    if (scope !== this.scope) {
      this.scope = scope; this.seen.clear(); this.recent = []; this.unread = 0;
      this.renderUnread(); this.view.refresh();
    }
    this.delivery.announce();
  }
  synced() {
    this.scope = this.preferences.key(); this.ready = true;
    for (const entry of this.ui.roster) if (entry.profile?.id) this.presence.set(entry.profile.id, true);
    this.delivery.announce();
  }
  settingsChanged() {
    this.generation++; this.sounds.stop(); this.dismiss();
    for (const transition of this.transitions.values()) clearTimeout(transition.timer);
    this.transitions.clear();
    this.presence = new Map(this.ui.roster.filter(entry => entry.profile?.id).map(entry => [entry.profile.id, true]));
    this.delivery.announce();
  }
  get unread() { return this.count || 0; }
  set unread(value) { this.count = value; if (!value) this.unreadMessages.clear(); }
  revised(message) {
    const gone = message.recalled || message.unverified;
    const ts = message.timestamp, banner = this.banner;
    if (gone && this.unreadMessages.delete(ts)) {
      this.unread = Math.max(0, this.unread - 1);
      const position = this.ui.readingPosition;
      if (position?.firstUnread?.timestamp === ts) position.firstUnread = this.unreadMessages.values().next().value || null;
      this.renderUnread();
    }
    if (banner.message?.timestamp !== ts) return;
    if (gone || !this.reasons(message).includes(banner.kindName)) { banner.dismiss(); return; }
    clearTimeout(banner.liveTimer); banner.live.textContent = '';
    banner.message = message; banner.summary.textContent = banner.preview(message);
  }
  receive(data) {
    if (data.recalled || data.unverified) return;
    if (!this.ready || !this.ui.mentionsReady || data.isNako || data.repeated
        || this.ui.messageFolds?.repeated({ timestamp: data.timestamp, seq: data.seq })) return;
    const message = { text: data.message, profile: data.user, sender: data.sender, timestamp: data.timestamp, user: data.name };
    const reasons = this.reasons(message);
    if (!reasons.length || this.seen.has(data.timestamp)) return;
    this.seen.add(data.timestamp);
    if (this.seen.size > 2000) this.seen.delete(this.seen.values().next().value);
    if (!this.viewing()) {
      this.unreadMessages.set(data.timestamp, { timestamp: data.timestamp, seq: data.seq });
      this.unread++;
      this.ui.readingPosition?.receive(data);
      this.renderUnread();
    }
    const prefs = this.preferences.read();
    if (this.paused(prefs)) return;
    const important = reasons.filter(kind => kind !== 'message');
    const notice = important.find(kind => prefs[`${kind}Notice`]);
    const readingChat = this.ui.readingPosition?.visible() && !document.hidden && document.hasFocus()
      && !document.querySelector('dialog[open]');
    if (notice) this.notice(`${data.name} ${notice === 'reply' ? '回复了你' : notice === 'everyone' ? '提及了所有人' : '提到了你'}`, message, notice);
    else if (!important.length && (prefs.messageNotice === 'always' || (prefs.messageNotice === 'away' && !this.viewing() && !readingChat))) {
      this.notice(`${data.name} 发来新消息`, message, 'message');
    }
    this.sound(reasons, `message:${data.timestamp}`, prefs);
  }
  sound(reasons, key, prefs) {
    if (!prefs.sound || prefs.volume <= 0 || this.paused(prefs)) return;
    // A disabled personal/group alert must not ring as an ordinary message.
    const specific = reasons.filter(kind => kind !== 'message');
    const candidates = specific.length ? specific : reasons;
    const scope = this.preferences.key(), generation = this.generation;
    const eligible = kind => {
      const away = !this.delivery.viewing(scope);
      if (prefs.awayOnly && !away) return false;
      if (kind === 'message') return prefs.message === 'always' || (prefs.message === 'away' && away);
      return prefs[`${kind}Sound`] === true;
    };
    if (!candidates.some(eligible)) return;
    void this.delivery.deliver(`${scope}:${key}`, async () => {
      if (generation !== this.generation || !this.ready) return false;
      const kind = candidates.find(eligible);
      if (!kind) return false;
      const now = Date.now(), priority = kind === 'mention' || kind === 'reply' ? 2 : 1;
      if (now - this.lastSound < (priority === 2 ? 1000 : 2000) && priority <= this.lastPriority) return true;
      const previousTime = this.lastSound, previousPriority = this.lastPriority;
      this.lastSound = now; this.lastPriority = priority;
      // Blocked notification sounds expire here; never replay a backlog on tap.
      const played = await this.sounds.play(kind === 'everyone' ? 'message' : kind, prefs.volume);
      if (!played && this.lastSound === now) { this.lastSound = previousTime; this.lastPriority = previousPriority; }
      return played;
    });
  }
  member(id, name, online, silent = false) {
    if (!id || id === this.ui.currentUser?.id || !this.ready) return;
    const previous = this.presence.get(id) === true;
    const pending = this.transitions.get(id);
    if (silent) {
      if (pending) clearTimeout(pending.timer);
      this.transitions.delete(id);
      this.presence.set(id, online);
      return;
    }
    if (pending?.online === online) return;
    if (pending) { clearTimeout(pending.timer); this.transitions.delete(id); }
    if (previous === online) return;
    const generation = this.generation;
    const transition = { online, timer: setTimeout(() => {
      this.transitions.delete(id);
      if (generation !== this.generation || !this.ready) return;
      this.presence.set(id, online);
      const prefs = this.preferences.read(), kind = online ? 'online' : 'offline';
      const follow = prefs.followed[id];
      if (prefs.presence === 'off' || (prefs.presence === 'followed' && !follow?.[kind]) || this.paused(prefs)) return;
      const text = `${name} ${online ? '进入了' : '离开了'}这个聊天室`;
      this.recent.unshift({ text, id, at: Date.now(), kind }); this.recent.length = Math.min(this.recent.length, 40);
      if (prefs[`${kind}Notice`]) this.notice(text, null, kind);
      this.view.refreshActivity();
      // The identity transition is shared across tabs; wall-clock timestamps aren't.
      this.sound([kind], `presence:${id}:${kind}`, prefs);
    }, online ? 2000 : 15000) };
    this.transitions.set(id, transition);
  }
  dismiss() { this.ui.clearNotices?.(); this.banner.dismiss(); }
  notice(text, message, kind) {
    if (kind === 'mention' || kind === 'everyone' || kind === 'reply') {
      this.banner.dismiss();
      const data = { name: message.user, message: message.text, timestamp: message.timestamp, user: message.profile,
        noticeLabel: kind === 'everyone' ? '全体提及' : null };
      if (kind === 'reply') this.ui.showReplyNotice(data);
      else this.ui.showMentionNotice(data);
    } else this.banner.show(text, message, kind);
  }
  jump(message) {
    if (this.ui.directMessageView?.close(false, () => this.jump(message)) === false) return;
    this.ui.sidebarFeatures?.close(false);
    const target = this.ui.messageIndex.get(Number(message.timestamp));
    if (!target) { this.ui.sidebarFeatures?.open('inbox'); return; }
    if (this.ui.sidebarFeatures && this.reasons(message).some(kind => kind !== 'message')) {
      const key = SidebarHelpers.messageKey(message);
      this.ui.sidebarFeatures.saveRead(read => { read[key] = true; });
    }
    this.ui.messageFolds?.reveal(target);
    target.scrollIntoView({ block: 'center' }); target.tabIndex = -1; target.focus({ preventScroll: true });
  }
  renderUnread() {
    if (!this.unreadButton && this.ui.elements.main) {
      this.unreadButton = document.createElement('button'); this.unreadButton.type = 'button';
      this.unreadButton.className = 'chat-unread';
      this.unreadButton.setAttribute('aria-controls', this.ui.elements.chatlog.id);
      this.unreadLabel = document.createElement('span');
      this.unreadButton.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 5v14m-5-5 5 5 5-5"/></svg>';
      this.unreadButton.prepend(this.unreadLabel);
      this.unreadButton.addEventListener('click', () => {
        if (this.ui.directMessageView?.close(false, () => this.unreadButton.click()) === false) return;
        this.ui.sidebarFeatures?.close(false);
        this.ui.readingPosition?.latest();
        const log = this.ui.elements.chatlog;
        log.scrollTop = log.scrollHeight; this.ui.isAtBottom = true; this.unread = 0;
        this.ui.updateUserActivityTime();
        this.renderUnread(); this.delivery.announce(); this.ui.elements.chatInput?.focus({ preventScroll: true });
      });
      // Anchor above the composer so multiline drafts never sit under the button.
      const container = this.ui.elements.chatInput?.closest('.input-area') || this.ui.elements.main;
      container.append(this.unreadButton);
    }
    if (this.unreadButton) {
      const log = this.ui.elements.chatlog;
      const atBottom = this.ui.isAtBottom || log.scrollHeight - log.scrollTop - log.clientHeight < this.ui.scrollThreshold;
      this.unreadButton.hidden = atBottom;
      this.unreadLabel.textContent = '跳到最新消息';
    }
    this.ui.readingPosition?.render();
  }
  destroy() {
    this.ui.readingPosition?.destroy();
    this.reset(); this.delivery.destroy(); this.view.destroy(); this.unreadButton?.remove();
    for (const unsubscribe of this.off) unsubscribe();
    for (const event of ['focus', 'blur']) window.removeEventListener(event, this.attention);
    document.removeEventListener('visibilitychange', this.attention);
    document.removeEventListener('focusin', this.attention);
    window.removeEventListener('storage', this.storageChanged);
  }
}
