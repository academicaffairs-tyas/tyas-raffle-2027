// 資料層：Firebase 初始化、即時監聽、以及所有會寫入的動作。
// 抽獎一律走 transaction：先讀 config/state 與相關文件、驗證仍然有效，再一次寫入。
// 兩台裝置同時操作時，只有一筆會成立，另一筆會收到「狀態已變更」。
import * as fb from './vendor/firebase.js';
import { firebaseConfig } from './firebase-config.js';
import { pickOne, pickMany, cashNames, shortHash, byOrder } from './draw.js';

const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
export const configured = LOCAL || !!firebaseConfig;

/** 使用者看得懂的錯誤（狀態衝突、資料已變更）。 */
export class AppError extends Error {}

let app;
export let db;
export let auth;

if (configured) {
  app = fb.initializeApp(LOCAL ? { projectId: 'demo-raffle', apiKey: 'demo-key' } : firebaseConfig);
  db = fb.initializeFirestore(app, {});
  auth = fb.getAuth(app);
  if (LOCAL) {
    fb.connectFirestoreEmulator(db, '127.0.0.1', 8080);
    fb.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  }
}

const ref = (...path) => fb.doc(db, ...path);
const col = (name) => fb.collection(db, name);
const now = () => fb.serverTimestamp();
const stateRef = () => ref('config', 'state');
const prizeCol = (stage) => 'prizes' + stage;

export const DEFAULT_PUBLIC = {
  titleZh: '2027 歲末抽獎',
  titleEn: 'TYAS 2027 Year End Raffle',
  theme: '🐐',
  opener: '',
  checkinOpen: false,
};

// ---------- 登入 ----------

export function onAuth(cb) {
  return fb.onAuthStateChanged(auth, cb);
}
export function signIn(email, password) {
  return fb.signInWithEmailAndPassword(auth, email, password);
}
export function signOut() {
  return fb.signOut(auth);
}
export async function isAdmin(user) {
  if (!user) return false;
  try {
    return (await fb.getDoc(ref('admins', user.uid))).exists();
  } catch {
    return false;
  }
}
/** 危險動作前再確認一次密碼。 */
export function reauth(password) {
  const cred = fb.EmailAuthProvider.credential(auth.currentUser.email, password);
  return fb.reauthenticateWithCredential(auth.currentUser, cred);
}

// ---------- 即時監聽 ----------

function watchDoc(path, cb, onError) {
  return fb.onSnapshot(ref(...path), (s) => cb(s.exists() ? s.data() : null), onError);
}
function watchCol(name, cb, onError) {
  return fb.onSnapshot(col(name), (s) => cb(s.docs.map((d) => ({ id: d.id, ...d.data() }))), onError);
}
export const watchPublic = (cb, e) => watchDoc(['config', 'public'], (d) => cb({ ...DEFAULT_PUBLIC, ...(d || {}) }), e);
export const watchSecret = (cb, e) => watchDoc(['config', 'secret'], (d) => cb(d || {}), e);
export const watchState = (cb, e) => watchDoc(['config', 'state'], (d) => cb(normState(d)), e);
export const watchPeople = (cb, e) => watchCol('people', cb, e);
export const watchGuests = (cb, e) => watchCol('guests', cb, e);
export const watchPrizes = (stage, cb, e) => watchCol(prizeCol(stage), cb, e);
export const watchCheckins = (cb, e) => watchCol('checkins', cb, e);
export const watchLog = (cb, e) => watchCol('log', cb, e);

/**
 * 連線狀態：cb(true) 表示目前拿到的是伺服器的即時資料，cb(false) 表示正在用本機快取（斷線中）。
 * 比 navigator.onLine 可靠：Wi-Fi 連著但連不到 Firestore 時也會變成 false。
 */
export function watchConnection(cb) {
  return fb.onSnapshot(ref('config', 'public'), { includeMetadataChanges: true },
    (s) => cb(!s.metadata.fromCache), () => cb(false));
}

