// js/draw.js 的單元測試。執行：node --test test/unit/draw.test.mjs
// draw.js 是純邏輯，不需要 Firebase 或瀏覽器，所以這裡完全在記憶體裡跑。
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  randInt, pickOne, pickMany,
  s1Remaining, s1Candidates, s2Pool,
  prizeKey, byOrder, pendingQueue, holdList, drawnList, batchMax,
  money, cashNames, sponsorTotals,
  truthy, parseTable, mapPeopleRows, mapPrizeRows,
  shortHash, toCSV,
} from '../../js/draw.js';

// ---------- 測試工具 ----------

/** 卡方統計量（各格期望值相同）。 */
function chiSquare(counts, expected) {
  return counts.reduce((sum, c) => sum + (c - expected) ** 2 / expected, 0);
}

// 自由度 5 的卡方值超過 40 的機率約 1.5e-7，自由度 6 超過 45 約 5e-8。
// 門檻放這麼寬是為了不讓測試偶發失敗，但「某個值永遠抽不到」這類錯誤的卡方值會是幾千，仍然抓得到。
const CHI2_DF5_BOUND = 40;
const CHI2_DF6_BOUND = 45;

/**
 * 暫時把亂數來源換成固定序列，用來驗證演算法本身（拒絕取樣、Fisher-Yates 的步驟）。
 * 序列用完就丟錯，所以即使程式進入無窮迴圈也會馬上結束，不會卡住測試。
 */
function withRandom(values, fn) {
  const seq = values.slice();
  let calls = 0;
  const m = mock.method(globalThis.crypto, 'getRandomValues', (buf) => {
    calls++;
    if (!seq.length) throw new Error('test RNG exhausted');
    buf[0] = seq.shift();
    return buf;
  });
  try {
    const result = fn();
    return { result, calls };
  } finally {
    m.mock.restore();
  }
}

const person = (id, extra = {}) => ({
  id, name: 'P' + id, s1: true, s2: true, left: false, s1PrizeId: null, s2PrizeId: null, ...extra,
});

const prize = (id, extra = {}) => ({
  id, sponsor: '', nameZh: '獎 ' + id, nameEn: 'Prize ' + id, amount: 0,
  status: 'pending', order: 0, winnerId: null, ...extra,
});

// ---------- 隨機 ----------

describe('randInt', () => {
  it('回傳值是 0 到 n - 1 的整數', () => {
    for (let n = 1; n <= 60; n++) {
      for (let i = 0; i < 200; i++) {
        const x = randInt(n);
        assert.ok(Number.isInteger(x), `n=${n} 回傳 ${x}`);
        assert.ok(x >= 0 && x < n, `n=${n} 回傳 ${x}`);
      }
    }
  });

  it('n = 1 時永遠回傳 0', () => {
    for (let i = 0; i < 100; i++) assert.equal(randInt(1), 0);
  });

  it('n 不是正整數時丟出錯誤', () => {
    for (const bad of [0, -1, -5, 1.5, NaN, Infinity, -Infinity, '3', null, undefined, {}, [], true]) {
      assert.throws(() => randInt(bad), /positive integer/, `randInt(${String(bad)}) 應該丟錯`);
    }
  });

  it('n = 6 抽 60,000 次，分布均勻（卡方檢定）', () => {
    const counts = new Array(6).fill(0);
    for (let i = 0; i < 60000; i++) counts[randInt(6)]++;
    assert.ok(counts.every((c) => c > 0), '每個值都應該出現');
    const chi = chiSquare(counts, 10000);
    assert.ok(chi < CHI2_DF5_BOUND, `卡方值 ${chi.toFixed(2)} 過大，分布 ${counts.join(', ')}`);
  });

  it('n = 7（不是 2 的次方）抽 70,000 次，分布均勻', () => {
    const counts = new Array(7).fill(0);
    for (let i = 0; i < 70000; i++) counts[randInt(7)]++;
    const chi = chiSquare(counts, 10000);
    assert.ok(chi < CHI2_DF6_BOUND, `卡方值 ${chi.toFixed(2)} 過大，分布 ${counts.join(', ')}`);
  });

  it('拒絕取樣：落在不完整區段的亂數會被丟掉重抽，避免取餘數的偏差', () => {
    // n = 6 時 2^32 不是 6 的倍數，最後 4 個值（4294967292 到 4294967295）必須重抽。
    const { result, calls } = withRandom([4294967292, 4294967295, 4294967291], () => randInt(6));
    assert.equal(result, 4294967291 % 6);
    assert.equal(calls, 3);
  });

  it('沒有落在不完整區段時只取一次亂數', () => {
    const { result, calls } = withRandom([5], () => randInt(3));
    assert.equal(result, 2);
    assert.equal(calls, 1);
  });

  it('n = 2^32 是可接受的上限', () => {
    const { result } = withRandom([0xffffffff], () => randInt(2 ** 32));
    assert.equal(result, 0xffffffff);
  });

  it('n 超過 2^32 時應該丟錯而不是無窮迴圈', () => {
    assert.throws(() => withRandom(new Array(50).fill(7), () => randInt(2 ** 33)), /randInt/);
  });
});

describe('pickOne', () => {
  it('空陣列回傳 null', () => {
    assert.equal(pickOne([]), null);
  });

  it('只有一個元素時回傳那個元素', () => {
    const only = { id: 'a' };
    assert.equal(pickOne([only]), only);
  });

  it('回傳的一定是清單裡的元素，而且每個都抽得到', () => {
    const list = ['a', 'b', 'c', 'd', 'e'];
    const seen = new Set();
    for (let i = 0; i < 2000; i++) {
      const x = pickOne(list);
      assert.ok(list.includes(x));
      seen.add(x);
    }
    assert.equal(seen.size, list.length);
  });

  it('不會改動傳入的清單', () => {
    const list = ['a', 'b', 'c'];
    for (let i = 0; i < 50; i++) pickOne(list);
    assert.deepEqual(list, ['a', 'b', 'c']);
  });

  it('以亂數值當索引', () => {
    const { result } = withRandom([7], () => pickOne(['a', 'b', 'c', 'd']));
    assert.equal(result, 'd');
  });
});

