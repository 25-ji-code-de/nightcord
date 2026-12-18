/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (C) 2025 The 25-ji-code-de Team */
/**
 * Reliable undo/redo stack for rich chat inputs whose values are also mutated
 * programmatically (bracket pairing, format panel, autocomplete, replies, uploads).
 * Native textarea undo stacks are wiped or corrupted whenever JS assigns `.value`
 * or calls `setRangeText`, so this class owns Ctrl+Z / Ctrl+Y / Cmd+Shift+Z.
 */
class InputHistory {
  constructor(input, { maxEntries = 100, coalesceMs = 800 } = {}) {
    this.input = input;
    this.maxEntries = maxEntries;
    this.coalesceMs = coalesceMs;
    this._applying = false;
    this._composing = false;
    this._pendingMeta = null;
    this.listeners = new AbortController();
    const initial = input.value || '';
    this.stack = [{ value: initial, start: input.selectionStart ?? initial.length, end: input.selectionEnd ?? initial.length, kind: null, time: 0 }];
    this.index = 0;
    this._bind();
  }

  _current() {
    return this.stack[this.index];
  }

  _selection() {
    const len = this.input.value.length;
    return {
      start: this.input.selectionStart ?? len,
      end: this.input.selectionEnd ?? len
    };
  }

  snapshotSelection() {
    if (this._applying || this._composing) return;
    const current = this._current();
    if (!current || this.input.value !== current.value) return;
    const { start, end } = this._selection();
    current.start = start;
    current.end = end;
  }

  markNext(meta) {
    this._pendingMeta = meta;
  }

  reset(value = this.input.value || '', start = value.length, end = start) {
    this._pendingMeta = null;
    this._composing = false;
    this.stack = [{ value, start, end, kind: null, time: 0 }];
    this.index = 0;
  }

  _syncUntracked() {
    const current = this._current();
    const value = this.input.value || '';
    if (current && value === current.value) return;
    const { start, end } = this._selection();
    this.stack.length = this.index + 1;
    this.stack.push({ value, start, end, kind: null, time: 0 });
    this._trim();
  }

  _trim() {
    if (this.stack.length > this.maxEntries) {
      const overflow = this.stack.length - this.maxEntries;
      this.stack.splice(0, overflow);
      this.index = Math.max(0, this.index - overflow);
    } else {
      this.index = this.stack.length - 1;
    }
  }

  _canCoalesce(prev, nextKind, nextValue, nextStart, nextEnd, now) {
    if (!prev || !nextKind || prev.kind !== nextKind || prev.transient) return false;
    if (now - prev.time > this.coalesceMs) return false;
    if (nextStart !== nextEnd) return false;
    if (nextKind === 'insertText') {
      const added = nextValue.length - prev.value.length;
      if (added <= 0 || added > 2 || nextStart !== prev.end + added) return false;
      const inserted = nextValue.slice(prev.end, nextStart);
      if (/[\r\n]/.test(inserted)) return false;
      const prevChar = prev.end > 0 ? prev.value[prev.end - 1] : '';
      // Break undo groups after whitespace so Ctrl+Z steps word-by-word.
      if (/\s/.test(prevChar) && !/\s/.test(inserted)) return false;
      return true;
    }
    if (nextKind === 'deleteContentBackward') {
      const removed = prev.value.length - nextValue.length;
      return removed > 0 && removed <= 2 && nextStart === prev.start - removed;
    }
    if (nextKind === 'deleteContentForward') {
      const removed = prev.value.length - nextValue.length;
      return removed > 0 && removed <= 2 && nextStart === prev.start;
    }
    return false;
  }

