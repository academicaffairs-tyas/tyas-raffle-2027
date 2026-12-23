// 資料層：Firebase 初始化、即時監聽、以及所有會寫入的動作。
// 抽獎一律走 transaction：先讀 config/state 與相關文件、驗證仍然有效，再一次寫入。
// 兩台裝置同時操作時，只有一筆會成立，另一筆會收到「狀態已變更」。
import * as fb from './vendor/firebase.js';
import { firebaseConfig } from './firebase-config.js';
import { pickOne, pickMany, cashNames, byOrder, planPeopleImport, planPrizeImport } from './draw.js';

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
/**
 * 只有伺服器明確回答時才回傳 true 或 false；讀不到（網路問題）就丟出錯誤，
 * 讓呼叫端重試，而不是把斷線誤判成「不是管理員」而登出。
 */
export async function isAdmin(user) {
  if (!user) return false;
  const s = await fb.getDoc(ref('admins', user.uid));
  if (!s.exists() && s.metadata.fromCache) throw new Error('offline');
  return s.exists();
}
/** 危險動作前再確認一次密碼。 */
export function reauth(password) {
  const cred = fb.EmailAuthProvider.credential(auth.currentUser.email, password);
  return fb.reauthenticateWithCredential(auth.currentUser, cred);
}

// ---------- 即時監聽 ----------

// 第一筆一定要是伺服器確認過的資料：斷線時 SDK 會先送出「空的」快取結果，
// 若照單全收，畫面會誤顯示「報到已關閉」或「名單是空的」。之後斷線再連上，只在內容真的有變時才通知。
const META = { includeMetadataChanges: true };

function watchDoc(path, cb, onError) {
  let last;
  return fb.onSnapshot(ref(...path), META, (s) => {
    if (last === undefined && s.metadata.fromCache) return;
    const d = s.exists() ? s.data() : null;
    const sig = JSON.stringify(d);
    if (sig === last) return;
    last = sig;
    cb(d);
  }, onError);
}
function watchCol(name, cb, onError) {
  let synced = false;
  return fb.onSnapshot(col(name), META, (s) => {
    if (!synced && s.metadata.fromCache) return;
    if (synced && !s.docChanges().length) return;
    synced = true;
    cb(s.docs.map((d) => ({ id: d.id, ...d.data() })));
  }, onError);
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
  // test：彩排時產生的紀錄。清除測試資料時只刪這些，正式紀錄不會被一起刪掉。
  tx.set(fb.doc(col('log')), { at: now(), seq: state.seq + 1, test: !!state.testMode, ...data });
}

/** 抽獎類的 transaction。重試次數比預設少，斷線時最久約 45 秒就會有結果，不會讓舞台畫面一直卡著。 */
function drawTx(fn) {
  return fb.runTransaction(db, fn, { maxAttempts: 3 });
}

/**
 * 這次操作的識別碼。若寫入其實成功、只是回應在路上遺失，SDK 會自動重跑一次；
 * 重跑時看到同一個識別碼，就知道上一次已經成立，直接回傳結果而不是報錯或重複寫入。
 */
const newOpId = () => fb.doc(col('log')).id;

const STALE = '畫面上的資料剛剛已經變更，請先看目前的畫面，再決定是否操作';

function prizeText(p) {
  return [p.sponsor ? `[${p.sponsor}]` : '', p.nameZh || '', p.nameEn ? `/ ${p.nameEn}` : ''].filter(Boolean).join(' ');
}

// ---------- 第一階段：接龍 ----------

/**
 * 抽出下一位（開場時由長官按，之後由剛抽完獎的人按）。
 * candidates：畫面上目前可被抽到的人；pickedBy：按鈕的人（開抽人或上一位）。
 * DONE 也可以繼續：結束後才發現漏了人，補上名單與獎項就能接著抽，不必收回已公布的獎。
 */
