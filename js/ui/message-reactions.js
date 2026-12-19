/* SPDX-License-Identifier: AGPL-3.0-only */
/** MessageReactions: single-per-user emoji reactions across public and managed rooms. */
class MessageReactions {
  static STORAGE_KEY = 'nightcord-recent-reactions';
  static DEFAULT_FREQUENT = [
    'japanese_congratulations_button', 'distorted_face',
    '+1', 'heart', 'joy', 'tada', 'sob',
    'sparkles', 'fire', 'clap', 'eyes', 'folded_hands', 'thinking', 'open_mouth', '100',
  ];
  static CATEGORY_ORDER = [
    'smileys_&_emotion', 'people_&_body', 'animals_&_nature',
    'food_&_drink', 'travel_&_places', 'activities', 'objects',
    'symbols', 'flags', 'bilibili', 'lark', 'rednote', 'tieba',
  ];
  static CATEGORY_LABELS = {
    frequent: '常用',
    'smileys_&_emotion': '表情',
    'people_&_body': '人物',
    'animals_&_nature': '自然',
    'food_&_drink': '食物',
    'travel_&_places': '地点',
    activities: '活动',
    objects: '物品',
    symbols: '符号',
    flags: '旗帜',
    bilibili: '哔哩哔哩',
    lark: '飞书',
    rednote: '小红书',
    tieba: '贴吧',
  };

  constructor(ui, chat) {
    this.ui = ui;
    this.chat = chat;
    this.inFlight = new Map();
    this.nonces = new Map();
    this.activeCategory = 'frequent';
    this.dialog = null;
    this.dialogMeta = null;

    for (const event of ['room:changed', 'room:left', 'chat:cleared']) {
      ui.eventBus.on(event, () => {
        this.closeDialog(false);
        this.inFlight.clear();
        this.nonces.clear();
      });
    }
    ui.eventBus.on('session:updated', () => {
      if (this.ui.messages?.length) {
        for (const msg of this.ui.messages) {
          if (msg.reactions?.length) this.syncMessage(msg);
        }
      }
    });
  }

  el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  icon(name) {
    const paths = {
      react: 'M22 11v1a10 10 0 1 1-9-10M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01M16 5h6M19 2v6',
      plus: 'M12 5v14M5 12h14',
      users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 7a4 4 0 1 0 0 8 4 4 0 0 0 0-8M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
      close: 'M18 6 6 18M6 6l12 12',
    };
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', paths[name]);
    path.setAttribute('stroke-width', '1.8');
    svg.append(path);
    return svg;
  }

  targetOf(msg) {
    return msg?.seq || msg?.timestamp || 0;
  }

  scopeKey(msg) {
    return JSON.stringify([msg?.seq ? 'managed' : 'public', this.ui.currentRoom || '', this.targetOf(msg)]);
  }

  isAuthenticated() {
    return !!(this.ui.currentUser?.authenticated && this.ui.currentUser?.id?.startsWith('sekai:'));
  }

  canReact(msg) {
    if (!msg || msg.user === '系统' || msg.recalled || msg.unverified || msg.delivery || msg.isStreaming || msg.localNakoMessageId) return false;
    if (!this.targetOf(msg) || !this.isAuthenticated()) return false;
    if (this.ui.managedChat) return this.ui.managedChat.writable();
    return true;
  }

  isOnline(msg) {
    if (this.ui.managedChat) return this.ui.managedChat.writable();
    return !!this.chat?.wsManager?.ready;
  }

  loadRecent() {
    try {
      const parsed = JSON.parse(localStorage.getItem(MessageReactions.STORAGE_KEY) || '[]');
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(code => typeof code === 'string' && this.ui.emojiService?.resolve(code));
    } catch { return []; }
  }

