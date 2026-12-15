/* SPDX-License-Identifier: AGPL-3.0-only */
(function (global) {
  'use strict';

  function safeAvatar(value) {
    if (!value) return null;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
    } catch { return null; }
  }

  function actionIcon(name) {
    const paths = {
      close: 'M18 6 6 18M6 6l12 12',
      edit: 'm16 3 5 5M3 21l5-1L20 8a3.54 3.54 0 0 0-5-5L3 15v6Z',
      refresh: 'M3 12a9 9 0 0 1 15.36-6.36L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.36 6.36L3 16M8 16H3v5',
      logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
      login: 'M15 5h4v14h-4M8 8l4 4-4 4M3 12h9',
      message: 'M21 15a3 3 0 0 1-3 3H7l-4 3V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v9Z',
      friends: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M20 8v6M17 11h6',
      card: 'M3 5h18v14H3zM7 9h3v3H7zM14 9h3M14 13h3M7 16h10',
      chevron: 'm8 10 4 4 4-4',
    };
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('fill', 'none');
    icon.setAttribute('stroke', 'currentColor');
    icon.setAttribute('stroke-width', '1.75');
    icon.setAttribute('stroke-linecap', 'round');
    icon.setAttribute('stroke-linejoin', 'round');
    icon.setAttribute('aria-hidden', 'true');
    icon.setAttribute('focusable', 'false');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', paths[name]);
    icon.appendChild(path);
    return icon;
  }

  class NightcordProfileUI {
    constructor(ui) {
      this.ui = ui;
      this.dialog = null;
      this.triggers = new WeakMap();
    }

    avatar(element, profile, fallback = element.dataset.avatarFallback ?? element.textContent) {
      const source = safeAvatar(profile && profile.avatarUrl);
      element.dataset.avatarFallback = fallback;
      const existing = element.querySelector('img');
      if (!source) {
        if (existing || element.textContent !== fallback) element.textContent = fallback;
        return;
      }
      if (existing?.getAttribute('src') === source) return;
      const image = document.createElement('img');
      image.alt = '';
      image.loading = 'lazy';
      image.referrerPolicy = 'no-referrer';
      image.decoding = 'async';
      image.addEventListener('error', () => {
        // A superseded request must not remove the user's new avatar.
        if (image.parentNode === element) element.textContent = element.dataset.avatarFallback;
      }, { once: true });
      // Configure loading and referrer policy before assigning the request URL.
      image.src = source;
      element.replaceChildren(image);
    }

    badge(profile) {
      if (profile?.authenticated !== true) return null;
      const badge = document.createElement('span');
      badge.className = 'identity-badge identity-badge--verified';
      badge.title = '身份已由 SEKAI Pass 验证';
      badge.setAttribute('role', 'img');
      badge.setAttribute('aria-label', badge.title);
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('viewBox', '0 0 24 24');
      icon.setAttribute('aria-hidden', 'true');
      icon.setAttribute('focusable', 'false');
      const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      shape.setAttribute('fill', 'currentColor');
      shape.setAttribute('fill-rule', 'evenodd');
      shape.setAttribute('d', 'M23 12l-2.44-2.79.34-3.69-3.61-.82L15.4 1.5 12 2.96 8.6 1.5 6.71 4.7 3.1 5.51l.34 3.7L1 12l2.44 2.79-.34 3.7 3.61.82L8.6 22.5l3.4-1.47 3.4 1.46 1.89-3.19 3.61-.82-.34-3.69L23 12zm-12.91 4.72L5.86 12.48l1.41-1.41 2.82 2.83 6.83-6.85 1.41 1.41-8.24 8.26z');
      icon.appendChild(shape);
      badge.appendChild(icon);
      return badge;
    }

    makeTrigger(element, profile, options) {
      if (!profile) return;
      let trigger = this.triggers.get(element);
      if (!trigger) {
        trigger = {};
        this.triggers.set(element, trigger);
        element.addEventListener('click', () => this.open(trigger.profile, trigger.options));
        element.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.open(trigger.profile, trigger.options); }
        });
      }
      trigger.profile = profile;
      trigger.options = options;
      element.classList.add('profile-trigger');
      element.tabIndex = 0;
      element.setAttribute('role', 'button');
      element.setAttribute('aria-label', `查看 ${profile.displayName} 的资料`);
    }

    open(snapshot, { fromMessage = false, resolved = false } = {}) {
      // Resolve on activation: old message triggers retain their original snapshot.
      // Only an exact identity match can supply current profile data.
      const current = snapshot.id && this.ui.roster.find(member => member.profile?.id === snapshot.id)?.profile;
      const known = !current && this.ui.storage?.getKnownProfile(snapshot.id);
      const profile = resolved ? snapshot : current || known || snapshot;
      const historical = fromMessage && !current && !known;
      if (this.dialog) this.dialog.close();
      const previousFocus = document.activeElement;
      const own = this.ui.currentUser && this.ui.currentUser.id === profile.id;
      const dialog = document.createElement('dialog');
      this.dialog = dialog;
      dialog.className = 'sekai-modal user-profile-dialog';
      dialog.setAttribute('aria-labelledby', 'profile-title');
      let closing;
      const dismiss = () => {
        if (closing) return closing;
        if (global.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          dialog.close();
          return Promise.resolve();
        }
        closing = new Promise(resolve => {
          dialog.classList.add('is-closing');
          let fallbackTimer;
          const finish = () => {
            clearTimeout(fallbackTimer);
            dialog.removeEventListener('animationend', onAnimationEnd);
            dialog.close();
            resolve();
          };
          const onAnimationEnd = event => {
            if (event.target === dialog && event.animationName === 'profile-dialog-out') finish();
          };
          dialog.addEventListener('animationend', onAnimationEnd);
          fallbackTimer = setTimeout(finish, 220);
        });
        return closing;
      };
      const close = document.createElement('button');
      close.type = 'button'; close.className = 'profile-close';
      close.setAttribute('aria-label', '关闭资料');
      close.title = '关闭';
      close.appendChild(actionIcon('close'));
      close.addEventListener('click', dismiss);
      dialog.appendChild(close);

      const header = document.createElement('header'); header.className = 'profile-header';
      const eyebrow = document.createElement('p'); eyebrow.className = 'profile-eyebrow';
      eyebrow.textContent = own ? '我的资料' : '成员资料';
      const summary = document.createElement('div'); summary.className = 'profile-summary';
      const avatar = document.createElement('span');
      const fallback = this.ui.generateAvatar(profile.displayName || '访客');
      avatar.className = `avatar profile-avatar ${fallback.color}`;
      avatar.textContent = fallback.avatar;
      this.avatar(avatar, profile);
      const heading = document.createElement('div'); heading.className = 'profile-heading';
      const title = document.createElement('h2');
      title.id = 'profile-title';
      const name = document.createElement('span'); name.textContent = profile.displayName || '访客';
      title.appendChild(name);
      const badge = this.badge(profile);
      if (badge) title.appendChild(badge);
      heading.appendChild(title);
      if (known && !resolved) {
        const context = document.createElement('p');
        context.className = 'profile-handle profile-cache-note';
        context.textContent = '最后已知资料';
        heading.appendChild(context);
      }
      if (historical || (fromMessage && snapshot.displayName !== profile.displayName)) {
        const context = document.createElement('p');
        context.className = 'profile-handle profile-snapshot-note';
        context.textContent = historical ? '发送时昵称' : `发送时昵称：${snapshot.displayName}`;
        heading.appendChild(context);
      }
      if (profile.username) {
        const handle = document.createElement('p');
        handle.className = 'profile-handle'; handle.textContent = `@${profile.username}`;
        heading.appendChild(handle);
      }
      summary.append(avatar, heading);
      header.append(eyebrow, summary);
      dialog.appendChild(header);

      const body = document.createElement('div'); body.className = 'profile-body';
      const bioLabel = document.createElement('h3'); bioLabel.className = 'profile-section-label'; bioLabel.textContent = '个性签名';
      const description = document.createElement('p');
      description.className = 'profile-bio'; description.textContent = profile.bio || (profile.authenticated ? '还没有填写个性签名。' : '您的访客资料存储在此浏览器中；清除 Cookie 或切换浏览器后，资料将会更改。登录 SEKAI Pass 即可在不同设备上使用同一账号并显示您的头像和签名。');
      if (!profile.bio) description.classList.add('profile-bio--empty');
      body.append(bioLabel, description);

      const details = document.createElement('details'); details.className = 'profile-identity';
      const disclosure = document.createElement('summary');
      const disclosureLabel = document.createElement('span'); disclosureLabel.textContent = profile.authenticated ? '账号信息' : '访客身份';
      disclosure.append(disclosureLabel, actionIcon('chevron'));
      const identityContent = document.createElement('div'); identityContent.className = 'profile-identity-content';
      const label = document.createElement('p'); label.className = 'profile-id-label'; label.textContent = profile.authenticated ? 'SEKAI ID' : '访客 ID';
      const identity = document.createElement('code'); identity.className = 'profile-id'; identity.textContent = profile.id || '未连接';
      identityContent.append(label, identity);
      details.append(disclosure, identityContent);
      dialog.appendChild(body);

      const actions = document.createElement('div'); actions.className = 'profile-actions';
      const action = (text, icon, callback, className = '') => {
        const button = document.createElement('button'); button.type = 'button';
        button.className = `profile-action ${className}`;
        const label = document.createElement('span'); label.textContent = text;
        button.append(actionIcon(icon), label);
        button.addEventListener('click', async () => {
          if (button.disabled) return;
          button.disabled = true;
          try {
            await dismiss();
            await callback();
          } catch { this.ui.showError('操作未完成，请重试。'); }
        });
        return button;
      };
      if (own && profile.authenticated) {
        if (this.ui.friendsView) actions.append(
          action('分享我的个人资料卡', 'card', () => this.ui.friendsView.card.open(profile), 'profile-action--primary'),
          action('我的好友 · 添加好友', 'friends', () => this.ui.friendsView.open()),
        );
        const settings = document.createElement('a'); settings.className = 'profile-action profile-action--primary';
        const settingsLabel = document.createElement('span'); settingsLabel.textContent = '编辑 SEKAI Pass 资料';
        settings.append(actionIcon('edit'), settingsLabel);
        settings.href = 'https://id.nightcord.de5.net/settings'; settings.target = '_blank'; settings.rel = 'noopener noreferrer';
        actions.appendChild(settings);
        const secondary = document.createElement('div'); secondary.className = 'profile-secondary-actions';
        secondary.append(
          action('同步资料', 'refresh', () => this.ui.onRefreshProfile?.()),
          action('退出登录', 'logout', () => this.ui.onLogout?.(), 'profile-action--quiet'),
        );
        actions.appendChild(secondary);
      } else if (own && !profile.authenticated) {
        actions.append(
          action('使用 SEKAI Pass 登录', 'login', () => this.ui.sekaiPassLoginCallback?.(), 'profile-action--primary'),
          action('修改访客昵称', 'edit', () => {
            this.ui.showNameChooser({ mode: 'change', currentName: profile.displayName }, (name) => this.ui.onSetUser?.(name), this.ui.sekaiPassLoginCallback);
          }, 'profile-action--quiet'),
        );
      }
      if (!own && profile.authenticated && !resolved && this.ui.currentUser?.authenticated && this.ui.directMessages?.mode !== 'off' && this.ui.directMessageView) {
        actions.appendChild(action('发私信', 'message', () => this.ui.directMessageView.start(profile), 'profile-action--primary'));
      }
      let friendActions;
      if (!own && profile.authenticated && this.ui.friendsView) {
        friendActions = document.createElement('div'); friendActions.className = 'profile-friend-actions'; actions.append(friendActions);
      }
      if (actions.childElementCount) dialog.appendChild(actions);
      if (!own) {
        const preferences = document.createElement('div'); preferences.className = 'profile-preferences';
        this.ui.alerts?.view.profile(profile, preferences);
        if (preferences.childElementCount) dialog.appendChild(preferences);
      }
      const meta = document.createElement('div'); meta.className = 'profile-meta';
      meta.appendChild(details); dialog.appendChild(meta);
      dialog.addEventListener('cancel', event => { event.preventDefault(); void dismiss(); });
      let backdropDown = false;
      dialog.addEventListener('pointerdown', event => {
        const rect = dialog.getBoundingClientRect();
        backdropDown = event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom);
      });
      dialog.addEventListener('click', event => {
        if (backdropDown && event.target === dialog) void dismiss();
        backdropDown = false;
      });
      dialog.addEventListener('close', () => {
        dialog.remove();
        if (this.dialog === dialog) {
          this.dialog = null;
          if (previousFocus && previousFocus.isConnected) previousFocus.focus();
        }
      }, { once: true });
      document.body.appendChild(dialog);
      dialog.showModal();
      if (friendActions) void this.ui.friendsView.profileActions(friendActions, profile, resolved);
    }
  }

  global.NightcordProfileUI = NightcordProfileUI;
})(window);