  _record(event) {
    if (this._applying || this._composing) return;
    const meta = this._pendingMeta;
    this._pendingMeta = null;

    const value = this.input.value || '';
    const { start, end } = this._selection();
    const current = this._current();
    if (current && value === current.value) {
      current.start = start;
      current.end = end;
      return;
    }

    // Transient pair (e.g. clicking sticker button inserts `[]`):
    // - Cancelling back to the prior draft pops the transient entry cleanly.
    // - Replacing it with a chosen sticker overwrites the transient entry so
    //   Ctrl+Z undoes directly back to before the sticker button was clicked.
    if (current?.transient && !meta?.transient) {
      const prior = this.index > 0 ? this.stack[this.index - 1] : null;
      if (prior && value === prior.value) {
        this.stack.splice(this.index, 1);
        this.index--;
        prior.start = start;
        prior.end = end;
        return;
      }
      if (!event?.isTrusted) {
        this.stack.length = this.index + 1;
        this.stack[this.index] = { value, start, end, kind: null, time: Date.now() };
        return;
      }
      delete current.transient;
    }

    const now = Date.now();
    const inputType = event?.isTrusted ? event.inputType : null;
    const coalesceKind = (inputType === 'insertText' || inputType === 'deleteContentBackward' || inputType === 'deleteContentForward')
      ? inputType : null;

    if (this.index === this.stack.length - 1 && !meta?.transient && this._canCoalesce(current, coalesceKind, value, start, end, now)) {
      current.value = value;
      current.start = start;
      current.end = end;
      current.time = now;
      return;
    }

    this.stack.length = this.index + 1;
    const entry = { value, start, end, kind: coalesceKind, time: now };
    if (meta?.transient) entry.transient = true;
    this.stack.push(entry);
    this._trim();
  }

  resolvePlaceholder(placeholder, replacement) {
    if (!placeholder) return;
    const delta = replacement.length - placeholder.length;
    for (const entry of this.stack) {
      const idx = entry.value.indexOf(placeholder);
      if (idx === -1) continue;
      entry.value = entry.value.slice(0, idx) + replacement + entry.value.slice(idx + placeholder.length);
      const endOfPlaceholder = idx + placeholder.length;
      if (entry.start >= endOfPlaceholder) entry.start += delta;
      else if (entry.start > idx) entry.start = idx + replacement.length;
      if (entry.end >= endOfPlaceholder) entry.end += delta;
      else if (entry.end > idx) entry.end = idx + replacement.length;
    }
    // Collapse consecutive duplicates (e.g. when a failed upload removes its placeholder).
    for (let i = this.stack.length - 1; i > 0; i--) {
      if (this.stack[i].value === this.stack[i - 1].value) {
        this.stack.splice(i, 1);
        if (this.index >= i) this.index = Math.max(0, this.index - 1);
      }
    }
    const current = this._current();
    if (current && this.input.value === current.value) {
      const { start, end } = this._selection();
      current.start = start;
      current.end = end;
    }
  }

  _apply(entry) {
    this._applying = true;
    this._pendingMeta = null;
    try {
      this.input.value = entry.value;
      const max = entry.value.length;
      const start = Math.max(0, Math.min(entry.start, max));
      const end = Math.max(0, Math.min(entry.end, max));
      this.input.setSelectionRange(start, end);
      this.input.dispatchEvent(new Event('input', { bubbles: true }));
    } finally {
      this._applying = false;
    }
  }

  undo() {
    if (this._composing) return false;
    const current = this._current();
    if (current && this.input.value !== current.value) this._syncUntracked();
    if (this.index <= 0) return false;
    this.snapshotSelection();
    this.index--;
    this._apply(this.stack[this.index]);
    return true;
  }

  redo() {
    if (this._composing) return false;
    if (this.index >= this.stack.length - 1) return false;
    this.index++;
    this._apply(this.stack[this.index]);
    return true;
  }

