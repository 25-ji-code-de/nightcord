/* SPDX-License-Identifier: AGPL-3.0-only */
class FriendsManager {
  constructor({ eventBus, hostname, getAccessToken }) {
    this.bus = eventBus; this.getAccessToken = getAccessToken;
    this.base = 'https://' + (hostname || 'chat.nightcord.de5.net') + '/api/social';
    this.generation = 0; this.readVersion = 0; this.controller = new AbortController(); this.people = []; this.status = '';
    this.off = [eventBus.on('session:updated', ({ user }) => this.setUser(user)),
      ...['session:unavailable', 'auth:required', 'guest:required'].map(e => eventBus.on(e, () => this.reset()))];
  }
  update() { this.bus.emit('friends:updated'); }
  reset() {
    this.generation++; this.controller.abort(); this.controller = new AbortController();
    this.user = null; this.people = []; this.status = ''; this.registration = null; this.update();
  }
  setUser(user) {
    if (!user?.authenticated) { this.reset(); return; }
    if (this.user?.id !== user.id) this.reset();
    if (JSON.stringify(this.user) === JSON.stringify(user) && this.registration) return;
    this.user = user;
    const gen = this.generation;
    this.registration = this.call('/me', {}).then(() => true).catch(error => {
      if (gen === this.generation) { this.status = error.message; this.registration = null; this.update(); }
      return false;
    });
    this.update();
  }
  async call(path, data, publicRead = false) {
    const gen = this.generation, signal = this.controller.signal;
    const token = publicRead ? null : await this.getAccessToken();
    if (gen !== this.generation) throw Object.assign(new Error('登录状态已变更。'), { code: 'stale_session' });
    if (!publicRead && !token) throw new Error('请先登录 SEKAI Pass。');
    const response = await fetch(this.base + path, {
      method: data === undefined ? 'GET' : 'POST', cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    const value = await response.json();
    if (gen !== this.generation) throw Object.assign(new Error('登录状态已变更。'), { code: 'stale_session' });
    if (!response.ok) {
      if (response.status === 401) { this.reset(); this.bus.emit('auth:required', { error: new Error('请重新登录 SEKAI Pass。') }); }
      const labels = { login_required: '请重新登录 SEKAI Pass。', rate_limited: '请求过于频繁，请稍后再试。',
        not_found: '未找到该账号。请检查 ID，并确认对方是否曾登录过 Nightcord。', invalid_query: '请输入 SEKAI ID、用户名或昵称。',
        same_account: '这是您自己的账号。', friends_full: '您（或对方）现有的好友人数与待处理的好友请求数量之和已达到上限。',
        request_cooldown: '好友请求被拒绝后，需等待 24 小时方可再次发送请求。', relationship_changed: '好友状态已变更，请刷新后重试。' };
      throw Object.assign(new Error(labels[value.code] || '好友功能暂时不可用，请稍后再试。'), { code: value.code });
    }
    return value;
  }
  async ready() {
    if (!this.user) throw new Error('请先登录 SEKAI Pass。');
    if (!this.registration) this.setUser(this.user);
    if (!await this.registration) throw new Error(this.status || '个人资料同步失败，请重试。');
  }
  async refresh() {
    await this.ready();
    const gen = this.generation, version = ++this.readVersion, people = []; let cursor = '';
    do {
      const result = await this.call('/friends' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''));
      people.push(...result.people); cursor = result.next;
    } while (cursor);
    if (gen !== this.generation || version !== this.readVersion) return;
    this.people = people; this.status = ''; this.update();
  }
  search(query) { return this.call('/search?q=' + encodeURIComponent(query.trim())); }
  profile(id) { return this.call('/profile?id=' + encodeURIComponent(id), undefined, true); }
  relationship(id) { return this.call('/relationship?id=' + encodeURIComponent(id)); }
  async act(person, action) {
    await this.ready();
    this.readVersion++;
    const value = await this.call('/friends', { peerId: person.profile.id, requestId: person.requestId, action });
    this.readVersion++;
    this.people = this.people.filter(p => p.profile.id !== person.profile.id);
    if (value.state !== 'none') this.people.push({ profile: person.profile, ...value });
    this.update(); return value;
  }
  destroy() { this.off.forEach(off => off()); this.reset(); }
}
