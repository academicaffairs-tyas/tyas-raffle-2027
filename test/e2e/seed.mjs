// 流程測試用的資料準備（略過安全規則直接寫入模擬器）。
import { ownerSet, clearFirestore, ownerList } from '../helpers/emu.mjs';

export const pid = (i) => 'p' + String(i).padStart(3, '0');

export function person(i, over = {}) {
  return {
    id: pid(i), name: `Teacher ${i}`, category: '教職員', s1: true, s2: true, party: true,
    table: 'ABCD'[i % 4], adults: 1, kids: 0, left: false, s1PrizeId: null, s2PrizeId: null, ...over,
  };
}

export function prize(id, order, over = {}) {
  return {
    id, sponsor: '學校', nameZh: `禮物 ${order}`, nameEn: `Gift ${order}`, amount: 0, status: 'pending', order,
    winnerId: null, winnerName: null, drawnAt: null, ...over,
  };
}

export function cash(id, order, sponsor, amount, over = {}) {
  const text = '$' + amount.toLocaleString('en-US');
  return prize(id, order, { sponsor, nameZh: '新台幣 ' + text, nameEn: 'Cash ' + text, amount, ...over });
}

/**
 * 清空 Firestore（保留帳號與 admins 以外的資料都會消失，所以 admins 要重寫）後寫入一組資料。
 * people：[{ id, ... }]；prizes1 / prizes2：[{ id, ... }]；checkins：[{ pid, by, code? }]。
 */
export async function seedEvent({
  admins = [], pub = {}, code = 'TESTCODE', state = {}, people = [], prizes1 = [], prizes2 = [], checkins = [], log = [],
} = {}) {
  await clearFirestore();
  const jobs = [];
  for (const a of admins) jobs.push(ownerSet(`admins/${a.uid}`, { email: a.email }));
  jobs.push(ownerSet('config/public', { titleZh: '測試抽獎', titleEn: 'Test Raffle', theme: '🐐', opener: '董事長', checkinOpen: true, ...pub }));
  if (code !== null) jobs.push(ownerSet('config/secret', { checkinCode: code }));
  jobs.push(ownerSet('config/state', { seq: 0, testMode: true, ...state }));
  for (const p of people) {
    const { id, ...data } = p;
    jobs.push(ownerSet(`people/${id}`, data));
    if (data.party) jobs.push(ownerSet(`guests/${id}`, { name: data.name, table: data.table || '', party: (Number(data.adults) || 1) + (Number(data.kids) || 0) }));
  }
  for (const z of prizes1) {
    const { id, ...data } = z;
    jobs.push(ownerSet(`prizes1/${id}`, data));
  }
  for (const z of prizes2) {
    const { id, ...data } = z;
    jobs.push(ownerSet(`prizes2/${id}`, data));
  }
  for (const c of checkins) {
    jobs.push(ownerSet(`checkins/${c.code || code || 'desk'}_${c.pid}`, { pid: c.pid, at: c.at || new Date(), by: c.by || 'desk' }));
  }
  log.forEach((l, i) => jobs.push(ownerSet(`log/seed${String(i).padStart(3, '0')}`, { at: new Date(), seq: i + 1, ...l })));
  // 分批送出，避免一次開太多連線。
  for (let i = 0; i < jobs.length; i += 40) await Promise.all(jobs.slice(i, i + 40));
}

/** 整個資料庫目前的內容（略過規則）。 */
export async function snapshot() {
  const [people, guests, prizes1, prizes2, checkins, log, config] = await Promise.all(
    ['people', 'guests', 'prizes1', 'prizes2', 'checkins', 'log', 'config'].map((c) => ownerList(c)));
  const cfg = Object.fromEntries(config.map((c) => [c.id, c]));
  return { people, guests, prizes1, prizes2, checkins, log, pub: cfg.public || null, secret: cfg.secret || null, state: cfg.state || null };
}

/**
 * 一組「兩個階段都已經有結果」的資料，給列印與清除測試用。
 * 8 位教職員（p001..p008）+ 1 位不參加第一階段（p009）+ 1 位來賓（p010）。
 */
