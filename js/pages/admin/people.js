// 名單分頁：搜尋、貼上匯入、新增、逐筆調整資格與報到。
import { h, dialog, confirmBox, toast } from '../../ui.js';
import { savePerson, deletePerson, importPeople, deskCheckin, undoCheckin } from '../../store.js';
import { parseTable, mapPeopleRows } from '../../draw.js';
import { data, act, toggle, syncList, renderIf, attendedIds } from './common.js';

let search;
let countsBox;
let tbody;
// 每次重畫時更新，建立列的時候查用。
let view = { attended: new Set(), z1: new Map(), z2: new Map(), currentId: null };

const COLS = ['姓名', '類別', '一階', '二階', '尾牙', '桌號', '人數', '報到', '離場', '一階得獎', '二階得獎', ''];

export function build() {
  search = h('input', { type: 'search', name: 'q', placeholder: '姓名、類別或桌號', autocomplete: 'off', oninput: render });
  return h('div', { class: 'page', id: 'page-people' },
    h('section', { class: 'card' },
      h('div', { class: 'row toolbar' },
        h('label', { class: 'field' }, h('span', null, '搜尋'), search),
        h('button', { class: 'btn', id: 'importPeopleBtn', onclick: importDialog }, '貼上匯入'),
        h('button', { class: 'btn primary', id: 'addPersonBtn', onclick: addDialog }, '新增一位')),
      (countsBox = h('div', { class: 'counts', id: 'peopleCounts' })),
      h('div', { class: 'table-wrap tall' },
        h('table', { class: 't', id: 'peopleTable' },
          h('thead', null, h('tr', null, COLS.map((c) => h('th', null, c)))),
          (tbody = h('tbody')))),
      h('p', { class: 'hint' }, '一階＝第一階段接龍抽獎資格；二階＝第二階段尾牙抽獎資格；尾牙＝受邀出席，會出現在自助報到的名單上。勾選後立即儲存。')));
}

const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hant') || String(a.id).localeCompare(String(b.id));

function prizeLabel(z) {
  return z ? z.nameZh || '（未命名獎項）' : '';
}

function partyText(p) {
  const adults = Number(p.adults) || 1;
  const kids = Number(p.kids) || 0;
  return kids ? `${adults + kids}（含小孩 ${kids}）` : String(adults);
}

/** 正輪到這位在第一階段抽獎：此時刪除或取消資格會讓舞台畫面卡住。 */
function isUp(p) {
  return view.currentId === p.id;
}

function row(p) {
  const here = view.attended.has(p.id);
  const flag = (name, label, disabled) => h('input', {
    type: 'checkbox', checked: !!p[name], disabled, 'aria-label': `${p.name} ${label}`, dataset: { f: name },
    onchange: (e) => toggle(e.currentTarget, (want) => savePerson(data.people, p.id, { [name]: want })),
  });
  const check = h('input', {
    type: 'checkbox', checked: here, 'aria-label': `${p.name} 報到`, dataset: { f: 'checkin' },
    onchange: (e) => setCheckin(p, e.currentTarget),
  });
  const z1 = p.s1PrizeId ? prizeLabel(view.z1.get(p.s1PrizeId)) || '（獎項已不存在）' : '';
  const z2 = p.s2PrizeId ? prizeLabel(view.z2.get(p.s2PrizeId)) || '（獎項已不存在）' : '';
  return h('tr', { class: p.left ? 'dim' : null, dataset: { id: p.id } },
    h('td', { class: 'name' }, p.name, isUp(p) ? h('span', { class: 'badge warn' }, '抽獎中') : null),
    h('td', null, p.category || ''),
    // 已經在第一階段得獎或正輪到的人不能取消資格，否則人數與獎項數會對不起來。
    h('td', null, flag('s1', '第一階段資格', !!p.s1PrizeId || isUp(p))),
    h('td', null, flag('s2', '第二階段資格')),
    h('td', null, flag('party', '受邀尾牙')),
    h('td', null, p.table || ''),
    h('td', null, partyText(p)),
    h('td', null, check),
    h('td', null, flag('left', '離場')),
    h('td', { class: 'prize' }, z1),
    h('td', { class: 'prize' }, z2),
    h('td', { class: 'acts' },
      h('button', { class: 'btn small', onclick: (e) => editDialog(p.id, e.currentTarget) }, '編輯'),
      h('button', { class: 'btn small', onclick: (e) => removeDialog(p.id, e.currentTarget) }, '刪除')));
}

