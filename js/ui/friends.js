/* SPDX-License-Identifier: AGPL-3.0-only */
class FriendsView {
  constructor(ui, manager) {
    this.ui = ui; this.manager = manager; this.tab = 'friends'; this.searchVersion = 0; this.pageVersion = 0;
    this.ensurePanel();
    this.off = [ui.eventBus.on('friends:updated', () => {
      const id = manager.user?.id;
      if (this.accountId && this.accountId !== id) {
        this.card.dialog?.close(); this.ui.profileUI.dialog?.close();
        this.searchVersion++; this.pageVersion++; this.query = '';
      }
      this.accountId = id;
      if (!this.panel.hidden && (!manager.user || this.guestView)) this.buildPage();
    }), ui.eventBus.on('session:updated', () => {
      if (this.sharedProfile && this.sharedDialog === this.ui.profileUI.dialog && this.sharedAccountId !== this.ui.currentUser?.id) {
        this.ui.profileUI.open(this.sharedProfile, { resolved: true }); this.sharedDialog = this.ui.profileUI.dialog; this.sharedAccountId = this.ui.currentUser?.id;
      } else void this.openSharedProfile();
    })];
    this.resume = () => { if (!document.hidden && !this.panel.hidden && manager.user) void this.load(); };
    window.addEventListener('focus', this.resume);
    this.navigation = event => {
      if (event.target.closest('#navigation-chat, #navigation-channel, #navigation-mentions')) this.close(false);
    };
    document.addEventListener('click', this.navigation, true);
    this.returnToChat = () => this.close(false);
    document.addEventListener('reply-jump', this.returnToChat, true);
    this.card = new ProfileCardView(ui, manager, this);
    const target = new URL(location.href).searchParams.get('profile');
    try {
      if (target?.startsWith('sekai:') && target.length <= 134) sessionStorage.setItem('nightcord-shared-profile', target);
      this.sharedId = target || sessionStorage.getItem('nightcord-shared-profile');
    } catch { this.sharedId = target; }
    this.sharedTimer = setTimeout(() => { void this.openSharedProfile(); }, 0);
  }
  element(tag, className, text) {
    const node = document.createElement(tag); node.className = className;
    if (text !== undefined) node.textContent = text; return node;
  }
  button(text, action, primary = false) {
    const node = this.element('button', 'social-button' + (primary ? ' social-button--primary' : ''), text);
    node.type = 'button'; node.addEventListener('click', action); return node;
  }
  modal(title, className = '') {
    const dialog = this.element('dialog', 'sekai-modal user-profile-dialog social-dialog ' + className);
    const previous = document.activeElement;
    const header = this.element('header', 'social-header');
    const heading = this.element('h2', '', title); heading.id = 'social-title-' + crypto.randomUUID();
    dialog.setAttribute('aria-labelledby', heading.id);
    const close = this.button('×', () => dialog.close()); close.className = 'social-close'; close.setAttribute('aria-label', '关闭' + title);
    header.append(heading, close); dialog.append(header);
    dialog.addEventListener('close', () => { dialog.remove(); if (previous?.isConnected) previous.focus(); }, { once: true });
    document.body.append(dialog); return dialog;
  }
  ensurePanel() {
    this.panel = this.element('section', 'friends-panel'); this.panel.id = 'friends-page'; this.panel.hidden = true;
    this.panel.setAttribute('aria-labelledby', 'friends-title');
    const header = this.element('header', 'chat-header friends-header');
    const menu = this.button('', () => {}); menu.className = 'tools-menu';
    menu.setAttribute('aria-label', '打开导航'); menu.setAttribute('aria-controls', 'member-sidebar'); menu.setAttribute('aria-expanded', 'false');
    const menuIcon = document.querySelector('.sidebar-toggle svg')?.cloneNode(true); if (menuIcon) menu.append(menuIcon);
    this.nav = document.querySelector('#navigation-friends');
    const icon = this.nav?.querySelector('svg')?.cloneNode(true);
    this.title = this.element('h1', '', '好友'); this.title.id = 'friends-title'; this.title.tabIndex = -1;
    this.share = this.button('我的个人资料卡', () => this.card.open(this.manager.user)); this.share.classList.add('friends-share');
    const back = this.button('返回聊天', () => document.querySelector('#navigation-chat')?.click()); back.className = 'friends-back';
    header.append(menu); if (icon) header.append(icon); header.append(this.title, this.share, back);
    this.body = this.element('div', 'friends-body'); this.content = this.element('div', 'friends-content'); this.body.append(this.content);
    this.panel.append(header, this.body); this.ui.elements.main.append(this.panel);
    this.openFromNav = () => this.open(); this.nav?.addEventListener('click', this.openFromNav);
    this.panel.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || this.ui.isNavigationDrawerOpen?.() || document.querySelector('dialog[open]')) return;
      event.preventDefault(); this.close();
    });
  }
  async openSharedProfile() {
    const id = this.sharedId;
    if (!id || this.openingShared || this.destroyed) return;
    const gen = this.manager.generation;
    this.openingShared = true;
    try {
      const { profile } = await this.manager.profile(id);
      if (this.destroyed) return;
      this.sharedId = null;
      try { sessionStorage.removeItem('nightcord-shared-profile'); } catch {}
      this.ui.profileUI.open(profile, { resolved: true });
      this.sharedProfile = profile; this.sharedDialog = this.ui.profileUI.dialog;
      this.sharedAccountId = this.ui.currentUser?.id;
    } catch (error) {
      if (error.code !== 'stale_session' && error.name !== 'AbortError') this.ui.showError(error.message);
    } finally {
      this.openingShared = false;
      if (gen !== this.manager.generation && this.sharedId && !this.destroyed) void this.openSharedProfile();
    }
  }
  open(tab = this.tab) {
    if (this.ui.directMessageView?.close(false, () => this.open(tab)) === false) return;
    this.ui.sidebarFeatures?.close(false);
    this.ui.readingPosition?.leave();
    if (this.panel.hidden) {
      this.returnFocus = document.activeElement; this.scrollTop = this.ui.elements.chatlog.scrollTop;
      this.previousNav = document.querySelector('.navigation-item[aria-current="page"]');
      this.previousRooms = this.ui.elements.main.classList.contains('rooms-view');
    }
    this.ui.elements.main.classList.remove('rooms-view');
    this.ui.closeMentionPicker?.({ restoreFocus: false }); this.ui.closeNavigationDrawer?.(); this.ui.autocomplete?.hideList();
    for (const node of document.querySelectorAll('.navigation-item[aria-current="page"], .navigation-item.is-active')) {
      node.removeAttribute('aria-current'); node.classList.remove('is-active');
    }
    this.ui.elements.main.classList.add('friends-view'); this.panel.hidden = false;
    this.nav?.setAttribute('aria-current', 'page'); this.nav?.classList.add('is-active');
    this.tab = tab; this.buildPage();
    (this.tab === 'search' && this.manager.user ? this.content.querySelector('input') : this.title)?.focus();
  }
  close(restore = true) {
    if (this.panel.hidden) return;
    this.pageVersion++; this.searchVersion++; this.panel.hidden = true;
    this.ui.elements.main.classList.remove('friends-view'); this.nav?.removeAttribute('aria-current'); this.nav?.classList.remove('is-active');
    if (restore && this.previousRooms) this.ui.elements.main.classList.add('rooms-view');
    else if (this.previousRooms) {
      const rooms = document.querySelector('#managed-rooms'); if (rooms) rooms.hidden = true;
    }
    const nav = restore && this.previousNav?.isConnected ? this.previousNav : document.querySelector('#navigation-chat');
    nav?.setAttribute('aria-current', 'page');
    this.ui.elements.chatlog.scrollTop = this.scrollTop || 0; this.ui.readingPosition?.open();
    if (restore) {
      const target = this.returnFocus?.getClientRects().length ? this.returnFocus : this.nav?.getClientRects().length ? this.nav : document.querySelector('.sidebar-toggle');
      target?.focus({ preventScroll: true });
    }
  }
  buildPage() {
    this.pageVersion++; this.searchVersion++; this.content.replaceChildren(); this.body.scrollTop = 0;
    this.guestView = !this.manager.user;
    this.share.hidden = !this.manager.user;
    const intro = this.element('div', 'friends-intro');
    intro.append(this.element('h2', '', '好友'), this.element('p', 'social-muted', '管理您的好友、处理好友请求，或通过 SEKAI ID、用户名或昵称查找用户。'));
    this.content.append(intro);
    if (!this.manager.user) {
      this.content.append(this.element('p', 'social-empty', '登录 SEKAI Pass 即可添加好友、管理好友请求并分享您的个人资料卡。'),
        this.button('使用 SEKAI Pass 登录', () => this.ui.sekaiPassLoginCallback?.(), true));
      return;
    }
    const tab = this.tab;
    const tabs = this.element('nav', 'social-tabs'); tabs.setAttribute('aria-label', '好友分类');
    for (const [value, label] of [['friends', '我的好友'], ['requests', '好友请求'], ['search', '添加好友']]) {
      const button = this.button(label, () => this.open(value)); button.setAttribute('aria-pressed', String(tab === value)); tabs.append(button);
    }
    this.content.append(tabs);
    this.status = this.element('p', 'social-status'); this.status.setAttribute('role', 'status');
    this.results = this.element('div', 'social-results');
    if (tab === 'search') {
      const form = this.element('form', 'social-search');
      const label = this.element('label', '', 'SEKAI ID、用户名或昵称'); label.htmlFor = 'friend-query';
      const line = this.element('div', 'social-search-line');
      const input = this.element('input', 'social-input'); input.id = 'friend-query'; input.type = 'search'; input.maxLength = 134;
      input.placeholder = '输入 ID 或 @用户名'; input.autocomplete = 'off';
      input.value = this.query || '';
      const submit = this.button('搜索', () => {} , true); submit.type = 'submit';
      line.append(input, submit); form.append(label, line);
      form.addEventListener('submit', e => { e.preventDefault(); void this.search(input.value); });
      input.addEventListener('input', () => { this.query = input.value; this.searchVersion++; this.results.replaceChildren(); this.status.textContent = ''; });
      this.content.append(form);
      this.status.textContent = '您可以搜索曾登录过 Nightcord 的账号。若有多个账号重名，请核对用户名及 ID。';
    } else {
      this.content.append(this.button('刷新列表', () => this.load()));
    }
    this.content.append(this.status, this.results);
    if (tab !== 'search') void this.load(); else if (this.query?.trim()) void this.search(this.query);
  }
  async load() {
    const page = this.pageVersion, gen = this.manager.generation;
    if (this.panel.hidden || this.tab === 'search' || !this.manager.user) return;
    this.status.textContent = '加载中……';
    try {
      await this.manager.refresh();
      if (this.panel.hidden || this.pageVersion !== page || gen !== this.manager.generation) return;
      const people = this.manager.people.filter(p => this.tab === 'friends' ? p.state === 'friends' : p.state !== 'friends');
      this.render(people);
      this.status.textContent = people.length ? (this.tab === 'friends' ? `${people.length} 位好友` : `${people.length} 条待处理或已发送的请求`)
        : this.tab === 'friends' ? '暂无好友。前往“添加好友”页面输入 ID 或用户名，或分享您自己的个人资料卡。' : '目前暂无好友请求。';
    } catch (error) { if (!this.panel.hidden && this.pageVersion === page && gen === this.manager.generation) this.status.textContent = error.message; }
  }
  async search(query) {
    const page = this.pageVersion, version = ++this.searchVersion, gen = this.manager.generation;
    if (!query.trim()) { this.status.textContent = '请输入 SEKAI ID、用户名或昵称。'; return; }
    this.status.textContent = '搜索中……'; this.results.replaceChildren();
    try {
      const result = await this.manager.search(query);
      if (this.panel.hidden || page !== this.pageVersion || version !== this.searchVersion || gen !== this.manager.generation) return;
      this.render(result.people);
      this.status.textContent = result.people.length ? result.more ? '仅显示前 20 位用户。您可以输入完整 ID 或更精确的用户名，以缩小搜索范围。' : `找到 ${result.people.length} 位用户`
        : '未找到该用户。请尝试输入完整的 SEKAI ID，或确认对方是否曾登录过 Nightcord。';
    } catch (error) { if (!this.panel.hidden && page === this.pageVersion && version === this.searchVersion && gen === this.manager.generation) this.status.textContent = error.message; }
  }
  render(people) {
    this.results.replaceChildren();
    for (const person of people) {
      const p = person.profile, row = this.element('article', 'social-person'); row.dataset.personId = p.id;
      const info = this.button('', () => this.ui.profileUI.open(p, { resolved: true })); info.className = 'social-person-info';
      const avatar = this.element('span', 'avatar social-avatar', (p.displayName || '?').slice(0, 1)); this.ui.profileUI.avatar(avatar, p);
      const text = this.element('span', 'social-person-text');
      text.append(this.element('strong', '', p.displayName), this.element('span', 'social-muted', p.username ? '@' + p.username : 'SEKAI Pass 用户'), this.element('code', 'social-id', p.id));
      info.append(avatar, text);
      const actions = this.element('div', 'social-person-actions'); this.controls(actions, person);
      row.append(info, actions); this.results.append(row);
    }
  }
  controls(root, person) {
    root.replaceChildren();
    const status = this.element('p', 'social-action-status'); status.setAttribute('role', 'status');
    const command = (label, action, primary = false) => this.button(label, async event => {
      const gen = this.manager.generation;
      const buttons = [...root.querySelectorAll('button')]; buttons.forEach(b => { b.disabled = true; });
      status.textContent = '处理中……';
      try {
        const result = await this.manager.act(person, action);
        if (!root.isConnected || gen !== this.manager.generation) return;
        Object.assign(person, result); this.controls(root, person);
      } catch (error) { if (root.isConnected && gen === this.manager.generation) status.textContent = error.message; }
      finally { buttons.forEach(b => { b.disabled = false; }); }
    }, primary);
    if (!this.manager.user) {
      root.append(this.button('登录后即可添加好友', () => {
        try { sessionStorage.setItem('nightcord-shared-profile', person.profile.id); } catch {}
        this.ui.sekaiPassLoginCallback?.();
      }, true));
    } else if (person.state === 'friends') {
      root.append(this.element('span', 'social-muted', '已是好友'));
      if (person.canMessage !== false && this.ui.directMessages?.mode !== 'off') root.append(this.button('发送私信', () => {
        this.ui.profileUI.dialog?.close(); this.close(false); void this.ui.directMessageView.start(person.profile, 'friend');
      }, true));
      const remove = this.button('删除好友', () => { remove.replaceWith(command('确认删除', 'remove')); }); root.append(remove);
    } else if (person.state === 'incoming') {
      root.append(this.element('span', 'social-muted', '对方想加您为好友'), command('接受', 'accept', true), command('拒绝', 'decline'));
    } else if (person.state === 'outgoing') {
      root.append(this.element('span', 'social-muted', '请求已发送，等待对方确认'), command('取消请求', 'cancel'));
    } else root.append(command('添加好友', 'request', true));
    root.append(status);
  }
  async profileActions(root, profile, canMessage = true) {
    const gen = this.manager.generation;
    root.textContent = '正在获取好友状态……';
    try {
      const relation = this.manager.user ? await this.manager.relationship(profile.id) : { state: 'none' };
      if (!root.isConnected || gen !== this.manager.generation) return;
      this.controls(root, { profile, ...relation, canMessage });
    } catch (error) {
      if (!root.isConnected || gen !== this.manager.generation) return;
      root.replaceChildren(this.element('p', 'social-muted', error.message), this.button('重试', () => this.profileActions(root, profile, canMessage)));
    }
  }
  destroy() {
    this.destroyed = true; clearTimeout(this.sharedTimer);
    this.off.forEach(off => off()); window.removeEventListener('focus', this.resume);
    document.removeEventListener('click', this.navigation, true); document.removeEventListener('reply-jump', this.returnToChat, true);
    this.nav?.removeEventListener('click', this.openFromNav); this.close(false); this.panel.remove(); this.card.dialog?.close();
  }
}