describe('pickMany', () => {
  const list = Array.from({ length: 20 }, (_, i) => 'x' + i);

  it('抽出指定數量、不重複、都來自原清單', () => {
    for (let n = 0; n <= list.length; n++) {
      for (let t = 0; t < 50; t++) {
        const out = pickMany(list, n);
        assert.equal(out.length, n);
        assert.equal(new Set(out).size, n, '不可重複');
        assert.ok(out.every((x) => list.includes(x)));
      }
    }
  });

  it('要抽的數量超過清單長度時，只回傳清單裡全部的人（各一次）', () => {
    const out = pickMany(['a', 'b', 'c'], 10);
    assert.deepEqual(out.slice().sort(), ['a', 'b', 'c']);
  });

  it('空清單或抽 0 個回傳空陣列', () => {
    assert.deepEqual(pickMany([], 3), []);
    assert.deepEqual(pickMany(['a', 'b'], 0), []);
  });

  it('不會改動傳入的清單', () => {
    const input = list.slice();
    for (let t = 0; t < 100; t++) pickMany(input, 7);
    assert.deepEqual(input, list);
  });

  it('回傳的是新陣列', () => {
    const input = ['a', 'b'];
    assert.notEqual(pickMany(input, 2), input);
  });

  it('依 Fisher-Yates 的前 n 步進行，只取 n 次亂數', () => {
    // 第 1 步從 4 個裡選索引 2（c），第 2 步從剩下 3 個裡選第 2 個（d）。
    const { result, calls } = withRandom([2, 2], () => pickMany(['a', 'b', 'c', 'd'], 2));
    assert.deepEqual(result, ['c', 'd']);
    assert.equal(calls, 2);
  });

  it('每個人被抽中的機會相同（10 人抽 3 人，30,000 次）', () => {
    const ten = Array.from({ length: 10 }, (_, i) => i);
    const counts = new Array(10).fill(0);
    const trials = 30000;
    for (let t = 0; t < trials; t++) for (const x of pickMany(ten, 3)) counts[x]++;
    assert.equal(counts.reduce((a, b) => a + b, 0), trials * 3);
    // 每人中選機率 0.3，標準差約 79.4，容許 6 個標準差。
    const expected = trials * 0.3;
    const tolerance = 6 * Math.sqrt(trials * 0.3 * 0.7);
    counts.forEach((c, i) => {
      assert.ok(Math.abs(c - expected) < tolerance, `第 ${i} 位被抽中 ${c} 次，期望約 ${expected}`);
    });
  });

  it('抽出的順序也是均勻的（3 人全抽，6 種排列各約 1/6）', () => {
    // 寫錯的洗牌（每一步都從整個陣列選）會讓排列機率變成 4/27 與 5/27，這裡抓得到。
    const counts = new Map();
    const trials = 60000;
    for (let t = 0; t < trials; t++) {
      const key = pickMany([0, 1, 2], 3).join('');
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    assert.equal(counts.size, 6);
    const chi = chiSquare([...counts.values()], trials / 6);
    assert.ok(chi < CHI2_DF5_BOUND, `卡方值 ${chi.toFixed(2)} 過大`);
  });

  it('數量為負數時應該回傳空陣列', () => {
    assert.deepEqual(pickMany(['a', 'b', 'c'], -1), []);
  });
});

// ---------- 第一階段資格 ----------

describe('s1Remaining / s1Candidates', () => {
  const people = [
    person('a'),
    person('b', { s1PrizeId: 'z1' }),
    person('c', { s1: false }),
    person('d'),
    person('e', { s1: false, s1PrizeId: 'z9' }),
    person('f', { s2: false, left: true, s2PrizeId: 'y1' }),
  ];

  it('s1Remaining 只留下具資格且還沒拿到獎的人', () => {
    assert.deepEqual(s1Remaining(people).map((p) => p.id), ['a', 'd', 'f']);
  });

  it('s1Remaining 包含目前輪到的人', () => {
    assert.ok(s1Remaining(people).some((p) => p.id === 'a'));
  });

  it('第二階段的狀態（資格、離場、得獎）不影響第一階段', () => {
    assert.ok(s1Remaining(people).some((p) => p.id === 'f'));
  });

  it('s1Candidates 排除目前輪到的人', () => {
    assert.deepEqual(s1Candidates(people, 'a').map((p) => p.id), ['d', 'f']);
  });

  it('s1Candidates 排除已經有獎的人', () => {
    assert.ok(!s1Candidates(people, null).some((p) => p.id === 'b'));
  });

  it('s1Candidates 排除 s1 = false 的人', () => {
    const ids = s1Candidates(people, null).map((p) => p.id);
    assert.ok(!ids.includes('c'));
    assert.ok(!ids.includes('e'));
  });

  it('開場時（沒有目前輪到的人）候選名單等於剩餘名單', () => {
    assert.deepEqual(s1Candidates(people, null), s1Remaining(people));
    assert.deepEqual(s1Candidates(people, undefined), s1Remaining(people));
  });

  it('目前輪到的人不在名單上時不影響結果', () => {
    assert.deepEqual(s1Candidates(people, 'nobody'), s1Remaining(people));
  });

  it('s1 欄位缺少時視為不具資格', () => {
    assert.deepEqual(s1Remaining([{ id: 'x', name: 'X' }]), []);
  });

  it('空名單回傳空陣列，且不改動輸入', () => {
    assert.deepEqual(s1Remaining([]), []);
    assert.deepEqual(s1Candidates([], 'a'), []);
    const copy = JSON.parse(JSON.stringify(people));
    s1Candidates(people, 'a');
    assert.deepEqual(people, copy);
  });
});

// ---------- 第二階段資格 ----------

describe('s2Pool', () => {
  const people = [
    person('ok'),
    person('notHere'),
    person('noS2', { s2: false }),
    person('left', { left: true }),
    person('won', { s2PrizeId: 'y1' }),
    person('s1winner', { s1PrizeId: 'z1' }),
    person('s1only', { s1: true, s2: false }),
    person('s2only', { s1: false }),
  ];
  const attended = new Set(['ok', 'noS2', 'left', 'won', 's1winner', 's1only', 's2only']);
  const ids = (list) => list.map((p) => p.id);

  it('只包含已報到、具資格、未離場、尚未在第二階段得獎的人', () => {
    assert.deepEqual(ids(s2Pool(people, attended)), ['ok', 's1winner', 's2only']);
  });

  it('沒有報到的人不在名單上', () => {
    assert.ok(!ids(s2Pool(people, attended)).includes('notHere'));
  });

  it('s2 = false 的人不在名單上', () => {
    const pool = ids(s2Pool(people, attended));
    assert.ok(!pool.includes('noS2'));
    assert.ok(!pool.includes('s1only'));
  });

  it('已離場的人不在名單上', () => {
    assert.ok(!ids(s2Pool(people, attended)).includes('left'));
  });

  it('已在第二階段得獎的人不在名單上', () => {
    assert.ok(!ids(s2Pool(people, attended)).includes('won'));
  });

  it('第一階段得獎者仍然可以抽第二階段', () => {
    assert.ok(ids(s2Pool(people, attended)).includes('s1winner'));
  });

  it('第一階段不具資格的人，只要第二階段具資格就在名單上', () => {
    assert.ok(ids(s2Pool(people, attended)).includes('s2only'));
  });

  it('沒有人報到時名單是空的', () => {
    assert.deepEqual(s2Pool(people, new Set()), []);
  });

  it('left 欄位缺少時視為未離場', () => {
    const p = { id: 'x', name: 'X', s2: true };
    assert.deepEqual(s2Pool([p], new Set(['x'])), [p]);
  });

  it('報到名單裡有不存在的 ID 時不影響結果', () => {
    assert.deepEqual(ids(s2Pool(people, new Set(['ok', 'ghost']))), ['ok']);
  });
});

// ---------- 獎項排序與分組 ----------

describe('prizeKey', () => {
  const base = { sponsor: '董事長', nameZh: '新台幣 $1,000', nameEn: 'Cash $1,000', amount: 1000 };

  it('內容相同的獎有相同的 key，與 ID、狀態、順序無關', () => {
    assert.equal(
      prizeKey({ ...base, id: 'a', status: 'pending', order: 1 }),
      prizeKey({ ...base, id: 'b', status: 'drawn', order: 9, winnerId: 'p001' }),
    );
  });

  it('贊助人、中文名、英文名、金額任何一項不同，key 就不同', () => {
    const k = prizeKey(base);
    assert.notEqual(prizeKey({ ...base, sponsor: '校長' }), k);
    assert.notEqual(prizeKey({ ...base, nameZh: '新台幣 $2,000' }), k);
    assert.notEqual(prizeKey({ ...base, nameEn: 'Cash $2,000' }), k);
    assert.notEqual(prizeKey({ ...base, amount: 2000 }), k);
  });

  it('缺少的欄位視為空字串與 0', () => {
    assert.equal(prizeKey({ nameZh: '氣炸鍋' }), prizeKey({ sponsor: '', nameZh: '氣炸鍋', nameEn: '', amount: 0 }));
    assert.equal(prizeKey({}), '|||0');
  });
});

describe('byOrder / pendingQueue / holdList / drawnList', () => {
  const prizes = [
    prize('d', { status: 'pending', order: 3 }),
    prize('h2', { status: 'hold', order: 2 }),
    prize('a', { status: 'pending', order: -2 }),
    prize('x1', { status: 'drawn', order: 0, drawnSeq: 1 }),
    prize('c', { status: 'pending', order: 1 }),
    prize('x3', { status: 'drawn', order: 5, drawnSeq: 3 }),
    prize('h1', { status: 'hold', order: 1 }),
    prize('b', { status: 'pending', order: 1 }),
    prize('x2', { status: 'drawn', order: 9, drawnSeq: 2 }),
  ];
  const ids = (list) => list.map((p) => p.id);

  it('byOrder 依 order 由小到大，相同時依 ID', () => {
    assert.ok(byOrder({ id: 'a', order: 1 }, { id: 'b', order: 2 }) < 0);
    assert.ok(byOrder({ id: 'a', order: 2 }, { id: 'b', order: 1 }) > 0);
    assert.ok(byOrder({ id: 'a', order: 1 }, { id: 'b', order: 1 }) < 0);
    assert.equal(byOrder({ id: 'a', order: 1 }, { id: 'a', order: 1 }), 0);
  });

  it('byOrder 把缺少的 order 當成 0', () => {
    assert.ok(byOrder({ id: 'a' }, { id: 'b', order: 1 }) < 0);
    assert.ok(byOrder({ id: 'a' }, { id: 'b', order: -1 }) > 0);
  });

  it('pendingQueue 只含待抽的獎，依 order 排序（負數排最前面）', () => {
    assert.deepEqual(ids(pendingQueue(prizes)), ['a', 'b', 'c', 'd']);
  });

  it('holdList 只含保留區的獎，依 order 排序', () => {
    assert.deepEqual(ids(holdList(prizes)), ['h1', 'h2']);
  });

  it('drawnList 只含已抽出的獎，最近抽出的排最前面', () => {
    assert.deepEqual(ids(drawnList(prizes)), ['x3', 'x2', 'x1']);
  });

  it('三個清單合起來剛好是全部獎項，互不重疊', () => {
    const all = [...pendingQueue(prizes), ...holdList(prizes), ...drawnList(prizes)];
    assert.equal(all.length, prizes.length);
    assert.equal(new Set(ids(all)).size, prizes.length);
  });

  it('不會改動傳入的陣列順序', () => {
    const before = ids(prizes);
    pendingQueue(prizes);
    holdList(prizes);
    drawnList(prizes);
    assert.deepEqual(ids(prizes), before);
  });

  it('空陣列回傳空陣列', () => {
    assert.deepEqual(pendingQueue([]), []);
    assert.deepEqual(holdList([]), []);
    assert.deepEqual(drawnList([]), []);
  });
});

describe('batchMax', () => {
  const cash = (id, amount, sponsor = '董事長') => prize(id, { sponsor, ...cashNames(amount), amount });

  it('空佇列回傳 0', () => {
    assert.equal(batchMax([]), 0);
  });

  it('只有一個獎回傳 1', () => {
    assert.equal(batchMax([cash('a', 1000)]), 1);
  });

  it('全部相同時回傳佇列長度', () => {
    assert.equal(batchMax([cash('a', 1000), cash('b', 1000), cash('c', 1000)]), 3);
  });

  it('只算最前面連續相同的獎，後面再出現的同名獎不算', () => {
    const queue = [cash('a', 1000), cash('b', 1000), cash('c', 1000), cash('d', 500), cash('e', 1000), cash('f', 1000)];
    assert.equal(batchMax(queue), 3);
  });

  it('第二個就不同時回傳 1', () => {
    assert.equal(batchMax([cash('a', 1000), cash('b', 500), cash('c', 500)]), 1);
  });

  it('金額相同但贊助人不同，不算同一種獎', () => {
    assert.equal(batchMax([cash('a', 1000, '董事長'), cash('b', 1000, '校長')]), 1);
  });

  it('與 ID、順序值無關', () => {
    const queue = [prize('a', { nameZh: '禮券', nameEn: 'Voucher', order: 1 }), prize('b', { nameZh: '禮券', nameEn: 'Voucher', order: 7 })];
    assert.equal(batchMax(queue), 2);
  });

  it('搭配 pendingQueue：保留區與已抽出的獎不會被算進去', () => {
    const prizes = [
      cash('a', 1000), cash('b', 1000),
      { ...cash('c', 1000), status: 'hold' },
      { ...cash('d', 1000), status: 'drawn' },
    ];
    assert.equal(batchMax(pendingQueue(prizes)), 2);
  });
});

// ---------- 金額與統計 ----------

describe('money / cashNames', () => {
  it('money 加上 $ 與千分位', () => {
    assert.equal(money(0), '$0');
    assert.equal(money(600), '$600');
    assert.equal(money(1000), '$1,000');
    assert.equal(money(12000), '$12,000');
    assert.equal(money(1234567), '$1,234,567');
  });

  it('money 接受數字字串，空值視為 0', () => {
    assert.equal(money('2000'), '$2,000');
    assert.equal(money(), '$0');
    assert.equal(money(null), '$0');
    assert.equal(money(''), '$0');
  });

  it('cashNames 產生中英文名稱', () => {
    assert.deepEqual(cashNames(1000), { nameZh: '新台幣 $1,000', nameEn: 'Cash $1,000' });
    assert.deepEqual(cashNames(600), { nameZh: '新台幣 $600', nameEn: 'Cash $600' });
  });

  it('相同金額的紅包名稱相同，才能一次抽多包', () => {
    const a = prize('a', { sponsor: '校長', ...cashNames(2000), amount: 2000 });
    const b = prize('b', { sponsor: '校長', ...cashNames(2000), amount: 2000 });
    assert.equal(prizeKey(a), prizeKey(b));
  });
});

describe('sponsorTotals', () => {
  it('依贊助人統計總數、已抽出數與金額', () => {
    const rows = sponsorTotals([
      prize('a', { sponsor: '董事長', amount: 1000, status: 'drawn' }),
      prize('b', { sponsor: '董事長', amount: 1000, status: 'pending' }),
      prize('c', { sponsor: '校長', amount: 500, status: 'drawn' }),
      prize('d', { sponsor: '董事長', amount: 2000, status: 'hold' }),
      prize('e', { sponsor: '校長', amount: 0, status: 'drawn' }),
    ]);
    assert.deepEqual(rows, [
      { sponsor: '董事長', total: 3, drawn: 1, drawnAmount: 1000, totalAmount: 4000 },
      { sponsor: '校長', total: 2, drawn: 2, drawnAmount: 500, totalAmount: 500 },
    ]);
  });

  it('沒有贊助人的獎歸在「未註明」', () => {
    const rows = sponsorTotals([prize('a', { sponsor: '', amount: 300 }), prize('b', { sponsor: undefined, status: 'drawn' })]);
    assert.deepEqual(rows, [{ sponsor: '（未註明）', total: 2, drawn: 1, drawnAmount: 0, totalAmount: 300 }]);
  });

  it('金額是字串或缺少時不會算出 NaN', () => {
    const [row] = sponsorTotals([
      { id: 'a', sponsor: 'A', amount: '1500', status: 'drawn' },
      { id: 'b', sponsor: 'A', status: 'drawn' },
      { id: 'c', sponsor: 'A', amount: null, status: 'pending' },
    ]);
    assert.deepEqual(row, { sponsor: 'A', total: 3, drawn: 2, drawnAmount: 1500, totalAmount: 1500 });
  });

  it('空清單回傳空陣列', () => {
    assert.deepEqual(sponsorTotals([]), []);
  });

  it('各贊助人的總數加起來等於獎項數', () => {
    const prizes = Array.from({ length: 37 }, (_, i) => prize('z' + i, { sponsor: 'S' + (i % 5), amount: i * 100, status: i % 3 ? 'pending' : 'drawn' }));
    const rows = sponsorTotals(prizes);
    assert.equal(rows.length, 5);
    assert.equal(rows.reduce((s, r) => s + r.total, 0), 37);
    assert.equal(rows.reduce((s, r) => s + r.drawn, 0), prizes.filter((p) => p.status === 'drawn').length);
    assert.equal(rows.reduce((s, r) => s + r.totalAmount, 0), prizes.reduce((s, p) => s + p.amount, 0));
  });
});

// ---------- 匯入 ----------

describe('truthy', () => {
  it('常見的「是」寫法都算 true，不分大小寫與前後空白', () => {
    for (const v of ['y', 'Y', 'yes', 'YES', 'Yes', 'true', 'TRUE', '1', 'v', 'V', '是', '✓', '✔', 'o', 'O', ' y ', '\tYes\n', 1, true]) {
      assert.equal(truthy(v), true, `truthy(${JSON.stringify(v)})`);
    }
  });

  it('其他值都算 false', () => {
    for (const v of ['n', 'N', 'no', 'No', 'false', '0', 'x', 'X', '否', '-', 'maybe', 0, false]) {
      assert.equal(truthy(v), false, `truthy(${JSON.stringify(v)})`);
      assert.equal(truthy(v, true), false, `有預設值時，明確的否定仍然是 false：${JSON.stringify(v)}`);
    }
  });

  it('空白、null、undefined 使用預設值', () => {
    for (const v of [undefined, null, '', '   ', '\t']) {
      assert.equal(truthy(v), false);
      assert.equal(truthy(v, false), false);
      assert.equal(truthy(v, true), true);
    }
  });
});

describe('parseTable', () => {
  it('以 Tab 分隔欄位', () => {
    assert.deepEqual(parseTable('Name\tCategory\nAlice\tTeacher\nBob\tStaff'), [
      ['Name', 'Category'], ['Alice', 'Teacher'], ['Bob', 'Staff'],
    ]);
  });

  it('處理 CRLF 與單獨的 CR 換行', () => {
    assert.deepEqual(parseTable('Name\tTable\r\nAlice\t3\r\nBob\t4\r\n'), [['Name', 'Table'], ['Alice', '3'], ['Bob', '4']]);
    assert.deepEqual(parseTable('Name\tTable\rAlice\t3\rBob\t4'), [['Name', 'Table'], ['Alice', '3'], ['Bob', '4']]);
  });

  it('沒有 Tab 時改用逗號', () => {
    assert.deepEqual(parseTable('Name,Category\nAlice,Teacher'), [['Name', 'Category'], ['Alice', 'Teacher']]);
  });

  it('只要有任何一列含 Tab，就全部用 Tab，儲存格裡的逗號會保留', () => {
    assert.deepEqual(parseTable('Name\tNote\nSmith, John\tHello, world'), [['Name', 'Note'], ['Smith, John', 'Hello, world']]);
  });

  it('略過空白列（含只有空白或只有 Tab 的列）', () => {
    assert.deepEqual(parseTable('\n\nName\tTable\n\n   \n\t\t\nAlice\t3\n\n'), [['Name', 'Table'], ['Alice', '3']]);
  });

  it('去掉每個儲存格前後的空白', () => {
    assert.deepEqual(parseTable('  Name \t Table  \n Alice  \t  3 '), [['Name', 'Table'], ['Alice', '3']]);
  });

  it('保留中間與結尾的空儲存格，欄位位置不會跑掉', () => {
    assert.deepEqual(parseTable('A\tB\tC\nx\t\tz\ny\t\t'), [['A', 'B', 'C'], ['x', '', 'z'], ['y', '', '']]);
  });

  it('空字串、null、undefined 回傳空陣列', () => {
    assert.deepEqual(parseTable(''), []);
    assert.deepEqual(parseTable('  \n \r\n'), []);
    assert.deepEqual(parseTable(null), []);
    assert.deepEqual(parseTable(undefined), []);
  });

  it('只有一欄（沒有 Tab 也沒有逗號）時每列一個儲存格', () => {
    assert.deepEqual(parseTable('姓名\n王小明\n陳怡君'), [['姓名'], ['王小明'], ['陳怡君']]);
  });

  it('只貼一欄姓名時，姓名裡的逗號不應該被當成分隔符號', () => {
    assert.deepEqual(parseTable('Name\nSmith, John\nLee, Amy'), [['Name'], ['Smith, John'], ['Lee, Amy']]);
  });
});

describe('mapPeopleRows', () => {
  it('英文標題：所有欄位都對應到', () => {
    const { rows, errors } = mapPeopleRows([
      ['Name', 'Category', 'S1', 'S2', 'Party', 'Table', 'Adult #', 'Kids #'],
      ['Alice Wang', 'Teacher', 'Y', 'Y', 'Y', '3', '2', '1'],
      ['Bob Lee', 'Staff', 'N', 'Y', 'N', '', '', ''],
    ]);
    assert.deepEqual(errors, []);
    assert.deepEqual(rows, [
      { name: 'Alice Wang', category: 'Teacher', s1: true, s2: true, party: true, table: '3', adults: 2, kids: 1 },
      { name: 'Bob Lee', category: 'Staff', s1: false, s2: true, party: false, table: '', adults: 1, kids: 0 },
    ]);
  });

  it('中文標題：所有欄位都對應到', () => {
    const { rows, errors } = mapPeopleRows([
      ['姓名', '類別', '第一階段', '第二階段', '尾牙', '桌號', '大人', '小孩'],
      ['王小明', '教師', '是', '否', '是', 'A5', '1', '2'],
    ]);
    assert.deepEqual(errors, []);
    assert.deepEqual(rows, [
      { name: '王小明', category: '教師', s1: true, s2: false, party: true, table: 'A5', adults: 1, kids: 2 },
    ]);
  });

  it('標題的其他寫法（不分大小寫、前後空白）', () => {
    const cases = [
      [['FULL NAME', 'Dept', 'Stage 1', 'Stage 2', 'Invited', '桌次', 'Adults', 'Kids'], ['A', 'X', 'N', 'N', 'N', '7', '3', '2']],
      [[' name ', 'Department', 'stage1', 'stage2', '出席尾牙', '桌', 'adult', 'kid'], ['A', 'X', 'N', 'N', 'N', '7', '3', '2']],
      [['名字', '部門', '1/25', '1/29', '受邀', 'TABLE', '大人', '小孩'], ['A', 'X', 'N', 'N', 'N', '7', '3', '2']],
      [['Name', 'Division', '接龍', '抽獎資格', 'party', 'table', 'adult #', 'kids #'], ['A', 'X', 'N', 'N', 'N', '7', '3', '2']],
    ];
    for (const table of cases) {
      const { rows, errors } = mapPeopleRows(table);
      assert.deepEqual(errors, []);
      assert.deepEqual(rows, [{ name: 'A', category: 'X', s1: false, s2: false, party: false, table: '7', adults: 3, kids: 2 }], table[0].join(' | '));
    }
  });

  it('去年的標題「Receiving Prize」對應到第二階段資格', () => {
    const { rows } = mapPeopleRows([
      ['Name', 'Category', 'Receiving Prize', 'Table', 'Adult #', 'Kids #'],
      ['Alice', 'Teacher', 'Y', '1', '1', '0'],
      ['Bob', 'Part-time', 'N', '2', '2', '1'],
    ]);
    assert.deepEqual(rows.map((r) => [r.name, r.s1, r.s2, r.party]), [['Alice', true, true, true], ['Bob', true, false, true]]);
  });

  it('欄位順序不拘，不認得的欄位會被忽略', () => {
    const { rows, errors } = mapPeopleRows([
      ['桌號', 'Email', 'S2', '姓名', '備註', 'Category', 'S1'],
      ['12', 'a@example.com', 'N', 'Alice', '素食', 'Teacher', 'Y'],
    ]);
    assert.deepEqual(errors, []);
    assert.deepEqual(rows, [
      { name: 'Alice', category: 'Teacher', s1: true, s2: false, party: true, table: '12', adults: 1, kids: 0 },
    ]);
  });

  it('只有姓名欄時，資格欄預設為「是」，其他欄用預設值', () => {
    const { rows, errors } = mapPeopleRows([['Name'], ['Alice'], ['Bob']]);
    assert.deepEqual(errors, []);
    assert.deepEqual(rows, [
      { name: 'Alice', category: '', s1: true, s2: true, party: true, table: '', adults: 1, kids: 0 },
      { name: 'Bob', category: '', s1: true, s2: true, party: true, table: '', adults: 1, kids: 0 },
    ]);
  });

  it('缺少的資格欄各自預設為「是」，有提供的欄位照內容', () => {
    const { rows } = mapPeopleRows([['Name', 'S2'], ['Alice', 'N'], ['Bob', 'Y']]);
    assert.deepEqual(rows.map((r) => [r.s1, r.s2, r.party]), [[true, false, true], [true, true, true]]);
  });

  it('明確填寫的否定值都會被尊重', () => {
    const table = [['Name', 'S1', 'S2', 'Party'], ['A', 'N', 'n', 'No'], ['B', '否', '0', 'x'], ['C', 'false', 'NO', '-']];
    for (const r of mapPeopleRows(table).rows) {
      assert.deepEqual([r.s1, r.s2, r.party], [false, false, false], r.name);
    }
  });

  it('資格欄存在但儲存格空白時視為「否」（只有整欄不存在才預設為「是」）', () => {
    const { rows } = mapPeopleRows([['Name', 'S1', 'S2', 'Party'], ['Alice', '', '', ''], ['Bob']]);
    assert.deepEqual(rows.map((r) => [r.name, r.s1, r.s2, r.party]), [['Alice', false, false, false], ['Bob', false, false, false]]);
  });

  it('重複的姓名只保留第一筆，其餘回報列號後略過', () => {
    const { rows, errors } = mapPeopleRows([
      ['Name', 'Table'],
      ['Alice', '1'],
      ['Bob', '2'],
      ['Alice', '9'],
      ['Carol', '3'],
      ['Bob', '8'],
    ]);
    assert.deepEqual(rows.map((r) => [r.name, r.table]), [['Alice', '1'], ['Bob', '2'], ['Carol', '3']]);
    assert.equal(errors.length, 2);
    assert.match(errors[0], /第 4 列/);
    assert.match(errors[0], /Alice/);
    assert.match(errors[0], /重複/);
    assert.match(errors[1], /第 6 列/);
    assert.match(errors[1], /Bob/);
  });

  it('姓名前後空白不同仍視為同一人', () => {
    const { rows, errors } = mapPeopleRows([['Name'], ['Alice'], ['  Alice  ']]);
    assert.equal(rows.length, 1);
    assert.equal(errors.length, 1);
  });

  it('姓名空白的列直接略過，不算錯誤', () => {
    const { rows, errors } = mapPeopleRows([
      ['Name', 'Category'],
      ['', 'Teacher'],
      ['   ', 'Staff'],
      ['Alice', 'Teacher'],
      [],
    ]);
    assert.deepEqual(errors, []);
    assert.deepEqual(rows.map((r) => r.name), ['Alice']);
  });

  it('找不到姓名欄時回報錯誤，不匯入任何資料', () => {
    const { rows, errors } = mapPeopleRows([['Category', 'Table'], ['Teacher', '3']]);
    assert.deepEqual(rows, []);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /姓名/);
  });

  it('沒有標題列（第一列就是資料）時回報錯誤', () => {
    const { rows, errors } = mapPeopleRows([['Alice', 'Teacher'], ['Bob', 'Staff']]);
    assert.deepEqual(rows, []);
    assert.equal(errors.length, 1);
  });

  it('只有標題列或完全沒有資料時回報錯誤', () => {
    for (const table of [[], [['Name', 'Category']]]) {
      const { rows, errors } = mapPeopleRows(table);
      assert.deepEqual(rows, []);
      assert.equal(errors.length, 1);
    }
  });

  it('同行人數不是數字時，大人預設 1、小孩預設 0', () => {
    const { rows } = mapPeopleRows([['Name', 'Adult #', 'Kids #'], ['A', 'two', '-'], ['B', '', ''], ['C', '4', '3']]);
    assert.deepEqual(rows.map((r) => [r.adults, r.kids]), [[1, 0], [1, 0], [4, 3]]);
  });

  it('資料列比標題列短時不會出錯', () => {
    const { rows, errors } = mapPeopleRows([['Name', 'Category', 'Table', 'Adult #'], ['Alice'], ['Bob', 'Staff']]);
    assert.deepEqual(errors, []);
    assert.deepEqual(rows.map((r) => [r.name, r.category, r.table, r.adults]), [['Alice', '', '', 1], ['Bob', 'Staff', '', 1]]);
  });

  it('從試算表貼上的文字可以直接接 parseTable', () => {
    const text = 'Name\tCategory\tReceiving Prize\tTable\tAdult #\tKids #\r\n'
      + 'Smith, John\tForeign Teacher\tY\t5\t2\t0\r\n'
      + '\r\n'
      + '王小明\t行政\tN\t6\t1\t2\r\n';
    const { rows, errors } = mapPeopleRows(parseTable(text));
    assert.deepEqual(errors, []);
    assert.deepEqual(rows, [
      { name: 'Smith, John', category: 'Foreign Teacher', s1: true, s2: true, party: true, table: '5', adults: 2, kids: 0 },
      { name: '王小明', category: '行政', s1: true, s2: false, party: true, table: '6', adults: 1, kids: 2 },
    ]);
  });
});

