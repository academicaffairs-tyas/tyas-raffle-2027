// 來賓自助報到（公開頁，不需登入）。來賓用自己的手機掃會場的 QR Code 進來，網址帶報到碼。
// 畫面以手機為主，中文為主、英文為輔（外籍老師多）。
import { configured, watchPublic, loadGuestsOnce, selfCheckin, hasCheckin, getGuest, AppError } from '../store.js';
import { h, toast } from '../ui.js';

const STORE_KEY = 'tyas-raffle-2027.checkin';
// 記住的報到結果只在活動當天有效，避免彩排後清除資料、手機上卻還顯示「已報到」。
const REMEMBER_MS = 16 * 60 * 60 * 1000;
// 離線時 Firestore 的寫入不會失敗而是一直等，所以要自己計時。
const WAIT_MS = 12000;
// 名單不超過這個數量時直接全部列出；超過就要先輸入，避免一眼看到整份名單。
const SHOW_ALL_MAX = 12;
const MAX_SHOWN = 30;

const app = document.getElementById('app');
const titleZh = h('div', { class: 'zh' });
const titleEn = h('div', { class: 'en' });
const card = h('div', { class: 'ck-card' });
app.replaceChildren(h('div', { class: 'ck-wrap' }, h('div', { class: 'ck-title' }, titleEn, titleZh), h('img', { class: 'ck-ram', src: 'assets/ram.svg', alt: '' }), card));

const code = readCode();
let pub = null; // 最新的 config/public，尚未收到時為 null
let pubFailed = false;
let guests = null; // 公開名單，只在需要搜尋時載入一次
let guestsState = 'idle'; // idle、loading、ready、failed
let view = '';
let dismissed = false; // 按過「幫其他人報到」之後，這次瀏覽不再自動跳回記住的結果
let memory = loadMemory();
// 送出後還沒有結果的報到（以名單 ID 為鍵）。同一人不重複送出：
// 離線時前一筆還排在本機，再查一次會誤判成「已報到」。
const jobs = new Map();
let watching = null; // 畫面正在等待的那一筆
let waitTimer = 0;
let slowTimer = 0;

// 搜尋框只建立一次，之後只重畫名單，輸入中的文字不會被洗掉。
const searchInput = h('input', {
  class: 'ck-search', type: 'text', placeholder: 'Search your name 輸入姓名',
  'aria-label': 'Search your name 輸入姓名搜尋', autocomplete: 'off', autocapitalize: 'off',
  autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'search', oninput: renderList,
});
const hintBox = h('p', { class: 'ck-hint' });
const listBox = h('div', { class: 'ck-list' });

function readCode() {
  const pick = (s) => {
    try {
      return new URLSearchParams(s).get('c') || '';
    } catch {
      return '';
    }
  };
  const c = (pick(location.hash.replace(/^#/, '')) || pick(location.search)).trim();
  // 報到碼會成為文件 ID 的一部分，含斜線或空白的一律當成無效。
  return c && c.length <= 64 && !/[/\s]/.test(c) ? c : '';
}

// ---------- 記住這支手機報到過的人 ----------

function loadMemory() {
  try {
    const m = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    // 報到碼不同代表是另一場活動（或已重新產生），舊紀錄不算數。
    if (!m || m.code !== code || !Array.isArray(m.list)) return [];
    const now = Date.now();
    return m.list
      .filter((r) => r && typeof r.id === 'string' && typeof r.name === 'string' && now - Number(r.at) < REMEMBER_MS)
      .map((r) => ({ id: r.id, name: r.name, table: String(r.table || ''), party: Number(r.party) || 1, at: Number(r.at) }));
  } catch {
    return [];
  }
}

function persist() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ code, list: memory }));
  } catch { /* 無痕模式等情況存不了，不影響報到本身 */ }
}

/**
 * 向伺服器確認手機上記住的報到是否仍然有效（可能已被報到桌取消，或彩排後清除），並更新桌號。
 * 連不上時維持原樣；確定不存在才移除，讓來賓重新報到，不會誤以為自己在抽獎名單內。
 */