export function normState(d) {
  const s = d || {};
  return {
    seq: s.seq || 0,
    testMode: !!s.testMode,
    s1: { step: 'OPENING', currentId: null, currentName: '', history: [], ...(s.s1 || {}) },
    s2: { history: [], ...(s.s2 || {}) },
  };
}

async function txState(tx) {
  return normState((await tx.get(stateRef())).data());
}

function logEntry(tx, state, data) {
  tx.set(fb.doc(col('log')), { at: now(), seq: state.seq + 1, ...data });
}

function prizeText(p) {
  return [p.sponsor ? `[${p.sponsor}]` : '', p.nameZh || '', p.nameEn ? `/ ${p.nameEn}` : ''].filter(Boolean).join(' ');
}

// ---------- 第一階段：接龍 ----------

/**
 * 抽出下一位（開場時由長官按，之後由剛抽完獎的人按）。
 * candidates：畫面上目前可被抽到的人；pickedBy：按鈕的人（開抽人或上一位）。
 */
export async function s1PickPerson(candidates, pickedBy) {
  if (!candidates.length) throw new AppError('名單上已經沒有人可以抽了');
  const pick = pickOne(candidates);
  await fb.runTransaction(db, async (tx) => {
    const state = await txState(tx);
    const s1 = state.s1;
    if (s1.step !== 'OPENING' && s1.step !== 'PERSON') throw new AppError('狀態已變更，請看畫面後再操作');
    const pSnap = await tx.get(ref('people', pick.id));
    const p = pSnap.data();
    if (!p || !p.s1 || p.s1PrizeId) throw new AppError('名單剛剛有變動，請再按一次');
    tx.set(stateRef(), {
      seq: state.seq + 1,
      s1: {
        step: 'PRIZE',
        currentId: pick.id,
        currentName: p.name,
        pickedBy: pickedBy || '',
        history: [...s1.history, { t: 'person', id: pick.id, name: p.name, by: pickedBy || '' }],
      },
    }, { merge: true });
    logEntry(tx, state, {
      stage: 1, action: 'PICK_PERSON', personId: pick.id, personName: p.name,
      by: pickedBy || '', pool: candidates.length,
    });
  });
  return pick;
}

/**
 * 目前輪到的人抽自己的獎。
 * pending：尚未抽出的第一階段獎項；remainingAfter：這一位抽完後還有幾位沒抽。
 */
export async function s1PickPrize(pending, remainingAfter, proxy) {
  if (!pending.length) throw new AppError('獎項已經抽完了');
  const pick = pickOne(pending);
  let person;
  await fb.runTransaction(db, async (tx) => {
    const state = await txState(tx);
    const s1 = state.s1;
    if (s1.step !== 'PRIZE' || !s1.currentId) throw new AppError('狀態已變更，請看畫面後再操作');
    const zSnap = await tx.get(ref('prizes1', pick.id));
    const pSnap = await tx.get(ref('people', s1.currentId));
    const z = zSnap.data();
    const p = pSnap.data();
    if (!z || z.status !== 'pending' || z.winnerId) throw new AppError('獎項剛剛有變動，請再按一次');
    if (!p) throw new AppError('這位已經不在名單上，請用「復原上一步」後重抽');
    if (p.s1PrizeId) throw new AppError('這位已經抽過獎了');
    person = { id: s1.currentId, name: p.name };
    const drawnSeq = s1.history.filter((h) => h.t === 'prize').length + 1;
    tx.update(ref('prizes1', pick.id), {
      status: 'drawn', winnerId: s1.currentId, winnerName: p.name, drawnAt: now(),
      drawnSeq, proxy: !!proxy, pickedBy: s1.pickedBy || '',
    });
    tx.update(ref('people', s1.currentId), { s1PrizeId: pick.id });
    const done = remainingAfter <= 0 || pending.length - 1 <= 0;
    tx.set(stateRef(), {
      seq: state.seq + 1,
      s1: {
        ...s1,
        step: done ? 'DONE' : 'PERSON',
        history: [...s1.history, { t: 'prize', id: s1.currentId, name: p.name, prizeId: pick.id }],
      },
    }, { merge: true });
    logEntry(tx, state, {
      stage: 1, action: 'PICK_PRIZE', personId: s1.currentId, personName: p.name,
      prizeId: pick.id, prize: prizeText(z), proxy: !!proxy, pool: pending.length,
    });
  });
  return { prize: pick, person };
}