describe('mapPrizeRows', () => {
  it('去年的標題「Sponsor, Item Name CN, Item Name EN, Qty, no.」', () => {
    const text = 'Sponsor\tItem Name CN\tItem Name EN\tQty\tno.\n'
      + '[統竣裝潢]\t氣炸鍋\tAir Fryer\t2\t1\n'
      + '[家長會]\t全聯禮券 $500\tPX Mart Voucher $500\t10\t2\n'
      + '校長\t藍牙喇叭\tBluetooth Speaker\t1\t3\n';
    const { rows, errors } = mapPrizeRows(parseTable(text));
    assert.deepEqual(errors, []);
    assert.deepEqual(rows, [
      { sponsor: '統竣裝潢', nameZh: '氣炸鍋', nameEn: 'Air Fryer', amount: 0, qty: 2 },
      { sponsor: '家長會', nameZh: '全聯禮券 $500', nameEn: 'PX Mart Voucher $500', amount: 0, qty: 10 },
      { sponsor: '校長', nameZh: '藍牙喇叭', nameEn: 'Bluetooth Speaker', amount: 0, qty: 1 },
    ]);
  });

  it('贊助人外面的方括號會被去掉', () => {
    const { rows } = mapPrizeRows([['Sponsor', 'Item Name CN'], ['[統竣裝潢]', '氣炸鍋'], ['[ 家長會 ]', '禮券'], ['董事長', '紅包']]);
    assert.deepEqual(rows.map((r) => r.sponsor), ['統竣裝潢', '家長會', '董事長']);
  });

  it('只有金額的現金列會自動產生中英文名稱', () => {
    const { rows, errors } = mapPrizeRows([
      ['Sponsor', 'Amount', 'Qty'],
      ['董事長', '1000', '5'],
      ['[校長]', '600', '10'],
    ]);
    assert.deepEqual(errors, []);
    assert.deepEqual(rows, [
      { sponsor: '董事長', nameZh: '新台幣 $1,000', nameEn: 'Cash $1,000', amount: 1000, qty: 5 },
      { sponsor: '校長', nameZh: '新台幣 $600', nameEn: 'Cash $600', amount: 600, qty: 10 },
    ]);
  });

  it('同一張表裡實體獎與現金獎可以混在一起', () => {
    const { rows, errors } = mapPrizeRows([
      ['Sponsor', 'Item Name CN', 'Item Name EN', 'Amount', 'Qty'],
      ['A', '氣炸鍋', 'Air Fryer', '', '1'],
      ['B', '', '', '2000', '3'],
      ['C', '百貨禮券', 'Gift Voucher', '3000', '2'],
    ]);
    assert.deepEqual(errors, []);
    assert.deepEqual(rows, [
      { sponsor: 'A', nameZh: '氣炸鍋', nameEn: 'Air Fryer', amount: 0, qty: 1 },
      { sponsor: 'B', nameZh: '新台幣 $2,000', nameEn: 'Cash $2,000', amount: 2000, qty: 3 },
      { sponsor: 'C', nameZh: '百貨禮券', nameEn: 'Gift Voucher', amount: 3000, qty: 2 },
    ]);
  });

  it('金額裡的貨幣符號、千分位與空白會被去掉', () => {
    const { rows } = mapPrizeRows([['Amount'], ['$1,000'], ['NT$ 2,000'], ['3000 元'], [' 600 ']]);
    assert.deepEqual(rows.map((r) => r.amount), [1000, 2000, 3000, 600]);
    assert.deepEqual(rows.map((r) => r.nameZh), ['新台幣 $1,000', '新台幣 $2,000', '新台幣 $3,000', '新台幣 $600']);
  });

  it('中文標題', () => {
    const { rows, errors } = mapPrizeRows([
      ['贊助人', '獎項', '英文名稱', '金額', '數量'],
      ['家長會', '保溫瓶', 'Thermos', '', '4'],
      ['董事長', '', '', '5000', '1'],
    ]);
    assert.deepEqual(errors, []);
    assert.deepEqual(rows, [
      { sponsor: '家長會', nameZh: '保溫瓶', nameEn: 'Thermos', amount: 0, qty: 4 },
      { sponsor: '董事長', nameZh: '新台幣 $5,000', nameEn: 'Cash $5,000', amount: 5000, qty: 1 },
    ]);
  });

  it('標題的其他寫法與任意順序', () => {
    const cases = [
      [['Quantity', 'Prize', 'Name EN', '贊助'], ['2', '氣炸鍋', 'Air Fryer', 'A']],
      [['QTY', 'NAME CN', '英文', '贊助單位'], ['2', '氣炸鍋', 'Air Fryer', 'A']],
      [['數量', '品名', 'item name en', '提供者'], ['2', '氣炸鍋', 'Air Fryer', 'A']],
      [['qty', '中文名稱', '英文名稱', 'SPONSOR'], ['2', '氣炸鍋', 'Air Fryer', 'A']],
    ];
    for (const table of cases) {
      const { rows, errors } = mapPrizeRows(table);
      assert.deepEqual(errors, []);
      assert.deepEqual(rows, [{ sponsor: 'A', nameZh: '氣炸鍋', nameEn: 'Air Fryer', amount: 0, qty: 2 }], table[0].join(' | '));
    }
  });

  it('沒有數量欄時每列算 1 個', () => {
    const { rows, errors } = mapPrizeRows([['Sponsor', 'Item Name CN'], ['A', '氣炸鍋'], ['B', '吹風機']]);
    assert.deepEqual(errors, []);
    assert.deepEqual(rows.map((r) => r.qty), [1, 1]);
  });

  it('數量不正確的列會回報列號並略過，其他列照常匯入', () => {
    const { rows, errors } = mapPrizeRows([
      ['Sponsor', 'Item Name CN', 'Qty'],
      ['A', '正常', '3'],
      ['B', '零個', '0'],
      ['C', '負數', '-1'],
      ['D', '小數', '1.5'],
      ['E', '文字', '兩個'],
      ['F', '太多', '501'],
      ['G', '空白', ''],
      ['H', '上限', '500'],
    ]);
    assert.deepEqual(rows.map((r) => [r.nameZh, r.qty]), [['正常', 3], ['上限', 500]]);
    assert.equal(errors.length, 6);
    ['零個', '負數', '小數', '文字', '太多', '空白'].forEach((name, i) => {
      assert.match(errors[i], new RegExp(`第 ${i + 3} 列`));
      assert.ok(errors[i].includes(name), errors[i]);
      assert.match(errors[i], /數量/);
    });
  });

  it('現金列的數量不正確時，錯誤訊息用產生的現金名稱', () => {
    const { rows, errors } = mapPrizeRows([['Amount', 'Qty'], ['1000', 'x']]);
    assert.deepEqual(rows, []);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /第 2 列/);
    assert.ok(errors[0].includes('新台幣 $1,000'));
  });

  it('沒有名稱也沒有金額的列直接略過，不算錯誤', () => {
    const { rows, errors } = mapPrizeRows([
      ['Sponsor', 'Item Name CN', 'Amount', 'Qty'],
      ['A', '', '', '3'],
      ['', '', '0', ''],
      ['B', '氣炸鍋', '', '1'],
      [],
    ]);
    assert.deepEqual(errors, []);
    assert.deepEqual(rows.map((r) => r.nameZh), ['氣炸鍋']);
  });

  it('找不到名稱欄也找不到金額欄時回報錯誤', () => {
    const { rows, errors } = mapPrizeRows([['Sponsor', 'Qty'], ['A', '2']]);
    assert.deepEqual(rows, []);
    assert.equal(errors.length, 1);
  });

  it('只有標題列或完全沒有資料時回報錯誤', () => {
    for (const table of [[], [['Sponsor', 'Item Name CN', 'Qty']]]) {
      const { rows, errors } = mapPrizeRows(table);
      assert.deepEqual(rows, []);
      assert.equal(errors.length, 1);
    }
  });

  it('沒有英文名稱欄時英文名稱是空字串', () => {
    const { rows } = mapPrizeRows([['Item Name CN'], ['氣炸鍋']]);
    assert.deepEqual(rows, [{ sponsor: '', nameZh: '氣炸鍋', nameEn: '', amount: 0, qty: 1 }]);
  });

  it('只填英文名稱的獎不應該被悄悄丟掉', () => {
    const { rows, errors } = mapPrizeRows([['Sponsor', 'Item Name CN', 'Item Name EN', 'Qty'], ['Mr. Smith', '', 'Coffee Machine', '1']]);
    assert.ok(rows.length === 1 || errors.length === 1, '應該匯入這一列，或至少回報它被略過');
  });

  it('贊助人只有一邊有方括號時不應該被改動', () => {
    const { rows } = mapPrizeRows([['Sponsor', 'Item Name CN'], ['[統竣裝潢] 王先生', '氣炸鍋']]);
    assert.equal(rows[0].sponsor, '[統竣裝潢] 王先生');
  });
});

