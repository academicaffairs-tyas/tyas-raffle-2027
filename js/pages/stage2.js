// 第二階段：尾牙抽獎畫面（投影用）。長官按抽獎鍵，其餘由操作人員處理。
// 原則：先寫入資料庫成功，才開始動畫；動畫期間不重畫，結束後再依最新快照重畫。
import {
  watchPublic, watchState, watchPeople, watchPrizes, watchCheckins, s2Draw, s2Void, s2Undo,
} from '../store.js';
import { h, confirmBox, run, toast, requireAdmin, roll, sound, confetti, fitText, watchError } from '../ui.js';
import { s2Pool, pendingQueue, drawnList, batchMax, prizeKey } from '../draw.js';

const NBSP = '\u00a0';

// 各監聽最新的快照；null 代表還沒收到第一筆。
const data = { pub: null, state: null, people: null, prizes: null, checkins: null };

let view = 'READY'; // READY：等待抽獎；SHOWING：得獎者停在畫面上
let shown = []; // SHOWING 時畫面上的得獎紀錄：{ prizeId, winnerId, name, table, prize, confirmed }
let n = 1; // 一次抽出幾名
let frontKey = ''; // 佇列最前面那種獎的 prizeKey，換獎時把 n 歸回 1
let busy = false; // 寫入或動畫進行中：不重畫、不接受其他操作
let armAt = 0; // 回到 READY 後短暫停用抽獎鍵，避免連點「下一個」時誤抽
let watchFailed = false;

const H = {}; // 外框上固定存在的元素
const L = {}; // 載入中
const R = {}; // READY 畫面（只建立一次，之後只更新內容，按鈕不會在按下的瞬間被換掉）
let S = null; // SHOWING 畫面（內容有變才重建）
let showSig = '';
let sideSig = null;

const loaded = () => Object.values(data).every((v) => v !== null);

function derive() {
  const people = data.people || [];
  const prizes = data.prizes || [];
  const attendedIds = new Set((data.checkins || []).map((c) => c.pid));
  const pool = s2Pool(people, attendedIds);
  const queue = pendingQueue(prizes);
  return {
    people, prizes, attendedIds, pool, queue,
    maxBatch: batchMax(queue),
    attended: people.filter((p) => attendedIds.has(p.id)).length,
  };
}

/** 只有子節點真的不同時才重排，避免打斷正在按的按鈕。 */
function setKids(parent, kids) {
  const want = kids.filter(Boolean);
  const have = parent.childNodes;
  if (have.length === want.length && want.every((k, i) => have[i] === k)) return;
  parent.replaceChildren(...want);
}

/** 中間區域一次只放一個畫面（其餘不在 DOM 裡），回傳是否有換畫面。 */
function mount(el) {
  if (H.center === el) return false;
  H.center.replaceWith(el);
  H.center = el;
  return true;
}

function zhEn(zh, en) {
  return [h('b', null, zh), ' / ' + en];
}

// ---------- 外框 ----------

function buildShell() {
  H.tZh = h('div', { class: 't-zh' });
  H.tEn = h('div', { class: 't-en' });
  H.mark = h('div', { class: 'watermark', 'aria-hidden': 'true' });

  L.el = h('div', { class: 'stage-center' }, h('div', { class: 'subline' }, '載入中… / Loading'));
  H.center = L.el;
  buildReady();

  H.dot = h('span', { class: 'dot' });
  H.conn = h('span', null, '連線中');
  H.undo = h('button', { type: 'button', class: 'btn small', onclick: (e) => onUndo(e.currentTarget) }, '復原上一筆');
  H.full = h('button', { type: 'button', class: 'btn small', onclick: toggleFull }, '全螢幕');
  H.admin = h('a', { class: 'btn small', href: 'admin.html', target: '_blank', rel: 'noopener' }, '後台');
  H.spacer = h('span', { class: 'spacer' });
  H.test = h('span', { class: 'warn-chip' }, '測試模式');
  H.stats = h('span', { class: 's2-chip' });
  H.foot = h('footer', { class: 'stage-foot' });

  H.count = h('span', { class: 'count' });
  H.list = h('div', { class: 'side-list' });

  document.getElementById('app').replaceChildren(
    h('div', { class: 'stage-wrap' },
      h('main', { class: 'stage-main' },
        h('header', { class: 'stage-head' }, H.tZh, H.tEn),
        H.mark, H.center, H.foot),
      h('aside', { class: 'stage-side' },
        h('div', { class: 'side-head' },
          h('span', null, '得獎名單 ', h('span', { class: 's2-en' }, 'Winners')), H.count),
        H.list)));
  renderFoot(null);
}

