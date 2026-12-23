// 第二階段：尾牙抽獎畫面（投影用）。長官按抽獎鍵，其餘由操作人員處理。
// 原則：先寫入資料庫成功，才開始動畫；動畫期間不重畫，結束後再依最新快照重畫。
import {
  watchPublic, watchState, watchPeople, watchPrizes, watchCheckins, watchConnection, s2Draw, s2Void, s2Undo,
} from '../store.js';
import { h, confirmBox, run, toast, requireAdmin, roll, sound, confetti, fitText, watchError, bi, ensureFonts, stageScene } from '../ui.js';
import { s2Pool, pendingQueue, drawnList, batchMax, prizeKey, tableZh, tableEn, prizeMain, prizeSub } from '../draw.js';

const NBSP = '\u00a0';

// 各監聽最新的快照；null 代表還沒收到第一筆。
const data = { pub: null, state: null, people: null, prizes: null, checkins: null };

let view = 'READY'; // READY：等待抽獎；SHOWING：得獎者停在畫面上
let shown = []; // SHOWING 時畫面上的得獎紀錄：{ prizeId, winnerId, name, table, prize, rev, confirmed }
let n = 1; // 一次抽出幾名
let frontKey = ''; // 佇列最前面那種獎的 prizeKey，換獎時把 n 歸回 1
let busy = false; // 寫入或動畫進行中：不重畫、不接受其他操作
let armAt = 0; // 回到 READY 後短暫停用抽獎鍵，避免連點「下一個」時誤抽
let connected = false; // 是否收得到伺服器的即時資料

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

const sponsorText = (x) => (x ? `From ${x}` : '');

// ---------- 外框 ----------

function buildShell() {
  H.tZh = h('div', { class: 't-zh' });
  H.tEn = h('div', { class: 't-en' });
  H.scene = stageScene();

  L.el = h('div', { class: 'stage-center' }, h('div', { class: 'lead' }, bi('Loading', '載入中')));
  H.center = L.el;
  buildReady();

  H.dot = h('span', { class: 'dot' });
  H.conn = h('span', null, 'Connecting');
  H.undo = h('button', { type: 'button', class: 'btn small', onclick: (e) => onUndo(e.currentTarget) }, bi('Undo', '復原上一筆'));
  H.full = h('button', { type: 'button', class: 'btn small', onclick: toggleFull }, bi('Full screen', '全螢幕'));
  H.admin = h('a', { class: 'btn small', href: 'admin.html', target: '_blank', rel: 'noopener' }, bi('Admin', '後台'));
  H.spacer = h('span', { class: 'spacer' });
  H.test = h('span', { class: 'warn-chip' }, 'Test mode 測試模式');
  H.stats = h('span', { class: 's2-chip' });
  H.foot = h('footer', { class: 'stage-foot' });

  H.count = h('span', { class: 'count' });
  H.list = h('div', { class: 'side-list' });

  document.getElementById('app').replaceChildren(
    h('div', { class: 'stage-wrap' },
      h('main', { class: 'stage-main' },
        H.scene.el, h('header', { class: 'stage-head' }, H.tEn, H.tZh),
        H.center, H.foot),
      h('aside', { class: 'stage-side' },
        h('div', { class: 'side-head' },
          h('span', null, bi('Winners', '得獎名單')), H.count),
        H.list)));
  renderFoot(null);
}

function renderHead() {
  const pub = data.pub;
  if (!pub) return;
  H.tZh.textContent = pub.titleZh || '';
  H.tEn.textContent = pub.titleEn || '';
  H.scene.theme(pub.theme || '');
}

function updateConn() {
  const on = navigator.onLine && connected && loaded();
  H.dot.classList.toggle('on', on);
  const [en, zh] = on ? ['Connected', '已連線'] : !navigator.onLine ? ['Offline', '離線'] : loaded() ? ['Reconnecting', '連線中斷，重新連線中'] : ['Connecting', '連線中'];
  H.conn.textContent = en;
  H.conn.title = zh;
}

