// 紀錄分頁：只增不改的抽獎紀錄，最新的在最上面。
import { h, fmtTime } from '../../ui.js';
import { data, renderIf, syncList, selectInput } from './common.js';

const ACTIONS = {
  PICK_PERSON: '抽出下一位',
  PICK_PRIZE: '抽獎項',
  DRAW: '抽獎',
  VOID_ABSENT: '不在場作廢',
  UNDO: '復原',
  SET_PROXY: '修改代抽註記',
};
const COLS = ['時間', '階段', '動作', '人', '獎項', '備註'];

let filter;
let countBox;
let tbody;

export function build() {
  filter = selectInput('stage', [['', '全部'], ['1', '第一階段'], ['2', '第二階段']], '');
  filter.addEventListener('change', render);
  return h('div', { class: 'page', id: 'page-log' },
    h('section', { class: 'card' },
      h('div', { class: 'row toolbar' },
        h('label', { class: 'field narrow' }, h('span', null, '階段'), filter),
        (countBox = h('div', { class: 'counts' }))),
      h('div', { class: 'table-wrap tall' },
        h('table', { class: 't', id: 'logTable' },
          h('thead', null, h('tr', null, COLS.map((c) => h('th', null, c)))),
          (tbody = h('tbody')))),
      h('p', { class: 'hint' }, '每一次抽出、作廢與復原都會留下一筆紀錄，不能修改。只有測試模式期間產生的紀錄可以從「總覽」清除。')));
}

// 剛寫入、伺服器時間還沒回來的紀錄視為最新。
const millis = (ts) => (ts && ts.toMillis ? ts.toMillis() : Number.MAX_SAFE_INTEGER);

function note(l) {
  const parts = [];
  if (l.by) parts.push(`由 ${l.by} 抽出`);
  if (l.proxy) parts.push('代抽');
  else if (l.action === 'SET_PROXY') parts.push('取消代抽');
  if (l.test) parts.push('測試');
  if (l.pool !== undefined && l.pool !== null) {
    // PICK_PRIZE 的 pool 是當時未抽出的獎項數，其餘是當時可抽的人數。
    parts.push(l.action === 'PICK_PRIZE' ? `當時未抽出獎項 ${l.pool} 個` : `當時可抽 ${l.pool} 人`);
  }
  return parts.join('，');
}

export function render() {
  const stage = filter.value;
  const all = data.log.slice().sort((a, b) =>
    (b.seq || 0) - (a.seq || 0) || millis(b.at) - millis(a.at) || String(a.id).localeCompare(String(b.id)));
  const list = stage ? all.filter((l) => String(l.stage) === stage) : all;
  renderIf(countBox, [all.length, list.length, stage], () => [
    h('span', { class: 'badge' }, `共 ${all.length} 筆`),
    stage ? h('span', { class: 'badge warn' }, `顯示 ${list.length} 筆`) : null,
  ]);
  syncList(tbody, list, {
    key: (l) => l.id,
    sig: (l) => fmtTime(l.at),
    build: (l) => h('tr', null,
      h('td', null, fmtTime(l.at)),
      h('td', null, l.stage === 1 ? '第一階段' : l.stage === 2 ? '第二階段' : ''),
      h('td', null, ACTIONS[l.action] || l.action || ''),
      h('td', null, l.personName || ''),
      h('td', { class: 'wrap' }, l.prize || ''),
      h('td', { class: 'wrap' }, note(l))),
    empty: () => h('tr', null, h('td', { colspan: COLS.length, class: 'empty' }, '還沒有任何紀錄。')),
  });
}