  rememberRecent(shortcode) {
    const resolved = this.ui.emojiService?.resolve(shortcode)?.shortcode;
    if (!resolved) return;
    const list = [resolved, ...this.loadRecent().filter(code => code !== resolved)].slice(0, 18);
    try { localStorage.setItem(MessageReactions.STORAGE_KEY, JSON.stringify(list)); } catch {}
  }

  getFrequentShortcodes() {
    const service = this.ui.emojiService;
    const raw = [...this.loadRecent(), ...MessageReactions.DEFAULT_FREQUENT];
    const seen = new Set();
    const out = [];
    for (const code of raw) {
      const entry = service?.resolve(code);
      const canonical = entry ? entry.shortcode : code;
      if (seen.has(canonical)) continue;
      if (service && !entry) continue;
      seen.add(canonical);
      out.push(canonical);
    }
    return out;
  }

  getQuickShortcodes(limit = 6) {
    return this.getFrequentShortcodes().slice(0, limit);
  }

  currentReactionOf(msg, userId = this.ui.currentUser?.id) {
    if (!userId || !Array.isArray(msg?.reactions)) return null;
    const found = msg.reactions.find(group => group.users?.some(user => user.id === userId));
    return found?.emoji || null;
  }

  displayNameFor(user) {
    if (!user) return '';
    if (user.id && user.id === this.ui.currentUser?.id) return this.ui.currentUser.displayName || user.name || '你';
    const live = user.id && (this.ui.roomMembers?.get(user.id) || this.ui.storage?.getKnownProfile?.(user.id));
    return live?.displayName || user.name || '成员';
  }

  profileFor(user) {
    if (!user?.id) return null;
    if (user.id === this.ui.currentUser?.id) return this.ui.currentUser;
    return this.ui.roomMembers?.get(user.id) || this.ui.storage?.getKnownProfile?.(user.id) || null;
  }

  emojiImage(shortcode, size = 18) {
    const entry = this.ui.emojiService?.resolve(shortcode);
    if (!entry) {
      const fallback = this.el('span', 'reaction-emoji-fallback', `:${shortcode}:`);
      return fallback;
    }
    const img = this.el('img', 'reaction-emoji-img');
    img.src = entry.url;
    img.alt = '';
    img.width = size;
    img.height = size;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.draggable = false;
    img.setAttribute('aria-hidden', 'true');
    img.addEventListener('error', () => {
      img.replaceWith(this.el('span', 'reaction-emoji-fallback', entry.unicode || `:${entry.shortcode}:`));
    }, { once: true });
    return img;
  }

  decorate(msg, row, contentDiv) {
    if (!msg || msg.user === '系统' || msg.recalled || msg.unverified || msg.delivery || msg.isStreaming || msg.localNakoMessageId) return;
    if (this.canReact(msg)) {
      const btn = this.el('button', 'message-action message-react-btn');
      btn.type = 'button';
      btn.title = '添加回应';
      btn.setAttribute('aria-label', '添加回应');
      btn.setAttribute('aria-haspopup', 'dialog');
      btn.append(this.icon('react'));
      btn.addEventListener('click', event => {
        event.stopPropagation();
        row.classList.remove('is-reply-selected');
        this.openPicker(msg, btn);
      });
      row.append(btn);
    }
    this.renderStrip(msg, contentDiv);
  }

