// 得獎名單與簽收表：列印與 CSV 匯出。這一頁只讀資料，不做任何寫入。
import { watchPublic, watchPeople, watchPrizes } from '../store.js';
import { h, toast, requireAdmin, logoutButton, watchError } from '../ui.js';
import { s1Remaining, pendingQueue, holdList, prizeKey, sponsorTotals, toCSV, money, byOrder } from '../draw.js';

const STAGE1_DATE = '2027/1/25（一）';
const STAGE2_DATE = '2027/1/29（五）';
const NO_SPONSOR = '（未註明）';

// 四份資料都到齊才畫，避免印出只有一半的名單。
const data = { pub: null, people: null, prizes1: null, prizes2: null };
let content;
let needsData = [];

// ---------- 小工具 ----------

// 現場電腦的時區不一定是台灣，一律以台北時間顯示。
const fmtMinute = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
const fmtSecond = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
const collator = new Intl.Collator('zh-Hant-TW', { numeric: true, sensitivity: 'base' });

const printedNow = () => fmtMinute.format(new Date());

function tsMs(ts) {
  if (!ts) return 0;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  const n = new Date(ts).getTime();
  return Number.isFinite(n) ? n : 0;
}
function fmtDrawnAt(ts) {
  const ms = tsMs(ts);
  return ms ? fmtSecond.format(new Date(ms)) : '';
}

// 序號相同或缺漏時（理論上不會發生）以抽出時間、再以 ID 排序，確保每次印出來順序一致。
const seqOf = (z) => (Number.isFinite(z.drawnSeq) ? z.drawnSeq : Number.MAX_SAFE_INTEGER);
function bySeq(a, b) {
  return seqOf(a) - seqOf(b) || tsMs(a.drawnAt) - tsMs(b.drawnAt) || String(a.id).localeCompare(String(b.id));
}
const drawnAsc = (prizes) => prizes.filter((z) => z.status === 'drawn').sort(bySeq);

const sumAmount = (list) => list.reduce((n, z) => n + (Number(z.amount) || 0), 0);
const amountText = (n) => (Number(n) > 0 ? money(n) : '');

function winnerName(z, person) {
  return z.winnerName || (person && person.name) || '（名單中找不到這位）';
}

function prizeText(z, withSponsor = true) {
  return [withSponsor && z.sponsor ? `[${z.sponsor}]` : '', z.nameZh || '', z.nameEn ? `/ ${z.nameEn}` : ''].filter(Boolean).join(' ');
}

/** 表格裡的獎項儲存格：贊助與中文名稱一行，英文名稱另起一行小字。 */
function prizeCell(z, withSponsor) {
  return [
    h('div', { class: 'pz' }, withSponsor && z.sponsor ? h('span', { class: 'sp' }, `[${z.sponsor}] `) : null, z.nameZh || ''),
    z.nameEn ? h('div', { class: 'pe' }, z.nameEn) : null,
  ];
}

/** 把同一種獎合併成一列並計數，清單才不會被二十個相同的紅包洗版。 */
function groupPrizes(list) {
  const map = new Map();
  for (const z of list) {
    const k = prizeKey(z);
    const g = map.get(k) || { z, n: 0 };
    g.n++;
    map.set(k, g);
  }
  return [...map.values()];
}

function prizeList(list) {
  return h('ul', { class: 'left-list' }, groupPrizes(list).map((g) => h('li', null, prizeText(g.z), h('b', null, ` × ${g.n}`))));
}

function sheet(cols, rows, extra) {
  return h('table', { class: extra ? 'sheet ' + extra : 'sheet' },
    h('thead', null, h('tr', null, cols.map((c) => h('th', { class: c.cls || null }, c.zh, c.en ? h('span', { class: 'en' }, c.en) : null)))),
    h('tbody', null, rows.map((r) => h('tr', { class: r.cls || null }, r.cells.map((cell, i) => h('td', { class: cols[i].cls || null }, cell))))));
}

function sectionHead(title, titleEn, dateText) {
  const pub = data.pub;
  return h('header', { class: 'sheet-head' },
    h('div', { class: 'ev' }, pub.titleZh || '', pub.titleEn ? h('span', { class: 'en' }, pub.titleEn) : null),
    h('h2', null, title, h('span', { class: 'en' }, titleEn)),
    h('div', { class: 'meta' },
      dateText ? h('span', null, '活動日期：' + dateText) : null,
      h('span', null, '列印時間：', h('span', { class: 'printed-at' }, printedNow()), '（台北時間）')));
}