function renderHead() {
  const pub = data.pub;
  if (!pub) return;
  H.tZh.textContent = pub.titleZh || '';
  H.tEn.textContent = pub.titleEn || '';
  H.mark.textContent = pub.theme || '';
}

function updateConn() {
  const offline = !navigator.onLine || watchFailed;
  const on = !offline && loaded();
  H.dot.classList.toggle('on', on);
  H.conn.textContent = on ? '已連線' : offline ? '離線' : '連線中';
}

function renderFoot(d) {
  H.stats.textContent = d
    ? `已報到 ${d.attended} 位，可抽 ${d.pool.length} 位，待抽獎項 ${d.queue.length} 個`
    : '';
  setKids(H.foot, [
    H.dot, H.conn, H.undo, H.full, H.admin, H.spacer,
    data.state && data.state.testMode ? H.test : null,
    d ? H.stats : null,
  ]);
}

function renderSide(d) {
  const drawn = drawnList(d.prizes);
  const total = d.prizes.filter((z) => z.status !== 'hold').length;
  H.count.textContent = `${drawn.length} / ${total}`;
  // 名單沒變就不重建，操作人員捲動查看時不會被彈回頂端。
  const sig = JSON.stringify(drawn.map((z) => [z.id, z.winnerId, z.winnerName, z.winnerTable, z.sponsor, z.nameZh]));
  if (sig === sideSig) return;
  sideSig = sig;
  if (!drawn.length) {
    H.list.replaceChildren(h('div', { class: 'side-empty' }, '尚未抽出', h('br'), 'No winners yet'));
    return;
  }
  H.list.replaceChildren(...drawn.map((z) => h('div', { class: 'side-item' },
    h('div', { class: 'n' }, z.winnerName || '', z.winnerTable ? h('span', { class: 'tag' }, `${z.winnerTable} 桌`) : null),
    h('div', { class: 'z' }, (z.sponsor ? z.sponsor + '｜' : '') + (z.nameZh || '')))));
  H.list.scrollTop = 0;
}

// ---------- READY ----------

function prizeCard(compact) {
  const sponsor = h('div', { class: 'sponsor' });
  const zh = h('div', { class: 'p-zh' });
  const en = h('div', { class: 'p-en' });
  const el = h('div', { class: 'prize-card' + (compact ? ' compact' : '') }, sponsor, zh, en);
  const set = (z) => {
    sponsor.textContent = z.sponsor ? `贊助：${z.sponsor}` : '';
    zh.textContent = z.nameZh || '';
    en.textContent = z.nameEn || '';
  };
  return { el, set };
}

function buildReady() {
  R.eyebrow = h('div', { class: 'eyebrow' }, zhEn('目前獎項', 'Current prize'));
  R.card = prizeCard(false);
  R.count = h('div', { class: 'subline' });
  R.minus = h('button', { type: 'button', 'aria-label': '減少一名', onclick: () => step(-1) }, '−');
  R.plus = h('button', { type: 'button', 'aria-label': '增加一名', onclick: () => step(1) }, '+');
  R.num = h('b');
  R.stepEn = h('span', { class: 's2-en' });
  R.stepper = h('div', { class: 'stepper' },
    h('span', null, '一次抽出'), R.minus, R.num, R.plus, h('span', null, '名'), R.stepEn);
  R.note = h('div', { class: 's2-note' });
  R.ctaZh = h('span');
  R.ctaEn = h('small');
  R.cta = h('button', { type: 'button', class: 'cta', onclick: onDraw }, R.ctaZh, R.ctaEn);
  R.why = h('div', { class: 'subline s2-why' });
  R.el = h('div', { class: 'stage-center' });
}

function clampN(d) {
  return Math.max(1, Math.min(n, d.maxBatch, d.pool.length));
}

function step(delta) {
  if (busy) return;
  n += delta;
  render();
}

