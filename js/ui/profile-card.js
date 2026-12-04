/* SPDX-License-Identifier: AGPL-3.0-only */
class ProfileCardView {
  constructor(ui, manager, view) { this.ui = ui; this.manager = manager; this.view = view; }
  link(profile) { const url = new URL('/', location.origin); url.searchParams.set('profile', profile.id); return url.href; }
  async open(profile) {
    this.dialog?.close();
    const v = this.view, dialog = v.modal('我的个人资料卡', 'profile-card-dialog'); this.dialog = dialog;
    dialog.querySelector('.social-close').setAttribute('aria-label', '关闭个人资料卡');
    const url = this.link(profile), gen = this.manager.generation;
    const preview = v.element('div', 'profile-card-preview');
    const status = v.element('p', 'social-status', '正在生成个人资料卡……'); status.setAttribute('role', 'status');
    const label = v.element('label', 'social-muted', '个人资料卡链接'); label.htmlFor = 'profile-card-link';
    const link = v.element('input', 'social-input'); link.id = 'profile-card-link'; link.value = url; link.readOnly = true;
    link.addEventListener('click', () => link.select());
    const actions = v.element('div', 'profile-card-actions');
    const copy = v.button('复制链接', async () => {
      try { await navigator.clipboard.writeText(url); status.textContent = '链接已复制！快分享给您想建立联系的人吧。'; }
      catch { link.focus(); link.select(); status.textContent = '请复制下方选定的个人资料卡链接。'; }
    }, true);
    copy.disabled = true;
    let imageUrl;
    const save = v.button('保存图片', () => {
      const anchor = document.createElement('a'); anchor.href = imageUrl; anchor.download = 'Nightcord-个人资料卡.png';
      document.body.append(anchor); anchor.click(); anchor.remove(); status.textContent = '已开始下载个人资料卡图片。';
    }); save.disabled = true;
    actions.append(copy, save);
    let share;
    if (navigator.share) {
      share = v.button('分享个人资料卡', async () => {
      try { await navigator.share({ title: profile.displayName + ' 的 Nightcord 个人资料卡', text: '在 Nightcord 上加我为好友吧！', url }); }
      catch (error) { if (error.name !== 'AbortError') status.textContent = '当前无法直接分享，您可以选择复制链接或保存图片。'; }
      });
      share.disabled = true; actions.append(share);
    }
    dialog.append(preview, actions, status, label, link,
      v.element('p', 'social-muted', '个人资料卡包含您的头像、昵称、用户名、个性签名及 SEKAI ID。他人可通过链接查看您的个人资料并发送好友请求。'));
    dialog.addEventListener('close', () => {
      if (imageUrl) URL.revokeObjectURL(imageUrl);
      if (this.dialog === dialog) this.dialog = null;
    }, { once: true });
    dialog.showModal();
    try {
      await this.manager.ready();
      if (!dialog.open || gen !== this.manager.generation) return;
      copy.disabled = false; if (share) share.disabled = false;
      const canvas = await this.draw(profile);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!dialog.open || gen !== this.manager.generation) return;
      if (!blob) throw new Error('无法生成个人资料卡图片。请重试。');
      imageUrl = URL.createObjectURL(blob);
      const image = v.element('img', ''); image.src = imageUrl;
      image.alt = `${profile.displayName} 的个人资料卡，${profile.username ? '@' + profile.username + '，' : ''}SEKAI ID：${profile.id}。${profile.bio || ''}`;
      preview.append(image); save.disabled = false; status.textContent = '个人资料卡已生成；您可以保存图片或分享链接。';
    } catch (error) { if (dialog.open) status.textContent = error.message || '生成失败。请关闭后重试。'; }
  }
  async draw(profile) {
    const canvas = document.createElement('canvas'); canvas.width = 960; canvas.height = 1170;
    const ctx = canvas.getContext('2d'); ctx.scale(1.5, 1.5);
    const styles = getComputedStyle(document.documentElement);
    const color = (name, fallback) => styles.getPropertyValue(name).trim() ? `rgb(${styles.getPropertyValue(name).trim()})` : fallback;
    const bg = color('--sekai-surface-raised', '#302c40'), fg = color('--sekai-fg', '#f1edf7');
    const muted = color('--sekai-fg-muted', '#c4bbd4'), accent = color('--sekai-accent', '#ba9acb');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, 640, 780);
    ctx.fillStyle = accent; ctx.globalAlpha = .12;
    ctx.beginPath(); ctx.arc(575, 85, 175, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(12, 735, 130, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = 1;
    ctx.strokeStyle = accent; ctx.globalAlpha = .35; ctx.strokeRect(24, 24, 592, 732); ctx.globalAlpha = 1;
    const font = 'system-ui, "Microsoft YaHei", sans-serif';
    const line = (text, x, y, size, fill = fg, weight = '400') => {
      ctx.font = `${weight} ${size}px ${font}`; ctx.fillStyle = fill; ctx.fillText(text, x, y);
    };
    const wrap = (text, x, y, width, size, height, max, fill = fg, weight = '400') => {
      ctx.font = `${weight} ${size}px ${font}`;
      let row = '', lines = [];
      for (const ch of Array.from(text)) {
        if (ch === '\n' || ctx.measureText(row + ch).width > width) { lines.push(row); row = ch === '\n' ? '' : ch; }
        else row += ch;
      }
      lines.push(row);
      if (lines.length > max) { lines = lines.slice(0, max); lines[max - 1] = lines[max - 1].slice(0, -1) + '…'; }
      lines.forEach((s, i) => line(s, x, y + i * height, size, fill, weight));
    };
    line('NIGHTCORD', 56, 72, 20, accent, '700'); line('25:00 / FRIEND CARD', 56, 101, 12, muted);
    ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(104, 196, 48, 0, Math.PI * 2); ctx.fill();
    line(Array.from(profile.displayName || '?')[0], 80, 211, 38, bg, '600');
    try {
      const avatar = new URL(profile.avatarUrl);
      if (avatar.protocol === 'https:' && !avatar.username && !avatar.password) {
        const image = await new Promise((resolve, reject) => {
          const img = new Image(); const timer = setTimeout(() => { img.src = ''; reject(new Error('timeout')); }, 3000);
          img.crossOrigin = 'anonymous'; img.referrerPolicy = 'no-referrer';
          img.onload = () => { clearTimeout(timer); resolve(img); }; img.onerror = () => { clearTimeout(timer); reject(new Error('avatar')); }; img.src = avatar.href;
        });
        ctx.save(); ctx.beginPath(); ctx.arc(104, 196, 48, 0, Math.PI * 2); ctx.clip();
        const size = Math.min(image.naturalWidth, image.naturalHeight);
        ctx.drawImage(image, (image.naturalWidth - size) / 2, (image.naturalHeight - size) / 2, size, size, 56, 148, 96, 96); ctx.restore();
      }
    } catch { /* Cross-origin avatars may not support export; keep the generated avatar. */ }
    wrap(profile.displayName, 56, 302, 528, 34, 42, 2, fg, '600');
    wrap(profile.username ? '@' + profile.username : 'SEKAI Pass', 56, 388, 528, 17, 25, 2, muted);
    wrap(profile.bio || '在 Nightcord 结识新的伙伴。', 56, 462, 528, 20, 31, 3);
    ctx.strokeStyle = muted; ctx.globalAlpha = .25; ctx.beginPath(); ctx.moveTo(56, 563); ctx.lineTo(584, 563); ctx.stroke(); ctx.globalAlpha = 1;
    line('SEKAI ID', 56, 599, 12, muted, '600');
    wrap(profile.id, 56, 629, 528, 13, 22, 4);
    line('在 Nightcord 中搜索此 ID，即可向我发送好友请求。', 56, 733, 16, accent);
    return canvas;
  }
}
