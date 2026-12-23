// 第一階段：接龍抽獎畫面（接投影，一台主機操作，老師上前按按鈕）。
// 原則：先寫入資料庫成功，才播放動畫；動畫只是把已經成立的結果演出來。
import {
  watchPublic, watchState, watchPeople, watchPrizes, watchConnection,
  s1PickPerson, s1PickPrize, s1Undo,
} from '../store.js';
import {
  h, confirmBox, run, toast, requireAdmin, roll, sound, confetti, fitText, watchError,
} from '../ui.js';
import { s1Remaining, s1Candidates, drawnList } from '../draw.js';

// 揭曉後按鈕短暫不能按，避免老師連按時直接觸發下一步。
const COOL_MS = 1000;

// ---------- 最新的資料（由即時監聽更新） ----------
let pub = null;
let state = null;
let people = null;
let prizes = null;

// ---------- 畫面狀態 ----------
let busy = false;            // 寫入或動畫進行中：不重畫，等動畫結束再依最新資料重畫
let connected = false;       // 是否收得到伺服器的即時資料
let renderTimer = 0;
let lastCenterKey = null;    // 內容沒變就不重建，避免閃爍
let lastSideKey = null;
let prevKind = null;         // 用來判斷是否「剛進入」結束畫面
let skipDoneConfetti = false;
let coolUntil = 0;
let lastWon = null;          // 剛抽出的獎（三個集合的快照不一定同時到，先用這份補上）
let committed = null;        // 已寫入成功、但即時資料還沒跟上時要維持的畫面：{ seq, model }
let current = null;          // 目前畫面上的 model
let proxyFor = null;         // 代抽勾選是給哪一位的；換人就清掉
let fitList = [];            // 需要自動縮放字級的元素
const waiters = [];

const el = {};

requireAdmin(start);

function start() {
  buildShell();
  const onErr = (e) => {
    connected = false;
    setConn();
    watchError(e);
  };
  watchConnection((on) => { connected = on; setConn(); });
  watchPublic((d) => { pub = d; onData(); }, onErr);
  watchState((d) => { state = d; onData(); }, onErr);
  watchPeople((d) => { people = d; onData(); }, onErr);
  watchPrizes(1, (d) => { prizes = d; onData(); }, onErr);
  window.addEventListener('online', setConn);
  window.addEventListener('offline', setConn);
  window.addEventListener('resize', () => { if (!busy) fitList.forEach(fit); });
  document.addEventListener('fullscreenchange', syncFullscreenLabel);
  document.addEventListener('webkitfullscreenchange', syncFullscreenLabel);
}

function onData() {
  flushWaiters();
  schedule();
}

// 同一次寫入會讓三個監聽先後觸發，稍微合併再畫，避免中間狀態閃一下。
function schedule() {
  if (renderTimer) return;
  renderTimer = setTimeout(() => {
    renderTimer = 0;
    render();
  }, 40);
}

const ready = () => !!(pub && state && people && prizes);

// ---------- 骨架（只建立一次） ----------

function buildShell() {
  el.titleZh = h('div', { class: 't-zh' });
  el.titleEn = h('div', { class: 't-en' });
  el.watermark = h('div', { class: 'watermark', 'aria-hidden': 'true' });
  el.center = h('div', { class: 'stage-center', id: 's1Center' });

  el.dot = h('span', { class: 'dot', id: 's1Dot' });
  el.connText = h('span', null, '連線中');
  el.undo = h('button', { type: 'button', class: 'btn small', id: 's1Undo' }, '復原上一步');
  el.undo.addEventListener('click', () => onUndo(el.undo));
  el.full = h('button', { type: 'button', class: 'btn small', id: 's1Full', onclick: toggleFullscreen }, '全螢幕');
  el.testChip = h('span', { class: 'warn-chip', id: 's1Test', hidden: true }, '測試模式');
  el.mismatch = h('span', { class: 'warn-chip', id: 's1Mismatch', hidden: true });
  const foot = h('div', { class: 'stage-foot' },
    h('span', { class: 's1-conn' }, el.dot, el.connText),
    el.undo, el.full,
    h('a', { class: 'btn small', href: 'admin.html' }, '後台'),
    h('span', { class: 'spacer' }),
    el.testChip, el.mismatch);

  el.count = h('span', { class: 'count', id: 's1Count' }, '');
  el.sideList = h('div', { class: 'side-list', id: 's1Side' });
  const side = h('aside', { class: 'stage-side' },
    h('div', { class: 'side-head' }, h('span', null, '已抽出', h('small', null, 'Drawn')), el.count),
    el.sideList);

  // 代抽勾選只建立一次，重畫時搬回原位，勾選狀態才不會被洗掉。
  el.proxyInput = h('input', { type: 'checkbox', id: 's1Proxy' });
  el.proxyLabel = h('label', { class: 'proxy' }, el.proxyInput, h('span', null, '代抽（本人不在場） / Drawn by proxy'));

  const main = h('main', { class: 'stage-main' },
    h('div', { class: 'stage-head' }, el.titleZh, el.titleEn),
    el.watermark, el.center, foot);
  document.getElementById('app').replaceChildren(h('div', { class: 'stage-wrap' }, main, side));
  el.center.replaceChildren(eyebrow('載入中', 'Loading'));
}