function renderFoot(d) {
  H.stats.textContent = d ? `${d.attended} checked in, ${d.pool.length} in the draw, ${d.queue.length} ${d.queue.length === 1 ? 'prize' : 'prizes'} to go` : '';
  H.stats.title = d ? `已報到 ${d.attended} 位，可抽 ${d.pool.length} 位，待抽獎項 ${d.queue.length} 個` : '';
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
  const sig = JSON.stringify(drawn.map((z) => [z.id, z.winnerId, z.winnerName, z.winnerTable, z.sponsor, z.nameZh, z.nameEn]));
  if (sig === sideSig) return;
  sideSig = sig;
  if (!drawn.length) {
    H.list.replaceChildren(h('div', { class: 'side-empty' }, 'The first winner will appear here.', h('div', { class: 'zh', lang: 'zh-Hant' }, '尚未抽出')));
    return;
  }
  H.list.replaceChildren(...drawn.map((z) => h('div', { class: 'side-item' },
    h('div', { class: 'n' }, z.winnerName || '', z.winnerTable ? h('span', { class: 'tag', title: tableZh(z.winnerTable) }, tableEn(z.winnerTable)) : null),
    h('div', { class: 'z' }, [prizeMain(z), z.sponsor].filter(Boolean).join(', ')))));
  H.list.scrollTop = 0;
}

// ---------- READY ----------

function prizeCard(compact) {
  const sponsor = h('div', { class: 'sponsor' });
  const main = h('div', { class: 'p-main' });
  const sub = h('div', { class: 'p-sub zh', lang: 'zh-Hant' });
  const el = h('div', { class: 'prize-card' + (compact ? ' compact' : '') }, sponsor, main, sub);
  const set = (z) => {
    sponsor.textContent = sponsorText(z.sponsor);
    main.textContent = prizeMain(z);
    const w = estWidth(prizeMain(z));
    main.classList.toggle('long', !compact && w > 12 && w <= 26);
    main.classList.toggle('xlong', !compact && w > 26);
    sub.textContent = prizeSub(z);
    el.dataset.zh = z.nameZh || '';
    el.dataset.en = z.nameEn || '';
  };
  return { el, set };
}

function buildReady() {
  R.eyebrow = h('div', { class: 'lead' }, bi('Now drawing', '目前獎項'));
  R.card = prizeCard(false);
  R.count = h('div', { class: 'subline' });
  R.minus = h('button', { type: 'button', 'aria-label': '減少一名', onclick: () => step(-1) }, '−');
  R.plus = h('button', { type: 'button', 'aria-label': '增加一名', onclick: () => step(1) }, '+');
  R.num = h('b');
  R.stepper = h('div', { class: 'stepper' },
    h('span', null, 'Draw'), R.minus, R.num, R.plus, h('span', null, bi('at once', '一次抽出幾名')));
  R.note = h('div', { class: 's2-note' });
  R.ctaEn = h('span');
  R.ctaZh = h('small', { class: 'zh', lang: 'zh-Hant' });
  R.cta = h('button', { type: 'button', class: 'cta', onclick: onDraw }, R.ctaEn, R.ctaZh);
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
  const why = !front ? ['No prizes waiting. Add one on the admin page.', '目前沒有待抽獎項']
    : !d.pool.length ? ['No one left in the draw.', '沒有可抽的人']
      : offline ? ['Offline. Drawing is paused.', '網路離線，暫時不能抽獎'] : null;

  if (front) R.card.set(front);
  R.count.replaceChildren(...bi(`${d.pool.length} ${d.pool.length === 1 ? 'person' : 'people'} in the draw`, `可抽人數 ${d.pool.length} 位`));
  R.num.textContent = String(n);
  R.minus.disabled = n <= 1;
  R.plus.disabled = n >= maxN;
  R.note.replaceChildren(...bi(`${d.maxBatch} of this prize left`, `同款獎項還有 ${d.maxBatch} 個`));
  R.ctaZh.textContent = n > 1 ? `抽出 ${n} 名` : '抽獎';
  R.ctaEn.textContent = n > 1 ? `Draw ${n} winners` : 'Draw a winner';
  R.cta.disabled = !!why || performance.now() < armAt;
  R.why.replaceChildren(...(why ? bi(...why) : []));
  H.scene.mode('one');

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
      it.table ? h('div', { class: 'w-table' }, bi(tableEn(it.table), tableZh(it.table))) : null,
      h('button', { type: 'button', class: 'btn small', onclick: (e) => onVoid(it, e.currentTarget) }, 'Not here, redraw 不在場，重抽'));
    return { it, el, name };
  });
  const el = h('div', { class: 'stage-center s2-show' + (waiting ? ' s2-anim' : '') },
    h('div', { class: 'lead' }, waiting ? bi('Drawing', '抽獎中') : bi('Congratulations', '恭喜得獎')),
    card.el,
    h('div', {
      class: 'winners ' + (single ? 'single' : 'many') + (items.length > 8 ? ' dense' : ''),
      style: single ? null : `--cols: ${colsFor(items.length)}`,
    }, slots.map((s) => s.el)),
    h('div', { class: 'cta-row' },
      h('button', { type: 'button', class: 'cta secondary', onclick: onNext }, h('span', null, 'Next prize'), h('small', { class: 'zh' }, '下一個'))));
  return { el, slots, single };
}