  renderStrip(msg, contentDiv) {
    const existing = contentDiv.querySelector(':scope > .message-reactions');
    const groups = Array.isArray(msg.reactions) ? msg.reactions.filter(g => g && g.count > 0) : [];
    if (!groups.length || msg.recalled || msg.unverified) {
      existing?.remove();
      return;
    }
    const focused = existing?.contains(document.activeElement) ? document.activeElement.dataset.emoji || document.activeElement.dataset.action : null;
    const strip = existing || this.el('div', 'message-reactions');
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', '表情回应');
    strip.replaceChildren();

    const canToggle = this.canReact(msg);
    const myId = this.isAuthenticated() ? this.ui.currentUser.id : null;

    for (const group of groups) {
      const active = !!(myId && group.users?.some(u => u.id === myId));
      const chip = this.el('button', 'reaction-chip' + (active ? ' is-active' : ''));
      chip.type = 'button';
      chip.dataset.emoji = group.emoji;
      chip.setAttribute('aria-pressed', String(active));
      const names = (group.users || []).map(u => this.displayNameFor(u));
      const preview = names.length <= 4 ? names.join('、') : `${names.slice(0, 4).join('、')} 等 ${group.count} 人`;
      chip.title = `${preview} 贴了 :${group.emoji}:`;
      chip.setAttribute('aria-label', `${group.emoji}，${group.count} 人回应${active ? '，你已贴此表情' : ''}`);
      chip.append(this.emojiImage(group.emoji, 18), this.el('span', 'reaction-count', String(group.count)));
      chip.addEventListener('click', event => {
        event.stopPropagation();
        if (this.canReact(msg)) void this.toggle(msg, group.emoji);
        else this.openDetails(msg, chip, group.emoji);
      });
      chip.addEventListener('contextmenu', event => {
        event.preventDefault();
        event.stopPropagation();
        this.openDetails(msg, chip, group.emoji);
      });
      strip.append(chip);
    }

    if (canToggle) {
      const add = this.el('button', 'reaction-chip reaction-add-btn');
      add.type = 'button';
      add.dataset.action = 'add';
      add.title = '更换或添加回应';
      add.setAttribute('aria-label', '添加回应');
      add.setAttribute('aria-haspopup', 'dialog');
      add.append(this.icon('plus'));
      add.addEventListener('click', event => {
        event.stopPropagation();
        this.openPicker(msg, add);
      });
      strip.append(add);
    }

    const total = groups.reduce((sum, g) => sum + (g.count || 0), 0);
    const who = this.el('button', 'reaction-chip reaction-who-btn');
    who.type = 'button';
    who.dataset.action = 'who';
    who.title = `查看全部 ${total} 人回应`;
    who.setAttribute('aria-label', `查看全部 ${total} 人回应`);
    who.setAttribute('aria-haspopup', 'dialog');
    who.append(this.icon('users'));
    who.addEventListener('click', event => {
      event.stopPropagation();
      this.openDetails(msg, who);
    });
    strip.append(who);

    if (!existing) contentDiv.append(strip);
    if (focused) {
      const nextFocus = strip.querySelector(`[data-emoji="${CSS.escape(focused)}"], [data-action="${CSS.escape(focused)}"]`);
      nextFocus?.focus({ preventScroll: true });
    }
  }

  syncMessage(msg) {
    const target = this.targetOf(msg);
    if (!target) return;
    const row = this.ui.messageIndex?.get(target);
    if (row && !row.classList.contains('message-deferred')) {
      const contentDiv = row.querySelector('.message-content');
      if (contentDiv) this.renderStrip(msg, contentDiv);
    }
    if (this.dialog?.open && this.dialogMeta?.key === this.scopeKey(msg)) {
      if (msg.recalled || msg.unverified) this.closeDialog(false);
      else if (this.dialogMeta.kind === 'details') this.renderDetailsBody(msg);
      else if (this.dialogMeta.kind === 'picker') this.syncPickerActive(msg);
    }
  }

  buildOptimistic(previous, emoji) {
    const me = { id: this.ui.currentUser.id, name: this.ui.currentUser.displayName || '你' };
    const groups = (Array.isArray(previous) ? previous : []).map(g => ({
      emoji: g.emoji,
      count: g.count,
      users: (g.users || []).map(u => ({ ...u })),
    }));
    let hadSame = false;
    for (const group of groups) {
      const idx = group.users.findIndex(u => u.id === me.id);
      if (idx !== -1) {
        if (group.emoji === emoji) hadSame = true;
        group.users.splice(idx, 1);
        group.count = group.users.length;
      }
    }
    const cleaned = groups.filter(g => g.count > 0);
    if (!hadSame) {
      const target = cleaned.find(g => g.emoji === emoji);
      if (target) {
        target.users.push(me);
        target.count = target.users.length;
      } else {
        cleaned.push({ emoji, count: 1, users: [me] });
      }
    }
    return { reactions: cleaned, added: !hadSame };
  }

