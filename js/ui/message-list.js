/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (C) 2025 The 25-ji-code-de Team */
/** MessageListView: messageList component; ui supplies shared presentation context. */
class MessageListView {
  static BATCH_SIZE = 16;
  static RECENT_ROWS = 3 * MessageListView.BATCH_SIZE;
  constructor(ui) {
    this.ui = ui;
    this.deferred = new WeakMap();
    const log = ui.elements.chatlog;
    // The app's .messages stylesheet reserves space for unrendered bodies.
    if (log?.classList.contains('messages') && typeof IntersectionObserver !== 'undefined') {
      this.observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.target.parentElement === log) this.fillBatch(entry.target);
        }
      }, { root: log, rootMargin: '900px 0px' });
    }
  }

  fillBatch(batch) {
    if (!this.observer || !batch?.classList.contains('message-batch') || !batch.querySelector('.message-deferred')) return;
    this.observer.unobserve(batch);
    for (const row of batch.children) {
      const message = this.deferred.get(row);
      if (!message) continue;
      this.deferred.delete(row);
      row.classList.remove('message-deferred');
      this.ui.messageView.createMessageElement(message, row);
    }
  }

  // Bound rendering work to small groups without removing message nodes. Media,
  // selections and reply indexes survive scrolling; the browser skips distant groups.
  groupMessages(rows, previous = null) {
    const fragment = document.createDocumentFragment();
    let batch = previous?.classList.contains('message-batch') ? previous : null;
    while (rows.firstChild) {
      if (!batch || batch.childElementCount >= MessageListView.BATCH_SIZE) {
        batch = document.createElement('div');
        batch.className = 'message-batch';
        fragment.appendChild(batch);
      }
      while (rows.firstChild && batch.childElementCount < MessageListView.BATCH_SIZE) {
        batch.appendChild(rows.firstChild);
      }
      batch.hidden = false;
      const visible = [...batch.children].filter(node => !node.hidden).length;
      batch.style.setProperty('--message-batch-height', `${visible * 72}px`);
      if (this.deferred.has(batch.firstElementChild)) this.observer.observe(batch);
    }
    return fragment;
  }

  /**
   * 请求重建消息列表；同一帧内的追加会一并从最新 messages 渲染。
   */
  renderMessages() {
    this.ui.messageRenderPending = true;
    this.ui.messageBuild = null;
    // 重建包含所有当前消息，也会淘汰切换房间前尚未提交的追加。
    this.ui.pendingMessageAppends = [];
    this.scheduleMessageRender();
  }

  /**
   * 全量重建与增量追加共用一个帧任务，避免两者重复绘制同一条消息。
   * @private
   */
  scheduleMessageRender(continueBuild = false) {
    if (this.ui.messageRenderFrame !== null) return;

    if (typeof PerformanceOptimizer !== 'undefined') {
      const flush = () => {
        this.ui.messageRenderFrame = null;
        this.flushMessageRender();
      };
      // Yield between history chunks so input can run, without waiting for a
      // whole display frame for every chunk. Live appends still share one RAF.
      if (continueBuild) {
        this.ui.messageRenderFrame = globalThis.scheduler?.postTask
          ? scheduler.postTask(flush, { priority: 'user-visible' })
          : setTimeout(flush, 0);
      } else {
        this.ui.messageRenderFrame = PerformanceOptimizer.raf(flush);
      }
    } else {
      this.flushMessageRender();
    }
  }

  /**
   * 提交本帧消息更新，并在全部写入完成后统一滚动。
   * @private
   */
  flushMessageRender() {
    const rebuild = this.ui.messageRenderPending;
    const messages = rebuild ? this.ui.messages : this.ui.pendingMessageAppends;
    this.ui.messageRenderPending = false;
    this.ui.pendingMessageAppends = [];

    const measureRender = rebuild && typeof PerformanceOptimizer !== 'undefined';
    if (measureRender) PerformanceOptimizer.mark('renderMessages-start');
    if (rebuild) this.ui.messageFolds?.capture();

    // Build larger histories off the live document in short frame budgets.
    // Keep the existing list in place until the replacement is complete, so
    // readers never see a half-built history and scroll position stays stable.
    if (rebuild && messages.length > 40 && typeof PerformanceOptimizer !== 'undefined') {
      // Keep the latest screens ready. Older batches retain their row identities
      // and reply metadata, but do not parse rich text or start media requests.
      const size = MessageListView.BATCH_SIZE;
      const deferUntil = this.observer && messages.length > 2 * MessageListView.RECENT_ROWS
        ? Math.floor((messages.length - MessageListView.RECENT_ROWS) / size) * size : 0;
      this.ui.messageBuild = {
        deferUntil,
        messages: messages.slice(), cursor: 0, sourceLength: messages.length,
        fragment: document.createDocumentFragment(),
        index: new Map(), meta: new Map()
      };
    }
    if (this.ui.messageBuild) {
      const build = this.ui.messageBuild;
      // New arrivals during the build are appended in the same replacement.
      build.messages.push(...this.ui.messages.slice(build.sourceLength));
      build.sourceLength = this.ui.messages.length;
      const liveIndex = this.ui.messageIndex;
      const liveMeta = this.ui.messageMeta;
      this.ui.messageIndex = build.index;
      this.ui.messageMeta = build.meta;
      const deadline = performance.now() + 6;
      let created = 0;
      try {
        while (build.cursor < build.deferUntil && performance.now() < deadline) {
          const message = build.messages[build.cursor++];
          const row = this.ui.messageView.createMessageShell(message);
          row.classList.add('message-deferred');
          this.deferred.set(row, message);
          build.fragment.appendChild(row);
        }
        while (build.cursor >= build.deferUntil && build.cursor < build.messages.length && created < 20) {
          build.fragment.appendChild(this.ui.createMessageElement(build.messages[build.cursor++]));
          if (++created >= 4 && performance.now() >= deadline) break;
        }
      } finally {
        this.ui.messageIndex = liveIndex;
        this.ui.messageMeta = liveMeta;
      }
      if (build.cursor < build.messages.length || this.ui.messageFolds?.prepare(deadline) === false) {
        this.scheduleMessageRender(true);
        return;
      }
      // A new stream can start while the detached history is being built.
      const streams = [...this.ui.elements.chatlog.querySelectorAll('.streaming')];
      for (const [key, node] of liveIndex) {
        if (!node.classList.contains('streaming')) continue;
        build.index.set(key, node);
        if (liveMeta.has(key)) build.meta.set(key, liveMeta.get(key));
      }
      this.ui.messageIndex = build.index;
      this.ui.messageMeta = build.meta;
      // Readers can toggle the old rows while a large history is built offscreen.
      this.ui.messageFolds?.capture();
      this.ui.messageFolds?.restore(build.fragment);
      this.observer?.disconnect();
      this.ui.elements.chatlog.replaceChildren(this.groupMessages(build.fragment), ...streams);
      this.ui.publicHistory?.mount();
      this.ui.messageFolds?.apply();
      this.ui.messageBuild = null;
      if (this.shouldAutoScrollToBottom()) this.ui.elements.chatlog.scrollTop = this.ui.elements.chatlog.scrollHeight;
      this.ui.alerts?.renderUnread();
      this.ui.publicHistory?.rendered();
      this.ui.readingPosition?.rendered();
      PerformanceOptimizer.mark('renderMessages-end');
      PerformanceOptimizer.measure('renderMessages', 'renderMessages-start', 'renderMessages-end');
      return;
    }

    const { chatlog } = this.ui.elements;
    const shouldAutoScroll = this.shouldAutoScrollToBottom();
    if (rebuild) {
      this.observer?.disconnect();
      this.ui.messageIndex.clear();
      this.ui.messageMeta.clear();
    }

    const fragment = document.createDocumentFragment();
    // RAF is suspended in background tabs. Don't turn all queued arrivals into
    // one long task on return; recheck whether the reader is following each frame.
    const backlog = !rebuild && messages.length > 40 && typeof PerformanceOptimizer !== 'undefined';
    const deadline = backlog ? performance.now() + 5 : Infinity;
    for (let i = 0; i < messages.length; i++) {
      fragment.appendChild(this.ui.createMessageElement(messages[i]));
      if (backlog && (i + 1 >= MessageListView.BATCH_SIZE || performance.now() >= deadline)) {
        this.ui.pendingMessageAppends = messages.slice(i + 1);
        this.scheduleMessageRender();
        break;
      }
    }

    if (rebuild) {
      chatlog.replaceChildren(this.groupMessages(fragment));
      this.ui.publicHistory?.mount();
    } else {
      // 保留已有消息节点及其状态，新消息仍排在流式回复之前。
      const stream = chatlog.querySelector('.streaming');
      const previous = stream ? stream.previousElementSibling : chatlog.lastElementChild;
      chatlog.insertBefore(this.groupMessages(fragment, previous), stream);
    }

    this.ui.messageFolds?.apply();
    // Read the final height once per batch so new messages are visible without
    // delaying the scroll until another frame.
    if (shouldAutoScroll) chatlog.scrollTop = chatlog.scrollHeight;
    // Replacing history can remove overflow without dispatching a scroll event.
    if (rebuild) this.ui.alerts?.renderUnread();
    this.ui.publicHistory?.rendered();
    this.ui.readingPosition?.rendered();

    if (measureRender) {
      PerformanceOptimizer.mark('renderMessages-end');
      PerformanceOptimizer.measure('renderMessages', 'renderMessages-start', 'renderMessages-end');
    }
  }

  /**
   * 仅在用户停在最新消息时跟随新消息，阅读历史不会因停顿而中断。
   * @returns {boolean}
   */
  shouldAutoScrollToBottom() {
    return this.ui.isAtBottom;
  }

  /**
   * 更新用户活动时间
   */
  updateUserActivityTime() {
    this.ui.lastUserActivityTime = Date.now();
  }

  /**
   * 将单条消息追加到聊天日志（不重渲染整个列表）
   * @param {Object} messageData - 消息数据
   * @private
   */
  appendMessageToDOM(messageData) {
    // 调用方已将 messageData 写入 messages；待执行的全量重建会包含它。
    if (!this.ui.messageRenderPending) this.ui.pendingMessageAppends.push(messageData);
    this.scheduleMessageRender();
  }
}
