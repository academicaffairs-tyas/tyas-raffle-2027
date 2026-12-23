// 匯入計畫（預覽與實際寫入共用的純邏輯）的單元測試。
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseTable, mapPeopleRows, planPeopleImport, mapPrizeRows, planPrizeImport, tableZh, tableEn, prizeSub } from '../../js/draw.js';

const person = (id, name, extra) => ({
  id, name, category: '教職員', s1: true, s2: true, party: true, table: 'A', adults: 2, kids: 1, s1PrizeId: null, s2PrizeId: null, ...extra,
});
const plan = (existing, text, locked) => {
  const m = mapPeopleRows(parseTable(text));
  return planPeopleImport(existing, m.rows, m.present, locked);
};

it('tableZh：主桌不重複加「桌」字', () => {
  assert.deepEqual(['A', '3', '主桌', '', null].map(tableZh), ['A 桌', '3 桌', '主桌', '', '']);
});

it('英文為主的顯示：桌號與獎項副標', () => {
  assert.deepEqual(['A', '主桌', '3 桌', ''].map(tableEn), ['Table A', 'Head table', 'Table 3', '']);
  assert.equal(prizeSub({ nameEn: 'iPad', nameZh: 'iPad' }), '');
  assert.equal(prizeSub({ nameEn: 'Oven', nameZh: '烤箱' }), '烤箱');
  assert.equal(prizeSub({ nameZh: '烤箱' }), '');
});

describe('planPeopleImport', () => {
  it('只貼姓名與桌號時，不會動到手動取消的資格、類別與人數', () => {
    const [it1] = plan([person('p1', 'Amy', { s2: false, party: false })], 'Name\tTable\nAmy\tC');
    assert.deepEqual(it1.data, { table: 'C' });
    assert.deepEqual(it1.changed, ['table']);
    assert.equal(it1.merged.s2, false);
    assert.equal(it1.merged.party, false);
    assert.equal(it1.merged.adults, 2);
  });
  it('有貼資格欄時才更新資格', () => {
    const [it1] = plan([person('p1', 'Amy')], 'Name\tS2\nAmy\tN');
    assert.deepEqual(it1.data, { s2: false });
    assert.deepEqual(it1.changed, ['s2']);
  });
  it('新的人套用預設值', () => {
    const [it1] = plan([], 'Name\nBob');
    assert.equal(it1.old, null);
    assert.equal(it1.data.s1, true);
    assert.equal(it1.data.s2, true);
    assert.equal(it1.data.adults, 1);
  });
  it('已得第一階段獎、或正輪到的人，不會因匯入而失去第一階段資格', () => {
    const list = [person('p1', 'Amy', { s1PrizeId: 'a1' }), person('p2', 'Bob'), person('p3', 'Cat')];
    const out = plan(list, 'Name\tS1\nAmy\tN\nBob\tN\nCat\tN', 'p2');
    assert.deepEqual(out.map((x) => x.data.s1), [undefined, undefined, false]);
  });
  it('重複匯入同一份名單沒有任何變更', () => {
    const list = [person('p1', 'Amy', { adults: 1, kids: 0 })];
    assert.deepEqual(plan(list, 'Name\tCategory\tTable\tS1\nAmy\t教職員\tA\tY')[0].changed, []);
  });
  it('回報看不懂的標題', () => {
    const m = mapPeopleRows(parseTable('Name\tTable #\tS1\nAmy\tA\tY'));
    assert.deepEqual(m.unknown, ['Table #']);
    assert.deepEqual(m.present.sort(), ['name', 's1']);
  });
});

describe('planPrizeImport', () => {
  const rows = (text) => mapPrizeRows(parseTable(text)).rows;
  const CASH = 'Sponsor\tAmount\tQty\n董事長\t2000\t5';
  const store = (existing, p) => [...existing, ...p.adds.map(({ id, row }) => ({ id, sponsor: row.sponsor, nameZh: row.nameZh, nameEn: row.nameEn, amount: row.amount, status: 'pending' }))];

  it('重複匯入不會多出獎項，已抽出的也算在內', () => {
    let list = store([], planPrizeImport(2, [], rows(CASH)));
    assert.equal(list.length, 5);
    list[0].status = 'drawn';
    const again = planPrizeImport(2, list, rows(CASH));
    assert.deepEqual([again.adds.length, again.skipped], [0, 5]);
  });
  it('同一批貼上有相同的兩列時數量相加', () => {
    assert.equal(planPrizeImport(2, [], rows(CASH + '\n董事長\t2000\t3')).adds.length, 8);
  });
  it('數量增加時只補差額，編號不重複', () => {
    const list = store([], planPrizeImport(2, [], rows(CASH)));
    const more = planPrizeImport(2, list, rows('Sponsor\tAmount\tQty\n董事長\t2000\t7'));
    assert.deepEqual([more.adds.length, more.skipped], [2, 5]);
    assert.equal(new Set([...list.map((z) => z.id), ...more.adds.map((a) => a.id)]).size, 7);
  });
  it('匯入後改過金額：再匯入新金額不會變兩倍，匯入舊金額也不會覆蓋改過的獎項', () => {
    const list = store([], planPrizeImport(2, [], rows(CASH)));
    for (const z of list) Object.assign(z, { amount: 3000, nameZh: '新台幣 $3,000', nameEn: 'Cash $3,000' });
    assert.equal(planPrizeImport(2, list, rows(CASH.replace('2000', '3000'))).adds.length, 0);
    const old = planPrizeImport(2, list, rows(CASH));
    assert.equal(old.adds.length, 5);
    const used = new Set(list.map((z) => z.id));
    assert.ok(old.adds.every((a) => !used.has(a.id)));
  });
});
