/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (C) 2025 The 25-ji-code-de Team */
/** Topic selection and collapsed answers, with search across every topic. */
const SidebarHelpView = (() => {
const { element, button, field } = SidebarHelpers;
return class SidebarHelpView {
  constructor(sidebar) { this.sidebar = sidebar; }

  prose(html, className = 'help-prose') {
    const node = element('div', className);
    node.innerHTML = DOMPurify.sanitize(html, {
      ALLOWED_TAGS: ['p', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a', 'code', 'strong', 'em', 'small'],
      ALLOWED_ATTR: ['href', 'target', 'rel', 'scope', 'start'],
    });
    return node;
  }

  heading(level, item) {
    const heading = element(level, '', item.title);
    heading.id = item.id; heading.tabIndex = -1;
    return heading;
  }

  buildHelp() {
    const { content } = this.sidebar, doc = NightcordHelpContent;
    this.sidebar.title.textContent = doc.title;
    this.targets = new Map(); this.chapters = [];
    this.active = doc.sections[0].id; this.searching = false; this.savedOpen = new Set();
    const intro = this.prose(doc.intro, 'help-intro');
    const toolbar = element('div', 'help-search');
    this.search = field('搜索帮助', 'search', 'tools-help-query', toolbar);
    this.search.placeholder = '搜索帮助内容';
    this.search.setAttribute('aria-controls', 'tools-help-results');
    this.clear = button('清除搜索', () => { this.search.value = ''; this.filter(); this.search.focus(); }, 'help-clear');
    this.clear.hidden = true; toolbar.append(this.clear);
    this.status = element('p', 'help-search-status');
    this.status.setAttribute('role', 'status'); this.status.setAttribute('aria-atomic', 'true');
    const topics = element('nav', 'help-topics'); topics.setAttribute('aria-label', '帮助主题');
    const results = element('div', 'tools-help'); results.id = 'tools-help-results';
    for (const chapter of doc.sections) {
      const topic = button(chapter.title, () => {
        this.active = chapter.id; this.search.value = ''; this.filter();
        this.sidebar.body.scrollTo({ top: 0, behavior: 'instant' });
      }, 'help-topic');
      topic.setAttribute('aria-controls', chapter.id + '-panel'); topics.append(topic);
      const section = element('section', 'help-chapter'); section.setAttribute('aria-labelledby', chapter.id);
      section.id = chapter.id + '-panel';
      const heading = this.heading('h2', chapter);
      this.targets.set(chapter.id, { chapter: chapter.id, node: heading });
      const lead = this.prose(chapter.entries.length ? chapter.html : '', 'help-prose help-chapter-intro');
      section.append(heading, lead);
      const articles = chapter.entries.length ? chapter.entries : [{ id: chapter.id + '-about', title: '项目说明与法律条款', html: chapter.html }];
      const entries = articles.map(article => {
        const node = element('details', 'help-article');
        const summary = element('summary', '', article.title); summary.id = article.id;
        this.targets.set(article.id, { chapter: chapter.id, node: summary, detail: node });
        if (!chapter.entries.length) this.targets.set(chapter.id, { chapter: chapter.id, node: summary, detail: node });
        node.append(summary, this.prose(article.html)); section.append(node);
        return { node, text: node.textContent.toLocaleLowerCase() };
      });
      results.append(section);
      this.chapters.push({ id: chapter.id, node: section, topic, lead, entries, text: (chapter.title + '\n' + lead.textContent).toLocaleLowerCase() });
    }
    this.empty = element('p', 'tools-empty', '没有找到相关内容，试试其他关键词。'); this.empty.hidden = true;
    results.append(this.empty);
    const footer = element('div', 'help-footer');
    for (const [label, id] of [['反馈问题', 'help-反馈问题'], ['关于 Nightcord', 'help-关于-nightcord']]) {
      const link = element('a', '', label); link.href = '#' + id; footer.append(link);
    }
    content.append(intro, toolbar, topics, this.status, results, footer);
    this.search.addEventListener('input', () => this.filter());
    this.listeners?.abort(); this.listeners = new AbortController();
    content.addEventListener('click', event => {
      const link = event.target.closest('a');
      if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const href = link.getAttribute('href');
      if (!href?.startsWith('#')) return;
      const target = this.targets.get(href.slice(1));
      if (!target) return;
      event.preventDefault();
      // Keep the room/invitation fragment intact. Cross-references also work
      // when their destination has been filtered out of the current results.
      this.active = target.chapter; this.search.value = ''; this.filter();
      if (target.detail) target.detail.open = true;
      target.node.focus({ preventScroll: true });
      const body = this.sidebar.body;
      body.scrollTo({ top: body.scrollTop + target.node.getBoundingClientRect().top - body.getBoundingClientRect().top - 24,
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    }, { signal: this.listeners.signal });
    this.filter();
  }

  filter() {
    const words = this.search.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const matches = text => words.every(word => text.includes(word));
    const searching = words.length > 0;
    if (searching && !this.searching) {
      this.savedOpen = new Set(this.chapters.flatMap(chapter => chapter.entries).filter(entry => entry.node.open).map(entry => entry.node));
    }
    let count = 0;
    for (const chapter of this.chapters) {
      const whole = matches(chapter.text);
      let shown = 0;
      for (const entry of chapter.entries) {
        entry.node.hidden = searching && !(whole || matches(entry.text));
        if (searching) entry.node.open = !entry.node.hidden;
        else if (this.searching) entry.node.open = this.savedOpen.has(entry.node);
        if (!entry.node.hidden) shown++;
      }
      chapter.node.hidden = searching ? !shown : chapter.id !== this.active;
      chapter.lead.hidden = searching || !chapter.lead.childElementCount;
      chapter.topic.setAttribute('aria-pressed', String(!searching && chapter.id === this.active));
      count += shown;
    }
    this.searching = searching;
    this.clear.hidden = !this.search.value;
    this.empty.hidden = count > 0;
    this.status.textContent = searching ? `找到 ${count} 项相关内容` : '';
  }
};
})();