async function setCheckin(p, box) {
  if (box.checked) {
    await toggle(box, () => deskCheckin(data.secret.checkinCode, p.id));
    return;
  }
  // 取消報到會讓這位離開第二階段可抽名單，誤觸的代價高，所以多問一次。
  const ok = await confirmBox('取消報到', `確定要取消「${p.name}」的報到嗎？取消後這位不會出現在第二階段的可抽名單上。`, '取消報到', true);
  if (!ok) {
    box.checked = true;
    return;
  }
  await toggle(box, () => undoCheckin(data.checkins, p.id));
}

function nameTaken(name, exceptId) {
  return data.people.some((x) => x.id !== exceptId && x.name === name);
}

function personFields(p) {
  return [
    { name: 'name', label: '姓名', value: p.name || '' },
    { name: 'category', label: '類別', value: p.category || '' },
    { name: 'table', label: '桌號', value: p.table || '' },
    { name: 'adults', label: '大人人數（含本人）', type: 'number', value: Number(p.adults) || 1 },
    { name: 'kids', label: '小孩人數', type: 'number', value: Number(p.kids) || 0 },
  ];
}

/** 檢查對話框填的內容；有問題就提示並回傳 null。 */
function readPerson(r, exceptId) {
  const adults = Number(r.adults || 1);
  const kids = Number(r.kids || 0);
  if (!r.name) {
    toast('沒有儲存：請輸入姓名。', 'error');
    return null;
  }
  // 匯入是用姓名比對的，同名會讓之後的匯入更新到錯的人。
  if (nameTaken(r.name, exceptId)) {
    toast(`沒有儲存：名單上已經有「${r.name}」。同名的人請在姓名後加註以便區分。`, 'error');
    return null;
  }
  if (!Number.isInteger(adults) || adults < 1 || !Number.isInteger(kids) || kids < 0) {
    toast('沒有儲存：大人人數至少是 1，小孩人數不能是負數。', 'error');
    return null;
  }
  return { name: r.name, category: r.category, table: r.table, adults, kids };
}

async function addDialog(e) {
  const btn = e.currentTarget;
  const r = await dialog({
    title: '新增一位',
    fields: [
      ...personFields({}),
      { name: 's1', label: '具第一階段抽獎資格', type: 'checkbox', value: true },
      { name: 's2', label: '具第二階段抽獎資格', type: 'checkbox', value: true },
      { name: 'party', label: '受邀出席尾牙（可自助報到）', type: 'checkbox', value: true },
    ],
    okText: '新增',
  });
  if (!r) return;
  const base = readPerson(r, null);
  if (!base) return;
  await act(btn, () => savePerson(data.people, null, { ...base, s1: r.s1, s2: r.s2, party: r.party }), `已新增「${base.name}」。`);
}

async function editDialog(id, btn) {
  const p = data.people.find((x) => x.id === id);
  if (!p) {
    toast('這位已經不在名單上。', 'error');
    return;
  }
  const won = p.s1PrizeId || p.s2PrizeId;
  const r = await dialog({
    title: '編輯名單',
    body: won ? '這位已經有得獎紀錄。修改姓名或桌號不會改到已經寫入的得獎紀錄與簽收表上的文字。' : '',
    fields: personFields(p),
    okText: '儲存',
  });
  if (!r) return;
  const patch = readPerson(r, id);
  if (!patch) return;
  await act(btn, () => savePerson(data.people, id, patch), '已儲存。');
}

async function removeDialog(id, btn) {
  const p = data.people.find((x) => x.id === id);
  if (!p) return;
  if (p.s1PrizeId || p.s2PrizeId) {
    toast('這位已經有得獎紀錄，不能刪除。如果不再參加第二階段，請取消「二階」勾選。', 'error');
    return;
  }
  if (isUp(p)) {
    toast('第一階段正輪到這位抽獎，現在不能刪除。請先在抽獎畫面復原上一步。', 'error');
    return;
  }
  const ok = await confirmBox('刪除名單', `確定要刪除「${p.name}」嗎？這位的報到紀錄會一併刪除，無法復原。`, '刪除', true);
  if (!ok) return;
  await act(btn, () => deletePerson(p, data.checkins), `已刪除「${p.name}」。`);
}