export async function s1PickPerson(candidates, pickedBy) {
  if (!candidates.length) throw new AppError('名單上已經沒有人可以抽了');
  const pick = pickOne(candidates);
  const opId = newOpId();
  let result;
  await drawTx(async (tx) => {
    const state = await txState(tx);
    const s1 = state.s1;
    if (s1.opId === opId) {
      result = { ...pick, name: s1.currentName, seq: state.seq };
      return;
    }
    if (!['OPENING', 'PERSON', 'DONE'].includes(s1.step)) throw new AppError('狀態已變更，請看畫面後再操作');
    const p = (await tx.get(ref('people', pick.id))).data();
    if (!p || !p.s1 || p.s1PrizeId) throw new AppError('名單剛剛有變動，請再按一次');
    tx.set(stateRef(), {
      seq: state.seq + 1,
      s1: {
        step: 'PRIZE',
        currentId: pick.id,
        currentName: p.name,
        pickedBy: pickedBy || '',
        opId,
        history: [...s1.history, { t: 'person', id: pick.id, name: p.name, by: pickedBy || '' }],
      },
    }, { merge: true });
    logEntry(tx, state, {
      stage: 1, action: 'PICK_PERSON', personId: pick.id, personName: p.name,
      by: pickedBy || '', pool: candidates.length,
    });
    result = { ...pick, name: p.name, seq: state.seq + 1 };
  });
  return result;
}

/**
 * 目前輪到的人抽自己的獎。
 * pending：尚未抽出的第一階段獎項；remainingAfter：這一位抽完後還有幾位沒抽。
 */
export async function s1PickPrize(pending, remainingAfter, proxy) {
  if (!pending.length) throw new AppError('獎項已經抽完了');
  const pick = pickOne(pending);
  const opId = newOpId();
  let result;
  await drawTx(async (tx) => {
    const state = await txState(tx);
    const s1 = state.s1;
    if (s1.opId === opId) {
      result = { prize: pick, person: { id: s1.currentId, name: s1.currentName }, seq: state.seq };
      return;
    }
    if (s1.step !== 'PRIZE' || !s1.currentId) throw new AppError('狀態已變更，請看畫面後再操作');
    const [zSnap, pSnap] = await Promise.all([tx.get(ref('prizes1', pick.id)), tx.get(ref('people', s1.currentId))]);
    const z = zSnap.data();
    const p = pSnap.data();
    if (!z || z.status !== 'pending' || z.winnerId) throw new AppError('獎項剛剛有變動，請再按一次');
    if (!p) throw new AppError('這位已經不在名單上，請用「復原上一步」後重抽');
    if (p.s1PrizeId) throw new AppError('這位已經抽過獎了');
    const drawnSeq = s1.history.filter((h) => h.t === 'prize').length + 1;
    tx.update(ref('prizes1', pick.id), {
      status: 'drawn', winnerId: s1.currentId, winnerName: p.name, drawnAt: now(),
      drawnSeq, proxy: !!proxy, pickedBy: s1.pickedBy || '',
    });
    tx.update(ref('people', s1.currentId), { s1PrizeId: pick.id });
    tx.set(stateRef(), {
      seq: state.seq + 1,
      s1: {
        ...s1,
        // 只看還有沒有人沒抽：獎項用完但還有人沒獎時不能算結束。
        step: remainingAfter <= 0 ? 'DONE' : 'PERSON',
        opId,
        history: [...s1.history, { t: 'prize', id: s1.currentId, name: p.name, prizeId: pick.id }],
      },
    }, { merge: true });
    logEntry(tx, state, {
      stage: 1, action: 'PICK_PRIZE', personId: s1.currentId, personName: p.name,
      prizeId: pick.id, prize: prizeText(z), proxy: !!proxy, pool: pending.length,
    });
    result = { prize: { id: pick.id, ...z }, person: { id: s1.currentId, name: p.name }, seq: state.seq + 1 };
  });
  return result;
}

/**
 * 復原第一階段的上一步（可連續復原）。
 * expectedSeq：確認視窗打開時的 state.seq。期間若有任何新的抽獎或別台已經復原過，就拒絕執行，
 * 否則兩台裝置同時按「復原」會多撤銷一筆已經公布的獎。
 */
