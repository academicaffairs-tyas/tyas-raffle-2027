// 獎項分頁（第一階段與第二階段）：新增、加碼紅包、貼上匯入、排序、保留、作廢與復原。
import { h, confirmBox, toast, fmtTime } from '../../ui.js';
import {
  AppError, addPrizes, addCash, movePrize, prizeToFront, setPrizeStatus, setS1Proxy, s2Void, s2Undo,
} from '../../store.js';
import { pendingQueue, holdList, drawnList, batchMax, byOrder, money, tableZh } from '../../draw.js';
import {
  data, act, field, textInput, numInput, selectInput, POSITIONS, renderIf, syncList, sponsorNames,
  prizeSub, editPrizeDialog, deletePrizeDialog, importPrizeDialog,
} from './common.js';

// ---------- 共用：表單 ----------

function sponsorInput(stage) {
  return textInput('sponsor', { list: 'sponsorList' + stage, placeholder: '例如：董事長' });
}

function sponsorDatalist(stage) {
  return h('datalist', { id: 'sponsorList' + stage });
}

function fillDatalist(el) {
  const names = sponsorNames();
  renderIf(el, names, () => names.map((n) => h('option', { value: n })));
}

/** 讀取正整數欄位；不合格就丟出看得懂的訊息。 */
function intOf(input, label, max) {
  const n = Number(input.value);
  if (!Number.isInteger(n) || n < 1 || (max && n > max)) {
    throw new AppError(`${label}必須是 1${max ? ` 到 ${max} ` : ' 以上'}的整數`);
  }
  return n;
}

/** 加碼紅包表單。withPosition：第二階段可以選位置，第一階段一律排到最後。 */
function cashForm(stage, withPosition) {
  const sponsor = sponsorInput(stage);
  const amount = numInput('amountEach', { placeholder: '2000' });
  const count = numInput('count', { value: 1, max: 200 });
  const position = withPosition ? selectInput('position', POSITIONS, 'front') : null;
  const total = h('p', { class: 'hint total', 'aria-live': 'polite' }, '合計 $0');
  const btn = h('button', { type: 'submit', class: 'btn primary' }, withPosition ? '加碼' : '新增紅包');
  const update = () => {
    const a = Number(amount.value);
    const c = Number(count.value);
    const ok = a > 0 && Number.isInteger(c) && c > 0;
    total.textContent = ok ? `合計 ${money(a * c)}（${money(a)} × ${c} 包）` : '合計 $0';
  };
  amount.addEventListener('input', update);
  count.addEventListener('input', update);
  const form = h('form', { id: 'cashForm' + stage, onsubmit: async (e) => {
    e.preventDefault();
    const where = position ? position.value : 'end';
    const res = await act(btn, () => {
      const n = intOf(count, '包數', 200);
      return addCash(stage, data['prizes' + stage], {
        sponsor: sponsor.value.trim(), amountEach: amount.value, count: n, position: where,
      }).then(() => n);
    });
    if (!res) return;
    toast(`已新增 ${res.value} 包紅包` + (position ? `（${POSITIONS.find(([v]) => v === where)[1]}）。` : '。'), 'ok');
    amount.value = '';
    count.value = 1;
    update();
  } },
    h('div', { class: 'row' },
      field('贊助人', sponsor),
      field('每包金額', amount, 'narrow'),
      field('包數', count, 'narrow'),
      position ? field('位置', position) : null,
      btn),
    total);
  return form;
}

/** 實體獎表單。 */
function itemForm(stage, withPosition) {
  const sponsor = sponsorInput(stage);
  const nameZh = textInput('nameZh', { placeholder: '獎項名稱' });
  const nameEn = textInput('nameEn', { placeholder: 'Prize name' });
  const count = numInput('count', { value: 1, max: 200 });
  const position = withPosition ? selectInput('position', POSITIONS, 'end') : null;
  const btn = h('button', { type: 'submit', class: 'btn primary' }, '新增獎項');
  return h('form', { id: 'itemForm' + stage, onsubmit: async (e) => {
    e.preventDefault();
    const res = await act(btn, () => {
      const n = intOf(count, '數量', 200);
      return addPrizes(stage, data['prizes' + stage], {
        sponsor: sponsor.value.trim(), nameZh: nameZh.value.trim(), nameEn: nameEn.value.trim(),
        amount: 0, count: n, position: position ? position.value : 'end',
      }).then(() => n);
    });
    if (!res) return;
    toast(`已新增 ${res.value} 個獎項。`, 'ok');
    nameZh.value = '';
    nameEn.value = '';
    count.value = 1;
  } },
    h('div', { class: 'row' },
      field('贊助人', sponsor),
      field('獎項名稱（中文）', nameZh),
      field('獎項名稱（英文）', nameEn),
      field('數量', count, 'narrow'),
      position ? field('位置', position) : null,
      btn));
}