describe('shortHash', () => {
  it('同樣的輸入永遠得到同樣的結果', () => {
    const s = '2|統竣裝潢|氣炸鍋|Air Fryer|0';
    assert.equal(shortHash(s), shortHash(s));
    assert.equal(shortHash(s), shortHash(String(s.split('').join(''))));
  });

  it('演算法不能改：已匯入的獎項 ID 由它決定，改了之後重複匯入會多出獎項', () => {
    assert.equal(shortHash(''), 'k4n83c7h0j2b');
    assert.equal(shortHash('abc'), 'y0biex7f9bbh');
    assert.equal(shortHash('2|統竣裝潢|氣炸鍋|Air Fryer|0'), '7tyzadxm34gd');
  });

  it('不同的輸入得到不同的結果', () => {
    assert.notEqual(shortHash('a'), shortHash('b'));
    assert.notEqual(shortHash('ab'), shortHash('ba'));
    assert.notEqual(shortHash('氣炸鍋'), shortHash('氣炸鍋 '));
    assert.notEqual(shortHash('1|A|紅包|Cash|1000'), shortHash('2|A|紅包|Cash|1000'));
    assert.notEqual(shortHash('1|A|紅包|Cash|1000'), shortHash('1|A|紅包|Cash|2000'));
  });

  it('只含小寫英數字，可以安全地放進 Firestore 文件 ID', () => {
    for (const s of ['', 'a', '統竣裝潢', 'x'.repeat(5000), '1|[A/B]|獎 項|Prize "X"|0']) {
      assert.match(shortHash(s), /^[0-9a-z]{2,14}$/);
    }
  });

  it('20,000 個不同的字串沒有碰撞', () => {
    const seen = new Set();
    for (let i = 0; i < 20000; i++) seen.add(shortHash(`2|贊助人 ${i % 50}|獎項 ${i}|Prize ${i}|${(i % 7) * 100}`));
    assert.equal(seen.size, 20000);
  });
});