  errorMessage(error) {
    return ({
      login_required: '请先登录 SEKAI Pass 后再贴表情。',
      auth_required: '登录状态正在刷新，请稍后再试。',
      invalid_emoji: '不支持这个表情。',
      reaction_limit: '这条消息的表情种类已达上限。',
      message_recalled: '消息已撤回，无法回应。',
      history_unavailable: '原消息已超出保留范围，无法回应。',
      room_archived: '房间已归档，无法回应。',
      rooms_read_only: '当前房间为只读模式。',
      room_capacity: '房间存储空间已满。',
      rate_limited: '操作太快了，请稍后再试。',
    })[error?.code] || error?.message || '操作未完成，请稍后重试。';
  }

  async toggle(msg, rawEmoji) {
    if (!this.isAuthenticated()) {
      this.ui.showError('请先登录 SEKAI Pass 后再贴表情。');
      return;
    }
    if (!this.canReact(msg)) return;
    if (!this.isOnline(msg)) {
      this.ui.showError('连接恢复后再试。');
      return;
    }
    const resolved = this.ui.emojiService?.resolve(rawEmoji);
    const emoji = resolved ? resolved.shortcode : rawEmoji;
    const key = this.scopeKey(msg);
    const target = this.targetOf(msg);
    const nonce = (this.nonces.get(key) || 0) + 1;
    this.nonces.set(key, nonce);

    const previous = Array.isArray(msg.reactions) ? msg.reactions : undefined;
    const optimistic = this.buildOptimistic(previous, emoji);
    if (optimistic.added) this.rememberRecent(emoji);
    if (optimistic.reactions.length) msg.reactions = optimistic.reactions;
    else delete msg.reactions;
    this.syncMessage(msg);

    const request = this.ui.managedChat
      ? this.ui.managedChat.manager.react(target, emoji)
      : this.chat.react(target, emoji);
    this.inFlight.set(key, request);
    try {
      const result = await request;
      if (this.nonces.get(key) !== nonce) return;
      if (Array.isArray(result?.reactions)) {
        if (result.reactions.length) msg.reactions = result.reactions;
        else delete msg.reactions;
        this.syncMessage(msg);
        if (!this.ui.managedChat && this.ui.storage?.updateReactions) {
          this.ui.storage.updateReactions(this.ui.currentRoom, new Map([[target, result.reactions]]));
        }
      }
    } catch (error) {
      if (this.nonces.get(key) !== nonce) return;
      if (previous?.length) msg.reactions = previous;
      else delete msg.reactions;
      this.syncMessage(msg);
      this.ui.showError(this.errorMessage(error));
    } finally {
      if (this.inFlight.get(key) === request) this.inFlight.delete(key);
    }
  }

  createMenuQuickBar(msg, closeMenu) {
    if (!this.canReact(msg)) return null;
    const bar = this.el('div', 'reaction-menu-bar');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', '快捷回应');
    const current = this.currentReactionOf(msg);
    for (const shortcode of this.getQuickShortcodes(5)) {
      const btn = this.el('button', 'reaction-quick-btn' + (current === shortcode ? ' is-active' : ''));
      btn.type = 'button';
      btn.title = `:${shortcode}:`;
      btn.setAttribute('aria-label', `贴 :${shortcode}:`);
      btn.setAttribute('aria-pressed', String(current === shortcode));
      btn.append(this.emojiImage(shortcode, 22));
      btn.addEventListener('click', event => {
        event.stopPropagation();
        closeMenu();
        void this.toggle(msg, shortcode);
      });
      bar.append(btn);
    }
    const more = this.el('button', 'reaction-quick-btn reaction-quick-more');
    more.type = 'button';
    more.title = '更多表情';
    more.setAttribute('aria-label', '更多表情');
    more.append(this.icon('plus'));
    more.addEventListener('click', event => {
      event.stopPropagation();
      const trigger = this.ui.messageIndex?.get(this.targetOf(msg))?.querySelector('.message-react-btn, .revision-more');
      closeMenu();
      this.openPicker(msg, trigger);
    });
    bar.append(more);
    return bar;
  }