const IMPORT_HELP = [
  '從試算表選取含標題列的範圍，複製後貼在下面。欄位依標題對應，順序不拘：',
  '必要：Name／姓名。',
  '選填：Category／類別、S1／第一階段、S2／第二階段、Party／尾牙、Table／桌號、Adults／大人、Kids／小孩。',
  '資格欄填 Y 或 N。整欄都沒有的資格欄，一律視為 Y。',
  '以姓名比對：名單上已有的人會更新資料（得獎與報到紀錄不變），沒有的人會新增。',
].join('\n');

async function importDialog() {
  let text = '';
  for (;;) {
    const r = await dialog({
      title: '貼上匯入名單',
      body: IMPORT_HELP,
      fields: [{ name: 'text', label: '貼上內容', type: 'textarea', value: text, rows: 10, placeholder: 'Name\tCategory\tS1\tS2\tParty\tTable\tAdults\tKids' }],
      okText: '預覽',
    });
    if (!r) return;
    text = r.text;
    const { rows, errors } = mapPeopleRows(parseTable(text));
    if (!rows.length) {
      toast('沒有匯入：' + (errors[0] || '找不到可以匯入的資料。'), 'error');
      continue;
    }
    const have = new Set(data.people.map((p) => p.name));
    const updated = rows.filter((x) => have.has(x.name)).length;
    const errs = errors.length
      ? `\n\n有 ${errors.length} 列會被略過：\n` + errors.slice(0, 8).join('\n') + (errors.length > 8 ? '\n（其餘省略）' : '')
      : '';
    const summary = `讀到 ${rows.length} 位：新增 ${rows.length - updated} 位，更新 ${updated} 位。\n`
      + `其中第一階段具資格 ${rows.filter((x) => x.s1).length} 位，第二階段具資格 ${rows.filter((x) => x.s2).length} 位，受邀尾牙 ${rows.filter((x) => x.party).length} 位。`
      + (updated ? '\n更新的人會以貼上的資格、桌號與人數為準。' : '')
      + errs;
    if (!(await confirmBox('確認匯入名單', summary, '匯入'))) continue;
    const res = await act(null, () => importPeople(data.people, rows));
    if (res) toast(`已匯入：新增 ${res.value.added} 位，更新 ${res.value.updated} 位。`, 'ok');
    return;
  }
}

export function render() {
  const s1 = data.state.s1;
  view = {
    attended: attendedIds(),
    z1: new Map(data.prizes1.map((z) => [z.id, z])),
    z2: new Map(data.prizes2.map((z) => [z.id, z])),
    currentId: s1.step === 'PRIZE' ? s1.currentId : null,
  };
  const q = search.value.trim().toLowerCase();
  const all = data.people.slice().sort(byName);
  const list = q
    ? all.filter((p) => [p.name, p.category, p.table].some((v) => String(v || '').toLowerCase().includes(q)))
    : all;
  const ids = new Set(all.map((p) => p.id));
  const counts = [
    ['共', all.length],
    ['一階具資格', all.filter((p) => p.s1).length],
    ['二階具資格', all.filter((p) => p.s2).length],
    ['受邀尾牙', all.filter((p) => p.party).length],
    ['已報到', [...view.attended].filter((id) => ids.has(id)).length],
    ['離場', all.filter((p) => p.left).length],
  ];
  renderIf(countsBox, [counts, q, list.length], () => [
    counts.map(([k, v]) => h('span', { class: 'badge' }, `${k} ${v} 人`)),
    q ? h('span', { class: 'badge warn' }, `符合搜尋 ${list.length} 人`) : null,
  ]);
  syncList(tbody, list, {
    key: (p) => p.id,
    sig: (p) => JSON.stringify([
      p.name, p.category, !!p.s1, !!p.s2, !!p.party, p.table, p.adults, p.kids, !!p.left,
      view.attended.has(p.id), p.s1PrizeId, p.s2PrizeId,
      prizeLabel(view.z1.get(p.s1PrizeId)), prizeLabel(view.z2.get(p.s2PrizeId)), isUp(p),
    ]),
    build: row,
    empty: () => h('tr', null, h('td', { colspan: COLS.length, class: 'empty' },
      '沒有符合的名單。還沒有名單時，請按「貼上匯入」從試算表貼上。')),
  });
}