describe('toCSV', () => {
  it('一般內容以逗號分隔欄、CRLF 分隔列', () => {
    assert.equal(toCSV([['Name', 'Prize'], ['Alice', 'Air Fryer']]), 'Name,Prize\r\nAlice,Air Fryer');
  });

  it('含逗號的儲存格加上引號', () => {
    assert.equal(toCSV([['Smith, John', '新台幣 $1,000']]), '"Smith, John","新台幣 $1,000"');
  });

  it('含引號的儲存格加上引號，裡面的引號重複一次', () => {
    assert.equal(toCSV([['He said "hi"', 'x']]), '"He said ""hi""",x');
    assert.equal(toCSV([['"']]), '""""');
  });

  it('含換行的儲存格加上引號', () => {
    assert.equal(toCSV([['line1\nline2', 'x']]), '"line1\nline2",x');
    assert.equal(toCSV([['a\r\nb']]), '"a\r\nb"');
  });

  it('null 與 undefined 輸出成空字串', () => {
    assert.equal(toCSV([[null, undefined, 'x', null]]), ',,x,');
  });

  it('數字、0、布林值轉成文字（0 不會變成空白）', () => {
    assert.equal(toCSV([[0, 1000, 1.5, false, true]]), '0,1000,1.5,false,true');
  });

  it('中文與空白原樣保留', () => {
    assert.equal(toCSV([['王小明', ' 桌 3 ', '']]), '王小明, 桌 3 ,');
  });

  it('沒有任何列時回傳空字串', () => {
    assert.equal(toCSV([]), '');
  });

  it('輸出可以被標準 CSV 解析還原', () => {
    const rows = [
      ['序號', '姓名', '獎項', '備註'],
      [1, 'Smith, John', '新台幣 $1,000', '代抽："Amy" 領'],
      [2, '王小明', '氣炸鍋\nAir Fryer', null],
    ];
    assert.deepEqual(parseCSV(toCSV(rows)), [
      ['序號', '姓名', '獎項', '備註'],
      ['1', 'Smith, John', '新台幣 $1,000', '代抽："Amy" 領'],
      ['2', '王小明', '氣炸鍋\nAir Fryer', ''],
    ]);
  });
});