function renderReady(d) {
  const front = d.queue[0] || null;
  n = clampN(d);
  const maxN = Math.max(1, Math.min(d.maxBatch, d.pool.length));
  const multi = !!front && d.maxBatch > 1;
  const offline = !navigator.onLine;
  const why = !front ? '目前沒有待抽獎項 / No prize in queue'
    : !d.pool.length ? '沒有可抽的人 / No one eligible'
      : offline ? '網路離線，暫時不能抽獎 / Offline' : '';

  if (front) R.card.set(front);
  R.count.textContent = `可抽人數 ${d.pool.length} 位 / ${d.pool.length} eligible`;
  R.num.textContent = String(n);
  R.stepEn.textContent = `/ Draw ${n} at once`;
  R.minus.disabled = n <= 1;
  R.plus.disabled = n >= maxN;
  R.note.textContent = `同款獎項還有 ${d.maxBatch} 個 / ${d.maxBatch} of this prize left`;
  R.ctaZh.textContent = n > 1 ? `抽出 ${n} 名` : '抽獎';
  R.ctaEn.textContent = n > 1 ? `Draw ${n}` : 'DRAW';
  R.cta.disabled = !!why || performance.now() < armAt;
  R.why.textContent = why;

  setKids(R.el, [
    front ? R.eyebrow : null,
    front ? R.card.el : null,
    front && d.pool.length ? R.count : null,
    multi ? R.stepper : null,
    multi ? R.note : null,
    R.cta,
    why ? R.why : null,
  ]);
  mount(R.el);
}

// ---------- SHOWING ----------

/**
 * 建立得獎畫面。waiting = true 是動畫用的版本：版面相同，但名字落定前不掛 .winner / .w-name，
 * 也不顯示桌號與按鈕，滾動中的名字不會被當成得獎者。
 */
function buildShow(items, waiting) {
  const single = items.length === 1;
  const card = prizeCard(true);
  card.set(items[0].prize);
  const slots = items.map((it) => {
    const name = h('div', { class: waiting ? 's2-rollname' : 'w-name' }, waiting ? NBSP : it.name);
    const el = h('div', { class: waiting ? 's2-slot' : 'winner' },
      single ? h('div', { class: 's2-namebox' }, name) : name,
      it.table ? h('div', { class: 'w-table' }, `${it.table} 桌 / Table ${it.table}`) : null,
      h('button', { type: 'button', class: 'btn small', onclick: (e) => onVoid(it, e.currentTarget) }, '不在場，重抽'));
    return { it, el, name };
  });
  const el = h('div', { class: 'stage-center s2-show' + (waiting ? ' s2-anim' : '') },
    h('div', { class: 'eyebrow' }, waiting ? zhEn('抽獎中', 'Drawing') : zhEn('恭喜得獎', 'Congratulations')),
    card.el,
    h('div', { class: 'winners ' + (single ? 'single' : 'many') + (items.length > 8 ? ' dense' : '') + (items.length > 18 ? ' tight' : '') },
      slots.map((s) => s.el)),
    h('div', { class: 'cta-row' },
      h('button', { type: 'button', class: 'cta secondary', onclick: onNext }, h('span', null, '下一個'), h('small', null, 'Next'))));
  return { el, slots, single };
}

/** 單一得獎者的名字：不換行，縮放到剛好塞進框內。元素必須已經在畫面上才量得到寬度。 */
function fitBig(el) {
  const box = el.parentElement;
  if (!box || !box.clientWidth || !box.clientHeight) return;
  fitText(el, Math.max(28, Math.round(Math.min(box.clientHeight * 0.8, window.innerWidth * 0.12))), 28);
}

function fitShown() {
  if (S && S.single && S.el.isConnected) fitBig(S.slots[0].name);
}

/**
 * 依最新的獎項快照整理畫面上的得獎紀錄：
 * 已作廢、已復原、或已換成別人的，就從畫面拿掉；全部拿掉時回到 READY。
 */
function syncShown(prizes) {
  const byId = new Map(prizes.map((z) => [z.id, z]));
  shown = shown.filter((it) => {
    const z = byId.get(it.prizeId);
    if (z && z.status === 'drawn' && z.winnerId === it.winnerId) {
      it.confirmed = true;
      it.prize = z;
      it.name = z.winnerName || it.name;
      it.table = z.winnerTable || '';
      return true;
    }
    // 交易已成功但監聽還沒送到這一筆：先用交易回傳的結果顯示（那已經是寫入成功的資料）。
    return !it.confirmed && !!z && z.status === 'pending';
  });
}