/** 復原第一階段的上一步（可連續復原）。 */
export async function s1Undo() {
  await fb.runTransaction(db, async (tx) => {
    const state = await txState(tx);
    const history = state.s1.history.slice();
    const last = history.pop();
    if (!last) throw new AppError('沒有可以復原的步驟');
    let next;
    if (last.t === 'prize') {
      const zSnap = await tx.get(ref('prizes1', last.prizeId));
      if (zSnap.exists()) {
        tx.update(ref('prizes1', last.prizeId), {
          status: 'pending', winnerId: null, winnerName: null, drawnAt: null, drawnSeq: null, proxy: false,
        });
      }
      tx.update(ref('people', last.id), { s1PrizeId: null });
      const picked = history[history.length - 1];
      next = { step: 'PRIZE', currentId: last.id, currentName: last.name, pickedBy: picked ? picked.by || '' : '' };
    } else {
      const prev = history[history.length - 1];
      next = prev
        ? { step: 'PERSON', currentId: prev.id, currentName: prev.name, pickedBy: '' }
        : { step: 'OPENING', currentId: null, currentName: '', pickedBy: '' };
    }
    tx.set(stateRef(), { seq: state.seq + 1, s1: { ...next, history } }, { merge: true });
    logEntry(tx, state, {
      stage: 1, action: 'UNDO', personId: last.id, personName: last.name, prizeId: last.prizeId || null,
    });
  });
  return true;
}

// ---------- 第二階段：尾牙 ----------

/**
 * 抽出佇列最前面的 prizes（同一種獎可一次多個），從 pool 中選出同樣數量的得獎者。
 * 回傳 [{ prize, person }]。
 */
export async function s2Draw(prizes, pool, drawnBy) {
  if (!prizes.length) throw new AppError('沒有待抽的獎項');
  if (pool.length < prizes.length) throw new AppError(`可抽人數不足（剩 ${pool.length} 位，要抽 ${prizes.length} 個獎）`);
  const winners = pickMany(pool, prizes.length);
  const results = [];
  await fb.runTransaction(db, async (tx) => {
    results.length = 0;
    const state = await txState(tx);
    const zs = [];
    const ps = [];
    for (const z of prizes) zs.push(await tx.get(ref('prizes2', z.id)));
    for (const w of winners) ps.push(await tx.get(ref('people', w.id)));
    zs.forEach((s) => {
      const z = s.data();
      if (!z || z.status !== 'pending' || z.winnerId) throw new AppError('這個獎項已經抽出或被移走了，畫面將更新');
    });
    ps.forEach((s) => {
      const p = s.data();
      if (!p || !p.s2 || p.left || p.s2PrizeId) throw new AppError('名單剛剛有變動，請再按一次');
    });
    const base = state.s2.drawnCount || 0;
    const entry = [];
    prizes.forEach((z, i) => {
      const w = winners[i];
      const p = ps[i].data();
      tx.update(ref('prizes2', z.id), {
        status: 'drawn', winnerId: w.id, winnerName: p.name, winnerTable: p.table || '',
        drawnAt: now(), drawnSeq: base + i + 1, drawnBy: drawnBy || '',
      });
      tx.update(ref('people', w.id), { s2PrizeId: z.id });
      entry.push({ prizeId: z.id, winnerId: w.id });
      results.push({ prize: { id: z.id, ...zs[i].data() }, person: { id: w.id, ...p } });
      logEntry(tx, state, {
        stage: 2, action: 'DRAW', personId: w.id, personName: p.name,
        prizeId: z.id, prize: prizeText(zs[i].data()), by: drawnBy || '', pool: pool.length,
      });
    });
    tx.set(stateRef(), {
      seq: state.seq + 1,
      s2: { drawnCount: base + prizes.length, history: [...state.s2.history, { items: entry }].slice(-50) },
    }, { merge: true });
  });
  return results;
}