/** 測試用的最小 RFC 4180 解析器，用來確認 toCSV 的輸出真的讀得回來。 */
function parseCSV(text) {
  const rows = [[]];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { rows[rows.length - 1].push(cell); cell = ''; }
    else if (ch === '\r' && text[i + 1] === '\n') { rows[rows.length - 1].push(cell); cell = ''; rows.push([]); i++; }
    else cell += ch;
  }
  rows[rows.length - 1].push(cell);
  return rows;
}

// ---------- 模擬第一階段：接龍 ----------

/**
 * 在記憶體裡照 store.js 的 s1PickPerson / s1PickPrize 的規則跑完整個接龍。
 * 回傳被點到的順序；people 與 prizes 會被就地更新，方便事後檢查。
 */
function simulateStage1(people, prizes) {
  const state = { step: 'OPENING', currentId: null };
  const chain = [];
  let drawn = 0;
  const maxSteps = (people.length + prizes.length) * 2 + 5;
  for (let guard = 0; state.step !== 'DONE'; guard++) {
    assert.ok(guard < maxSteps, '接龍沒有結束');
    if (state.step === 'OPENING' || state.step === 'PERSON') {
      const candidates = s1Candidates(people, state.currentId);
      const pick = pickOne(candidates);
      assert.ok(pick, '還沒結束時一定要抽得到下一位');
      assert.equal(pick.s1, true);
      assert.equal(pick.s1PrizeId, null, '不能抽到已經有獎的人');
      assert.notEqual(pick.id, state.currentId, '不能抽到自己');
      state.currentId = pick.id;
      state.step = 'PRIZE';
      chain.push(pick.id);
    } else {
      const pending = pendingQueue(prizes);
      const z = pickOne(pending);
      const p = people.find((x) => x.id === state.currentId);
      assert.ok(z, '輪到人的時候一定還有獎');
      assert.equal(z.winnerId, null, '不能抽到已經有主的獎');
      z.status = 'drawn';
      z.winnerId = p.id;
      z.drawnSeq = ++drawn;
      p.s1PrizeId = z.id;
      const remainingAfter = s1Candidates(people, p.id).length;
      state.step = remainingAfter <= 0 || pending.length - 1 <= 0 ? 'DONE' : 'PERSON';
    }
  }
  return chain;
}