const emptyBox = (text) => h('div', { class: 'empty' }, text);

/** 作廢重抽或復原過的序號不會補回來；跳號時在表格下方說明，免得簽收時以為漏印。 */
function gapNote(drawn) {
  const gap = drawn.some((z, i) => z.drawnSeq !== i + 1);
  return gap ? h('p', { class: 'hint' }, '序號是抽出的順序。作廢重抽或復原過的序號不會再使用，所以中間可能跳號，並不是漏印。') : null;
}

// ---------- 第一階段 ----------

function section1() {
  const { people, prizes1 } = data;
  const byId = new Map(people.map((p) => [p.id, p]));
  const drawn = drawnAsc(prizes1);
  const proxies = drawn.filter((z) => z.proxy).length;
  const leftPrizes = prizes1.filter((z) => z.status !== 'drawn').sort(byOrder);
  const leftPeople = s1Remaining(people).sort((a, b) => collator.compare(a.name || '', b.name || ''));

  const cols = [
    { zh: '序', en: 'No.', cls: 'c-seq' },
    { zh: '得獎者', en: 'Winner', cls: 'c-name' },
    { zh: '類別', en: 'Category', cls: 'c-cat' },
    { zh: '獎項', en: 'Prize' },
    { zh: '代抽', en: 'Proxy', cls: 'c-flag' },
    { zh: '簽收', en: 'Signature', cls: 'sign' },
  ];
  const rows = drawn.map((z) => {
    const p = byId.get(z.winnerId);
    // 第一位是長官抽出來的，名單上要看得出來。
    const opener = z.drawnSeq === 1 && z.pickedBy ? h('div', { class: 'note' }, `由 ${z.pickedBy} 抽出`) : null;
    return { cells: [z.drawnSeq ?? '', [winnerName(z, p), opener], (p && p.category) || '', prizeCell(z, true), z.proxy ? '是' : '', ''] };
  });

  return h('section', { id: 'stage1' },
    sectionHead('第一階段 得獎名單與簽收表', 'Stage 1 Winners and Sign-off Sheet', STAGE1_DATE),
    h('p', { class: 'summary' },
      `已抽出 ${drawn.length} / ${prizes1.length} 個獎項`,
      proxies ? `，其中代抽 ${proxies} 位（獎品需轉交）` : '',
      '。'),
    drawn.length ? [sheet(cols, rows, 'fixed'), gapNote(drawn)] : emptyBox('第一階段尚未抽出任何獎項。'),
    leftPrizes.length ? [h('h3', null, `尚未抽出的獎項（${leftPrizes.length} 個）`), prizeList(leftPrizes)] : null,
    leftPeople.length ? [
      h('h3', null, `尚未得獎的人（${leftPeople.length} 位）`),
      h('ul', { class: 'left-list names' }, leftPeople.map((p) => h('li', null, p.name || '', p.category ? h('span', { class: 'cat' }, `（${p.category}）`) : null))),
    ] : null);
}

// ---------- 第二階段 ----------

function sponsorTable(prizes2) {
  const rowsData = sponsorTotals(prizes2).sort((a, b) => (
    // 未註明贊助的排最後，其餘依名稱。
    (a.sponsor === NO_SPONSOR) - (b.sponsor === NO_SPONSOR) || collator.compare(a.sponsor, b.sponsor)
  ));
  const total = rowsData.reduce((t, r) => ({
    drawn: t.drawn + r.drawn, total: t.total + r.total, drawnAmount: t.drawnAmount + r.drawnAmount, totalAmount: t.totalAmount + r.totalAmount,
  }), { drawn: 0, total: 0, drawnAmount: 0, totalAmount: 0 });
  const cols = [
    { zh: '贊助', en: 'Sponsor' },
    { zh: '已抽出數 / 總數', en: 'Drawn / Total', cls: 'num' },
    { zh: '已抽出金額', en: 'Amount drawn', cls: 'num' },
    { zh: '總金額', en: 'Total amount', cls: 'num' },
  ];
  const rows = rowsData.map((r) => ({ cells: [r.sponsor, `${r.drawn} / ${r.total}`, money(r.drawnAmount), money(r.totalAmount)] }));
  rows.push({ cls: 'total', cells: ['合計', `${total.drawn} / ${total.total}`, money(total.drawnAmount), money(total.totalAmount)] });
  return sheet(cols, rows, 'narrow');
}