  _bind() {
    const opts = { signal: this.listeners.signal };
    this.input.addEventListener('compositionstart', () => {
      this._syncUntracked();
      this.snapshotSelection();
      this._composing = true;
    }, opts);
    this.input.addEventListener('compositionend', () => {
      this._composing = false;
      this._record({ isTrusted: false });
    }, opts);
    this.input.addEventListener('beforeinput', (event) => {
      if (this._applying) return;
      if (event.inputType === 'historyUndo') {
        event.preventDefault();
        this.undo();
        return;
      }
      if (event.inputType === 'historyRedo') {
        event.preventDefault();
        this.redo();
        return;
      }
      if (!this._composing) {
        this._syncUntracked();
        this.snapshotSelection();
      }
    }, opts);
    this.input.addEventListener('input', (event) => this._record(event), opts);
    for (const type of ['pointerup', 'select', 'blur']) {
      this.input.addEventListener(type, () => this.snapshotSelection(), opts);
    }
    this.input.addEventListener('keydown', (event) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const mod = (event.ctrlKey || event.metaKey) && !event.altKey;
      if (mod) {
        const key = event.key.toLowerCase();
        if (key === 'z' && !event.shiftKey) {
          event.preventDefault();
          event.stopImmediatePropagation();
          this.undo();
          return;
        }
        if ((key === 'y' && !event.shiftKey) || (key === 'z' && event.shiftKey)) {
          event.preventDefault();
          event.stopImmediatePropagation();
          this.redo();
          return;
        }
      }
      this.snapshotSelection();
    }, opts);
  }

  destroy() {
    this.listeners.abort();
  }
}

/** ChatComposerView: composer component; ui supplies shared presentation context. */
class ChatComposerView {
  constructor(ui) { this.ui = ui; }

  /**
   * 设置聊天室界面
   * @param {Function} onSendMessage - 发送消息时的回调函数 (message) => void
   * @param {Function} onSetUser - 设置用户名时的回调函数 (username) => void
   */
  setupChatRoom(onSendMessage, onSetUser) {
    const { chatInput, chatlog } = this.ui.elements;

    // 保存回调函数
    if (onSendMessage) {
      this.ui.onSendMessage = onSendMessage;
    }
    if (onSetUser) {
      this.ui.onSetUser = onSetUser;
    }

    if (this.ui.chatRoomListenersBound) return;
    this.ui.chatRoomListenersBound = true;

    this.history = new InputHistory(chatInput);

    // Small upward wheel steps must not be undone by the next backlog frame.
    let scrollingUp = false;
    chatlog.addEventListener("scroll", () => {
      const distanceFromBottom = chatlog.scrollHeight - chatlog.scrollTop - chatlog.clientHeight;
      const wasAtBottom = this.ui.isAtBottom;
      if (distanceFromBottom < 2) scrollingUp = false;
      this.ui.isAtBottom = !scrollingUp && distanceFromBottom < this.ui.scrollThreshold;
      this.ui.updateUserActivityTime();
      // Only an attention change needs unread updates and cross-tab broadcasts.
      // Run after measuring so the notification layer sees the current position.
      if (wasAtBottom !== this.ui.isAtBottom) this.ui.alerts?.attention();
    }, { passive: true });

    // 监听触摸事件（移动端）
    chatlog.addEventListener("touchmove", UIManager.throttle(() => {
      this.ui.updateUserActivityTime();
    }, 100).bind(this), { passive: true });

    // 监听鼠标滚轮事件（桌面端）
    chatlog.addEventListener("wheel", event => {
      if (!event.ctrlKey && event.deltaY) scrollingUp = event.deltaY < 0;
      this.ui.updateUserActivityTime();
    }, { passive: true });

    // Submit message
    chatInput.addEventListener("keydown", async (event) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      // 如果提及/贴纸列表正在显示，按 Enter 时不发送消息（交给自动补全处理）
      if (event.key === "Enter" && this.ui.autocomplete && this.ui.autocomplete.isOpen()) {
        return;
      }

      // Shift+Enter 换行逻辑
      if (event.key === "Enter" && event.shiftKey) {
        // 允许默认行为（textarea 自动插入换行符）
        // 触发自适应高度调整
        setTimeout(() => {
          chatInput.dispatchEvent(new Event('input', { bubbles: true }));
        }, 0);
        return; // 不执行发送逻辑
      }

      if (event.key === "Enter" && !event.shiftKey && chatInput.value.trim() !== "") {
        event.preventDefault(); // 阻止 textarea 默认换行行为
        if (this.ui.hasPendingUploads?.()) {
          if (!chatInput.dataset.uploadToast) {
            chatInput.dataset.uploadToast = '1';
            this.ui.showError('附件正在上传，请等待上传完成后再发送。');
            setTimeout(() => { delete chatInput.dataset.uploadToast; }, 2000);
          }
          return;
        }
        const trimmed = chatInput.value.trim();
        if (typeof MessageCommands !== 'undefined' && trimmed.includes('[]')) {
          const typeSource = typeof SekaiRenderer !== 'undefined' ? SekaiRenderer.V2_TYPE_SOURCE : undefined;
          if (!MessageCommands.stripEmptyBrackets(trimmed, typeSource).trim()) {
            this.clearChatInput();
            return;
          }
        }
        if (this.ui.onSendMessage?.(trimmed) !== false) {
          this.ui.isAtBottom = true;
          this.ui.updateUserActivityTime();
        }
      }
    });