function setConn() {
  if (!el.dot) return;
  const on = connected && navigator.onLine;
  el.dot.classList.toggle('on', on);
  el.connText.textContent = on ? '已連線' : (navigator.onLine ? '連線中斷，重新連線中' : '離線');
}

// ---------- 小元件 ----------

function eyebrow(zh, en) {
  return h('div', { class: 'eyebrow' }, h('b', null, zh), ' / ' + en);
}

function nameBox(text, size) {
  const name = h('div', { class: 'bigname' }, text);
  const box = h('div', { class: 'bigname-box' + (size ? ' s1-' + size : '') }, name);
  fitList.push(name);
  return { box, name };
}

function fit(name) {
  const box = name.parentElement;
  if (!box || !box.clientHeight) return;
  fitText(name, Math.max(28, Math.floor(box.clientHeight * 0.82)));
}

/** 文字大約佔幾個全形字寬（中日韓字算一格，其餘約半格）。 */
function textUnits(text) {
  let w = 0;
  for (const ch of String(text || '')) w += ch.codePointAt(0) > 0x2e7f ? 1 : 0.56;
  return w;
}

/** 獎項名稱較長時縮小字級，卡片才不會高到把按鈕擠出畫面。 */
function sizePrize(zh, text) {
  const u = textUnits(text);
  zh.classList.toggle('s1-long', u > 12 && u <= 30);
  zh.classList.toggle('s1-xlong', u > 30);
}

function prizeCard(z) {
  const sponsor = h('div', { class: 'sponsor' }, z ? z.sponsor || '' : '');
  const zh = h('div', { class: 'p-zh' }, z ? z.nameZh || '' : '');
  sizePrize(zh, z ? z.nameZh : '');
  const en = h('div', { class: 'p-en' }, z ? z.nameEn || '' : '');
  return { card: h('div', { class: 'prize-card' }, sponsor, zh, en), sponsor, zh, en };
}

function ctaButton(zh, en, onClick) {
  const btn = h('button', { type: 'button', class: 'cta', id: 's1Cta' }, h('span', null, zh), h('small', null, en));
  btn.addEventListener('click', () => onClick(btn));
  return btn;
}

function hint(text) {
  return h('div', { class: 's1-hint' }, text);
}

const uniq = (list) => [...new Set(list.filter(Boolean))];

/** 估計哪個名字最寬，滾動前先用它決定字級。 */
function widest(names) {
  let best = '';
  let bestW = -1;
  for (const n of names) {
    const w = textUnits(n);
    if (w > bestW) { bestW = w; best = n; }
  }
  return best;
}

// ---------- 等資料跟上（不輪詢，由快照觸發檢查） ----------

function settled(pred, ms = 4000) {
  if (pred()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const w = { pred, resolve };
    waiters.push(w);
    setTimeout(() => {
      const i = waiters.indexOf(w);
      if (i >= 0) {
        waiters.splice(i, 1);
        resolve(false);
      }
    }, ms);
  });
}

function flushWaiters() {
  for (let i = waiters.length - 1; i >= 0; i--) {
    let ok = false;
    try { ok = waiters[i].pred(); } catch { ok = false; }
    if (ok) {
      const [w] = waiters.splice(i, 1);
      w.resolve(true);
    }
  }
}