/**
 * 得獎者不在場：作廢這一筆、該員標記為離場、獎項回到待抽。
 * expectedWinnerId：畫面上看到的得獎者；若期間已被別台裝置作廢重抽，就不會誤傷新的得獎者。
 */
export async function s2Void(prizeId, expectedWinnerId) {
  await fb.runTransaction(db, async (tx) => {
    const state = await txState(tx);
    const zSnap = await tx.get(ref('prizes2', prizeId));
    const z = zSnap.data();
    if (!z || z.status !== 'drawn' || !z.winnerId) throw new AppError('這個獎項目前沒有得獎者');
    if (expectedWinnerId && z.winnerId !== expectedWinnerId) throw new AppError('這一筆剛剛已經變更，請看畫面後再操作');
    tx.update(ref('prizes2', prizeId), {
      status: 'pending', winnerId: null, winnerName: null, winnerTable: null, drawnAt: null, drawnSeq: null,
    });
    tx.update(ref('people', z.winnerId), { s2PrizeId: null, left: true });
    tx.set(stateRef(), { seq: state.seq + 1 }, { merge: true });
    logEntry(tx, state, {
      stage: 2, action: 'VOID_ABSENT', personId: z.winnerId, personName: z.winnerName,
      prizeId, prize: prizeText(z),
    });
  });
  return true;
}

/** 復原第二階段最近一次抽獎（誤觸用）。得獎者回到可抽名單。 */
export async function s2Undo() {
  await fb.runTransaction(db, async (tx) => {
    const state = await txState(tx);
    const history = state.s2.history.slice();
    const last = history.pop();
    if (!last) throw new AppError('沒有可以復原的抽獎');
    const snaps = [];
    for (const it of last.items) snaps.push(await tx.get(ref('prizes2', it.prizeId)));
    last.items.forEach((it, i) => {
      const z = snaps[i].data();
      // 只復原仍然是同一位得獎者的獎項（中間若已作廢重抽就不動）。
      if (!z || z.status !== 'drawn' || z.winnerId !== it.winnerId) return;
      tx.update(ref('prizes2', it.prizeId), {
        status: 'pending', winnerId: null, winnerName: null, winnerTable: null, drawnAt: null, drawnSeq: null,
      });
      tx.update(ref('people', it.winnerId), { s2PrizeId: null });
      logEntry(tx, state, {
        stage: 2, action: 'UNDO', personId: it.winnerId, personName: z.winnerName,
        prizeId: it.prizeId, prize: prizeText(z),
      });
    });
    tx.set(stateRef(), { seq: state.seq + 1, s2: { ...state.s2, history } }, { merge: true });
  });
  return true;
}

// ---------- 獎項管理 ----------

function orderBounds(prizes) {
  const orders = prizes.filter((p) => p.status !== 'drawn').map((p) => p.order ?? 0);
  return { min: orders.length ? Math.min(...orders) : 0, max: orders.length ? Math.max(...orders) : 0 };
}

/**
 * 新增 count 個相同的獎。position：'front'（下一個就抽）、'end'（排到最後）、'hold'（保留區）。
 * existing：目前該階段的所有獎項（用來決定排序值）。
 */
export async function addPrizes(stage, existing, { sponsor, nameZh, nameEn, amount, count, position }) {
  count = Number(count);
  if (!Number.isInteger(count) || count < 1 || count > 200) throw new AppError('數量必須是 1 到 200 的整數');
  if (!nameZh) throw new AppError('請輸入獎項名稱');
  const { min, max } = orderBounds(existing);
  const batch = fb.writeBatch(db);
  for (let i = 0; i < count; i++) {
    const order = position === 'front' ? min - count + i : max + 1 + i;
    batch.set(fb.doc(col(prizeCol(stage))), {
      sponsor: sponsor || '', nameZh, nameEn: nameEn || '', amount: Number(amount) || 0,
      status: position === 'hold' ? 'hold' : 'pending', order,
      winnerId: null, winnerName: null, drawnAt: null, createdAt: now(),
    });
  }
  await batch.commit();
}