/** 一次抽多名時每列放幾位：盡量排成整齊的兩三列。 */
function colsFor(count) {
  if (count <= 3) return count;
  if (count === 4) return 4;
  if (count <= 6) return 3;
  if (count <= 8) return 4;
  if (count <= 15) return 5;
  if (count <= 24) return 6;
  return 8;
}

/**
 * 多位得獎者：先縮小單字比格子寬的名字，再整體縮小到一頁放得下。
 * 投影時沒有人會去捲動畫面，每一位都必須直接看得到。
 */
function fitMany(root, names) {
  const box = root.querySelector('.winners.many');
  if (!box || !box.clientWidth) return;
  for (let scale = 1; scale >= 0.4; scale -= 0.06) {
    box.style.setProperty('--s', scale.toFixed(2));
    for (const el of names) {
      el.style.fontSize = '';
      let size = parseFloat(getComputedStyle(el).fontSize);
      while (size > 14 && el.scrollWidth > el.clientWidth) {
        size -= 1;
        el.style.fontSize = size + 'px';
      }
    }
    if (box.scrollHeight <= box.clientHeight + 1) return;
  }
}

/** 單一得獎者的名字：不換行，縮放到剛好塞進框內。元素必須已經在畫面上才量得到寬度。 */
function fitBig(el) {
  const box = el.parentElement;
  if (!box || !box.clientWidth || !box.clientHeight) return;
  fitText(el, Math.max(28, Math.round(Math.min(box.clientHeight * 0.78, window.innerWidth * 0.12))), 28);
}

function fitShown() {
  if (!S || !S.el.isConnected) return;
  if (S.single) fitBig(S.slots[0].name);
  else fitMany(S.el, S.slots.map((x) => x.name));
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
    // 快照比這次抽獎還舊（監聽還沒跟上）：先用交易回傳的結果顯示，那已經是寫入成功的資料。
    // rev 已經跟上卻不是這位得獎，代表被作廢或復原了，不能再留在畫面上。
    return !it.confirmed && !!z && (z.rev || 0) < it.rev;
  });
}