export function finishedEvent() {
  const names = ['Alice Wang', 'Bob Chen', '陳小明', '林美麗', 'Carol Davis', 'David Evans', 'Emma Foster', '王大同'];
  const people = names.map((name, i) => person(i + 1, { name, category: i % 2 ? '中學部' : '小學部', table: 'ABCD'[i % 4] }));
  people.push(person(9, { name: 'Frank Green', category: '兼任', s1: false, table: 'E' }));
  people.push(person(10, { name: '貴賓 張董', category: '來賓', s1: false, s2: false, table: '主桌' }));
  const t0 = Date.parse('2027-01-25T02:00:00Z');
  // 第一階段：p001..p006 已抽（抽出順序 3,1,2,6,5,4），p007、p008 還沒抽；a007、a008 未抽出。
  const order1 = [3, 1, 2, 6, 5, 4];
  const prizes1 = [];
  const history = [];
  order1.forEach((n, k) => {
    const p = people[n - 1];
    const id = 'a' + String(k + 1).padStart(3, '0');
    prizes1.push(prize(id, k + 1, {
      sponsor: k < 3 ? '學校' : '家長會', nameZh: `第一階段獎品 ${k + 1}`, nameEn: `Stage 1 gift ${k + 1}`,
      status: 'drawn', winnerId: p.id, winnerName: p.name, drawnAt: new Date(t0 + k * 60000), drawnSeq: k + 1,
      proxy: k === 2, pickedBy: k === 0 ? '董事長' : people[order1[k - 1] - 1].name,
    }));
    p.s1PrizeId = id;
    history.push({ t: 'person', id: p.id, name: p.name, by: k === 0 ? '董事長' : people[order1[k - 1] - 1].name });
    history.push({ t: 'prize', id: p.id, name: p.name, prizeId: id });
  });
  prizes1.push(prize('a007', 7, { sponsor: '家長會', nameZh: '第一階段獎品 7', nameEn: 'Stage 1 gift 7' }));
  prizes1.push(prize('a008', 8, { sponsor: '家長會', nameZh: '第一階段獎品 8', nameEn: 'Stage 1 gift 8' }));
  // 第二階段：董事長 $6,000 × 3（抽出 2）、校長 $2,000 × 2（抽出 1）、統竣裝潢電烤盤（抽出）、
  // 家長會氣炸鍋（待抽）、未註明贊助的保溫杯（保留）。
  const t1 = Date.parse('2027-01-29T11:00:00Z');
  const win = (z, n, seq) => {
    const p = people[n - 1];
    p.s2PrizeId = z.id;
    return { ...z, status: 'drawn', winnerId: p.id, winnerName: p.name, winnerTable: p.table, drawnAt: new Date(t1 + seq * 60000), drawnSeq: seq, drawnBy: '' };
  };
  const prizes2 = [
    win(prize('b001', 1, { sponsor: '統竣裝潢', nameZh: '多功能電烤盤', nameEn: 'Electric Griddle' }), 2, 1),
    win(cash('b002', 2, '董事長', 6000), 9, 2),
    win(cash('b003', 3, '董事長', 6000), 1, 3),
    cash('b004', 4, '董事長', 6000),
    win(cash('b005', 5, '校長', 2000), 4, 5), // 序號 4 被作廢過，所以跳號
    cash('b006', 6, '校長', 2000),
    prize('b007', 7, { sponsor: '家長會', nameZh: '氣炸鍋', nameEn: 'Air Fryer' }),
    prize('b008', 8, { sponsor: '', nameZh: '保溫杯', nameEn: 'Tumbler', status: 'hold' }),
  ];
  people[4].left = true; // Carol Davis：被作廢過，標記離場
  const checkins = [1, 2, 3, 4, 5, 9, 10].map((n) => ({ pid: pid(n), by: n % 2 ? 'self' : 'desk' }));
  const log = [
    { stage: 1, action: 'PICK_PERSON', personId: 'p003', personName: '陳小明', by: '董事長', pool: 8 },
    { stage: 1, action: 'PICK_PRIZE', personId: 'p003', personName: '陳小明', prizeId: 'a001', prize: '[學校] 第一階段獎品 1', proxy: false, pool: 8 },
    { stage: 2, action: 'DRAW', personId: 'p002', personName: 'Bob Chen', prizeId: 'b001', prize: '[統竣裝潢] 多功能電烤盤', by: '', pool: 6 },
    { stage: 2, action: 'VOID_ABSENT', personId: 'p005', personName: 'Carol Davis', prizeId: 'b005', prize: '[校長] 新台幣 $2,000' },
  ];
  for (const l of log) l.test = true;
  const state = {
    seq: 20, testMode: true,
    s1: { step: 'PERSON', currentId: 'p004', currentName: '林美麗', pickedBy: 'Carol Davis', history },
    s2: { drawnCount: 5, history: [{ items: [{ prizeId: 'b005', winnerId: 'p004' }] }] },
  };
  return { people, prizes1, prizes2, checkins, log, state };
}