function leaveShow() {
  view = 'READY';
  shown = [];
  S = null;
  showSig = '';
}

function renderShow() {
  const sig = JSON.stringify(shown.map((it) => [
    it.prizeId, it.winnerId, it.name, it.table, it.prize.sponsor, it.prize.nameZh, it.prize.nameEn,
  ]));
  let rebuilt = false;
  if (!S || sig !== showSig) {
    S = buildShow(shown, false);
    showSig = sig;
    rebuilt = true;
  }
  if (mount(S.el) || rebuilt) fitShown();
}

// ---------- 重畫 ----------

function render() {
  if (!H.foot) return;
  updateConn();
  if (busy) return; // 動畫結束時會再呼叫一次 render()，屆時用最新的快照
  renderHead();
  if (!loaded()) {
    mount(L.el);
    return;
  }
  const d = derive();
  const key = d.queue.length ? prizeKey(d.queue[0]) : '';
  if (key !== frontKey) {
    frontKey = key;
    n = 1;
  }
  renderFoot(d);
  renderSide(d);
  syncShown(d.prizes);
  if (view === 'SHOWING' && !shown.length) leaveShow();
  if (view === 'SHOWING') renderShow();
  else renderReady(d);
}

// ---------- 動作 ----------

/** 粗估名字寬度（中日韓文字算全形）。 */
function estWidth(s) {
  let w = 0;
  for (const ch of String(s)) w += ch.codePointAt(0) > 0x2e7f ? 1 : 0.58;
  return w;
}

/**
 * 單一得獎者滾動時的字級：以名單中「偏長但不是最長」的名字決定基準，
 * 多數名字大小一致、不會忽大忽小；特別長的名字才個別縮小，不會被裁掉。
 * 回傳停止函式。
 */
function rollSizer(el, names) {
  const box = el.parentElement;
  const sorted = names.map(String).sort((x, y) => estWidth(x) - estWidth(y));
  el.textContent = sorted[Math.floor((sorted.length - 1) * 0.7)] || NBSP;
  fitBig(el);
  const base = parseFloat(el.style.fontSize) || 0;
  el.textContent = NBSP;
  if (!base) return () => {};
  const mo = new MutationObserver(() => {
    el.style.fontSize = base + 'px';
    const over = el.scrollWidth / box.clientWidth;
    if (over > 1) el.style.fontSize = Math.floor(base / over * 0.98) + 'px';
  });
  mo.observe(el, { childList: true, characterData: true, subtree: true });
  return () => mo.disconnect();
}

function reveal(slot) {
  slot.el.className = 'winner';
  slot.name.className = 'w-name';
}

/** 結果已經寫入資料庫，這裡只負責呈現。 */
async function animate(items, names) {
  const A = buildShow(items, true);
  mount(A.el);
  if (A.single) {
    const s = A.slots[0];
    const stop = rollSizer(s.name, names);
    await roll(s.name, names, s.it.name, 2600);
    stop();
    reveal(s);
    fitBig(s.name);
    return;
  }
  // 每位約 0.9 秒；人數多時縮短，整段不超過 8 秒左右。
  const ms = Math.max(350, Math.min(900, Math.round(8000 / items.length)));
  for (const s of A.slots) {
    s.el.classList.add('now');
    s.el.scrollIntoView({ block: 'nearest' });
    await roll(s.name, names, s.it.name, ms);
    reveal(s);
    sound.pick();
  }
}

async function onDraw() {
  if (busy || view !== 'READY' || !loaded() || performance.now() < armAt) return;
  const d = derive();
  const batch = d.queue.slice(0, clampN(d));
  if (!batch.length || d.pool.length < batch.length) return;
  busy = true;
  sound.tick(); // 在按下的當下啟動音效（Safari 需要使用者手勢）
  R.ctaZh.textContent = '抽獎中…';
  R.ctaEn.textContent = 'Drawing';
  const results = await run(R.cta, () => s2Draw(batch, d.pool));
  if (!results || !results.length) {
    // 沒有寫入成功（例如另一台裝置搶先抽了）：run() 已提示，依最新快照重畫。
    busy = false;
    render();
    return;
  }
  const items = results.map((r) => ({
    prizeId: r.prize.id, winnerId: r.person.id, name: r.person.name || '', table: r.person.table || '',
    prize: r.prize, confirmed: false,
  }));
  try {
    await animate(items, d.pool.map((p) => p.name));
  } catch (e) {
    console.error(e); // 動畫出錯不影響已寫入的結果，照樣顯示得獎者
  }
  shown = items;
  view = 'SHOWING';
  S = null;
  showSig = '';
  busy = false;
  render();
  confetti();
  sound.win();
}