    // Limit message length — must match server-side cap (currently 256).
    // Preserve oversized drafts instead of slicing mid-token; show a live counter and block on send.
    const MAX_MESSAGE_LENGTH = 256;
    const COUNTER_THRESHOLD = 200;
    this.updateCounter = () => {
      const len = chatInput.value.length;
      const over = len > MAX_MESSAGE_LENGTH;
      const counter = this.ui.elements.messageCounter;
      if (counter) {
        counter.textContent = `${len} / ${MAX_MESSAGE_LENGTH}`;
        counter.hidden = len < COUNTER_THRESHOLD;
        counter.classList.toggle('is-over', over);
      }
      chatInput.setAttribute('aria-invalid', String(over));
      chatInput.closest('.input-box')?.classList.toggle('is-over', over);
    };
    this.updateCounter();
    for (const event of ['room:changed', 'chat:cleared']) {
      this.ui.eventBus?.on(event, () => {
        this.updateCounter();
        this.history?.reset(chatInput.value);
      });
    }

    chatInput.addEventListener("input", (event) => {
      const input = event.currentTarget;

      // 1. 字符计数与超长状态提示（不硬截断，避免拦腰截断 SEKAI token）
      this.updateCounter();

      // 2. 自适应高度调整
      input.style.height = 'auto'; // 重置高度以获取正确的 scrollHeight
      const newHeight = Math.min(Math.max(input.scrollHeight, 22), 140);
      input.style.height = `${newHeight}px`;

      // 3. 超过最大高度时显示滚动条
      if (input.scrollHeight > 140) {
        input.style.overflowY = 'auto';
      } else {
        input.style.overflowY = 'hidden';
      }
    });

    /**
     * Handles bracket insertion with auto-pairing for both keyboard and emoji button inputs.
     * - If there is a selection, wraps the selected text with [ and ] and places the caret after the closing bracket.
     * - If the next character is ']', skips over it instead of inserting a duplicate.
     * - Otherwise, inserts paired [] and places the caret between them.
     *
     * @param {HTMLInputElement|HTMLTextAreaElement} input - The input element to modify.
     * @param {boolean} fromButton - Track a new empty pair while browsing stickers.
     */
    const handleLeftBracket = (input, fromButton = false) => {
      const val = input.value || '';
      const start = input.selectionStart ?? 0;
      const end = input.selectionEnd ?? start;

      if (start === end && val.charAt(start) === ']') {
        input.setSelectionRange(start + 1, start + 1);
        if (window.innerWidth > 768) input.focus();
        return;
      }

      if (fromButton && val.length + 2 > MAX_MESSAGE_LENGTH) {
        this.ui.showError('消息剩余空间不足，无法插入表情括号。');
        return;
      }

      if (start !== end) {
        // wrap selection with [ ... ] and place caret after the closing bracket
        this.history?.snapshotSelection();
        const newVal = val.slice(0, start) + '[' + val.slice(start, end) + ']' + val.slice(end);
        input.value = newVal;
        const caretPos = end + 2; // after the closing ]
        input.setSelectionRange(caretPos, caretPos);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        if (window.innerWidth > 768) input.focus();
        return;
      }

      // insert paired [] and put caret between
      this.history?.snapshotSelection();
      if (fromButton) this.history?.markNext({ transient: true });
      const newVal = val.slice(0, start) + '[]' + val.slice(end);
      input.value = newVal;
      const caretPos = start + 1;
      input.setSelectionRange(caretPos, caretPos);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      if (fromButton && this.ui.autocomplete?.isOpen('sticker')) {
        this.ui.autocomplete.pendingStickerPair = { start, value: newVal };
      }
      if (window.innerWidth > 768) input.focus();
    };

