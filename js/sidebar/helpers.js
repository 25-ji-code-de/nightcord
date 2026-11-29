/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (C) 2025 The 25-ji-code-de Team */
const SidebarHelpers = (() => {
const TITLES = { search: '搜索', inbox: '收件箱', tasks: '任务', help: '帮助' };
const PAGE_SIZE = 50;
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(text, action, className = 'tool-button') {
  const node = element('button', className, text);
  node.type = 'button'; node.addEventListener('click', action);
  return node;
}
function field(label, type, id, parent) {
  const wrapper = element('label', 'tool-field');
  wrapper.append(element('span', 'tool-field-label', label));
  const input = element('input'); input.type = type; input.id = id;
  wrapper.append(input); parent.append(wrapper);
  return input;
}
const messageKey = message => `${message.timestamp}:${message.profile?.id || message.user}`;
const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
const timestamp = value => Number.isSafeInteger(value) && value > 0 && Number.isFinite(new Date(value).getTime()) ? value : null;
const pad = n => String(n).padStart(2, '0');
const localDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const durationText = ms => {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} 分` : `${Math.floor(minutes / 60)} 时 ${minutes % 60} 分`;
};
const listOf = value => Array.isArray(value) ? value : [];
const safeText = (value, size) => typeof value === 'string' ? value.slice(0, size) : '';
function punch(task, now) {
  if (task.done) return;
  task.sessions ||= [];
  const start = timestamp(task.startedAt);
  task.sessions.push({ start: start && start <= now ? start : null, end: now });
  task.startedAt = null; task.completedAt = now; task.done = true;
}
function resume(task, now) {
  task.startedAt = now; task.completedAt = null; task.done = false; task.archived = false;
}
function imprint(value) {
  const d = new Date(value);
  const time = element('time', '', `${localDate(d)} ${localTime(d)}`);
  time.dateTime = d.toISOString(); return time;
}
function taskIcon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg'), use = document.createElementNS(ns, 'use');
  svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false'); svg.setAttribute('class', 'task-icon');
  use.setAttribute('href', `/icons/task-tools.svg#${name}`); svg.append(use); return svg;
}
function clockDial() {
  const ns = 'http://www.w3.org/2000/svg';
  const shape = (tag, attrs) => {
    const node = document.createElementNS(ns, tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    return node;
  };
  const dial = shape('svg', {viewBox:'0 0 220 220', class:'clock-dial', role:'img'});
  for (let i = 0; i < 60; i++) {
    const angle = i * Math.PI / 30;
    const mark = radius => [110 + Math.sin(angle) * radius, 144 - Math.cos(angle) * radius * .86];
    const [x1,y1] = mark(38), [x2,y2] = mark(i % 5 ? 37 : 34);
    dial.append(shape('line', {x1,y1,x2,y2, stroke:'#c2ced9', 'stroke-width':i % 5 ? .6 : 1.4}));
    if (i % 5 === 0) {
      const [x,y] = mark(47);
      const number = shape('text', {x,y:y+3.5, 'text-anchor':'middle', fill:'#edf1f3', 'font-size':11, 'font-family':'Arial, sans-serif','font-weight':700});
      number.textContent = i ? i / 5 : 12; dial.append(number);
    }
  }
  const hand = (len, width) => shape('line', {x1:110,y1:147,x2:110,y2:144-len, stroke:'#f3f5f2', 'stroke-width':width,'stroke-linecap':'round'});
  const hour = hand(20,3.2), minute = hand(30,2);
  dial.append(hour, minute, shape('circle',{cx:110, cy:144, r:2.9, fill:'#cbd8de'}));
  return { dial, set(now) {
    hour.setAttribute('transform', `rotate(${(now.getHours()%12 + now.getMinutes()/60)*30} 110 144)`);
    minute.setAttribute('transform', `rotate(${now.getMinutes()*6} 110 144)`);
    dial.setAttribute('aria-label', '本地时间 ' + localTime(now));
  }};
}
const ticketNumber = task => task.number ? '#' + String(task.number).padStart(3, '0') : '任务';
function timeCard(task) {
  const card = element('section', 'time-card');
  card.append(element('h4','time-card-name','工时记录'));
  const table = element('table'); table.setAttribute('aria-label','分段工时');
  const header = table.createTHead().insertRow();
  for (const text of ['日期','开工','收工','小计']) {
    const th = element('th','',text); th.scope = 'col'; header.append(th);
  }
  const body = table.createTBody();
  const sessions = [...(task.sessions || [])];
  if (!sessions.length && task.completedAt) sessions.push({start:null, end:task.completedAt});
  if (task.startedAt) sessions.push({start:task.startedAt, end:null});
  let total = 0;
  for (const session of sessions) {
    const start = session.start && new Date(session.start), end = session.end && new Date(session.end);
    const day = localDate(start || end);
    const row = body.insertRow(); row.insertCell().textContent = day.slice(5);
    for (const d of [start,end]) {
      const cell = row.insertCell();
      if (d) { const time = imprint(d); time.title = time.textContent; time.textContent = (localDate(d) !== day ? localDate(d).slice(5)+' ' : '') + localTime(d); cell.append(time); }
    }
    const subtotal = row.insertCell();
    if (start && end) { const span = end - start; subtotal.textContent = durationText(span); total += span; }
  }
  for (let i=sessions.length; i<4; i++) {
    const row = body.insertRow(); row.setAttribute('aria-hidden','true'); for(let j=0;j<4;j++) row.insertCell();
  }
  card.append(table);
  if (sessions.some(s => s.start && s.end)) card.append(element('div','card-total','累计　' + durationText(total)));
  return card;
}
const onRail = task => !task.archived && !task.station;


return { TITLES, PAGE_SIZE, element, button, field, messageKey, validDate, timestamp, pad, localDate, localTime, durationText, listOf, safeText, punch, resume, imprint, taskIcon, clockDial, ticketNumber, timeCard, onRail };
})();