function section2() {
  const { people, prizes2 } = data;
  const byId = new Map(people.map((p) => [p.id, p]));
  const drawn = drawnAsc(prizes2);
  const pending = pendingQueue(prizes2);
  const hold = holdList(prizes2);

  const cols = [
    { zh: '序', en: 'No.', cls: 'c-seq' },
    { zh: '得獎者', en: 'Winner', cls: 'c-name' },
    { zh: '桌號', en: 'Table', cls: 'c-flag' },
    { zh: '贊助', en: 'Sponsor', cls: 'c-cat' },
    { zh: '獎項', en: 'Prize' },
    { zh: '金額', en: 'Amount', cls: 'num c-amt' },
    { zh: '簽收', en: 'Signature', cls: 'sign' },
  ];
  const rows = drawn.map((z) => {
    const p = byId.get(z.winnerId);
    return { cells: [z.drawnSeq ?? '', winnerName(z, p), z.winnerTable || (p && p.table) || '', z.sponsor || '', prizeCell(z, false), amountText(z.amount), ''] };
  });

  return h('section', { id: 'stage2' },
    sectionHead('第二階段 尾牙得獎名單與簽收表', 'Stage 2 Year End Party Winners and Sign-off Sheet', STAGE2_DATE),
    h('p', { class: 'summary' },
      `已抽出 ${drawn.length} / ${prizes2.length} 個獎項，已抽出金額 ${money(sumAmount(drawn))}。`),
    drawn.length ? [sheet(cols, rows, 'fixed'), gapNote(drawn)] : emptyBox('第二階段尚未抽出任何獎項。'),
    prizes2.length ? [h('h3', null, '贊助統計'), sponsorTable(prizes2)] : null,
    pending.length ? [h('h3', null, `待抽的獎項（${pending.length} 個，${money(sumAmount(pending))}）`), prizeList(pending)] : null,
    hold.length ? [h('h3', null, `保留區的獎項（${hold.length} 個，${money(sumAmount(hold))}）`), prizeList(hold)] : null);
}

// ---------- 依姓名對照 ----------

function section3() {
  const { people, prizes1, prizes2 } = data;
  const byId = new Map(people.map((p) => [p.id, p]));
  const entries = [];
  for (const [stage, list] of [[1, prizes1], [2, prizes2]]) {
    for (const z of drawnAsc(list)) {
      const p = byId.get(z.winnerId);
      const note = stage === 1
        ? (z.proxy ? '代抽' : '')
        : (z.winnerTable || (p && p.table) ? `桌號 ${z.winnerTable || p.table}` : '');
      entries.push({ name: winnerName(z, p), stage, seq: z.drawnSeq ?? '', z, note });
    }
  }
  entries.sort((a, b) => collator.compare(a.name, b.name) || a.stage - b.stage || seqOf(a.z) - seqOf(b.z));

  const cols = [
    { zh: '得獎者', en: 'Winner', cls: 'c-name' },
    { zh: '階段', en: 'Stage', cls: 'c-flag' },
    { zh: '序', en: 'No.', cls: 'c-seq' },
    { zh: '獎項', en: 'Prize' },
    { zh: '金額', en: 'Amount', cls: 'num c-amt' },
    { zh: '備註', en: 'Note', cls: 'c-note' },
  ];
  const rows = entries.map((e) => ({
    cells: [e.name, e.stage === 1 ? '第一階段' : '第二階段', e.seq, prizeText(e.z), amountText(e.z.amount), e.note],
  }));

  return h('section', { id: 'lookup' },
    sectionHead('得獎者對照表（依姓名排序）', 'Winner Lookup by Name', ''),
    h('p', { class: 'summary' }, `兩個階段合計 ${entries.length} 筆得獎紀錄。`),
    entries.length ? sheet(cols, rows, 'fixed compact') : emptyBox('兩個階段都還沒有抽出任何獎項。'));
}

// ---------- CSV ----------

// 試算表會把 = + - @ 開頭的儲存格當成公式執行；名單與獎項都是貼上匯入的，匯出時加上單引號擋掉。
function csvText(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}