export function addCash(stage, existing, { sponsor, amountEach, count, position }) {
  amountEach = Number(amountEach);
  if (!Number.isFinite(amountEach) || amountEach <= 0) throw new AppError('請輸入每包金額');
  return addPrizes(stage, existing, { sponsor, ...cashNames(amountEach), amount: amountEach, count, position });
}

/** 貼上匯入。ID 由內容決定，所以同一批資料重複匯入不會多出獎項。回傳 { added, skipped }。 */
export async function importPrizes(stage, existing, rows, position) {
  const have = new Set(existing.map((p) => p.id));
  const { max } = orderBounds(existing);
  let order = max + 1;
  let added = 0;
  let skipped = 0;
  const writes = [];
  // 內容相同的列先合併、數量相加，否則它們會算出同一組 ID，第二列會被當成重複而略過。
  const merged = new Map();
  for (const r of rows) {
    const k = [r.sponsor || '', r.nameZh, r.nameEn || '', r.amount || 0].join('|');
    if (merged.has(k)) merged.get(k).qty += r.qty;
    else merged.set(k, { ...r });
  }
  for (const r of merged.values()) {
    const key = shortHash([stage, r.sponsor || '', r.nameZh, r.nameEn || '', r.amount || 0].join('|'));
    for (let j = 0; j < r.qty; j++) {
      const id = `imp_${key}_${j}`;
      if (have.has(id)) { skipped++; continue; }
      have.add(id);
      writes.push([id, {
        sponsor: r.sponsor || '', nameZh: r.nameZh, nameEn: r.nameEn || '', amount: r.amount || 0,
        status: position === 'hold' ? 'hold' : 'pending', order: order++,
        winnerId: null, winnerName: null, drawnAt: null, createdAt: now(),
      }]);
      added++;
    }
  }
  for (let i = 0; i < writes.length; i += 400) {
    const batch = fb.writeBatch(db);
    writes.slice(i, i + 400).forEach(([id, data]) => batch.set(ref(prizeCol(stage), id), data));
    await batch.commit();
  }
  return { added, skipped };
}

async function guardNotDrawn(tx, stage, id) {
  const s = await tx.get(ref(prizeCol(stage), id));
  if (!s.exists()) throw new AppError('這個獎項已經不存在');
  if (s.data().status === 'drawn') throw new AppError('已抽出的獎項不能修改，請先復原或作廢');
  return s.data();
}

export function editPrize(stage, id, patch) {
  return fb.runTransaction(db, async (tx) => {
    await guardNotDrawn(tx, stage, id);
    tx.update(ref(prizeCol(stage), id), patch);
  });
}

export function deletePrize(stage, id) {
  return fb.runTransaction(db, async (tx) => {
    await guardNotDrawn(tx, stage, id);
    tx.delete(ref(prizeCol(stage), id));
  });
}

/** 在待抽與保留區之間移動。移到待抽時排在最後。 */
export function setPrizeStatus(stage, existing, id, status) {
  const { max } = orderBounds(existing);
  return fb.runTransaction(db, async (tx) => {
    await guardNotDrawn(tx, stage, id);
    tx.update(ref(prizeCol(stage), id), { status, order: max + 1 });
  });
}

/** 與同一區的上一個或下一個交換順序。dir = -1 往前，+1 往後。 */
export async function movePrize(stage, existing, id, dir) {
  const me = existing.find((p) => p.id === id);
  if (!me) return;
  const list = existing.filter((p) => p.status === me.status).sort(byOrder);
  const i = list.findIndex((p) => p.id === id);
  const other = list[i + dir];
  if (!other) return;
  // 先把整區重新編號，避免排序值相同時交換無效。
  const batch = fb.writeBatch(db);
  list[i] = other;
  list[i + dir] = me;
  list.forEach((p, k) => {
    if (p.order !== k) batch.update(ref(prizeCol(stage), p.id), { order: k });
  });
  await batch.commit();
}