/**
 * 與「2 後台設定」做完之後相同形狀的資料（那一組沒有全部通過時，後面的流程用這一份接著測）。
 * 第一階段具資格 8 位（p001..p008），p009 不參加第一階段，p010 是來賓。
 */
export function setupEquivalent() {
  const rows = [
    ['Alice Wang', 'Elementary', true, true, true, 'A', 2, 1],
    ['Bob Chen', 'Secondary', true, true, true, 'A', 1, 0],
    ['陳小明', '行政', true, true, true, 'B', 1, 0],
    ['林美麗', '行政', true, true, true, 'B', 2, 0],
    ['Carol Davis', 'Elementary', true, true, true, 'C', 1, 0],
    ['David Evans', 'Secondary', true, true, false, 'C', 1, 0],
    ['Emma Foster', 'Kindergarten', true, true, true, 'D', 1, 0],
    ['王大同', '總務', true, false, true, 'D', 1, 0],
    ['Frank Green', 'Part-time', false, true, true, 'E', 1, 0],
    ['貴賓 張董', '來賓', false, false, true, '主桌', 2, 0],
  ];
  const people = rows.map(([name, category, s1, s2, party, table, adults, kids], i) => person(i + 1, { name, category, s1, s2, party, table, adults, kids }));
  const prizes1 = [];
  for (let i = 1; i <= 5; i++) prizes1.push(prize('a00' + i, i, { sponsor: '學校', nameZh: '百貨禮券', nameEn: 'Gift Voucher' }));
  for (let i = 6; i <= 8; i++) prizes1.push(cash('a00' + i, i, '家長會', 1000));
  return {
    pub: { titleZh: '2027 桃園美國學校歲末抽獎', titleEn: 'TYAS 2027 Year End Raffle', theme: '🐑', opener: '董事長 王大明', checkinOpen: true },
    people, prizes1, prizes2: [],
  };
}

// ---------- 展示與版面測試用的擬真資料 ----------

const EN_FIRST = ['Alice', 'Benjamin', 'Charlotte', 'Daniel', 'Emily', 'Frederick', 'Grace', 'Henry', 'Isabella', 'Jonathan', 'Katherine', 'Liam', 'Margaret', 'Nathaniel', 'Olivia', 'Patrick', 'Quinn', 'Rebecca', 'Samuel', 'Theodore'];
const EN_LAST = ['Anderson', 'Baker', 'Campbell', 'Davis', 'Edwards', 'Fitzgerald', 'Gonzalez', 'Harrison', 'Ito', 'Johnson', 'Kowalski', 'Lee', 'Montgomery', "O'Brien", 'Patel', 'Robinson', 'Schwarzenegger', 'Thompson', 'Van der Berg', 'Williams'];
const ZH_NAMES = ['陳怡君', '林志明', '黃淑芬', '張家豪', '李美玲', '王建宏', '吳雅婷', '劉俊傑', '蔡佩珊', '楊宗翰', '許惠雯', '鄭文傑', '謝欣怡', '洪志偉', '郭靜宜', '邱柏翰', '曾雅琪', '廖家瑋', '賴淑惠', '歐陽明華'];
const CATS = ['Elementary', 'Secondary', 'Kindergarten', '行政', '總務'];
export const LONG_NAME = 'Maria Fernanda Rodriguez-Gonzalez';

/** n 位教職員（中英文姓名交錯，其中一位是很長的英文姓名）加兩位來賓。 */
export function showcasePeople(n = 60) {
  const people = [];
  for (let i = 0; i < n; i++) {
    // 每三位一位中文姓名；英文姓名用不同的步進組合，60 位以內不會重複。
    const k = i - Math.floor((i + 1) / 3);
    const name = i === 7 ? LONG_NAME
      : i % 3 === 2 ? ZH_NAMES[Math.floor(i / 3) % ZH_NAMES.length] + (i >= 60 ? ` ${Math.floor(i / 60) + 1}` : '')
        : `${EN_FIRST[k % EN_FIRST.length]} ${EN_LAST[(k * 7 + Math.floor(k / EN_FIRST.length) * 3) % EN_LAST.length]}`;
    people.push(person(i + 1, { name, category: CATS[i % CATS.length], table: String((i % 8) + 1), adults: i % 5 === 0 ? 2 : 1, kids: i % 11 === 0 ? 1 : 0 }));
  }
  const names = new Set(people.map((p) => p.name));
  if (names.size !== people.length) throw new Error('showcasePeople: 姓名重複');
  people.push(person(n + 1, { name: '董事長 王大明', category: '來賓', s1: false, s2: false, table: '主桌', adults: 2 }));
  people.push(person(n + 2, { name: 'Dr. Elizabeth Harrington', category: '來賓', s1: false, s2: false, table: '主桌' }));
  return people;
}