function leaveShow() {
  view = 'READY';
  shown = [];
  S = null;
  showSig = '';
  // 畫面換回抽獎鍵的瞬間先停用一下：得獎畫面可能是被別台裝置收回的，避免正要按「下一個」時誤抽。
  armAt = performance.now() + 600;
  setTimeout(render, 620);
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
  H.scene.mode(S.single ? 'one' : 'none');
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
  H.scene.mode(A.single ? 'one' : 'none');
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
  // 先用真正的名字量好字級與高度再清掉（同一個畫格內完成，不會閃現），名字落定時版面才不會跳動。
  for (const s of A.slots) {
    s.name.className = 'w-name';
    s.name.textContent = s.it.name;
  }
  fitMany(A.el, A.slots.map((s) => s.name));
  for (const s of A.slots) {
    s.name.style.minHeight = s.name.offsetHeight + 'px';
    s.name.className = 's2-rollname';
    s.name.textContent = NBSP;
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
  R.ctaZh.textContent = '抽獎中';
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
    prize: r.prize, rev: r.rev, confirmed: false,
  }));
  // 動畫期間也持續比對：若這次抽獎在動畫中被復原或作廢，最後不能宣布一個沒有紀錄的得獎者。
  shown = items;
  syncShown(data.prizes);
  try {
    await animate(items, d.pool.map((p) => p.name));
  } catch (e) {
    console.error(e); // 動畫出錯不影響已寫入的結果，照樣顯示得獎者
  }
  busy = false;
  syncShown(data.prizes);
  if (!shown.length) {
    leaveShow();
    render();
    toast('這次抽獎剛剛已經從其他裝置復原或作廢，沒有得獎者', 'error');
    return;
  }
  view = 'SHOWING';
  S = null;
  showSig = '';
  render();
  confetti();
  sound.win();
  H.scene.hop();
}

function onNext() {
  if (busy) return;
  leaveShow();
  render();
}

async function onVoid(it, btn) {
  if (busy) return;
  const ok = await confirmBox(
    `Is ${it.name} not here? 不在場`,
    `This win is cancelled and the prize goes back into the draw. ${it.name} will not be drawn again unless you undo this on the admin page.\n\n這一筆會作廢：${it.name} 標記為離場（後台可以改回），「${it.prize.nameZh || ''}」回到待抽，可以再抽一次。`,
    'Cancel this win 作廢並重抽', true, 'Go back 返回');
  if (!ok || busy) return;
  // 對話框開著的期間，這個獎可能已被別台裝置作廢後重抽給別人；確認仍是同一位才送出。
  const z = (data.prizes || []).find((x) => x.id === it.prizeId);
  if (z && z.winnerId && z.winnerId !== it.winnerId) {
    toast('這一筆剛剛已經變更，畫面已更新，沒有作廢任何人', 'error');
    render();
    return;
  }
  busy = true;
  const done = await run(btn, () => s2Void(it.prizeId, it.winnerId));
  busy = false;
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
  const seq = data.state ? data.state.seq : 0; // 視窗打開當下的版本；確認時若已經不同，store 會拒絕執行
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
    ? `The winners go back into the draw and the prizes return to the queue.\n\n將取消最近一次抽獎的結果：\n${lines.join('\n')}\n\n得獎者會回到可抽名單，獎項回到待抽。`
    : '最近一次抽獎的結果已經全部作廢，復原後名單與獎項不會有變動。';
  const ok = await confirmBox('Undo the last draw? 復原上一筆抽獎？', body, 'Undo 復原', true, 'Cancel 取消');
  if (!ok || busy) return;
  // 復原進行中不接受抽獎，否則新抽的那一筆可能先成立而被一起撤銷。
  busy = true;
  const done = await run(btn, () => s2Undo(seq));
  busy = false;
  if (done) {
    leaveShow();
    toast('Undone. 已復原上一筆抽獎', 'ok');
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
  const on = document.fullscreenElement || document.webkitFullscreenElement;
  H.full.replaceChildren(...(on ? bi('Exit full screen', '離開全螢幕') : bi('Full screen', '全螢幕')));
}

// ---------- 啟動 ----------

function start() {
  buildShell();
  const on = (key) => (value) => {
    data[key] = value;
    if (loaded()) {
      ensureFonts([data.pub.titleEn, data.pub.titleZh, ...data.people.map((p) => p.name), ...data.prizes.flatMap((z) => [z.nameEn, z.nameZh])].map((x) => x || ''))
        .then((fresh) => { if (fresh && !busy) fitShown(); });
    }
    if (key === 'prizes' && busy && shown.length) syncShown(value);
    render();
  };
  const onError = (e) => {
    connected = false;
    updateConn();
    watchError(e);
  };
  watchConnection((ok) => {
    connected = ok;
    updateConn();
  });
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