/** 把某個獎移到待抽區最前面（下一個就抽）。 */
export function prizeToFront(stage, existing, id) {
  const { min } = orderBounds(existing.filter((p) => p.status === 'pending'));
  return fb.runTransaction(db, async (tx) => {
    await guardNotDrawn(tx, stage, id);
    tx.update(ref(prizeCol(stage), id), { status: 'pending', order: min - 1 });
  });
}

// ---------- 名單 ----------

function guestDoc(p) {
  return { name: p.name, table: p.table || '', party: (Number(p.adults) || 1) + (Number(p.kids) || 0) };
}

function nextPersonId(existing) {
  let n = 0;
  for (const p of existing) {
    const m = /^p(\d+)$/.exec(p.id);
    if (m) n = Math.max(n, Number(m[1]));
  }
  return () => 'p' + String(++n).padStart(3, '0');
}

/** 貼上匯入名單。以姓名比對：已存在就更新資料（不動得獎與報到），不存在就新增。 */
export async function importPeople(existing, rows) {
  const byName = new Map(existing.map((p) => [p.name, p]));
  const newId = nextPersonId(existing);
  const writes = [];
  let added = 0;
  let updated = 0;
  for (const r of rows) {
    const old = byName.get(r.name);
    const id = old ? old.id : newId();
    if (old) updated++; else added++;
    const data = old ? r : { ...r, left: false, s1PrizeId: null, s2PrizeId: null };
    writes.push((b) => b.set(ref('people', id), data, { merge: true }));
    writes.push((b) => (r.party ? b.set(ref('guests', id), guestDoc(r)) : b.delete(ref('guests', id))));
  }
  for (let i = 0; i < writes.length; i += 400) {
    const batch = fb.writeBatch(db);
    writes.slice(i, i + 400).forEach((w) => w(batch));
    await batch.commit();
  }
  return { added, updated };
}

export async function savePerson(existing, id, data) {
  const batch = fb.writeBatch(db);
  if (!id) {
    id = nextPersonId(existing)();
    data = { left: false, s1PrizeId: null, s2PrizeId: null, ...data };
  }
  batch.set(ref('people', id), data, { merge: true });
  const old = existing.find((p) => p.id === id) || {};
  const merged = { ...old, ...data };
  if (merged.party) batch.set(ref('guests', id), guestDoc(merged));
  else batch.delete(ref('guests', id));
  // 改名或換桌時，同步更新已得獎項上的姓名與桌號，簽收表與側欄才不會顯示舊資料。
  const renamed = old.name !== undefined && merged.name !== old.name;
  const retabled = old.table !== undefined && (merged.table || '') !== (old.table || '');
  if (renamed && old.s1PrizeId) batch.update(ref('prizes1', old.s1PrizeId), { winnerName: merged.name });
  if ((renamed || retabled) && old.s2PrizeId) {
    batch.update(ref('prizes2', old.s2PrizeId), { winnerName: merged.name, winnerTable: merged.table || '' });
  }
  await batch.commit();
  return id;
}

export async function deletePerson(person, checkins) {
  if (person.s1PrizeId || person.s2PrizeId) throw new AppError('這位已經有得獎紀錄，不能刪除');
  const batch = fb.writeBatch(db);
  batch.delete(ref('people', person.id));
  batch.delete(ref('guests', person.id));
  checkins.filter((c) => c.pid === person.id).forEach((c) => batch.delete(ref('checkins', c.id)));
  await batch.commit();
}

// ---------- 報到 ----------

export const checkinDocId = (code, pid) => `${code}_${pid}`;

/** 報到桌（管理員）報到。 */
export function deskCheckin(code, pid) {
  return fb.setDoc(ref('checkins', checkinDocId(code || 'desk', pid)), { pid, at: now(), by: 'desk' });
}

export async function undoCheckin(checkins, pid) {
  const batch = fb.writeBatch(db);
  checkins.filter((c) => c.pid === pid).forEach((c) => batch.delete(ref('checkins', c.id)));
  await batch.commit();
}

/**
 * 來賓自助報到（不需登入）。回傳 'ok'、'already'，失敗時丟出 AppError。
 */