function smallBtn(label, onclick, disabled) {
  return h('button', { class: 'btn small', type: 'button', disabled, onclick }, label);
}

function pitem(cls, title, sub, acts, lead) {
  return h('div', { class: 'pitem' + (cls ? ' ' + cls : '') },
    lead || null,
    // 名稱太長會被截斷，滑鼠停留時可以看到全文。
    h('div', { class: 'pt', title: [title, sub].filter(Boolean).join('\n') }, h('div', { class: 'a' }, title), h('div', { class: 'b' }, sub)),
    h('div', { class: 'acts' }, acts));
}

const prizeSig = (z) => [z.sponsor, z.nameZh, z.nameEn, z.amount];

// ---------- 第一階段 ----------

const el1 = {};

export function build1() {
  return h('div', { class: 'page', id: 'page-s1' },
    h('section', { class: 'card' },
      h('h2', null, '新增第一階段獎項', h('span', { class: 'spacer' }),
        h('button', { class: 'btn small', id: 'importPrizes1Btn', onclick: () => importPrizeDialog(1, null) }, '貼上匯入')),
      h('h3', { class: 'form-title' }, '實體獎'),
      itemForm(1, false),
      h('h3', { class: 'form-title' }, '紅包'),
      cashForm(1, false),
      (el1.datalist = sponsorDatalist(1)),
      h('p', { class: 'hint' }, '第一階段是隨機抽出獎項，所以沒有順序之分。獎項數必須等於具資格人數，才能人人有獎。')),
    h('section', { class: 'card' },
      (el1.head = h('h2', { id: 's1Head' })),
      h('div', { class: 'zone pending' },
        (el1.undrawnHead = h('h3')),
        (el1.undrawn = h('div', { class: 'plist', id: 's1Undrawn' }))),
      h('div', { class: 'zone drawn' },
        (el1.drawnHead = h('h3')),
        h('div', { class: 'table-wrap' },
          h('table', { class: 't', id: 's1Drawn' },
            h('thead', null, h('tr', null, ['序', '獎項', '得獎者', '註記', '時間', ''].map((c) => h('th', null, c)))),
            (el1.drawn = h('tbody')))))));
}

export function render1() {
  const prizes = data.prizes1;
  const eligible = data.people.filter((p) => p.s1).length;
  const undrawn = prizes.filter((z) => z.status !== 'drawn').sort(byOrder);
  const drawn = drawnList(prizes);
  fillDatalist(el1.datalist);
  renderIf(el1.head, [prizes.length, eligible], () => [
    '獎項清單',
    h('span', { class: 'badge' }, `獎項 ${prizes.length} 個`),
    h('span', { class: 'badge' }, `具資格 ${eligible} 人`),
    prizes.length === eligible
      ? h('span', { class: 'badge ok' }, '數量相符')
      : h('span', { class: 'badge bad' }, prizes.length > eligible ? `數量不符：獎項多 ${prizes.length - eligible} 個` : `數量不符：獎項少 ${eligible - prizes.length} 個`),
  ]);
  renderIf(el1.undrawnHead, [undrawn.length], () => `未抽出 ${undrawn.length} 個`);
  renderIf(el1.drawnHead, [drawn.length], () => `已抽出 ${drawn.length} 個`);
  syncList(el1.undrawn, undrawn, {
    key: (z) => z.id,
    sig: (z) => JSON.stringify(prizeSig(z)),
    build: (z) => pitem('', z.nameZh, prizeSub(z), [
      smallBtn('編輯', (e) => editPrizeDialog(1, z.id, e.currentTarget)),
      smallBtn('刪除', (e) => deletePrizeDialog(1, z.id, e.currentTarget)),
    ]),
    empty: () => h('div', { class: 'empty' }, '沒有未抽出的獎項。'),
  });
  syncList(el1.drawn, drawn, {
    key: (z) => z.id,
    sig: (z) => JSON.stringify([prizeSig(z), z.drawnSeq, z.winnerName, !!z.proxy, z.pickedBy, fmtTime(z.drawnAt)]),
    build: (z) => h('tr', null,
      h('td', { class: 'num' }, z.drawnSeq ?? ''),
      h('td', { class: 'wrap' }, [z.sponsor ? `[${z.sponsor}]` : '', z.nameZh].filter(Boolean).join(' ')),
      h('td', null, z.winnerName || ''),
      h('td', null,
        z.proxy ? h('span', { class: 'badge warn' }, '代抽') : null,
        z.pickedBy ? h('span', { class: 'note' }, `由 ${z.pickedBy} 抽出`) : null),
      h('td', null, fmtTime(z.drawnAt)),
      h('td', { class: 'acts' }, smallBtn(z.proxy ? '取消代抽註記' : '註記為代抽',
        (e) => act(e.currentTarget, () => setS1Proxy(z.id, !z.proxy), z.proxy ? '已取消代抽註記。' : '已註記為代抽。')))),
    empty: () => h('tr', null, h('td', { colspan: 6, class: 'empty' }, '還沒有抽出任何獎項。')),
  });
}

