// 後台入口：登入後監聽所有資料，依分頁顯示。各分頁的表單只建立一次，快照進來時只重畫清單與統計。
import { h, requireAdmin, logoutButton, watchError } from '../ui.js';
import {
  watchPublic, watchSecret, watchState, watchPeople, watchPrizes, watchCheckins, watchLog, watchConnection,
} from '../store.js';
import { data } from './admin/common.js';
import * as overview from './admin/overview.js';
import * as people from './admin/people.js';
import * as prizes from './admin/prizes.js';
import * as log from './admin/log.js';

const TABS = [
  { id: 'overview', label: '總覽', build: overview.build, render: overview.render },
  { id: 'people', label: '名單', build: people.build, render: people.render },
  { id: 's1', label: '第一階段獎項', build: prizes.build1, render: prizes.render1 },
  { id: 's2', label: '第二階段獎項', build: prizes.build2, render: prizes.render2 },
  { id: 'log', label: '紀錄', build: log.build, render: log.render },
];
const SOURCES = ['pub', 'secret', 'state', 'people', 'prizes1', 'prizes2', 'checkins', 'log'];

const loaded = new Set();
let active = 'overview';
let queued = false;
let testBadge;
let loading;
let offline;

function tabFromHash() {
  const id = location.hash.replace(/^#/, '');
  return TABS.some((t) => t.id === id) ? id : 'overview';
}

function start() {
  const root = document.getElementById('app');
  testBadge = h('span', { class: 'badge test', id: 'testBadge', hidden: true }, '測試模式');
  offline = h('span', { class: 'badge bad', id: 'offlineBadge', hidden: true }, '連線中斷，資料可能不是最新');
  const head = h('header', { class: 'panel-head' }, h('h1', null, '抽獎後台'), offline, testBadge, logoutButton());
  const nav = h('nav', { class: 'tabs', role: 'tablist' }, TABS.map((t) => {
    t.button = h('button', {
      class: 'tab', type: 'button', role: 'tab', dataset: { tab: t.id },
      // 分頁記在網址的 hash，重新整理後會留在同一頁。
      onclick: () => { location.hash = t.id; },
    }, t.label);
    return t.button;
  }));
  loading = h('div', { class: 'page' }, h('div', { class: 'empty' }, '資料載入中，請稍候。'));
  for (const t of TABS) {
    t.page = t.build();
    t.page.hidden = true;
  }
  root.replaceChildren(head, nav, loading, ...TABS.map((t) => t.page));

  const on = (key) => (value) => {
    data[key] = value;
    loaded.add(key);
    schedule();
  };
  watchConnection((ok) => {
    data.online = ok;
    offline.hidden = ok || !ready();
  });
  watchPublic(on('pub'), watchError);
  watchSecret(on('secret'), watchError);
  watchState(on('state'), watchError);
  watchPeople(on('people'), watchError);
  watchPrizes(1, on('prizes1'), watchError);
  watchPrizes(2, on('prizes2'), watchError);
  watchCheckins(on('checkins'), watchError);
  watchLog(on('log'), watchError);

  window.addEventListener('hashchange', () => show(tabFromHash()));
  show(tabFromHash());
}

function ready() {
  return SOURCES.every((k) => loaded.has(k));
}

function show(id) {
  active = id;
  for (const t of TABS) {
    const on = t.id === id;
    t.button.classList.toggle('on', on);
    t.button.setAttribute('aria-selected', on ? 'true' : 'false');
    t.page.hidden = !on || !ready();
  }
  if (ready()) render();
}

/** 同一瞬間進來的多個快照合併成一次重畫。 */
function schedule() {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    render();
  });
}

function render() {
  // 八份資料都到齊才顯示，避免只到一半時出現「數量不符」之類的假警示。
  if (!ready()) return;
  loading.hidden = true;
  testBadge.hidden = !data.state.testMode;
  const tab = TABS.find((t) => t.id === active);
  tab.page.hidden = false;
  tab.render();
}

requireAdmin(start);