  openDialog(kind, msg, title, trigger, cls) {
    this.closeDialog(false);
    const dialog = this.el('dialog', 'revision-dialog ' + cls);
    dialog.setAttribute('aria-label', title);
    const head = this.el('header', 'revision-heading');
    const close = this.el('button', 'revision-btn revision-close');
    close.type = 'button';
    close.title = '关闭';
    close.setAttribute('aria-label', '关闭');
    close.append(this.icon('close'));
    close.addEventListener('click', () => dialog.close());
    head.append(this.el('h2', '', title), close);
    dialog.append(head);

    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
        dialog.close();
      }
    });
    dialog.addEventListener('keydown', event => event.stopPropagation());
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (this.dialog === dialog) {
        const meta = this.dialogMeta;
        this.dialog = null;
        this.dialogMeta = null;
        if (meta?.restoreFocus && meta.trigger?.isConnected) meta.trigger.focus({ preventScroll: true });
      }
    });

    document.body.append(dialog);
    this.dialog = dialog;
    this.dialogMeta = { kind, key: this.scopeKey(msg), msg, trigger, restoreFocus: true };
    return dialog;
  }

  closeDialog(restoreFocus = true) {
    if (!this.dialog) return;
    if (this.dialogMeta) this.dialogMeta.restoreFocus = restoreFocus;
    this.dialog.close();
  }

  positionPopover(dialog, trigger) {
    if (!trigger || matchMedia('(max-width: 640px)').matches) return;
    const rect = trigger.getBoundingClientRect();
    const width = dialog.offsetWidth || 340;
    const height = dialog.offsetHeight || 380;
    const left = Math.max(8, Math.min(innerWidth - width - 8, rect.right - width));
    const top = Math.max(8, rect.bottom + 8 + height > innerHeight ? rect.top - height - 6 : rect.bottom + 6);
    dialog.style.setProperty('--menu-left', left + 'px');
    dialog.style.setProperty('--menu-top', top + 'px');
  }

  openPicker(msg, trigger) {
    if (!this.canReact(msg)) return;
    const emojis = this.ui.emojiService?.getEmojis() || [];
    if (!emojis.length) return;

    const dialog = this.openDialog('picker', msg, '添加回应', trigger, 'reaction-picker-dialog');
    const current = this.currentReactionOf(msg);

    const quickRow = this.el('div', 'reaction-quick-row');
    quickRow.setAttribute('role', 'group');
    quickRow.setAttribute('aria-label', '常用回应');
    for (const shortcode of this.getQuickShortcodes(6)) {
      const btn = this.el('button', 'reaction-quick-btn' + (current === shortcode ? ' is-active' : ''));
      btn.type = 'button';
      btn.dataset.emoji = shortcode;
      btn.title = `:${shortcode}:`;
      btn.setAttribute('aria-label', `贴 :${shortcode}:`);
      btn.setAttribute('aria-pressed', String(current === shortcode));
      btn.append(this.emojiImage(shortcode, 24));
      btn.addEventListener('click', () => {
        dialog.close();
        void this.toggle(msg, shortcode);
      });
      quickRow.append(btn);
    }

    const search = this.el('input', 'reaction-search');
    search.type = 'search';
    search.placeholder = '搜索表情（支持英文名、分类或直接输入 emoji）';
    search.setAttribute('aria-label', '搜索表情');
    search.autocomplete = 'off';

    const categories = ['frequent', ...MessageReactions.CATEGORY_ORDER.filter(cat => emojis.some(e => e.category === cat))];
    if (!categories.includes(this.activeCategory)) this.activeCategory = 'frequent';

    const tabsWrap = this.el('div', 'reaction-picker-tabs');
    tabsWrap.setAttribute('role', 'tablist');
    tabsWrap.setAttribute('aria-label', '表情分类');

    const grid = this.el('div', 'reaction-picker-grid');
    grid.setAttribute('role', 'tabpanel');

    const renderGrid = () => {
      const q = search.value.trim().toLowerCase();
      const normalizedQ = q.replace(/\ufe0f/g, '');
      const selected = this.currentReactionOf(msg);
      let list;
      if (q) {
        tabsWrap.hidden = true;
        list = emojis.filter(e => {
          const catLabel = (MessageReactions.CATEGORY_LABELS[e.category] || e.category).toLowerCase();
          return e.shortcode.toLowerCase().includes(q)
            || catLabel.includes(q)
            || (e.unicode && e.unicode.replace(/\ufe0f/g, '') === normalizedQ);
        }).sort((a, b) => {
          const aExact = a.unicode && a.unicode.replace(/\ufe0f/g, '') === normalizedQ;
          const bExact = b.unicode && b.unicode.replace(/\ufe0f/g, '') === normalizedQ;
          if (aExact !== bExact) return aExact ? -1 : 1;
          const aStarts = a.shortcode.toLowerCase().startsWith(q);
          const bStarts = b.shortcode.toLowerCase().startsWith(q);
          if (aStarts !== bStarts) return aStarts ? -1 : 1;
          return a.shortcode.localeCompare(b.shortcode);
        }).slice(0, 120);
      } else {
        tabsWrap.hidden = false;
        if (this.activeCategory === 'frequent') {
          list = this.getFrequentShortcodes().map(code => this.ui.emojiService.resolve(code)).filter(Boolean);
        } else {
          list = emojis.filter(e => e.category === this.activeCategory);
        }
      }

      grid.replaceChildren();
      if (!list.length) {
        grid.append(this.el('p', 'reaction-picker-empty', '没有找到匹配的表情'));
        return;
      }
      const frag = document.createDocumentFragment();
      for (const item of list) {
        const btn = this.el('button', 'reaction-grid-btn' + (selected === item.shortcode ? ' is-active' : ''));
        btn.type = 'button';
        btn.dataset.emoji = item.shortcode;
        btn.title = `:${item.shortcode}:`;
        btn.setAttribute('aria-label', `:${item.shortcode}:`);
        btn.setAttribute('aria-pressed', String(selected === item.shortcode));
        btn.append(this.emojiImage(item.shortcode, 24));
        frag.append(btn);
      }
      grid.append(frag);
      grid.scrollTop = 0;
    };

    const tabs = categories.map(cat => {
      const tab = this.el('button', 'reaction-tab' + (cat === this.activeCategory ? ' is-active' : ''),
        MessageReactions.CATEGORY_LABELS[cat] || cat.replaceAll('_', ' '));
      tab.type = 'button';
      tab.role = 'tab';
      tab.dataset.category = cat;
      tab.setAttribute('aria-selected', String(cat === this.activeCategory));
      tab.addEventListener('click', () => {
        this.activeCategory = cat;
        for (const other of tabs) {
          const on = other === tab;
          other.classList.toggle('is-active', on);
          other.setAttribute('aria-selected', String(on));
        }
        renderGrid();
      });
      tabsWrap.append(tab);
      return tab;
    });

    grid.addEventListener('click', event => {
      const btn = event.target.closest('.reaction-grid-btn');
      if (!btn?.dataset.emoji) return;
      dialog.close();
      void this.toggle(msg, btn.dataset.emoji);
    });
    search.addEventListener('input', renderGrid);

    dialog.append(quickRow, search, tabsWrap, grid);
    renderGrid();
    dialog.showModal();
    this.positionPopover(dialog, trigger);
    if (!matchMedia('(pointer: coarse)').matches) search.focus({ preventScroll: true });
  }

  syncPickerActive(msg) {
    if (!this.dialog) return;
    const current = this.currentReactionOf(msg);
    for (const btn of this.dialog.querySelectorAll('[data-emoji]')) {
      const active = btn.dataset.emoji === current;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  openDetails(msg, trigger, initialEmoji = 'all') {
    const groups = Array.isArray(msg?.reactions) ? msg.reactions.filter(g => g && g.count > 0) : [];
    if (!groups.length) return;
    const dialog = this.openDialog('details', msg, '表情回应', trigger, 'reaction-details-dialog');
    this.dialogMeta.filter = initialEmoji && groups.some(g => g.emoji === initialEmoji) ? initialEmoji : 'all';
    const body = this.el('div', 'reaction-details-body');
    dialog.append(body);
    this.dialogMeta.body = body;
    this.renderDetailsBody(msg);
    dialog.showModal();
  }

  renderDetailsBody(msg) {
    const body = this.dialogMeta?.body;
    if (!body) return;
    const groups = Array.isArray(msg?.reactions) ? msg.reactions.filter(g => g && g.count > 0) : [];
    if (!groups.length) {
      this.closeDialog(false);
      return;
    }
    let filter = this.dialogMeta.filter || 'all';
    if (filter !== 'all' && !groups.some(g => g.emoji === filter)) filter = 'all';
    this.dialogMeta.filter = filter;

    const total = groups.reduce((sum, g) => sum + g.count, 0);
    const tabs = this.el('div', 'reaction-details-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', '按表情筛选');

    const makeTab = (key, labelNode, count) => {
      const active = filter === key;
      const tab = this.el('button', 'reaction-detail-tab' + (active ? ' is-active' : ''));
      tab.type = 'button';
      tab.role = 'tab';
      tab.setAttribute('aria-selected', String(active));
      tab.append(labelNode, this.el('span', 'reaction-count', String(count)));
      tab.addEventListener('click', () => {
        this.dialogMeta.filter = key;
        this.renderDetailsBody(msg);
      });
      return tab;
    };

    tabs.append(makeTab('all', this.el('span', '', '全部'), total));
    for (const group of groups) tabs.append(makeTab(group.emoji, this.emojiImage(group.emoji, 18), group.count));

    const list = this.el('ul', 'reaction-details-list');
    const entries = filter === 'all'
      ? groups.flatMap(g => (g.users || []).map(user => ({ user, emoji: g.emoji })))
      : (groups.find(g => g.emoji === filter)?.users || []).map(user => ({ user, emoji: filter }));

    for (const { user, emoji } of entries) {
      const li = this.el('li', 'reaction-detail-item');
      const name = this.displayNameFor(user);
      const profile = this.profileFor(user);
      const fallback = this.ui.generateAvatar(name);
      const avatar = this.el('span', 'avatar ' + fallback.color, fallback.avatar);
      avatar.setAttribute('aria-hidden', 'true');
      this.ui.profileUI?.avatar(avatar, profile, fallback.avatar);
      const nameEl = this.el('span', 'reaction-detail-name', name);
      if (profile) {
        const btn = this.el('button', 'reaction-detail-person');
        btn.type = 'button';
        btn.append(avatar, nameEl);
        btn.addEventListener('click', () => {
          this.closeDialog(false);
          this.ui.profileUI?.open(profile);
        });
        li.append(btn);
      } else {
        const row = this.el('div', 'reaction-detail-person');
        row.append(avatar, nameEl);
        li.append(row);
      }
      if (filter === 'all') {
        const badge = this.el('span', 'reaction-detail-emoji');
        badge.title = `:${emoji}:`;
        badge.append(this.emojiImage(emoji, 18));
        li.append(badge);
      }
      list.append(li);
    }

    body.replaceChildren(tabs, list);
  }
}