// ---------- 重畫 ----------

function render() {
  if (busy || !el.center) return;
  if (pub) {
    el.titleZh.textContent = pub.titleZh || '';
    el.titleEn.textContent = pub.titleEn || '';
    el.watermark.textContent = pub.theme || '';
  }
  if (!ready()) return;
  renderSide();
  renderFoot();
  renderCenter();
}

function renderSide() {
  const drawn = drawnList(prizes);
  const total = people.filter((p) => p.s1).length;
  const rows = drawn.map((z) => [z.id, z.winnerName || '', z.sponsor || '', z.nameZh || '', !!z.proxy]);
  const key = JSON.stringify([total, rows]);
  if (key === lastSideKey) return;
  lastSideKey = key;
  el.count.textContent = `${drawn.length} / ${total}`;
  if (!drawn.length) {
    el.sideList.replaceChildren(h('div', { class: 'side-empty' }, '尚未開始 / Not started yet'));
    return;
  }
  el.sideList.replaceChildren(...drawn.map((z) => h('div', { class: 'side-item' },
    h('div', { class: 'n' }, z.winnerName || '', z.proxy ? h('span', { class: 'tag' }, '代抽') : null),
    h('div', { class: 'z' }, [z.sponsor, z.nameZh].filter(Boolean).join(' ')))));
  el.sideList.scrollTop = 0;
}

function renderFoot() {
  el.testChip.hidden = !state.testMode;
  const pending = prizes.filter((z) => z.status === 'pending').length;
  const waiting = s1Remaining(people).length;
  el.mismatch.hidden = pending === waiting;
  el.mismatch.textContent = `獎項 ${pending} 個，待抽 ${waiting} 人，數量不符`;
}

function wonPrize(personId) {
  if (!personId) return null;
  const p = people.find((x) => x.id === personId);
  let z = p && p.s1PrizeId ? prizes.find((x) => x.id === p.s1PrizeId) : null;
  if (!z) z = prizes.find((x) => x.status === 'drawn' && x.winnerId === personId);
  if (!z && lastWon && lastWon.personId === personId) z = lastWon.prize;
  return z ? { sponsor: z.sponsor || '', nameZh: z.nameZh || '', nameEn: z.nameEn || '', proxy: !!z.proxy } : null;
}

/** 顯示用的姓名以名單為準，抽獎途中改名也會跟著更新。 */
function currentName(s1) {
  const p = people.find((x) => x.id === s1.currentId);
  return (p && p.name) || s1.currentName || '';
}

/** 把目前資料整理成「要畫什麼」。內容相同就不必重建畫面。 */
function centerModel() {
  // 剛寫入成功但即時資料還沒跟上：維持已經公布的畫面，不要跳回上一步。
  if (committed) {
    if (state.seq < committed.seq) return committed.model;
    committed = null;
  }
  const s1 = state.s1;
  const staff = people.filter((p) => p.s1);
  const pending = prizes.filter((z) => z.status === 'pending');
  if (!staff.length || !prizes.length) {
    return { kind: 'EMPTY', noPeople: !staff.length, noPrizes: !prizes.length };
  }
  if (s1.step === 'OPENING') {
    return {
      kind: 'OPENING', opener: pub.opener || '', n: staff.length, m: pending.length,
      can: s1Candidates(people, null).length > 0,
    };
  }
  if (s1.step === 'PRIZE') {
    return { kind: 'PRIZE', id: s1.currentId, name: currentName(s1), by: s1.pickedBy || '', can: pending.length > 0 };
  }
  // PERSON 與 DONE 由「還有沒有人沒抽」決定：結束後才補上的人可以直接接著抽。
  const prize = wonPrize(s1.currentId);
  const waiting = s1Remaining(people).length;
  if (!waiting) return { kind: 'DONE', id: s1.currentId, name: currentName(s1), prize };
  return {
    kind: 'PERSON', id: s1.currentId, name: currentName(s1), prize, waiting, noPrize: !pending.length,
    can: pending.length > 0 && s1Candidates(people, s1.currentId).length > 0,
  };
}