export async function s1Undo(expectedSeq) {
  await drawTx(async (tx) => {
    const state = await txState(tx);
    if (state.seq !== expectedSeq) throw new AppError(STALE);
    const history = state.s1.history.slice();
    const last = history.pop();
    if (!last) throw new AppError('沒有可以復原的步驟');
    let next;
    if (last.t === 'prize') {
      const [zSnap, pSnap] = await Promise.all([tx.get(ref('prizes1', last.prizeId)), tx.get(ref('people', last.id))]);
      if (zSnap.exists()) {
        tx.update(ref('prizes1', last.prizeId), {
          status: 'pending', winnerId: null, winnerName: null, drawnAt: null, drawnSeq: null, proxy: false,
        });
      }
      if (pSnap.exists()) tx.update(ref('people', last.id), { s1PrizeId: null });
      const picked = history[history.length - 1];
      next = { step: 'PRIZE', currentId: last.id, currentName: last.name, pickedBy: picked ? picked.by || '' : '' };
    } else {
      const prev = history[history.length - 1];
      next = prev
        ? { step: 'PERSON', currentId: prev.id, currentName: prev.name, pickedBy: '' }
        : { step: 'OPENING', currentId: null, currentName: '', pickedBy: '' };
    }
    tx.set(stateRef(), { seq: state.seq + 1, s1: { ...next, opId: '', history } }, { merge: true });
    logEntry(tx, state, {
      stage: 1, action: 'UNDO', personId: last.id, personName: last.name, prizeId: last.prizeId || null,
    });
  });
  return true;
}

/** 事後補登或取消「代抽」註記（當下忘了勾時用），不影響抽到的獎。 */
export async function setS1Proxy(prizeId, proxy) {
  await fb.runTransaction(db, async (tx) => {
    const state = await txState(tx);
    const z = (await tx.get(ref('prizes1', prizeId))).data();
    if (!z || z.status !== 'drawn') throw new AppError('這個獎項目前沒有得獎者');
    tx.update(ref('prizes1', prizeId), { proxy: !!proxy });
    logEntry(tx, state, {
      stage: 1, action: 'SET_PROXY', personId: z.winnerId, personName: z.winnerName,
      prizeId, prize: prizeText(z), proxy: !!proxy,
    });
  });
  return true;
}

// ---------- 第二階段：尾牙 ----------

const S2_EMPTY = { status: 'pending', winnerId: null, winnerName: null, winnerTable: null, drawnAt: null, drawnSeq: null, drawId: null };

/**
 * 抽出佇列最前面的 prizes（同一種獎可一次多個），從 pool 中選出同樣數量的得獎者。
 * 回傳 [{ prize, person, rev }]。rev 會一併寫在獎項上，畫面用它判斷手上的快照是不是比這次抽獎還舊。
 */