let verifying = false;
async function verifyMemory() {
  if (verifying || !code || !memory.length) return;
  verifying = true;
  try {
    let changed = false;
    for (const r of memory.slice()) {
      const ok = await hasCheckin(code, r.id);
      if (ok === false) {
        memory = memory.filter((x) => x.id !== r.id);
        changed = true;
        continue;
      }
      const g = ok ? await getGuest(r.id) : null;
      if (g && (String(g.table || '') !== r.table || (Number(g.party) || 1) !== r.party || g.name !== r.name)) {
        memory = memory.map((x) => (x.id === r.id ? { ...x, name: String(g.name), table: String(g.table || ''), party: Number(g.party) || 1 } : x));
        changed = true;
      }
    }
    if (changed) {
      persist();
      if (view === 'result' && !dismissed) route();
      else if (view === 'search') renderList();
    }
  } finally {
    verifying = false;
  }
}

function remember(g) {
  const rec = { id: g.id, name: String(g.name), table: String(g.table || ''), party: Number(g.party) || 1, at: Date.now() };
  memory = [rec, ...memory.filter((r) => r.id !== g.id)].slice(0, 20);
  persist();
  return rec;
}

// ---------- 畫面元件 ----------

function show(name, ...nodes) {
  view = name;
  card.replaceChildren(...nodes.flat().filter(Boolean));
}

function bigBtn(zh, en, onclick, kind = '') {
  return h('button', { type: 'button', class: 'btn ck-btn ' + kind, onclick, dataset: { zh } }, en, h('small', { class: 'zh', lang: 'zh-Hant' }, zh));
}

function message(zh, en, actions) {
  return h('div', { class: 'ck-msg' },
    h('div', { class: 'en' }, en),
    h('div', { class: 'zh', lang: 'zh-Hant' }, zh),
    actions && actions.length ? h('div', { class: 'ck-actions' + (actions.length === 1 ? ' one' : '') }, actions) : null);
}

const reloadBtn = () => bigBtn('重新整理', 'Reload', () => location.reload());

// ---------- 流程 ----------

/** 依目前狀態決定要顯示哪個畫面。 */
function route() {
  clearTimeout(slowTimer);
  if (!code) {
    show('nocode', message('請掃描會場的 QR Code 報到', 'Please scan the QR code at the venue'));
    return;
  }
  // 記住的結果存在手機裡，不必等連線就能顯示（來賓回來多半只是要看桌號）。
  if (!dismissed && memory.length) {
    showResult(memory[0], 'saved');
    return;
  }
  if (pubFailed) {
    show('down', message('系統暫時無法使用，請洽報到桌', 'Check-in is temporarily unavailable. Please ask at the check-in desk.', [reloadBtn()]));
    return;
  }
  if (!pub) {
    showLoading();
    return;
  }
  if (!pub.checkinOpen) {
    show('closed', message('報到尚未開放或已結束', 'Check-in is closed'));
    return;
  }
  showSearch();
}

function showLoading() {
  show('loading', message('連線中…', 'Connecting...'));
  // 監聽在離線時不會報錯，只會一直等，所以過一陣子要給個說法。
  slowTimer = setTimeout(() => {
    if (view === 'loading' && !pub) {
      show('loading', message('網路不穩，請確認網路連線', 'Network problem. Please check your connection.', [reloadBtn()]));
    }
  }, WAIT_MS);
}

function showSearch() {
  show('search',
    h('div', { class: 'ck-head' },
      h('div', { class: 'en' }, 'Find your name and tap it'),
      h('div', { class: 'zh', lang: 'zh-Hant' }, '請找到自己的姓名並點選')),
    searchInput, hintBox, listBox);
  if (guestsState === 'idle' || guestsState === 'failed') loadGuests();
  else renderList();
}

function withTimeout(promise, ms) {
  let t;
  const timer = new Promise((_, reject) => {
    t = setTimeout(() => reject(new Error('timeout')), ms);
  });
  return Promise.race([promise, timer]).finally(() => clearTimeout(t));
}

// 英文姓名排前面、中文姓名排後面（瀏覽器預設會把中文排在英文之前，外籍老師不好找）。
const hanFirst = (s) => (/^[\u3400-\u9fff]/.test(s) ? 1 : 0);
const byName = (a, b) => {
  const x = String(a.name || '').trim();
  const y = String(b.name || '').trim();
  return hanFirst(x) - hanFirst(y) || x.localeCompare(y, 'zh-Hant') || String(a.id).localeCompare(String(b.id));
};