function makeStage1(n, m = n) {
  return {
    people: Array.from({ length: n }, (_, i) => person('p' + String(i + 1).padStart(3, '0'))),
    prizes: Array.from({ length: m }, (_, i) => prize('z' + String(i + 1).padStart(3, '0'), { order: i })),
  };
}

describe('模擬第一階段接龍', () => {
  it('N 人 N 獎：結束時每個人恰好一個獎，每個獎恰好一位得主', () => {
    for (const n of [1, 2, 3, 5, 17, 60, 150]) {
      const runs = n <= 5 ? 300 : 20;
      for (let r = 0; r < runs; r++) {
        const { people, prizes } = makeStage1(n);
        const chain = simulateStage1(people, prizes);

        assert.equal(chain.length, n, `N=${n}：每個人都要被點到一次`);
        assert.equal(new Set(chain).size, n, `N=${n}：沒有人被點到兩次`);
        assert.ok(people.every((p) => p.s1PrizeId), `N=${n}：每個人都有獎`);
        assert.equal(new Set(people.map((p) => p.s1PrizeId)).size, n, `N=${n}：每個人的獎都不同`);
        assert.ok(prizes.every((z) => z.status === 'drawn' && z.winnerId), `N=${n}：每個獎都抽出了`);
        assert.equal(new Set(prizes.map((z) => z.winnerId)).size, n, `N=${n}：每個獎的得主都不同`);
        // 人與獎互相對得起來。
        for (const p of people) assert.equal(prizes.find((z) => z.id === p.s1PrizeId).winnerId, p.id);

        assert.deepEqual(s1Remaining(people), []);
        assert.deepEqual(pendingQueue(prizes), []);
        assert.deepEqual(drawnList(prizes).map((z) => z.drawnSeq), Array.from({ length: n }, (_, i) => n - i));
        // 得獎順序與被點到的順序一致。
        assert.deepEqual(drawnList(prizes).map((z) => z.winnerId).reverse(), chain);
      }
    }
  });

  it('不具第一階段資格的人不會被點到，也不會拿到獎', () => {
    for (let r = 0; r < 100; r++) {
      const { people, prizes } = makeStage1(12, 8);
      const out = new Set(['p002', 'p005', 'p009', 'p012']);
      people.forEach((p) => { if (out.has(p.id)) p.s1 = false; });
      const chain = simulateStage1(people, prizes);
      assert.equal(chain.length, 8);
      assert.ok(chain.every((id) => !out.has(id)));
      assert.ok(people.filter((p) => out.has(p.id)).every((p) => p.s1PrizeId === null));
      assert.ok(people.filter((p) => !out.has(p.id)).every((p) => p.s1PrizeId));
      assert.ok(prizes.every((z) => z.status === 'drawn' && !out.has(z.winnerId)));
    }
  });

  it('獎比人多：每個人仍然只拿一個，剩下的獎留在待抽', () => {
    for (let r = 0; r < 100; r++) {
      const { people, prizes } = makeStage1(6, 9);
      const chain = simulateStage1(people, prizes);
      assert.equal(chain.length, 6);
      assert.equal(new Set(people.map((p) => p.s1PrizeId)).size, 6);
      assert.equal(pendingQueue(prizes).length, 3);
      assert.equal(drawnList(prizes).length, 6);
    }
  });

  it('人比獎多：獎抽完就結束，沒有人拿到兩個，沒拿到的人仍在剩餘名單', () => {
    for (let r = 0; r < 100; r++) {
      const { people, prizes } = makeStage1(9, 6);
      const chain = simulateStage1(people, prizes);
      assert.equal(chain.length, 6);
      const winners = people.filter((p) => p.s1PrizeId);
      assert.equal(winners.length, 6);
      assert.equal(new Set(winners.map((p) => p.s1PrizeId)).size, 6);
      assert.equal(s1Remaining(people).length, 3);
      assert.deepEqual(pendingQueue(prizes), []);
    }
  });

  it('保留區的獎不會被抽走', () => {
    const { people, prizes } = makeStage1(5, 7);
    prizes[1].status = 'hold';
    prizes[4].status = 'hold';
    simulateStage1(people, prizes);
    assert.deepEqual(holdList(prizes).map((z) => z.id), ['z002', 'z005']);
    assert.ok(holdList(prizes).every((z) => z.winnerId === null));
    assert.ok(people.every((p) => p.s1PrizeId && !['z002', 'z005'].includes(p.s1PrizeId)));
  });

  it('抽到一半重新整理（從目前資料重新計算）可以接續，結果仍然一人一獎', () => {
    const { people, prizes } = makeStage1(10);
    // 先手動走 4 輪，再把資料交給另一次模擬從頭判斷。
    let currentId = null;
    for (let i = 0; i < 4; i++) {
      const p = pickOne(s1Candidates(people, currentId));
      const z = pickOne(pendingQueue(prizes));
      z.status = 'drawn';
      z.winnerId = p.id;
      z.drawnSeq = i + 1;
      p.s1PrizeId = z.id;
      currentId = p.id;
    }
    assert.equal(s1Remaining(people).length, 6);
    const snapshot = JSON.parse(JSON.stringify({ people, prizes }));
    const chain = simulateStage1(snapshot.people, snapshot.prizes);
    assert.equal(chain.length, 6);
    assert.ok(snapshot.people.every((p) => p.s1PrizeId));
    assert.equal(new Set(snapshot.people.map((p) => p.s1PrizeId)).size, 10);
    // 先前 4 位的獎沒有被改掉。
    for (const p of people.filter((x) => x.s1PrizeId)) {
      assert.equal(snapshot.people.find((x) => x.id === p.id).s1PrizeId, p.s1PrizeId);
    }
  });

  it('公平性：4 人 4 獎跑 20,000 次，每個人拿到每個獎、以及第一個被點到的機會都相同', () => {
    const trials = 20000;
    const got = Array.from({ length: 4 }, () => new Array(4).fill(0));
    const first = new Array(4).fill(0);
    for (let t = 0; t < trials; t++) {
      const { people, prizes } = makeStage1(4);
      const chain = simulateStage1(people, prizes);
      first[Number(chain[0].slice(1)) - 1]++;
      people.forEach((p, i) => { got[i][Number(p.s1PrizeId.slice(1)) - 1]++; });
    }
    // 每格期望 5,000 次，標準差約 61，容許 6 個標準差。
    const expected = trials / 4;
    const tolerance = 6 * Math.sqrt(trials * 0.25 * 0.75);
    first.forEach((c, i) => assert.ok(Math.abs(c - expected) < tolerance, `第 ${i + 1} 位當第一個 ${c} 次`));
    got.forEach((row, i) => row.forEach((c, j) => {
      assert.ok(Math.abs(c - expected) < tolerance, `第 ${i + 1} 位拿到第 ${j + 1} 個獎 ${c} 次`);
    }));
  });
});