    // Bracket auto-pairing and overwrite behavior for keyboard input
    chatInput.addEventListener('keydown', (event) => {
      try {
        const val = chatInput.value || '';
        const start = chatInput.selectionStart ?? 0;
        const end = chatInput.selectionEnd ?? start;

        // '[': use shared handler
        if (event.key === '[') {
          event.preventDefault();
          handleLeftBracket(chatInput);
          return;
        }

        // ']': if next is ']', skip over instead of inserting duplicate
        if (event.key === ']') {
          if (start === end && val.charAt(start) === ']') {
            event.preventDefault();
            chatInput.setSelectionRange(start + 1, start + 1);
            return;
          }
          // otherwise allow default insertion
        }

        // Backspace: if caret is between an empty pair [] then delete both
        if (event.key === 'Backspace') {
          if (start === end && start > 0 && val.charAt(start - 1) === '[' && val.charAt(start) === ']') {
            event.preventDefault();
            this.history?.snapshotSelection();
            const newVal = val.slice(0, start - 1) + val.slice(start + 1);
            const caretPos = start - 1;
            chatInput.value = newVal;
            chatInput.setSelectionRange(caretPos, caretPos);
            chatInput.dispatchEvent(new Event('input', { bubbles: true }));
            return;
          }
        }
      } catch (e) {
        // don't block typing on unexpected errors
        console.warn('Error in keydown handler (bracket auto-pairing and backspace) for key:', event.key, {
          value: chatInput.value,
          selectionStart: chatInput.selectionStart,
          selectionEnd: chatInput.selectionEnd
        }, e);
      }
    });

    // Focus chat input on click
    this.ui.elements.main.addEventListener("click", (e) => {
      // Keep controls and overlays in charge of their own focus, including native popovers.
      if (e.target.closest('.mention-list, .mention-item, .profile-trigger, button, a, input, select, textarea, label, summary, [contenteditable], [popover], dialog, [role="dialog"]')) return;

      if (window.getSelection().toString() == "") {
        if (window.innerWidth > 768) chatInput.focus();
      }
    });

    // 移动设备上不自动聚焦聊天输入框
    if (window.innerWidth > 768) {
      chatInput.focus();
    }

    this.ui.elements.stickerButton?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.ui.autocomplete?.isOpen('sticker')) {
        this.ui.autocomplete.hideList();
        if (window.innerWidth > 768) chatInput.focus();
        return;
      }
      handleLeftBracket(chatInput, true);
    });

    window.bindComposerFormat?.(this.ui, MAX_MESSAGE_LENGTH);

    // 附件按钮：显示/隐藏文件上传菜单
    this.ui.setupFileUpload();
  }

  /**
   * 清空聊天输入框
   */
  clearChatInput() {
    this.ui.elements.chatInput.value = "";
    this.ui.elements.chatInput.style.height = 'auto'; // 重置为单行高度
    this.ui.elements.chatInput.style.overflowY = 'hidden';
    this.history?.reset('');
    this.updateCounter?.();
  }
}