function onNext() {
  if (busy) return;
  leaveShow();
  armAt = performance.now() + 400;
  setTimeout(render, 420);
  render();
}

async function onVoid(it, btn) {
  if (busy) return;
  const ok = await confirmBox(
    `${it.name} 不在場？`,
    `這一筆會作廢：${it.name} 標記為離場（後台可以改回），「${it.prize.nameZh || ''}」回到待抽，可以再抽一次。`,
    '作廢並重抽', true);
  if (!ok || busy) return;
  // 對話框開著的期間，這個獎可能已被別台裝置作廢後重抽給別人；確認仍是同一位才送出。
  const z = (data.prizes || []).find((x) => x.id === it.prizeId);
  if (z && z.winnerId && z.winnerId !== it.winnerId) {
    toast('這一筆剛剛已經變更，畫面已更新，沒有作廢任何人', 'error');
    render();
    return;
  }
  const done = await run(btn, async () => {
    await s2Void(it.prizeId);
    return true;
  });
  if (done) {
    shown = shown.filter((x) => x.prizeId !== it.prizeId);
    toast(`已作廢，${it.name} 標記為離場，獎項回到待抽`, 'ok');
  }
  render();
}

async function onUndo(btn) {
  if (busy) return;
  const history = data.state ? data.state.s2.history : [];
  const last = history[history.length - 1];
  if (!last) {
    toast('沒有可以復原的抽獎');
    return;
  }
  const byId = new Map((data.prizes || []).map((z) => [z.id, z]));
  const lines = (last.items || []).map((x) => {
    const z = byId.get(x.prizeId);
    return z && z.status === 'drawn' && z.winnerId === x.winnerId ? `${z.winnerName}（${z.nameZh || ''}）` : null;
  }).filter(Boolean);
  const body = lines.length
    ? `將取消最近一次抽獎的結果：\n${lines.join('\n')}\n\n得獎者會回到可抽名單，獎項回到待抽。`
    : '最近一次抽獎的結果已經全部作廢，復原後名單與獎項不會有變動。';
  const ok = await confirmBox('復原上一筆抽獎？', body, '復原', true);
  if (!ok || busy) return;
  const done = await run(btn, async () => {
    await s2Undo();
    return true;
  });
  if (done) {
    leaveShow();
    toast('已復原上一筆抽獎', 'ok');
  }
  render();
}

async function toggleFull() {
  const root = document.documentElement;
  try {
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    } else {
      const req = root.requestFullscreen || root.webkitRequestFullscreen;
      if (!req) throw new Error('unsupported');
      await req.call(root);
    }
  } catch (e) {
    console.error(e);
    toast('這個瀏覽器無法切換全螢幕');
  }
}

function onFullChange() {
  H.full.textContent = document.fullscreenElement || document.webkitFullscreenElement ? '離開全螢幕' : '全螢幕';
}

// ---------- 啟動 ----------

function start() {
  buildShell();
  const on = (key) => (value) => {
    data[key] = value;
    watchFailed = false;
    render();
  };
  const onError = (e) => {
    watchFailed = true;
    updateConn();
    watchError(e);
  };
  watchPublic(on('pub'), onError);
  watchState(on('state'), onError);
  watchPeople(on('people'), onError);
  watchPrizes(2, on('prizes'), onError);
  watchCheckins(on('checkins'), onError);
  window.addEventListener('online', render);
  window.addEventListener('offline', render);
  window.addEventListener('resize', () => {
    if (!busy) fitShown();
  });
  document.addEventListener('fullscreenchange', onFullChange);
  document.addEventListener('webkitfullscreenchange', onFullChange);
  render();
}

requireAdmin(start);