// ---------- 模擬第二階段：尾牙 ----------

function makeStage2() {
  const people = Array.from({ length: 80 }, (_, i) => person('p' + String(i + 1).padStart(3, '0'), {
    s2: i % 10 !== 0, // 每 10 位有 1 位不具第二階段資格
    s1PrizeId: i % 2 === 0 ? 'z' + i : null, // 一半的人在第一階段已經得獎
    left: i % 13 === 5, // 少數人已先離場
  }));
  // 60 位報到（前 60 位），其中包含不具資格與已離場的人。
  const attended = new Set(people.slice(0, 60).map((p) => p.id));
  const groups = [
    ['董事長', 5000, 1], ['校長', 1000, 5], ['家長會', 600, 10], ['校長', 1000, 3], ['董事長', 2000, 4],
  ];
  const prizes = [];
  for (const [sponsor, amount, count] of groups) {
    for (let i = 0; i < count; i++) {
      prizes.push(prize('y' + String(prizes.length + 1).padStart(3, '0'), {
        sponsor, ...cashNames(amount), amount, order: prizes.length,
      }));
    }
  }
  return { people, attended, prizes };
}

/** 檢查某人在抽獎當下確實符合第二階段的所有條件（不依賴 s2Pool，獨立再算一次）。 */
function assertEligibleForS2(p, attended) {
  assert.ok(attended.has(p.id), `${p.id} 沒有報到`);
  assert.equal(p.s2, true, `${p.id} 不具第二階段資格`);
  assert.ok(!p.left, `${p.id} 已離場`);
  assert.ok(!p.s2PrizeId, `${p.id} 已經得過獎`);
}

describe('模擬第二階段抽獎', () => {
  it('反覆抽獎：得獎者一定在可抽名單內，而且沒有人得獎兩次', () => {
    for (let r = 0; r < 50; r++) {
      const { people, attended, prizes } = makeStage2();
      const everWon = new Set();
      let seq = 0;
      for (let guard = 0; guard < 200; guard++) {
        const queue = pendingQueue(prizes);
        if (!queue.length) break;
        const max = batchMax(queue);
        const n = 1 + randInt(max); // 這一次抽 1 到 max 個同名獎
        const batch = queue.slice(0, n);
        assert.ok(batch.every((z) => prizeKey(z) === prizeKey(batch[0])), '一次抽出的必須是同一種獎');

        const pool = s2Pool(people, attended);
        if (pool.length < n) break;
        const poolIds = new Set(pool.map((p) => p.id));
        const winners = pickMany(pool, n);

        assert.equal(winners.length, n);
        assert.equal(new Set(winners.map((w) => w.id)).size, n, '同一次不可抽到同一人');
        for (const w of winners) {
          assert.ok(poolIds.has(w.id), `${w.id} 不在可抽名單內`);
          assertEligibleForS2(w, attended);
          assert.ok(!everWon.has(w.id), `${w.id} 得獎兩次`);
          everWon.add(w.id);
        }
        batch.forEach((z, i) => {
          z.status = 'drawn';
          z.winnerId = winners[i].id;
          z.drawnSeq = ++seq;
          winners[i].s2PrizeId = z.id;
        });
        // 抽完之後可抽名單剛好少了這幾位。
        assert.equal(s2Pool(people, attended).length, pool.length - n);
      }

      assert.deepEqual(pendingQueue(prizes), [], '獎應該全部抽完（可抽人數夠）');
      const drawn = drawnList(prizes);
      assert.equal(drawn.length, prizes.length);
      assert.equal(new Set(drawn.map((z) => z.winnerId)).size, drawn.length, '每個獎的得主都不同');
      for (const p of people) {
        const mine = prizes.filter((z) => z.winnerId === p.id);
        assert.ok(mine.length <= 1, `${p.id} 有 ${mine.length} 個獎`);
        assert.equal(p.s2PrizeId, mine.length ? mine[0].id : null);
        if (mine.length) {
          assert.ok(attended.has(p.id) && p.s2 && !p.left, `${p.id} 不該得獎`);
        }
      }
      // 金額統計對得起來。
      const totals = sponsorTotals(prizes);
      assert.equal(totals.reduce((s, t) => s + t.drawnAmount, 0), prizes.reduce((s, z) => s + z.amount, 0));
    }
  });

  it('第一階段得獎者在第二階段確實抽得到', () => {
    const { people, attended, prizes } = makeStage2();
    const pool = s2Pool(people, attended);
    assert.ok(pool.some((p) => p.s1PrizeId), '可抽名單應該包含第一階段得獎者');
    // 全部抽完，第一階段得獎者一定會出現在得獎名單裡。
    const winners = pickMany(pool, pool.length);
    assert.equal(winners.length, pool.length);
    assert.ok(winners.some((p) => p.s1PrizeId));
    assert.ok(prizes.length < pool.length, '這份測試資料的可抽人數應該多於獎項數');
  });

  it('不在場重抽：被標記離場的人不會再被抽到，獎項回到待抽後由別人得獎', () => {
    for (let r = 0; r < 50; r++) {
      const { people, attended, prizes } = makeStage2();
      const voided = new Set();
      let seq = 0;
      for (let guard = 0; guard < 500; guard++) {
        const queue = pendingQueue(prizes);
        const pool = s2Pool(people, attended);
        if (!queue.length || !pool.length) break;
        const z = queue[0];
        const [w] = pickMany(pool, 1);
        assertEligibleForS2(w, attended);
        assert.ok(!voided.has(w.id), `${w.id} 已離場卻又被抽到`);
        z.status = 'drawn';
        z.winnerId = w.id;
        z.drawnSeq = ++seq;
        w.s2PrizeId = z.id;
        // 每 4 次有 1 次得獎者不在場：照 store.js 的 s2Void 處理。
        if (randInt(4) === 0) {
          z.status = 'pending';
          z.winnerId = null;
          z.drawnSeq = null;
          w.s2PrizeId = null;
          w.left = true;
          voided.add(w.id);
          assert.equal(pendingQueue(prizes)[0].id, z.id, '作廢的獎回到佇列最前面，下一個就抽它');
        }
      }
      for (const id of voided) {
        const p = people.find((x) => x.id === id);
        assert.equal(p.s2PrizeId, null);
        assert.ok(!prizes.some((z) => z.winnerId === id), `${id} 已離場卻仍然有獎`);
      }
      const winnerIds = prizes.filter((z) => z.winnerId).map((z) => z.winnerId);
      assert.equal(new Set(winnerIds).size, winnerIds.length);
    }
  });

  it('可抽人數比獎少：每個人最多得一個，名單抽完就停', () => {
    const { people, attended, prizes } = makeStage2();
    const few = new Set([...attended].slice(0, 12));
    const poolSize = s2Pool(people, few).length;
    assert.ok(poolSize > 0 && poolSize < prizes.length);
    const won = new Set();
    for (let guard = 0; guard < 100; guard++) {
      const queue = pendingQueue(prizes);
      const pool = s2Pool(people, few);
      if (!queue.length || !pool.length) break;
      // 故意要求比名單多的人數，pickMany 只能回傳名單裡有的人。
      const winners = pickMany(pool, batchMax(queue) + 50);
      assert.ok(winners.length <= pool.length);
      const batch = queue.slice(0, Math.min(batchMax(queue), winners.length));
      batch.forEach((z, i) => {
        const w = winners[i];
        assertEligibleForS2(w, few);
        assert.ok(!won.has(w.id));
        won.add(w.id);
        z.status = 'drawn';
        z.winnerId = w.id;
        w.s2PrizeId = z.id;
      });
    }
    assert.equal(won.size, poolSize, '名單上每個人都剛好得一個獎');
    assert.deepEqual(s2Pool(people, few), []);
    assert.equal(pendingQueue(prizes).length, prizes.length - poolSize);
  });

  it('報到之後才加入的人，下一次抽獎就在名單內', () => {
    const { people, attended } = makeStage2();
    const late = people.find((p) => !attended.has(p.id) && p.s2 && !p.left);
    assert.ok(!s2Pool(people, attended).includes(late));
    attended.add(late.id);
    assert.ok(s2Pool(people, attended).includes(late));
  });
});