export async function selfCheckin(code, pid) {
  const r = ref('checkins', checkinDocId(code, pid));
  try {
    // 只有伺服器確認存在才算已報到；本機快取裡排隊中的寫入不算。
    const s = await fb.getDoc(r);
    if (s.exists() && !s.metadata.hasPendingWrites && !s.metadata.fromCache) return 'already';
  } catch { /* 讀不到就直接嘗試寫入 */ }
  try {
    await fb.setDoc(r, { pid, at: now(), by: 'self' });
    return 'ok';
  } catch (e) {
    if (e.code === 'permission-denied') {
      throw new AppError('報到未成功：報到尚未開放，或這個 QR Code 已失效。請洽報到桌。');
    }
    throw e;
  }
}

/** 向伺服器確認某人是否仍有報到紀錄（自助報到頁重新開啟時用）。讀不到時回傳 null。 */
export async function hasCheckin(code, pid) {
  try {
    const s = await fb.getDoc(ref('checkins', checkinDocId(code, pid)));
    if (s.metadata.fromCache) return null;
    return s.exists();
  } catch {
    return null;
  }
}

export async function loadGuestsOnce() {
  const s = await fb.getDocs(col('guests'));
  return s.docs.map((d) => ({ id: d.id, ...d.data() }));
}

// ---------- 設定 ----------

export function savePublic(patch) {
  return fb.setDoc(ref('config', 'public'), patch, { merge: true });
}
export function saveSecret(patch) {
  return fb.setDoc(ref('config', 'secret'), patch, { merge: true });
}
export function setTestMode(on) {
  return fb.setDoc(stateRef(), { testMode: !!on }, { merge: true });
}

export function randomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const buf = new Uint32Array(8);
  crypto.getRandomValues(buf);
  return [...buf].map((x) => chars[x % chars.length]).join('');
}

async function commitChunks(ops) {
  for (let i = 0; i < ops.length; i += 400) {
    const batch = fb.writeBatch(db);
    ops.slice(i, i + 400).forEach((op) => op(batch));
    await batch.commit();
  }
}

/**
 * 清除抽獎結果（彩排後使用）。名單與獎項保留，得獎者、報到、紀錄清空。
 * scope：{ s1, s2, checkins, log }。log 只有在測試模式下才刪得掉（安全規則限制）。
 */
export async function clearResults(scope, data) {
  const ops = [];
  if (scope.s1) {
    data.prizes1.filter((z) => z.status === 'drawn').forEach((z) => ops.push((b) => b.update(ref('prizes1', z.id), {
      status: 'pending', winnerId: null, winnerName: null, drawnAt: null, drawnSeq: null, proxy: false,
    })));
    data.people.filter((p) => p.s1PrizeId).forEach((p) => ops.push((b) => b.update(ref('people', p.id), { s1PrizeId: null })));
    ops.push((b) => b.set(stateRef(), { s1: { step: 'OPENING', currentId: null, currentName: '', pickedBy: '', history: [] } }, { merge: true }));
  }
  if (scope.s2) {
    data.prizes2.filter((z) => z.status === 'drawn').forEach((z) => ops.push((b) => b.update(ref('prizes2', z.id), {
      status: 'pending', winnerId: null, winnerName: null, winnerTable: null, drawnAt: null, drawnSeq: null,
    })));
    data.people.filter((p) => p.s2PrizeId || p.left).forEach((p) => ops.push((b) => b.update(ref('people', p.id), { s2PrizeId: null, left: false })));
    ops.push((b) => b.set(stateRef(), { s2: { drawnCount: 0, history: [] } }, { merge: true }));
  }
  if (scope.checkins) data.checkins.forEach((c) => ops.push((b) => b.delete(ref('checkins', c.id))));
  if (scope.log) data.log.forEach((l) => ops.push((b) => b.delete(ref('log', l.id))));
  await commitChunks(ops);
}

/** 刪除某一階段所有「尚未抽出」的獎項。 */
export async function deleteUndrawnPrizes(stage, prizes) {
  await commitChunks(prizes.filter((z) => z.status !== 'drawn').map((z) => (b) => b.delete(ref(prizeCol(stage), z.id))));
}