// ---------- 第二階段 ----------

const el2 = {};

export function build2() {
  return h('div', { class: 'page', id: 'page-s2' },
    h('div', { class: 'grid2' },
      h('section', { class: 'card' },
        h('h2', null, '加碼紅包'),
        cashForm(2, true),
        h('p', { class: 'hint' }, '「下一個就抽」會插到待抽區最前面；同一批紅包可以在抽獎畫面一次抽出多位。')),
      h('section', { class: 'card' },
        h('h2', null, '新增實體獎', h('span', { class: 'spacer' }),
          h('button', { class: 'btn small', id: 'importPrizes2Btn', onclick: () => importPrizeDialog(2, POSITIONS.filter(([v]) => v !== 'front')) }, '貼上匯入')),
        itemForm(2, true))),
    (el2.datalist = sponsorDatalist(2)),
    h('section', { class: 'card' },
      h('h2', null, '第二階段獎項'),
      h('div', { class: 'zones' },
        h('div', { class: 'zone pending' },
          (el2.pendingHead = h('h3')),
          (el2.pending = h('div', { class: 'plist', id: 's2Pending' }))),
        h('div', { class: 'zone-col' },
          h('div', { class: 'zone hold' },
            (el2.holdHead = h('h3')),
            (el2.hold = h('div', { class: 'plist', id: 's2Hold' }))),
          h('div', { class: 'zone drawn' },
            (el2.drawnHead = h('h3')),
            (el2.drawn = h('div', { class: 'plist', id: 's2Drawn' })))))));
}

const p2 = () => data.prizes2;

function pendingItem(z, i, last) {
  return pitem(i === 0 ? 'next' : '', z.nameZh, prizeSub(z), [
    smallBtn('上移', (e) => act(e.currentTarget, () => movePrize(2, p2(), z.id, -1)), i === 0),
    smallBtn('下移', (e) => act(e.currentTarget, () => movePrize(2, p2(), z.id, 1)), last),
    smallBtn('移到最前', (e) => act(e.currentTarget, () => prizeToFront(2, p2(), z.id)), i === 0),
    smallBtn('保留', (e) => act(e.currentTarget, () => setPrizeStatus(2, p2(), z.id, 'hold'))),
    smallBtn('編輯', (e) => editPrizeDialog(2, z.id, e.currentTarget)),
    smallBtn('刪除', (e) => deletePrizeDialog(2, z.id, e.currentTarget)),
  ], [
    h('span', { class: 'idx' }, i + 1),
    i === 0 ? h('span', { class: 'badge ok' }, '下一個') : null,
  ]);
}

function holdItem(z) {
  return pitem('', z.nameZh, prizeSub(z), [
    smallBtn('移回待抽', (e) => act(e.currentTarget, () => setPrizeStatus(2, p2(), z.id, 'pending'))),
    smallBtn('下一個就抽', (e) => act(e.currentTarget, () => prizeToFront(2, p2(), z.id))),
    smallBtn('編輯', (e) => editPrizeDialog(2, z.id, e.currentTarget)),
    smallBtn('刪除', (e) => deletePrizeDialog(2, z.id, e.currentTarget)),
  ]);
}