function renderCenter() {
  const model = centerModel();
  // 只有從別的步驟「進入」結束畫面時才放彩帶；重新整理停在結束畫面不重放。
  if (model.kind === 'DONE' && prevKind && prevKind !== 'DONE' && !skipDoneConfetti) {
    confetti(6000);
    sound.win();
  }
  prevKind = model.kind;
  current = model;
  const key = JSON.stringify(model);
  if (key === lastCenterKey) return;
  lastCenterKey = key;
  const refs = draw(model, false);
  if (refs.cta) cool(refs.cta);
}

function cool(btn) {
  const left = coolUntil - performance.now();
  if (left <= 0 || btn.disabled) return;
  btn.disabled = true;
  btn.classList.add('s1-cool');
  setTimeout(() => {
    btn.classList.remove('s1-cool');
    btn.disabled = false;
  }, left);
}

/**
 * 依 model 建立中央區塊。anim = true 時是動畫用的版面：
 * 與正式版面相同，只是按鈕先隱藏（保留位置），揭曉後換成正式版面時不會跳動。
 */
function draw(m, anim) {
  fitList = [];
  const refs = {};
  let nodes = [];
  const hide = anim ? ' s1-hidden' : '';

  if (m.kind === 'EMPTY') {
    const title = m.noPeople && m.noPrizes ? '還沒有第一階段的名單與獎項'
      : m.noPeople ? '名單上還沒有參加第一階段的教職員'
        : '還沒有第一階段的獎項';
    nodes = [h('div', { class: 's1-empty' },
      eyebrow('尚未準備好', 'Not ready yet'),
      h('div', { class: 's1-empty-title' }, title),
      h('div', { class: 's1-empty-body' }, '請先到後台匯入教職員名單與第一階段獎項，這個畫面會自動更新。'),
      h('div', { class: 's1-empty-body s1-en' }, 'Please add the staff list and Stage 1 prizes on the admin page first.'),
      h('a', { class: 'cta secondary', href: 'admin.html' }, '前往後台'))];
  } else if (m.kind === 'OPENING') {
    const nb = nameBox(m.opener ? `由 ${m.opener} 開抽` : '開抽', 'mid');
    const btn = ctaButton('抽出第一位', 'Draw the first', onOpen);
    btn.disabled = !m.can;
    refs.cta = btn;
    nodes = [
      eyebrow('開場', 'Opening'),
      nb.box,
      h('div', { class: 'subline s1-en' }, m.opener ? `Opening draw by ${m.opener}` : 'Opening draw'),
      h('div', { class: 'subline', id: 's1Counts' }, `${m.n} 位教職員，${m.m} 個獎項 / ${m.n} staff, ${m.m} prizes`),
      btn,
      m.can ? null : hint('名單上的人都已經有獎項了。若要重新開始，請到後台清除第一階段的結果。'),
    ];
  } else if (m.kind === 'PRIZE') {
    const nb = nameBox(m.name);
    refs.name = nb.name;
    const btn = ctaButton('抽我的獎', 'Draw my prize', onPrize);
    btn.disabled = anim || !m.can;
    if (anim) btn.classList.add('s1-hidden');
    refs.cta = btn;
    // 換了一位就把代抽勾選清掉，避免沿用上一位的設定。
    if (proxyFor !== m.id) {
      el.proxyInput.checked = false;
      proxyFor = m.id;
    }
    el.proxyLabel.className = 'proxy' + hide;
    nodes = [
      eyebrow('輪到', 'Now up'),
      nb.box,
      h('div', { class: 'subline', id: 's1PickedBy' }, m.by ? `由 ${m.by} 抽出 / Picked by ${m.by}` : ''),
      btn,
      el.proxyLabel,
      m.can || anim ? null : hint('目前沒有待抽的獎項。請到後台新增獎項，或把保留區的獎項移回待抽。'),
    ];
  } else if (m.kind === 'PERSON') {
    const nb = nameBox(m.name, 'small');
    const pc = prizeCard(m.prize);
    Object.assign(refs, { name: nb.name, card: pc.card, sponsor: pc.sponsor, zh: pc.zh, en: pc.en });
    const btn = ctaButton('抽下一位', 'Draw the next', onNext);
    btn.disabled = anim || !m.can;
    if (anim) btn.classList.add('s1-hidden');
    refs.cta = btn;
    nodes = [
      eyebrow('恭喜', 'Congratulations'),
      nb.box,
      pc.card,
      m.prize && m.prize.proxy ? h('div', { class: 'subline' }, '代抽，獎項會轉交本人 / Drawn by proxy') : null,
      btn,
      m.can || anim ? null : hint(m.noPrize
        ? `還有 ${m.waiting} 位沒抽，但獎項已經用完。請到後台新增第一階段獎項，這裡會自動更新。`
        : '名單上已經沒有其他人可以抽了。請到後台確認名單與獎項數量。'),
    ];
  } else {
    const nb = m.name ? nameBox(m.name, 'small') : null;
    const pc = m.prize ? prizeCard(m.prize) : null;
    nodes = [
      eyebrow('圓滿完成', 'Finale'),
      h('div', { class: 's1-finale' }, '全部抽完，恭喜大家'),
      h('div', { class: 'subline s1-en' }, 'All done. Congratulations'),
      nb ? nb.box : null,
      pc ? pc.card : null,
      m.prize && m.prize.proxy ? h('div', { class: 'subline' }, '代抽，獎項會轉交本人 / Drawn by proxy') : null,
    ];
  }

  el.center.dataset.step = m.kind;
  el.center.replaceChildren(...nodes.filter(Boolean));
  fitList.forEach(fit);
  return refs;
}