async function loadGuests() {
  if (guestsState === 'loading') return;
  guestsState = 'loading';
  renderList();
  try {
    const list = await withTimeout(loadGuestsOnce(), WAIT_MS);
    guests = list.filter((g) => g && g.name).sort(byName);
    guestsState = 'ready';
  } catch (e) {
    console.error(e);
    if (guests && guests.length) {
      // 已經有名單時保留舊的，只提示重新載入沒有成功。
      guestsState = 'ready';
      toast('Could not reload the list. Please try again. 名單重新載入失敗', 'error');
    } else {
      guestsState = 'failed';
    }
  }
  renderList();
}

function norm(s) {
  return String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

function setHint(zh, en) {
  hintBox.replaceChildren(...(zh ? [en, h('span', { class: 'ck-zh', lang: 'zh-Hant' }, zh)] : []));
}

function renderList() {
  const has = !!(guests && guests.length);
  searchInput.hidden = !has;
  if (!has) {
    if (guestsState === 'failed') {
      setHint('名單載入失敗，請再試一次', 'Could not load the guest list. Please try again.');
      listBox.replaceChildren(bigBtn('再試一次', 'Try again', loadGuests, 'primary'));
    } else if (guestsState === 'ready') {
      // 離線時查詢會回傳空的名單而不是失敗，所以這裡也給重新載入。
      setHint('目前沒有報到名單，請洽報到桌', 'No guest list is available yet. Please ask at the check-in desk.');
      listBox.replaceChildren(bigBtn('重新載入', 'Reload the list', loadGuests));
    } else {
      setHint('名單載入中…', 'Loading the guest list...');
      listBox.replaceChildren();
    }
    return;
  }
  const q = norm(searchInput.value);
  if (!q && guests.length > SHOW_ALL_MAX) {
    setHint('請輸入姓名的任何一部分', 'Type any part of your name');
    listBox.replaceChildren();
    return;
  }
  const tight = q.replace(/ /g, '');
  const found = guests.filter((g) => {
    const n = norm(g.name);
    return n.includes(q) || n.replace(/ /g, '').includes(tight);
  });
  if (!found.length) {
    setHint('找不到符合的姓名，請確認拼字或洽報到桌', 'No match. Check the spelling or ask at the check-in desk.');
    // 名單可能是剛剛才補上的，讓來賓不用重新整理就能再抓一次。
    listBox.replaceChildren(bigBtn('重新載入名單', 'Reload the list', loadGuests));
    return;
  }
  if (found.length > MAX_SHOWN) setHint('符合的姓名較多，請多輸入幾個字', 'Many matches. Please type a few more letters.');
  else if (guestsState === 'loading') setHint('名單載入中…', 'Loading the guest list...');
  else setHint('', '');
  const done = new Set(memory.map((r) => r.id));
  const counts = new Map();
  for (const g of guests) counts.set(g.name, (counts.get(g.name) || 0) + 1);
  listBox.replaceChildren(...found.slice(0, MAX_SHOWN).map((g) => {
    // 同名時才顯示桌號幫忙分辨；平常不顯示，減少名單上曝光的資訊。
    const extra = [
      counts.get(g.name) > 1 && g.table ? `Table ${g.table}` : '',
      done.has(g.id) ? 'Checked in 已報到' : '',
    ].filter(Boolean).join(', ');
    return h('button', { type: 'button', class: 'ck-name' + (done.has(g.id) ? ' done' : ''), onclick: () => showConfirm(g) },
      h('span', null, g.name), extra ? h('small', null, extra) : null);
  }));
}

function showConfirm(g) {
  show('confirm', message(`確認報到：${g.name}？`, `Check in as ${g.name}?`, [
    bigBtn('返回', 'Back', route),
    bigBtn('確認', 'Confirm', () => startCheckin(g), 'primary'),
  ]));
}

function startCheckin(g) {
  show('busy', message('報到中…', 'Checking in...'));
  let job = jobs.get(g.id);
  if (!job) {
    job = { guest: g };
    jobs.set(g.id, job);
    const j = job;
    selfCheckin(code, g.id).then((status) => finish(j, status, null), (err) => finish(j, null, err || new Error('failed')));
  }
  watching = job;
  clearTimeout(waitTimer);
  waitTimer = setTimeout(() => {
    // 逾時只是先告訴來賓網路有問題；這一筆仍在等待，成功時會自動顯示結果。
    if (watching === job) showFail(g, null);
  }, WAIT_MS);
}

/** 報到有了結果（成功或失敗）。結果一定是資料庫回覆之後才顯示。 */
function finish(job, status, err) {
  jobs.delete(job.guest.id);
  const onScreen = watching === job;
  if (onScreen) {
    watching = null;
    clearTimeout(waitTimer);
  }
  if (status) {
    const rec = remember(job.guest);
    if (onScreen) {
      searchInput.value = '';
      showResult(rec, status);
    } else {
      // 來賓已經離開等待畫面（例如按了返回），補一個提示就好，不打斷目前的操作。
      toast(`${rec.name} is checked in. 已完成報到`, 'ok');
      if (view === 'search') renderList();
    }
    return;
  }
  console.error(err);
  if (onScreen) showFail(job.guest, err);
}

function showFail(g, err) {
  if (err instanceof AppError) {
    show('error', message(err.message, 'Check-in was not recorded. Please ask at the check-in desk.', [
      bigBtn('返回', 'Back', leaveWait),
    ]));
    return;
  }
  show('error', message('網路不穩，請再試一次', 'Network problem, please try again', [
    bigBtn('返回', 'Back', leaveWait),
    bigBtn('再試一次', 'Try again', () => startCheckin(g), 'primary'),
  ]));
}

function leaveWait() {
  watching = null;
  clearTimeout(waitTimer);
  route();
}

/** status：'ok' 剛完成、'already' 先前已報到、'saved' 這支手機記住的結果。 */
function showResult(rec, status) {
  const line = status === 'already' ? ['您先前已報到', 'Already checked in'] : ['已完成報到', "You're checked in"];
  const table = String(rec.table || '').trim();
  const party = Number(rec.party) || 1;
  const others = memory.filter((r) => r.id !== rec.id);
  show('result', h('div', { class: 'ck-result' },
    h('div', { class: 'who' }, rec.name),
    h('div', { class: 'status' }, line[1], h('span', { class: 'ck-zh', lang: 'zh-Hant' }, line[0])),
    table ? [
      h('div', { class: 'table-label' }, 'Your table 您的桌號'),
      h('div', { class: 'table' + (table.length > 3 ? ' long' : '') }, table),
    ] : null,
    party > 1 ? h('div', { class: 'party' }, `Party of ${party}`, h('span', { class: 'ck-zh', lang: 'zh-Hant' }, `同行共 ${party} 位`)) : null,
    others.length ? h('div', { class: 'ck-others' },
      'Also checked in on this phone', h('span', { class: 'ck-zh', lang: 'zh-Hant' }, '這支手機也已完成報到'),
      others.map((r) => h('div', null, h('b', null, r.name), r.table ? `, Table ${r.table}` : ''))) : null,
    h('div', { class: 'ck-actions one' },
      bigBtn('幫其他人報到', 'Check in someone else', () => {
        dismissed = true;
        route();
      }))));
}

// ---------- 啟動 ----------

if (!configured) {
  titleZh.textContent = '報到';
  titleEn.textContent = 'Check-in';
  show('unset', message('系統尚未設定', 'The system is not set up yet. Please ask at the check-in desk.'));
} else {
  route();
  verifyMemory();
  // 手機通常是切回原本的分頁而不是重新整理，回到畫面時也要再確認一次。
  document.addEventListener('visibilitychange', () => { if (!document.hidden) verifyMemory(); });
  addEventListener('pageshow', (e) => { if (e.persisted) verifyMemory(); });
  watchPublic((p) => {
    const wasOpen = pub ? !!pub.checkinOpen : null;
    pub = p;
    pubFailed = false;
    titleZh.textContent = p.titleZh || '';
    titleEn.textContent = p.titleEn || '';
    // 只在「開放或關閉」改變時換畫面；確認中、報到中與結果畫面不被背景更新打斷。
    if (view === 'loading' || view === 'down') route();
    else if (wasOpen !== !!p.checkinOpen && ['search', 'confirm', 'closed'].includes(view)) route();
  }, (e) => {
    console.error(e);
    pubFailed = true;
    if (['loading', 'closed', 'search', 'confirm'].includes(view)) route();
  });
  // 換了報到碼（例如同一分頁又掃了一次新的 QR Code）就整頁重來，記住的結果也跟著報到碼走。
  addEventListener('hashchange', () => {
    if (readCode() !== code) location.reload();
  });
}