function stage1Rows() {
  const byId = new Map(data.people.map((p) => [p.id, p]));
  const rows = [['序', '得獎者', '類別', '贊助', '獎項', '英文名稱', '金額', '代抽', '由誰抽出', '抽出時間（台北）']];
  for (const z of drawnAsc(data.prizes1)) {
    const p = byId.get(z.winnerId);
    rows.push([
      z.drawnSeq ?? '', csvText(winnerName(z, p)), csvText((p && p.category) || ''), csvText(z.sponsor), csvText(z.nameZh), csvText(z.nameEn),
      Number(z.amount) > 0 ? Number(z.amount) : '', z.proxy ? '是' : '', csvText(z.pickedBy), fmtDrawnAt(z.drawnAt),
    ]);
  }
  return rows;
}

function stage2Rows() {
  const byId = new Map(data.people.map((p) => [p.id, p]));
  const rows = [['序', '得獎者', '類別', '桌號', '贊助', '獎項', '英文名稱', '金額', '抽獎人', '抽出時間（台北）']];
  for (const z of drawnAsc(data.prizes2)) {
    const p = byId.get(z.winnerId);
    rows.push([
      z.drawnSeq ?? '', csvText(winnerName(z, p)), csvText((p && p.category) || ''), csvText(z.winnerTable || (p && p.table) || ''),
      csvText(z.sponsor), csvText(z.nameZh), csvText(z.nameEn), Number(z.amount) > 0 ? Number(z.amount) : '', csvText(z.drawnBy), fmtDrawnAt(z.drawnAt),
    ]);
  }
  return rows;
}

function downloadCSV(filename, rows, emptyMsg) {
  try {
    if (rows.length < 2) {
      toast(emptyMsg, 'info');
      return;
    }
    // 加上 BOM，Excel 才會用 UTF-8 開啟，中文不會變亂碼。
    const blob = new Blob(['\uFEFF' + toCSV(rows)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: filename, hidden: true });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast(`已下載 ${filename}（${rows.length - 1} 筆）`, 'ok');
  } catch (e) {
    console.error(e);
    toast('CSV 下載失敗：' + (e && e.message ? e.message : e), 'error');
  }
}

// ---------- 畫面 ----------

function render() {
  const ready = !!(data.pub && data.people && data.prizes1 && data.prizes2);
  needsData.forEach((b) => { b.disabled = !ready; });
  if (!ready) {
    content.replaceChildren(emptyBox('資料載入中，請稍候。'));
    return;
  }
  content.replaceChildren(section1(), section2(), section3());
}

/** 送印前把列印時間更新成按下列印的那一刻，而不是資料最後變動的時間。 */
function stampTime() {
  const text = printedNow();
  document.querySelectorAll('.printed-at').forEach((el) => { el.textContent = text; });
}

function start() {
  const btnPrint = h('button', { type: 'button', class: 'btn', disabled: true, onclick: () => window.print() }, '列印');
  const btnCsv1 = h('button', {
    type: 'button', class: 'btn', disabled: true,
    onclick: () => downloadCSV('raffle-2027-stage1.csv', stage1Rows(), '第一階段尚未抽出任何獎項，沒有可以下載的資料。'),
  }, '下載第一階段 CSV');
  const btnCsv2 = h('button', {
    type: 'button', class: 'btn', disabled: true,
    onclick: () => downloadCSV('raffle-2027-stage2.csv', stage2Rows(), '第二階段尚未抽出任何獎項，沒有可以下載的資料。'),
  }, '下載第二階段 CSV');
  needsData = [btnPrint, btnCsv1, btnCsv2];

  // 工具列只建立一次；資料更新時只重畫下面的內容。
  const toolbar = h('header', { class: 'panel-head no-print' },
    h('h1', null, '得獎名單與簽收表'),
    btnPrint, btnCsv1, btnCsv2,
    h('a', { class: 'btn', href: 'admin.html' }, '回後台'),
    logoutButton());
  content = h('main', { class: 'print-page' });
  document.getElementById('app').replaceChildren(toolbar, content);
  render();

  watchPublic((v) => { data.pub = v; render(); }, watchError);
  watchPeople((v) => { data.people = v; render(); }, watchError);
  watchPrizes(1, (v) => { data.prizes1 = v; render(); }, watchError);
  watchPrizes(2, (v) => { data.prizes2 = v; render(); }, watchError);

  window.addEventListener('beforeprint', stampTime);
}

requireAdmin(start);