export async function s2Draw(prizes, pool, drawnBy) {
  if (!prizes.length) throw new AppError('沒有待抽的獎項');
  if (pool.length < prizes.length) throw new AppError(`可抽人數不足（剩 ${pool.length} 位，要抽 ${prizes.length} 個獎）`);
  const winners = pickMany(pool, prizes.length);
  const drawId = newOpId();
  let results = [];
  await drawTx(async (tx) => {
    results = [];
    const state = await txState(tx);
    const [zs, ps] = await Promise.all([
      Promise.all(prizes.map((z) => tx.get(ref('prizes2', z.id)))),
      Promise.all(winners.map((w) => tx.get(ref('people', w.id)))),
    ]);
    // 上一次嘗試其實已經寫入成功（只是沒收到回應）：直接回傳那次的結果。
    if (zs.every((s) => s.exists() && s.data().drawId === drawId)) {
      results = zs.map((s, i) => ({ prize: { id: s.id, ...s.data() }, person: { id: winners[i].id, ...ps[i].data() }, rev: s.data().rev }));
      return;
    }
    zs.forEach((s) => {
      const z = s.data();
      if (!z || z.status !== 'pending' || z.winnerId) throw new AppError('這個獎項已經抽出或被移走了，畫面將更新');
    });
    ps.forEach((s) => {
      const p = s.data();
      if (!p || !p.s2 || p.left || p.s2PrizeId) throw new AppError('名單剛剛有變動，請再按一次');
    });
    const base = state.s2.drawnCount || 0;
    const rev = state.seq + 1;
    const entry = [];
    prizes.forEach((z, i) => {
      const w = winners[i];
      const p = ps[i].data();
      tx.update(ref('prizes2', z.id), {
        status: 'drawn', winnerId: w.id, winnerName: p.name, winnerTable: p.table || '',
        drawnAt: now(), drawnSeq: base + i + 1, drawnBy: drawnBy || '', drawId, rev,
      });
      tx.update(ref('people', w.id), { s2PrizeId: z.id });
      entry.push({ prizeId: z.id, winnerId: w.id });
      results.push({ prize: { id: z.id, ...zs[i].data() }, person: { id: w.id, ...p }, rev });
      logEntry(tx, state, {
        stage: 2, action: 'DRAW', personId: w.id, personName: p.name,
        prizeId: z.id, prize: prizeText(zs[i].data()), by: drawnBy || '', pool: pool.length,
      });
    });
    tx.set(stateRef(), {
      seq: rev,
      s2: { drawnCount: base + prizes.length, history: [...state.s2.history, { items: entry }].slice(-50) },
    }, { merge: true });
  });
  return results;
}

/**
 * 得獎者不在場：作廢這一筆、該員標記為離場、獎項回到待抽。
 * expectedWinnerId（必填）：畫面上看到的得獎者；若期間已被別台裝置作廢重抽，就不會誤傷新的得獎者。
 */
export async function s2Void(prizeId, expectedWinnerId) {
  await drawTx(async (tx) => {
    const state = await txState(tx);
    const z = (await tx.get(ref('prizes2', prizeId))).data();
    if (!z || z.status !== 'drawn' || !z.winnerId) throw new AppError('這個獎項目前沒有得獎者');
    if (z.winnerId !== expectedWinnerId) throw new AppError(STALE);
    const pSnap = await tx.get(ref('people', z.winnerId));
    tx.update(ref('prizes2', prizeId), { ...S2_EMPTY, rev: state.seq + 1 });
    if (pSnap.exists()) tx.update(ref('people', z.winnerId), { s2PrizeId: null, left: true });
    tx.set(stateRef(), { seq: state.seq + 1 }, { merge: true });
    logEntry(tx, state, {
      stage: 2, action: 'VOID_ABSENT', personId: z.winnerId, personName: z.winnerName,
      prizeId, prize: prizeText(z),
    });
  });
  return true;
}

/**
 * 復原第二階段最近一次抽獎（誤觸用）。得獎者回到可抽名單。
 * expectedSeq：確認視窗打開時的 state.seq，理由同 s1Undo。
 */