// ---------- 動作 ----------

/**
 * 共用流程：先寫入（commit），成功才演出（animate）。
 * 從按下到動畫結束都算 busy，期間不重畫；結束後不論成敗都依最新資料重畫。
 */
async function act(btn, commit, animate) {
  if (busy || !ready()) return;
  if (!navigator.onLine) {
    toast('目前離線，這個動作沒有被記錄。請確認網路後再按一次。', 'error');
    return;
  }
  busy = true;
  // 給自動化測試與除錯用的標記：動畫中畫面上的文字還不是最後結果。
  el.center.dataset.busy = '1';
  let ok = false;
  const small = btn.querySelector('small');
  // 網路慢時讓現場知道已經按到了，不要再按。
  const slow = setTimeout(() => { if (small) small.textContent = '記錄中，請稍候 / Saving'; }, 700);
  try {
    const res = await run(btn, commit);
    clearTimeout(slow);
    if (res !== undefined) {
      ok = true;
      await animate(res);
    }
  } catch (e) {
    console.error(e);
  } finally {
    clearTimeout(slow);
    busy = false;
    delete el.center.dataset.busy;
    if (ok) coolUntil = performance.now() + COOL_MS;
    lastCenterKey = null;
    lastSideKey = null;
    render();
    skipDoneConfetti = false;
  }
}

function onOpen(btn) {
  const candidates = s1Candidates(people, null);
  const by = pub.opener || '';
  act(btn, () => s1PickPerson(candidates, by), (pick) => animatePerson(pick, candidates, by));
}

function onNext(btn) {
  const candidates = s1Candidates(people, current.id);
  const by = current.name || '';
  act(btn, () => s1PickPerson(candidates, by), (pick) => animatePerson(pick, candidates, by));
}

function onPrize(btn) {
  const pending = prizes.filter((z) => z.status === 'pending');
  const remainingAfter = s1Remaining(people).length - 1;
  const proxy = el.proxyInput.checked;
  act(btn, () => s1PickPrize(pending, remainingAfter, proxy),
    (res) => animatePrize(res, pending, remainingAfter, proxy));
}

/** 已抽出下一位：姓名滾動後停在這一位。 */
async function animatePerson(pick, candidates, by) {
  const model = { kind: 'PRIZE', id: pick.id, name: pick.name, by, can: true };
  committed = { seq: pick.seq, model };
  const refs = draw(model, true);
  const names = uniq(candidates.map((p) => p.name));
  // 先用最寬的名字決定字級，滾動時才不會有名字被切掉。
  refs.name.textContent = widest(names) || pick.name;
  fit(refs.name);
  await roll(refs.name, names, pick.name, names.length > 1 ? 2600 : 900);
  fit(refs.name);
  sound.pick();
  await settled(() => state.seq >= pick.seq);
}

