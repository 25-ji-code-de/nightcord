/* SPDX-License-Identifier: AGPL-3.0-only */
/** One editor across conversation types. A target is only meaningful within its scope. */
class MessageActions {
  constructor(ui, chat) {
    this.ui = ui; this.chat = chat; this.reads = new Map();
    for (const event of ['room:changed', 'room:left', 'chat:cleared']) ui.eventBus.on(event, () => {
      this.reset(false); ui.replies.selected?.clear(); this.hint?.remove();
    });
    ui.elements.chatInput.addEventListener('input', () => this.updateDraft());
    ui.eventBus.on('message:sent', () => { ui.replies.selected?.clear(); this.hint?.remove(); });
    for (const event of ['room:synced', 'rooms:updated', 'dm:updated']) ui.eventBus.on(event, () => {
      const editor = this.editor;
      if (editor?.uncertain && this.online(editor.ctx)) void this.check(editor);
    });
  }
  el(tag, cls, text) {
    const node = document.createElement(tag); node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  button(label, action, cls = 'revision-btn', icon) {
    const button = this.el('button', cls, label); button.type = 'button';
    if (icon) button.prepend(this.icon(icon));
    button.addEventListener('click', event => { event.stopPropagation(); action(button); });
    return button;
  }
  icon(name) {
    // Lucide 0.468.0, see icons/lucide-LICENSE.txt.
    const paths = {
      more: 'M5 12h.01M12 12h.01M19 12h.01',
      copy: 'M10 8h10q2 0 2 2v10q0 2-2 2H10q-2 0-2-2V10q0-2 2-2M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2',
      code: 'm18 16 4-4-4-4M6 8l-4 4 4 4M14.5 4l-5 16',
      pencil: 'M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497zM15 5l4 4',
      history: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5M12 7v5l4 2',
      recall: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
      lock: 'M5 10h14q2 0 2 2v8q0 2-2 2H5q-2 0-2-2v-8q0-2 2-2M7 10V7a5 5 0 0 1 10 0v3M13 16a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
      image: 'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2M11 9a2 2 0 1 1-4 0 2 2 0 1 1 4 0M21 15l-3.086-3.086a2 2 0 0 0-2.828 0L6 21',
      file: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7ZM14 2v4a2 2 0 0 0 2 2h4M10 9H8M16 13H8M16 17H8',
      music: 'M9 18V5l12-2v13M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0M21 16a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
      reply: 'M9 17 4 12 9 7M20 18v-2a4 4 0 0 0-4-4H4',
      role: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
      reactions: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01',
      close: 'M18 6 6 18M6 6l12 12'
    };
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path'); path.setAttribute('d', paths[name]);
    path.setAttribute('stroke-width', name === 'more' ? '3.5' : '1.8'); svg.append(path); return svg;
  }
  context(msg, dm) {
    const room = dm?.id || this.ui.currentRoom, target = msg.seq || msg.timestamp;
    const key = JSON.stringify([dm ? 'dm' : msg.seq ? 'managed' : 'public', room, target]);
    const owner = msg.senderId || msg.sender?.id || msg.profile?.id;
    const own = !!owner && owner === (dm ? this.ui.directMessages.user : this.ui.currentUser)?.id;
    return { key, msg, dm, room, target, own, version: msg.version || 0, text: msg.body ?? msg.text };
  }
  request(ctx, input) {
    const data = { target: ctx.target, ...input };
    if (ctx.dm) return this.ui.directMessages.revision(ctx.room, data);
    if (ctx.msg.seq) return this.ui.managedChat.manager.request('revision', data);
    return this.chat.revision(data);
  }
  online(ctx) {
    if (ctx.dm) return this.ui.directMessages.ready;
    return ctx.room === this.ui.currentRoom && (ctx.msg.seq ? this.ui.managedChat?.manager.ready : this.chat.wsManager.ready);
  }
  allowed(ctx) {
    const { msg, dm, own, version, text } = ctx;
    const manager = this.ui.directMessages;
    const write = own && (dm ? manager.mode === 'on' : msg.seq ? this.ui.managedChat?.writable()
      : msg.timestamp >= (this.ui.publicHistory?.oldest || 0));
    const age = Date.now() - (msg.questionAt || msg.timestamp);
    const layout = MessagePolicy.layout(msg.isRoleplay ? `[角色:${msg.user}]${text}` : text, !!dm);
    return { layout, recall: write && age < MessagePolicy.RECALL_MS,
      edit: write && age < MessagePolicy.EDIT_MS && version < MessagePolicy.EDIT_LIMIT && !msg.questionId && !msg.isNako
        && !msg.sticker && msg.kind !== 'sticker' && !layout.ai && layout.parts.join('').trim()
        && (!dm || dm.state === 'accepted') };
  }
  decorate(msg, row, body, dm) {
    const ctx = this.context(msg, dm);
    if (msg.recalled || msg.unverified) {
      const line = this.el('span', 'revision-placeholder', msg.unverified ? '消息状态待确认' : ctx.own ? '（你已撤回这条消息）' : '（此消息已撤回）');
      (dm ? body.querySelector('.dm-message-content') : body).append(line); return;
    }
    const more = this.button('', btn => this.menu(ctx, btn), dm ? 'dm-icon-button dm-message-action revision-more' : 'message-action revision-more', 'more');
    more.title = '更多'; more.setAttribute('aria-label', '更多'); more.setAttribute('aria-haspopup', 'dialog');
    (dm ? body : row).append(more); ctx.more = more;
    if (ctx.version) (body.querySelector('.message-text,.dm-message-content') || body).append(
      this.button('已编辑', btn => this.history(ctx, btn), 'revision-link revision-edited'));
    for (const chip of body.querySelectorAll('[data-reply-target],.dm-message-reply')) {
      const id = Number(chip.dataset.replyTarget || msg.replyTo);
      const target = dm ? this.ui.directMessages.messages.get(dm.id)?.find(m => m.seq === id)
        : this.ui.messages.find(m => (m.replyKey || m.timestamp) === id);
      if (target) this.quote(chip, this.context(target, dm), msg.replyVersions ? msg.replyVersions[id] : msg.replyVersion);
    }
    if (this.editor?.ctx.key === ctx.key) this.mount(this.editor, more);
  }
  label(lock) {
    if (['re','reply'].includes(lock.type)) return '回复 #' + lock.id;
    const type = ({ img:'图片', image:'图片', stamp:'贴纸', sticker:'贴纸', audio:'音频', music:'音频', file:'文件', files:'文件' })[lock.type] || '附件';
    return lock.name && lock.name !== lock.type ? lock.name : type;
  }
  attachment(lock, locked = false) {
    const icon = ({ img:'image', image:'image', stamp:'image', sticker:'image', music:'music', audio:'music',
      re:'reply', reply:'reply', role:'role' })[lock.type] || 'file';
    const chip = this.el('div', 'revision-attachment');
    const label = this.el('span', 'revision-filename', this.label(lock));
    label.title = label.textContent;
    chip.append(this.icon(icon), label);
    if (locked) {
      const badge = this.el('span', 'revision-lock');
      badge.title = icon === 'reply' ? '回复已锁定' : icon === 'role' ? '角色已锁定' : '附件已锁定';
      badge.setAttribute('role', 'img'); badge.setAttribute('aria-label', badge.title);
      badge.append(this.icon('lock')); chip.append(badge);
    }
    return chip;
  }
  author(ctx) {
    return ctx.dm ? ctx.own ? '你' : ctx.dm.peer.displayName : ctx.msg.user;
  }
  shortTime(timestamp) {
    return new Date(timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  }
  readable(text, dm) {
    if (dm) return text;
    const layout = MessagePolicy.layout(text);
    return layout.parts.map((part, i) => {
      const lock = layout.locks[i];
      const prose = MessagePolicy.tokens(part).map(token => {
        if (token.type === 'text') return token.content.replace(/\*\*(.+?)\*\*|~~(.+?)~~|`(.+?)`|\|\|(.+?)\|\|/g, '$1$2$3$4');
        if (token.sekaiType === 'mention') return this.ui.extractPlainTextForReply(token.raw);
        return token.payload ?? token.data ?? token.raw;
      }).join('');
      return prose + (lock && !['reply','re'].includes(lock.type) ? '[' + this.label(lock) + ']' : '');
    }).join('').trim();
  }
  async copy(ctx, source) {
    const { msg, dm, text } = ctx;
    const raw = msg.replyTo ? `<$SEKAI:Reply::${msg.replyTo}> ${text}` : msg.isRoleplay ? `[角色:${msg.user}]${text}` : text;
    try { await navigator.clipboard.writeText(source ? raw : msg.sticker || msg.kind === 'sticker' ? '[贴纸]' : this.readable(text, dm)); }
    catch { this.ui.showError('复制失败，请检查剪贴板权限。'); }
  }
  dialog(ctx, title, trigger, cls = '') {
    this.panel?.close();
    const dialog = this.el('dialog', 'revision-dialog ' + cls);
    dialog.setAttribute('aria-label', title); dialog.ctx = ctx;
    const head = this.el('header', 'revision-heading');
    const close = this.button('', () => dialog.close(), 'revision-btn revision-close', 'close');
    close.title = '关闭'; close.setAttribute('aria-label', close.title);
    head.append(this.el('h2', '', title), close); dialog.append(head);
    dialog.addEventListener('click', e => {
      if (e.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) dialog.close();
    });
    dialog.addEventListener('close', () => {
      dialog.remove(); clearTimeout(dialog.timer);
      if (this.panel === dialog) {
        this.panel = null;
        if (this.editor?.fields.includes(trigger) || !this.editor?.root.contains(document.activeElement)) trigger?.focus({ preventScroll: true });
      }
    });
    dialog.addEventListener('keydown', e => e.stopPropagation());
    document.body.append(dialog); this.panel = dialog; return dialog;
  }
  menu(ctx, trigger) {
    const menu = this.dialog(ctx, `${this.author(ctx)} · ${this.shortTime(ctx.msg.timestamp)}`, trigger, 'revision-menu');
    const add = (name, icon, run) => menu.append(this.button(name, () => { menu.close(); run(); }, 'revision-option ' + icon, icon));
    const { edit, recall } = this.allowed(ctx);
    if (!ctx.dm) {
      const bar = this.ui.messageReactions?.createMenuQuickBar(ctx.msg, () => menu.close());
      if (bar) menu.append(bar);
    }
    add('复制消息', 'copy', () => this.copy(ctx, false));
    add('复制消息源代码', 'code', () => this.copy(ctx, true));
    if (!ctx.dm && ctx.msg.reactions?.length) add('查看回应', 'reactions', () => this.ui.messageReactions?.openDetails(ctx.msg, trigger));
    if (edit) add('编辑消息', 'pencil', () => this.edit(ctx));
    if (ctx.version) add('查看编辑历史', 'history', () => this.history(ctx, trigger));
    if (recall) add(ctx.msg.questionId ? '撤回这组问答' : '撤回消息', 'recall', () => this.recall(ctx, trigger));
    const buttons = [...menu.querySelectorAll('.revision-option')];
    buttons[0].autofocus = true;
    menu.showModal();
    const rect = trigger.getBoundingClientRect();
    if (!matchMedia('(max-width: 640px)').matches) {
      menu.style.setProperty('--menu-left', Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, rect.right - menu.offsetWidth)) + 'px');
      menu.style.setProperty('--menu-top', Math.max(8, rect.bottom + 12 + menu.offsetHeight > innerHeight ? rect.top - menu.offsetHeight - 4 : rect.bottom + 4) + 'px');
    }
    menu.addEventListener('keydown', event => {
      if (!['ArrowUp','ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const index = buttons.indexOf(document.activeElement);
      const next = event.key === 'ArrowUp' ? (index <= 0 ? buttons.length - 1 : index - 1) : (index + 1) % buttons.length;
      buttons[next].focus();
    });
    if (edit || recall) menu.timer = setTimeout(() => menu.close(), (ctx.msg.questionAt || ctx.msg.timestamp) + (recall ? MessagePolicy.RECALL_MS : MessagePolicy.EDIT_MS) - Date.now());
  }
  error(error) {
    return ({ new_mention: '要提醒新成员，请另发一条消息。', message_too_long: '消息超过 256 字符。', empty_message: '消息不能为空',
      version_conflict: '这条消息已在其他设备修改。', operation_expired: '已超过操作时限。', edit_limit: '编辑次数已用完。',
      invalid_parts: '不能更改角色、回复、附件或调用 AI。', not_editable: '无法编辑这条消息。', message_recalled: '消息已撤回。',
      history_unavailable: '这条消息的编辑历史已不可用', room_capacity: '房间容量已满。', conversation_full: '会话容量已满。',
      rate_limited: '操作太快，请稍后重试。' })[error.code] || (error.code ? '操作未完成，请刷新后重试。' : '正在确认结果，请连接后核对。');
  }
  recall(ctx, trigger) {
    const { msg } = ctx, media = msg.sticker || msg.kind === 'sticker' || this.allowed(ctx).layout.locks.some(l => !['reply','re'].includes(l.type));
    const title = `撤回 ${this.shortTime(msg.questionAt || msg.timestamp)} 的${msg.questionId ? '整组问答' : media ? '附件消息' : '文字消息'}？`;
    const dialog = this.dialog(ctx, title, trigger, 'revision-recall');
    const status = this.el('div', 'revision-error'); status.setAttribute('role', 'status');
    const footer = this.el('footer', 'revision-footer');
    const action = msg.questionId ? '撤回这组问答' : '撤回消息';
    const confirm = this.button(action, async () => {
      confirm.disabled = true; confirm.textContent = '正在撤回…'; status.textContent = '';
      try {
        await this.request(dialog.ctx, { action: 'recall', version: dialog.ctx.version, operationId: crypto.randomUUID() });
        dialog.close();
      } catch (error) { status.textContent = this.error(error); confirm.disabled = false; confirm.textContent = action; }
    }, 'revision-btn revision-danger');
    const cancel = this.button('取消', () => dialog.close()); cancel.autofocus = true;
    footer.append(cancel, confirm);
    const detail = msg.questionId ? '提问和 AI 的回答会一起移除，其他人的发言会保留。已提交给 AI 的内容可能无法收回。'
      : '正文和全部编辑历史都会从聊天中移除。';
    const copies = media ? '已上传的源文件和他人保存的副本不会被删除。' : '其他人可能已经看过或保存了内容。';
    dialog.append(this.el('p', '', `${detail}撤回后无法恢复。\n${copies}`), status, footer); dialog.showModal();
  }
  mount(editor, more) {
    const row = more.closest('.message,.dm-message');
    const focused = editor.root.contains(document.activeElement) && document.activeElement;
    row.classList.add('revision-editing'); editor.more = more;
    row.querySelector('.message-content,.dm-message-body').append(editor.root);
    if (focused) requestAnimationFrame(() => focused.focus({ preventScroll: true }));
  }
  finish(focus = true) {
    const editor = this.editor;
    if (!editor) return;
    this.editor = null; clearInterval(editor.timer);
    editor.root.closest('.revision-editing')?.classList.remove('revision-editing');
    editor.root.remove();
    if (focus) editor.more.focus({ preventScroll: true });
  }
  // Clean edits leave synchronously. Only an explicit discard resumes a deferred action.
  leave(dm, resume) {
    const editor = this.editor;
    if (!editor || dm !== undefined && !!editor.ctx.dm !== dm) return true;
    if (!editor.dirty()) { this.finish(); return true; }
    if (this.panel?.open && this.panel.classList.contains('revision-discard')) return false;
    const title = '放弃这次修改？';
    const dialog = this.dialog(editor.ctx, title, editor.lastField, 'revision-discard');
    const footer = this.el('footer', 'revision-footer');
    const keep = this.button('继续编辑', () => dialog.close()); keep.autofocus = true;
    footer.append(keep, this.button('放弃修改', () => {
      if (!dialog.open || this.panel !== dialog || this.editor !== editor) return;
      dialog.close(); this.finish(); resume?.();
    }, 'revision-btn revision-danger'));
    dialog.append(this.el('p', '', '未保存的修改会丢失，原消息不变。'), footer);
    dialog.showModal();
    return false;
  }
  reset(dm) {
    if (this.panel && !!this.panel.ctx.dm === dm) this.panel.close();
    if (this.editor && !!this.editor.ctx.dm === dm) this.finish(false);
    this.reads.clear();
  }
  edit(ctx) {
    const { edit, layout } = this.allowed(ctx);
    if (!edit || !ctx.more?.isConnected || !this.leave(undefined, () => this.edit(ctx))) return;
    const root = this.el('div', 'revision-editor'), heading = this.el('div', 'revision-edit-title');
    heading.append(this.el('strong', '', '编辑消息'),
      this.el('span', 'revision-meta', `还可编辑 ${MessagePolicy.EDIT_LIMIT - ctx.version} 次`));
    const area = this.el('div', 'revision-area');
    if (ctx.msg.isRoleplay) area.append(this.attachment({ type:'role', name:ctx.msg.user }, true));
    if (ctx.msg.replyTo) area.append(this.attachment({ type:'reply', id:ctx.msg.replyTo }, true));
    const fields = layout.parts.map((part, i) => {
      const input = this.el('textarea', 'revision-text'); input.value = part; input.rows = 1;
      input.placeholder = layout.locks.length ? '输入文字' : '消息正文';
      input.addEventListener('focus', () => { editor.lastField = input; });
      input.setAttribute('aria-label', layout.parts.length === 1 ? '编辑正文' : `编辑第 ${i+1} 段文字`);
      input.addEventListener('keydown', event => {
        event.stopPropagation();
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape') { event.preventDefault(); this.leave(); }
        if (event.key === 'Enter' && !event.shiftKey && !matchMedia('(pointer: coarse)').matches) { event.preventDefault(); save.click(); }
        if (event.shiftKey || input.selectionStart !== input.selectionEnd) return;
        const left = event.key === 'ArrowLeft' && !input.selectionStart;
        const right = event.key === 'ArrowRight' && input.selectionEnd === input.value.length;
        const next = left ? fields[i-1] : right && fields[i+1];
        if (next) { event.preventDefault(); next.focus(); const pos = left ? next.value.length : 0; next.setSelectionRange(pos, pos); }
      });
      area.append(input);
      if (layout.locks[i]) area.append(this.attachment(layout.locks[i], true));
      return input;
    });
    const notice = this.el('div', 'revision-meta', '旧版本仍可查看。');
    const recall = this.button('撤回消息', btn => this.recall(ctx, btn), 'revision-link revision-danger'); notice.append(recall);
    const status = this.el('div', 'revision-error'); status.setAttribute('role', 'status');
    const footer = this.el('footer', 'revision-footer');
    const save = this.button('保存', () => this.save(editor), 'revision-btn revision-save');
    const counter = this.el('span', 'revision-meta');
    footer.append(counter, this.button('取消', () => this.leave()), save);
    root.append(heading, area, notice, status, footer);
    const parts = () => fields.map(f => f.value);
    const dirty = () => fields.some((f, i) => f.value !== layout.parts[i]);
    const editor = this.editor = { ctx, fields, root, status, parts, dirty, save };
    const validate = () => {
      const can = this.allowed(ctx);
      recall.hidden = !can.recall;
      if (editor.conflict || editor.busy || editor.uncertain) return;
      const source = ctx.msg.isRoleplay ? layout.prefix + ctx.text : ctx.text;
      const result = MessagePolicy.edit(source, parts(), !!ctx.dm);
      const length = source.length - layout.parts.join('').length + parts().join('').length;
      counter.textContent = `${length} / 256`;
      status.textContent = !can.edit ? '已无法保存，可复制修改后的文字。' : editor.error || (result.code ? this.error(result) : '');
      save.disabled = !can.edit || !this.online(ctx) || !!result.code || !dirty();
    };
    editor.validate = validate;
    const resize = f => { f.style.height = 'auto'; f.style.height = f.scrollHeight + 'px'; };
    root.addEventListener('input', event => { editor.error = ''; resize(event.target); validate(); });
    editor.timer = setInterval(validate, 1000);
    this.mount(editor, ctx.more); fields.forEach(resize); validate();
    const first = fields.find(f => f.value) || fields[0]; first.focus({ preventScroll: true }); first.setSelectionRange(first.value.length, first.value.length);
    root.scrollIntoView({ block: 'nearest' });
  }
  async save(editor) {
    if (editor !== this.editor || editor.busy || editor.save.disabled) return;
    const { ctx, save, fields } = editor;
    editor.busy = save.disabled = true; save.textContent = '保存中…'; fields.forEach(f => f.readOnly = true);
    const parts = editor.parts();
    const { locks } = this.allowed(ctx).layout;
    editor.submitted = parts.map((part, i) => part + (locks[i]?.raw || '')).join('');
    editor.submittedParts = parts;
    try {
      await this.request(ctx, { action:'edit', parts, version:ctx.version, operationId:crypto.randomUUID() });
      if (this.editor === editor && !editor.conflict) this.finish();
    } catch (error) {
      if (this.editor !== editor) return;
      editor.busy = false; save.textContent = '保存'; fields.forEach(f => f.readOnly = false);
      if (editor.conflict) return;
      if (!error.code || error.code === 'version_conflict' || error.code === 'message_recalled' || error.status >= 500) {
        editor.uncertain = true; await this.check(editor); return;
      }
      editor.error = this.error(error); editor.validate();
    }
  }
  async check(editor) {
    if (this.editor !== editor || editor.checking || editor.conflict) return;
    editor.checking = true; editor.status.textContent = '正在确认结果…';
    try {
      await new Promise(resolve => setTimeout(resolve, 120));
      if (this.editor !== editor) return;
      if (!this.online(editor.ctx)) throw new Error();
      await this.request(editor.ctx, { action: 'status' });
      if (this.editor !== editor || editor.conflict) return;
      editor.uncertain = false; editor.error = '修改尚未保存。'; editor.validate();
    } catch (error) {
      if (this.editor !== editor || editor.conflict) return;
      editor.status.replaceChildren(this.error(error), this.button('重新核对', () => this.check(editor), 'revision-link'));
    } finally { editor.checking = false; }
  }
  changed(msg, dm) {
    const ctx = this.context(msg, dm), editor = this.editor, panel = this.panel;
    const gone = msg.recalled || msg.unverified;
    this.reads.delete(ctx.key);
    if (panel?.ctx.key === ctx.key && panel.open) {
      if (!gone && panel.classList.contains('revision-recall')) {
        panel.ctx = ctx; panel.querySelector('h2').textContent = '消息已更新，仍要撤回所有版本吗？';
        panel.setAttribute('aria-label', panel.querySelector('h2').textContent);
      } else panel.close();
    }
    if (editor?.ctx.key === ctx.key) {
      if (gone) this.finish(false);
      else if ((editor.busy || editor.uncertain) && editor.ctx.version + 1 === ctx.version && editor.submitted === ctx.text
          && editor.parts().every((part, i) => part === editor.submittedParts[i])) this.finish();
      else if (editor.ctx.version < ctx.version) {
        editor.conflict = editor.save.disabled = true;
        editor.busy = editor.uncertain = false;
        editor.save.textContent = '保存'; editor.fields.forEach(f => f.readOnly = false);
        editor.status.replaceChildren('这条消息已在其他设备修改。最新版：' + this.ui.maskSpoilers(ctx.text),
          this.button('基于最新版修改', () => this.edit({ ...ctx, more: editor.more }), 'revision-link'));
      }
    }
    if (!dm) {
      this.ui.alerts?.revised(msg);
      if (this.ui.sidebarFeatures?.messageTools) this.ui.sidebarFeatures.messageTools.mentionsCache = null;
      if (gone) {
        this.ui.messageReactions?.syncMessage(msg);
        const row = this.ui.messageIndex.get(msg.timestamp);
        row?.querySelectorAll('audio,video').forEach(media => { media.pause(); media.removeAttribute('src'); media.load(); });
        if (window.sekaiImageViewer?.messageTimestamp === msg.timestamp) window.sekaiImageViewer.close();
      }
      this.updateDraft(msg);
    }
  }
  updateDraft(changed) {
    const ui = this.ui, selected = ui.replies.selected;
    this.hint?.remove();
    if (!selected?.size) return;
    const targets = ui.replyTargets(ui.elements.chatInput.value);
    for (const [key, version] of selected) {
      if (!targets.includes(key)) { selected.delete(key); continue; }
      const msg = (changed?.replyKey || changed?.timestamp) === key ? changed : ui.messages.find(m => (m.replyKey || m.timestamp) === key);
      if (!msg || !msg.recalled && !msg.unverified && (msg.version || 0) === version) continue;
      const gone = msg.recalled || msg.unverified;
      this.hint = this.el('div', 'revision-hint', gone ? '原消息已撤回，请移除引用后再发送' : '原消息已修改');
      if (!gone) this.hint.append(this.button('改为引用最新版', () => { selected.set(key, msg.version); this.updateDraft(); }, 'revision-link'));
      ui.elements.chatInput.parentElement.before(this.hint); return;
    }
  }
  versions(ctx) {
    if (!this.reads.has(ctx.key)) {
      const task = (this.readQueue || Promise.resolve()).then(async () => {
        // A render may need several pinned versions on the same socket.
        await new Promise(resolve => setTimeout(resolve, 110));
        if (this.reads.get(ctx.key) !== task || !this.online(ctx)) throw new Error();
        return (await this.request(ctx, { action: 'versions' })).versions;
      }).finally(() => {
        if (this.reads.get(ctx.key) === task) this.reads.delete(ctx.key);
      });
      this.readQueue = task.catch(() => {});
      this.reads.set(ctx.key, task);
    }
    return this.reads.get(ctx.key);
  }
  quote(chip, ctx, version) {
    const { msg, dm } = ctx, content = chip.querySelector('.sekai-reply-content,span');
    if (!content) return;
    if (dm) { chip.tabIndex = 0; chip.setAttribute('role', 'button');
      chip.onclick = () => this.ui.directMessageView.log.querySelector(`[data-seq="${ctx.target}"]`)?.scrollIntoView({ block:'center' });
      chip.onkeydown = e => { if (['Enter',' '].includes(e.key)) { e.preventDefault(); chip.click(); } };
    }
    if (msg.recalled || msg.unverified) { content.textContent = msg.recalled ? '原消息已撤回' : '消息状态待确认'; return; }
    if (!ctx.version || ctx.version === version) return;
    content.textContent = '回复了较早的版本';
    chip.after(this.button('原消息已编辑', btn => this.history(ctx, btn, version), 'revision-link revision-quote'));
    if (version === undefined) return;
    this.versions(ctx).then(rows => {
      const old = rows.find(r => r.version === version);
      if (!old || msg.recalled || msg.unverified || !chip.isConnected) return;
      const text = this.ui.maskSpoilers(old.text.replace(/^\[角色:[^\]]+\]/, ''));
      content.textContent = dm ? this.ui.directMessageView.quote({ ...msg, text }, dm)
        : msg.user + '：' + this.readable(text).replace(/\s+/g, ' ').slice(0, 50);
    }).catch(() => {});
  }
  async history(ctx, trigger, version) {
    const dialog = this.dialog(ctx, '编辑历史', trigger, 'revision-history');
    const author = this.author(ctx), fallback = this.ui.generateAvatar(author);
    const profile = ctx.dm ? ctx.own ? this.ui.directMessages.user : ctx.dm.peer : ctx.msg.profile;
    const avatar = this.el('span', 'avatar ' + fallback.color, fallback.avatar);
    avatar.setAttribute('aria-hidden', 'true'); this.ui.profileUI.avatar(avatar, profile, fallback.avatar);
    const byline = this.el('div', 'revision-byline');
    byline.append(avatar, this.el('b', '', author), this.el('span', '', `${this.ui.formatDate(ctx.msg.timestamp)} · 已编辑 ${ctx.version} 次`));
    const list = this.el('div', 'revision-timeline', '正在读取…'); list.setAttribute('aria-live', 'polite');
    dialog.append(byline, list);
    dialog.showModal();
    try {
      const rows = await this.versions(ctx);
      if (!dialog.open || this.panel !== dialog) return;
      list.replaceChildren();
      for (const entry of rows) {
        const line = this.el('section', 'revision-version');
        const label = !entry.version ? '原始消息' : entry === rows[0] ? '当前版本' : `第 ${entry.version} 次编辑`;
        const meta = this.el('div', 'revision-meta');
        meta.append(this.el('time', '', this.ui.formatDate(entry.timestamp)), this.el('strong', '', label));
        if (entry.version === version) {
          line.classList.add('revision-selected');
          meta.append(this.el('span', '', '引用的版本'));
        }
        line.append(meta);
        const layout = MessagePolicy.layout(entry.text, !!ctx.dm);
        for (const [i, part] of layout.parts.entries()) {
          for (const bit of part.split(/(\|\|[\s\S]*?\|\|)/g)) {
            if (bit.startsWith('||') && bit.length >= 4) line.append(this.button('剧透', btn => btn.replaceWith(bit.slice(2,-2)), 'revision-spoiler'));
            else line.append(this.ui.maskSpoilers(bit));
          }
          if (layout.locks[i]) line.append(this.attachment(layout.locks[i]));
        }
        list.append(line);
      }
      list.querySelector('.revision-selected')?.scrollIntoView({ block: 'nearest' });
    } catch (error) { list.textContent = error.code === 'history_unavailable' ? this.error(error) : '联网后可查看编辑历史'; }
  }
}