export async function s2Undo(expectedSeq) {
  await drawTx(async (tx) => {
    const state = await txState(tx);
    if (state.seq !== expectedSeq) throw new AppError(STALE);
    const history = state.s2.history.slice();
    const last = history.pop();
    if (!last) throw new AppError('沒有可以復原的抽獎');
    const [zs, ps] = await Promise.all([
      Promise.all(last.items.map((it) => tx.get(ref('prizes2', it.prizeId)))),
      Promise.all(last.items.map((it) => tx.get(ref('people', it.winnerId)))),
    ]);
    last.items.forEach((it, i) => {
      const z = zs[i].data();
      // 只復原仍然是同一位得獎者的獎項（中間若已作廢重抽就不動）。
      if (!z || z.status !== 'drawn' || z.winnerId !== it.winnerId) return;
      tx.update(ref('prizes2', it.prizeId), { ...S2_EMPTY, rev: state.seq + 1 });
      if (ps[i].exists()) tx.update(ref('people', it.winnerId), { s2PrizeId: null });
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

/** 貼上匯入。只補足不夠的數量，同一批資料重複匯入不會多出獎項。回傳 { added, skipped }。 */
export async function importPrizes(stage, existing, rows, position) {
  const { adds, skipped } = planPrizeImport(stage, existing, rows);
  const { max } = orderBounds(existing);
  await commitChunks(adds.map(({ id, row }, i) => (b) => b.set(ref(prizeCol(stage), id), {
    sponsor: row.sponsor || '', nameZh: row.nameZh, nameEn: row.nameEn || '', amount: row.amount || 0,
    status: position === 'hold' ? 'hold' : 'pending', order: max + 1 + i,
    winnerId: null, winnerName: null, drawnAt: null, createdAt: now(),
  })));
  return { added: adds.length, skipped };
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

// 用隨機 ID 而不是流水號：兩台裝置同時新增時，流水號會撞在一起而互相覆蓋。
const newPersonId = () => fb.doc(col('people')).id;

/** 貼上匯入名單。規則見 planPeopleImport；得獎與報到紀錄不受影響。 */
export async function importPeople(existing, rows, present, lockedId) {
  const plan = planPeopleImport(existing, rows, present, lockedId);
  const ops = [];
  for (const it of plan) {
    const id = it.old ? it.old.id : newPersonId();
    const data = it.old ? it.data : { ...it.data, left: false, s1PrizeId: null, s2PrizeId: null };
    ops.push((b) => b.set(ref('people', id), data, { merge: true }));
    ops.push((b) => (it.merged.party ? b.set(ref('guests', id), guestDoc(it.merged)) : b.delete(ref('guests', id))));
    if (it.old && it.old.s2PrizeId && it.changed.includes('table')) {
      ops.push((b) => b.update(ref('prizes2', it.old.s2PrizeId), { winnerTable: it.merged.table || '' }));
    }
  }
  await commitChunks(ops);
  const updated = plan.filter((it) => it.old).length;
  return { added: plan.length - updated, updated };
}

export async function savePerson(existing, id, data) {
  const batch = fb.writeBatch(db);
  if (!id) {
    id = newPersonId();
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
  await fb.runTransaction(db, async (tx) => {
    const state = await txState(tx);
    const p = (await tx.get(ref('people', person.id))).data();
    // 以伺服器當下的資料判斷：確認視窗開著的期間，這位可能剛好被抽到。
    if (p && (p.s1PrizeId || p.s2PrizeId)) throw new AppError('這位已經有得獎紀錄，不能刪除');
    if (state.s1.step === 'PRIZE' && state.s1.currentId === person.id) throw new AppError('第一階段正輪到這位抽獎，現在不能刪除');
    tx.delete(ref('people', person.id));
    tx.delete(ref('guests', person.id));
    checkins.filter((c) => c.pid === person.id).forEach((c) => tx.delete(ref('checkins', c.id)));
  });
}

/** 刪除整份名單（彩排後或貼錯名單時用）。只要有任何抽獎結果就拒絕。 */
export async function deleteAllPeople({ people, checkins, state }) {
  if (state.s1.step !== 'OPENING' || people.some((p) => p.s1PrizeId || p.s2PrizeId)) {
    throw new AppError('還有抽獎結果，不能刪除名單。請先清除第一與第二階段的結果');
  }
  await commitChunks([
    ...people.flatMap((p) => [(b) => b.delete(ref('people', p.id)), (b) => b.delete(ref('guests', p.id))]),
    ...checkins.map((c) => (b) => b.delete(ref('checkins', c.id))),
  ]);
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
      // 被拒絕也可能是因為「已經報到過」（另一支手機或報到桌先完成）；再查一次，不要誤報 QR Code 失效。
      if (await hasCheckin(code, pid)) return 'already';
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
  // 離線時 SDK 會回傳空的快取結果而不是失敗，要自己分辨，否則會誤說「沒有名單」。
  if (s.metadata.fromCache) throw new Error('offline');
  return s.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/** 重新讀取一位來賓的公開資料（桌號可能在報到後才調整）。讀不到時回傳 null。 */
export async function getGuest(pid) {
  try {
    const s = await fb.getDoc(ref('guests', pid));
    return s.metadata.fromCache || !s.exists() ? null : { id: s.id, ...s.data() };
  } catch {
    return null;
  }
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

/** 分批寫入（每批最多 400 筆）。中途失敗時說清楚只完成一部分，這些動作都可以安全地重做一次。 */
async function commitChunks(ops) {
  return commitGroups(ops.map((op) => [op]));
}

/** 同一組的寫入保證在同一批，不會只成立一半。 */
async function commitGroups(groups) {
  let done = 0;
  let cur = [];
  const flush = async () => {
    if (!cur.length) return;
    const batch = fb.writeBatch(db);
    cur.forEach((op) => op(batch));
    try {
      await batch.commit();
    } catch (e) {
      if (!done) throw e;
      console.error(e);
      throw new AppError('只完成了一部分，請確認網路後再執行一次同樣的動作');
    }
    done += cur.length;
    cur = [];
  };
  for (const g of groups) {
    if (cur.length + g.length > 400) await flush();
    cur.push(...g);
  }
  await flush();
}

/**
 * 清除抽獎結果（彩排後使用）。名單與獎項保留，得獎者、報到、紀錄清空。
 * scope：{ s1, s2, checkins, log }。log 只刪測試模式期間產生的紀錄，正式紀錄一律保留。
 */
export async function clearResults(scope, data) {
  const people = new Map(data.people.map((p) => [p.id, p]));
  // 獎項與它的得獎者放在同一組：就算中途斷線，也不會出現「獎項已歸零、人卻還算得過獎」。
  const pairs = (prizes, prizeName, field, emptyPrize, emptyPerson, leftovers) => {
    const seen = new Set();
    const groups = prizes.filter((z) => z.status === 'drawn').map((z) => {
      const g = [(b) => b.update(ref(prizeName, z.id), emptyPrize)];
      const p = people.get(z.winnerId);
      if (p && p[field] === z.id) {
        seen.add(p.id);
        g.push((b) => b.update(ref('people', p.id), emptyPerson));
      }
      return g;
    });
    for (const p of data.people) {
      if (!seen.has(p.id) && leftovers(p)) groups.push([(b) => b.update(ref('people', p.id), emptyPerson)]);
    }
    return groups;
  };
  if (scope.s1) {
    await commitGroups([
      ...pairs(data.prizes1, 'prizes1', 's1PrizeId',
        { status: 'pending', winnerId: null, winnerName: null, drawnAt: null, drawnSeq: null, proxy: false },
        { s1PrizeId: null }, (p) => p.s1PrizeId),
      [(b) => b.set(stateRef(), { s1: { step: 'OPENING', currentId: null, currentName: '', pickedBy: '', opId: '', history: [] } }, { merge: true })],
    ]);
  }
  if (scope.s2) {
    await commitGroups([
      ...pairs(data.prizes2, 'prizes2', 's2PrizeId', S2_EMPTY, { s2PrizeId: null, left: false }, (p) => p.s2PrizeId || p.left),
      [(b) => b.set(stateRef(), { s2: { drawnCount: 0, history: [] } }, { merge: true })],
    ]);
  }
  if (scope.checkins) await commitChunks(data.checkins.map((c) => (b) => b.delete(ref('checkins', c.id))));
  if (scope.log) await commitChunks(data.log.filter((l) => l.test).map((l) => (b) => b.delete(ref('log', l.id))));
}

/** 刪除某一階段所有「尚未抽出」的獎項。 */
export async function deleteUndrawnPrizes(stage, prizes) {
  await commitChunks(prizes.filter((z) => z.status !== 'drawn').map((z) => (b) => b.delete(ref(prizeCol(stage), z.id))));
}