/** 已抽出獎項：獎項名稱滾動後停在抽到的獎。 */
async function animatePrize(res, pending, remainingAfter, proxy) {
  const { prize, person } = res;
  const won = { sponsor: prize.sponsor || '', nameZh: prize.nameZh || '', nameEn: prize.nameEn || '', proxy };
  lastWon = { personId: person.id, prize: won };
  committed = {
    seq: res.seq,
    model: remainingAfter <= 0
      ? { kind: 'DONE', id: person.id, name: person.name, prize: won }
      : { kind: 'PERSON', id: person.id, name: person.name, prize: won, waiting: remainingAfter, noPrize: pending.length <= 1, can: pending.length > 1 },
  };
  const refs = draw({ kind: 'PERSON', id: person.id, name: person.name, prize: won, can: true }, true);
  refs.sponsor.textContent = '';
  refs.en.textContent = '';
  refs.card.classList.add('rolling');
  const names = uniq(pending.map((z) => z.nameZh));
  // 滾動期間用最長的名稱決定字級，停下來後再依抽到的獎調整。
  sizePrize(refs.zh, widest(names) || won.nameZh);
  await roll(refs.zh, names, won.nameZh, names.length > 1 ? 2600 : 900);
  sizePrize(refs.zh, won.nameZh);
  refs.card.classList.remove('rolling');
  refs.sponsor.textContent = won.sponsor;
  refs.en.textContent = won.nameEn;
  el.proxyInput.checked = false;
  // 最後一位抽完時彩帶放久一點；結束畫面就不再重放一次。
  const finale = remainingAfter <= 0;
  skipDoneConfetti = true;
  confetti(finale ? 6000 : 3500);
  sound.win();
  await settled(() => {
    const z = prizes.find((x) => x.id === prize.id);
    const p = people.find((x) => x.id === person.id);
    return state.seq >= res.seq && !!z && z.status === 'drawn' && !!p && p.s1PrizeId === prize.id;
  });
}

async function onUndo(btn) {
  if (busy || !ready()) return;
  const history = state.s1.history || [];
  const seq = state.seq; // 視窗打開當下的版本；確認時若已經不同，store 會拒絕執行
  const last = history[history.length - 1];
  if (!last) {
    toast('沒有可以復原的步驟');
    return;
  }
  let body;
  if (last.t === 'prize') {
    const z = prizes.find((x) => x.id === last.prizeId);
    const what = z ? `「${z.nameZh || ''}」` : '獎項';
    body = `將取消「${last.name}」抽到的${what}，獎項回到待抽，畫面回到這一位的「抽我的獎」。`;
  } else {
    body = `將取消抽出「${last.name}」，畫面回到上一步。`;
  }
  if (!(await confirmBox('復原上一步', body, '復原', true))) return;
  if (busy) return;
  // 復原進行中不接受抽獎，否則新抽的那一筆可能先成立而被一起撤銷。
  busy = true;
  try {
    const ok = await run(btn, () => s1Undo(seq));
    if (ok) {
      lastWon = null;
      committed = null;
      // 三份資料分別送達，都跟上了再畫，側欄人數才不會短暫顯示舊的數字。
      await settled(() => state.seq > seq
        && (last.t !== 'prize' || (!prizes.some((z) => z.id === last.prizeId && z.winnerId === last.id)
          && !people.some((p) => p.id === last.id && p.s1PrizeId === last.prizeId))));
      toast('已復原上一步', 'ok');
    }
  } finally {
    busy = false;
    // 不論成敗都依最新資料重畫一次。
    lastCenterKey = null;
    render();
  }
}

// ---------- 全螢幕 ----------

const fullscreenEl = () => document.fullscreenElement || document.webkitFullscreenElement || null;

function syncFullscreenLabel() {
  if (el.full) el.full.textContent = fullscreenEl() ? '離開全螢幕' : '全螢幕';
}

// 必須在點擊事件裡直接呼叫，瀏覽器才允許進入全螢幕。
function toggleFullscreen() {
  const fail = () => toast('無法切換全螢幕，請改按鍵盤的 F11。');
  try {
    if (fullscreenEl()) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      const r = exit ? exit.call(document) : null;
      if (r && r.catch) r.catch(fail);
      return;
    }
    const root = document.documentElement;
    const req = root.requestFullscreen || root.webkitRequestFullscreen;
    if (!req) {
      fail();
      return;
    }
    const r = req.call(root);
    if (r && r.catch) r.catch(fail);
  } catch {
    fail();
  }
}