function drawnItem(z) {
  const who = (z.winnerName || '') + (z.winnerTable ? `（${tableZh(z.winnerTable)}）` : '');
  const sub = [[z.sponsor ? `[${z.sponsor}]` : '', z.nameZh].filter(Boolean).join(' '), fmtTime(z.drawnAt)].filter(Boolean).join('・');
  return pitem('', who, sub, [
    smallBtn('不在場作廢', (e) => voidDialog(z.id, e.currentTarget)),
  ], h('span', { class: 'idx' }, z.drawnSeq ?? ''));
}

async function voidDialog(id, btn) {
  const z = p2().find((x) => x.id === id);
  if (!z || z.status !== 'drawn') {
    toast('這個獎項目前沒有得獎者。', 'error');
    return;
  }
  // 記住視窗打開時的得獎者：期間若已重抽給別人，store 會拒絕，不會作廢到新的得獎者。
  const { winnerId, winnerName } = z;
  const ok = await confirmBox('不在場作廢',
    `確定「${z.winnerName}」不在場，要作廢這一筆嗎？\n獎項：${z.nameZh}\n\n作廢後這位會被標記為離場（可以到「名單」改回），獎項回到待抽區重新抽。`,
    '作廢', true);
  if (!ok) return;
  await act(btn, () => s2Void(id, winnerId), `已作廢「${winnerName}」這一筆，「${z.nameZh}」回到待抽區。`);
}

async function undoDialog(btn) {
  const { seq } = data.state; // 視窗打開當下的版本；確認時若已經不同，store 會拒絕執行
  const last = data.state.s2.history[data.state.s2.history.length - 1];
  if (!last) {
    toast('沒有可以復原的抽獎。');
    return;
  }
  const byId = new Map(p2().map((z) => [z.id, z]));
  const lines = last.items.map((it) => {
    const z = byId.get(it.prizeId);
    // 中間已經作廢重抽過的那一筆不會被復原，這裡就不列出來。
    return z && z.status === 'drawn' && z.winnerId === it.winnerId ? `${z.winnerName}：${z.nameZh}` : null;
  }).filter(Boolean);
  const body = lines.length
    ? `將復原最近一次抽獎（${lines.length} 筆）：\n${lines.join('\n')}\n\n得獎者會回到可抽名單，獎項回到待抽區。`
    : '最近一次抽獎的結果都已經作廢，復原只會把它從復原清單中移除。';
  if (!(await confirmBox('復原上一筆', body, '復原', true))) return;
  await act(btn, () => s2Undo(seq), lines.length ? `已復原：${lines.join('、')}` : '已復原上一筆抽獎。');
}

export function render2() {
  const prizes = p2();
  const pending = pendingQueue(prizes);
  const hold = holdList(prizes);
  const drawn = drawnList(prizes);
  const batch = batchMax(pending);
  const undoable = data.state.s2.history.length;
  fillDatalist(el2.datalist);
  renderIf(el2.pendingHead, [pending.length, batch], () => [
    `待抽 ${pending.length} 個`,
    batch > 1 ? h('span', { class: 'badge' }, `最前面 ${batch} 個相同，可以一次抽出`) : null,
  ]);
  renderIf(el2.holdHead, [hold.length], () => `保留區 ${hold.length} 個`);
  renderIf(el2.drawnHead, [drawn.length, undoable > 0], () => [
    `已抽出 ${drawn.length} 個`,
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn small', id: 's2UndoBtn', type: 'button', disabled: !undoable, onclick: (e) => undoDialog(e.currentTarget) }, '復原上一筆'),
  ]);
  syncList(el2.pending, pending, {
    key: (z) => z.id,
    sig: (z, i) => JSON.stringify([prizeSig(z), i, i === pending.length - 1]),
    build: (z, i) => pendingItem(z, i, i === pending.length - 1),
    empty: () => h('div', { class: 'empty' }, '沒有待抽的獎項。'),
  });
  syncList(el2.hold, hold, {
    key: (z) => z.id,
    sig: (z) => JSON.stringify(prizeSig(z)),
    build: holdItem,
    empty: () => h('div', { class: 'empty' }, '保留區是空的。暫時不抽的獎項可以先放在這裡。'),
  });
  syncList(el2.drawn, drawn, {
    key: (z) => z.id,
    sig: (z) => JSON.stringify([prizeSig(z), z.drawnSeq, z.winnerId, z.winnerName, z.winnerTable, fmtTime(z.drawnAt)]),
    build: drawnItem,
    empty: () => h('div', { class: 'empty' }, '還沒有抽出任何獎項。'),
  });
}