const S1_KINDS = [
  ['學校', '全聯禮券 $1,000', 'PX Mart Voucher $1,000', 0, 18],
  ['家長會', '家樂福禮券 $2,000', 'Carrefour Voucher $2,000', 0, 10],
  ['家長會', '新台幣 $1,000', 'Cash $1,000', 1000, 10],
  ['董事長', 'Dyson Supersonic 吹風機', 'Dyson Supersonic Hair Dryer', 0, 5],
  ['校長', '象印不鏽鋼保溫瓶 480ml', 'Zojirushi Stainless Bottle 480ml', 0, 6],
  ['董事長', 'Apple AirPods 4', 'Apple AirPods 4', 0, 5],
  ['統竣裝潢', '飛利浦氣炸鍋 Airfryer XL 5.6L', 'Philips Airfryer XL 5.6L', 0, 4],
  ['董事長', '日本北海道雙人來回機票（含稅，限 2027 年底前使用）', 'Round-trip tickets for two to Hokkaido, Japan (valid through 2027)', 0, 2],
];

/** n 個第一階段獎項（種類與數量依比例分配）。 */
export function showcasePrizes1(n = 60) {
  const out = [];
  let k = 0;
  while (out.length < n) {
    const [sponsor, nameZh, nameEn, amount, count] = S1_KINDS[k % S1_KINDS.length];
    for (let j = 0; j < count && out.length < n; j++) {
      out.push(prize('a' + String(out.length + 1).padStart(3, '0'), out.length + 1, { sponsor, nameZh, nameEn, amount }));
    }
    k++;
  }
  return out;
}

export function showcasePrizes2() {
  const out = [];
  const add = (z) => out.push({ ...z, id: 'b' + String(out.length + 1).padStart(3, '0'), order: out.length + 1 });
  add(prize('', 0, { sponsor: '統竣裝潢', nameZh: '多功能電烤盤', nameEn: 'Electric Griddle' }));
  for (let i = 0; i < 10; i++) add(cash('', 0, '校長', 2000));
  add(prize('', 0, { sponsor: '董事長', nameZh: 'Dyson V12 Detect Slim 無線吸塵器', nameEn: 'Dyson V12 Detect Slim Cordless Vacuum' }));
  for (let i = 0; i < 5; i++) add(cash('', 0, '董事長', 6000));
  add(prize('', 0, { sponsor: '家長會', nameZh: 'Apple iPad (A16) 11 吋 128GB Wi-Fi', nameEn: 'Apple iPad (A16) 11-inch 128GB Wi-Fi' }));
  for (let i = 0; i < 3; i++) add(prize('', 0, { sponsor: '家長會', nameZh: '飛利浦氣炸鍋', nameEn: 'Philips Airfryer' }));
  for (let i = 0; i < 24; i++) add(cash('', 0, '家長會', 1000));
  for (let i = 0; i < 3; i++) add({ ...cash('', 0, '董事長', 10000), status: 'hold' });
  add(prize('', 0, { sponsor: '', nameZh: '神秘大獎', nameEn: 'Mystery Prize', status: 'hold' }));
  return out;
}

/**
 * 把第一階段直接設定成「已經抽了 k 位」的狀態（依名單順序），給展示用。
 * 回傳 state.s1；people 與 prizes1 會被就地修改。
 */
export function fastForwardS1(people, prizes1, k, opener = '董事長') {
  const staff = people.filter((p) => p.s1);
  const history = [];
  const t0 = Date.parse('2027-01-25T02:00:00Z');
  for (let i = 0; i < k; i++) {
    const p = staff[i];
    const z = prizes1[(i * 7) % prizes1.length];
    if (z.status === 'drawn') throw new Error('fastForwardS1: 獎項重複');
    const by = i === 0 ? opener : staff[i - 1].name;
    Object.assign(z, { status: 'drawn', winnerId: p.id, winnerName: p.name, drawnAt: new Date(t0 + i * 45000), drawnSeq: i + 1, proxy: i % 9 === 4, pickedBy: by });
    p.s1PrizeId = z.id;
    history.push({ t: 'person', id: p.id, name: p.name, by }, { t: 'prize', id: p.id, name: p.name, prizeId: z.id });
  }
  const last = staff[k - 1];
  return k ? { step: 'PERSON', currentId: last.id, currentName: last.name, pickedBy: k > 1 ? staff[k - 2].name : opener, history } : { step: 'OPENING', currentId: null, currentName: '', history: [] };
}
