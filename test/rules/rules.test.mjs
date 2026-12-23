// firestore.rules 的安全規則測試，以及「兩台裝置同時抽獎只會成立一筆」的驗證。
// 執行：npx firebase emulators:exec --only firestore,auth --project demo-raffle "node --test test/rules/rules.test.mjs"
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc,
  runTransaction, writeBatch, serverTimestamp, Timestamp,
} from 'firebase/firestore';
import { clearAll, ownerSet, ownerGet, ownerList, createUser, createAdmin } from '../helpers/emu.mjs';
import { makeClient, signIn, closeAll, resetData, denied, allowed, barrier } from './helpers.mjs';

const CODE = 'TESTCODE';
const PROTECTED = ['people', 'prizes1', 'prizes2', 'log'];
const selfData = (pid) => ({ pid, at: serverTimestamp(), by: 'self' });

let anon;   // 未登入（來賓手機）
let user;   // 已登入但不在 admins
let adm;    // 管理員
let adm2;   // 同一位管理員的第二台裝置
let admin;  // { uid, email, password }
let userUid;

before(async () => {
  await clearAll();
  admin = await createAdmin();
  userUid = await createUser('teacher@test.local', 'pass1234');
  anon = makeClient('anon');
  user = makeClient('user');
  adm = makeClient('admin');
  adm2 = makeClient('admin2');
  assert.equal(await signIn(user, 'teacher@test.local', 'pass1234'), userUid);
  assert.equal(await signIn(adm, admin.email, admin.password), admin.uid);
  assert.equal(await signIn(adm2, admin.email, admin.password), admin.uid);
});

after(closeAll);

const freshData = () => beforeEach(async () => {
  await resetData(admin, { code: CODE });
  await ownerSet('log/l001', { seq: 1, stage: 1, action: 'PICK_PERSON', personId: 'p001' });
});

/** 未登入與非管理員共用：受保護的資料讀不到也寫不進去。 */
function lockedOut(getClient, who) {
  for (const c of PROTECTED) {
    it(`${who}讀不到 ${c}（單筆與整個集合）`, async () => {
      const cl = getClient();
      const id = { people: 'p001', prizes1: 'a001', prizes2: 'b001', log: 'l001' }[c];
      await denied(getDoc(cl.doc(`${c}/${id}`)), `get ${c}/${id}`);
      await denied(getDocs(cl.col(c)), `list ${c}`);
    });
    it(`${who}不能寫入 ${c}`, async () => {
      const cl = getClient();
      const id = { people: 'p001', prizes1: 'a001', prizes2: 'b001', log: 'l001' }[c];
      await denied(setDoc(cl.doc(`${c}/hack`), { name: 'x', status: 'pending' }), `create ${c}`);
      await denied(addDoc(cl.col(c), { name: 'x' }), `add ${c}`);
      await denied(updateDoc(cl.doc(`${c}/${id}`), { winnerId: 'p001', s1: true }), `update ${c}`);
      await denied(deleteDoc(cl.doc(`${c}/${id}`)), `delete ${c}`);
      assert.equal(await ownerGet(`${c}/hack`), null);
      assert.notEqual(await ownerGet(`${c}/${id}`), null);
    });
  }

  it(`${who}讀不到 config/secret 與 config/state，也不能列出 config`, async () => {
    const cl = getClient();
    await denied(getDoc(cl.doc('config/secret')), 'get config/secret');
    await denied(getDoc(cl.doc('config/state')), 'get config/state');
    await denied(getDocs(cl.col('config')), 'list config');
  });

  it(`${who}不能寫入任何 config`, async () => {
    const cl = getClient();
    await denied(setDoc(cl.doc('config/public'), { checkinOpen: true }, { merge: true }), 'set config/public');
    await denied(updateDoc(cl.doc('config/public'), { titleZh: 'hacked' }), 'update config/public');
    await denied(deleteDoc(cl.doc('config/public')), 'delete config/public');
    await denied(setDoc(cl.doc('config/secret'), { checkinCode: 'x' }), 'set config/secret');
    await denied(setDoc(cl.doc('config/state'), { testMode: true }, { merge: true }), 'set config/state');
    assert.equal((await ownerGet('config/public')).titleZh, '測試抽獎');
    assert.equal((await ownerGet('config/secret')).checkinCode, CODE);
  });

  it(`${who}可以讀 config/public 與公開名單 guests`, async () => {
    const cl = getClient();
    const pub = await allowed(getDoc(cl.doc('config/public')), 'get config/public');
    assert.equal(pub.data().titleEn, 'Test Raffle');
    const list = await allowed(getDocs(cl.col('guests')), 'list guests');
    assert.equal(list.size, 3);
    const one = await allowed(getDoc(cl.doc('guests/p001')), 'get guests/p001');
    assert.deepEqual(Object.keys(one.data()).sort(), ['name', 'party', 'table']);
  });

  it(`${who}不能寫入 guests`, async () => {
    const cl = getClient();
    await denied(setDoc(cl.doc('guests/p999'), { name: 'Fake', table: 'A', party: 1 }), 'create guests');
    await denied(updateDoc(cl.doc('guests/p001'), { table: 'Z' }), 'update guests');
    await denied(deleteDoc(cl.doc('guests/p001')), 'delete guests');
    assert.equal(await ownerGet('guests/p999'), null);
  });

  it(`${who}不能列出、修改或刪除 checkins，也不能以報到桌名義報到`, async () => {
    const cl = getClient();
    await ownerSet(`checkins/${CODE}_p002`, { pid: 'p002', at: new Date(), by: 'desk' });
    await denied(getDocs(cl.col('checkins')), 'list checkins');
    await denied(updateDoc(cl.doc(`checkins/${CODE}_p002`), { by: 'self' }), 'update checkin');
    await denied(deleteDoc(cl.doc(`checkins/${CODE}_p002`)), 'delete checkin');
    await denied(setDoc(cl.doc(`checkins/${CODE}_p001`), { pid: 'p001', at: serverTimestamp(), by: 'desk' }), 'desk checkin');
    await denied(setDoc(cl.doc('checkins/desk_p001'), { pid: 'p001', at: serverTimestamp(), by: 'desk' }), 'desk checkin (desk_ id)');
    assert.equal((await ownerList('checkins')).length, 1);
  });
}

describe('未登入（來賓）', () => {
  freshData();
  lockedOut(() => anon, '未登入者');

  it('未登入者讀不到 admins', async () => {
    await denied(getDoc(anon.doc(`admins/${admin.uid}`)), 'get admins');
    await denied(getDocs(anon.col('admins')), 'list admins');
    await denied(setDoc(anon.doc('admins/someone'), { email: 'x@x' }), 'create admins');
  });
});

describe('自助報到（未登入）', () => {
  freshData();
  const id = `${CODE}_p001`;

  it('報到碼正確、報到開放、名單上有這個人：成功', async () => {
    await allowed(setDoc(anon.doc(`checkins/${id}`), selfData('p001')), 'self checkin');
    const saved = await ownerGet(`checkins/${id}`);
    assert.equal(saved.pid, 'p001');
    assert.equal(saved.by, 'self');
    // at 必須是伺服器時間，不是手機時間。
    assert.ok(Math.abs(Date.parse(saved.at) - Date.now()) < 60_000, `at = ${saved.at}`);
    assert.deepEqual(Object.keys(saved).sort(), ['at', 'by', 'pid']);
  });

  it('已登入但不是管理員的人，走的是同一條自助報到規則', async () => {
    await allowed(setDoc(user.doc(`checkins/${CODE}_p002`), selfData('p002')), 'self checkin by signed-in user');
    await denied(setDoc(user.doc('checkins/WRONG_p003'), selfData('p003')), 'wrong code by signed-in user');
  });

  it('文件 ID 的報到碼錯誤：失敗', async () => {
    await denied(setDoc(anon.doc('checkins/WRONGCODE_p001'), selfData('p001')), 'wrong code');
    await denied(setDoc(anon.doc('checkins/_p001'), selfData('p001')), 'empty code');
    await denied(setDoc(anon.doc('checkins/p001'), selfData('p001')), 'no code');
    await denied(setDoc(anon.doc(`checkins/${CODE.toLowerCase()}_p001`), selfData('p001')), 'lowercase code');
    await denied(setDoc(anon.doc(`checkins/${CODE}_p001x`), selfData('p001')), 'id suffix mismatch');
    await denied(addDoc(anon.col('checkins'), selfData('p001')), 'auto id');
    assert.equal((await ownerList('checkins')).length, 0);
  });

  it('文件 ID 上的人與 pid 欄位不一致：失敗', async () => {
    await denied(setDoc(anon.doc(`checkins/${CODE}_p001`), selfData('p002')), 'pid mismatch');
  });

  it('報到未開放（checkinOpen == false）：失敗', async () => {
    await ownerSet('config/public', { titleZh: '測試抽獎', checkinOpen: false });
    await denied(setDoc(anon.doc(`checkins/${id}`), selfData('p001')), 'checkin closed');
    assert.equal(await ownerGet(`checkins/${id}`), null);
  });

  it('config/public 沒有 checkinOpen 欄位，或整份不存在：失敗', async () => {
    await ownerSet('config/public', { titleZh: '測試抽獎' });
    await denied(setDoc(anon.doc(`checkins/${id}`), selfData('p001')), 'checkinOpen missing');
    await ownerSet('config/public', { checkinOpen: 'true' });
    await denied(setDoc(anon.doc(`checkins/${id}`), selfData('p001')), 'checkinOpen is a string');
  });

  it('config/secret 不存在或沒有報到碼欄位：失敗', async () => {
    await ownerSet('config/secret', { other: 1 });
    await denied(setDoc(anon.doc('checkins/_p001'), selfData('p001')), 'no checkinCode field, empty prefix');
    await denied(setDoc(anon.doc('checkins/undefined_p001'), selfData('p001')), 'no checkinCode field');
    await denied(setDoc(anon.doc('checkins/null_p001'), selfData('p001')), 'no checkinCode field (null)');
  });

  it('pid 不在 guests 名單上：失敗', async () => {
    await denied(setDoc(anon.doc(`checkins/${CODE}_p999`), selfData('p999')), 'unknown pid');
    // people 裡有、但沒有參加尾牙（guests 沒有）的人也不行。
    await ownerSet('people/p777', { name: 'No Party', s1: true, s2: false, party: false });
    await denied(setDoc(anon.doc(`checkins/${CODE}_p777`), selfData('p777')), 'person without guest doc');
  });

  it('多帶一個欄位：失敗', async () => {
    await denied(setDoc(anon.doc(`checkins/${id}`), { ...selfData('p001'), table: 'A' }), 'extra field');
    await denied(setDoc(anon.doc(`checkins/${id}`), { ...selfData('p001'), admin: true }), 'extra field admin');
  });

  it('少一個欄位：失敗', async () => {
    await denied(setDoc(anon.doc(`checkins/${id}`), { pid: 'p001', at: serverTimestamp() }), 'missing by');
    await denied(setDoc(anon.doc(`checkins/${id}`), { pid: 'p001', by: 'self' }), 'missing at');
    await denied(setDoc(anon.doc(`checkins/${id}`), { at: serverTimestamp(), by: 'self' }), 'missing pid');
  });

  it("by: 'desk'（冒充報到桌）：失敗", async () => {
    await denied(setDoc(anon.doc(`checkins/${id}`), { pid: 'p001', at: serverTimestamp(), by: 'desk' }), 'by desk');
    await denied(setDoc(anon.doc(`checkins/${id}`), { pid: 'p001', at: serverTimestamp(), by: 'admin' }), 'by admin');
  });

  it('pid 不是字串：失敗', async () => {
    await ownerSet('guests/123', { name: 'Num', table: 'A', party: 1 });
    await denied(setDoc(anon.doc(`checkins/${CODE}_123`), { pid: 123, at: serverTimestamp(), by: 'self' }), 'numeric pid');
  });

  it('自己指定時間而不是 serverTimestamp：失敗', async () => {
    const fixed = Timestamp.fromDate(new Date('2027-01-29T10:00:00Z'));
    await denied(setDoc(anon.doc(`checkins/${id}`), { pid: 'p001', at: fixed, by: 'self' }), 'fixed timestamp');
    await denied(setDoc(anon.doc(`checkins/${id}`), { pid: 'p001', at: Timestamp.now(), by: 'self' }), 'client now');
    await denied(setDoc(anon.doc(`checkins/${id}`), { pid: 'p001', at: new Date(), by: 'self' }), 'client Date');
    await denied(setDoc(anon.doc(`checkins/${id}`), { pid: 'p001', at: 'now', by: 'self' }), 'string time');
  });

  it('同一份文件再寫一次（變成 update）：失敗，原本的報到時間不會被蓋掉', async () => {
    await allowed(setDoc(anon.doc(`checkins/${id}`), selfData('p001')), 'first checkin');
    const first = await ownerGet(`checkins/${id}`);
    await denied(setDoc(anon.doc(`checkins/${id}`), selfData('p001')), 'second create');
    // 換一台手機（沒有本機快取）結果也一樣。
    await denied(setDoc(user.doc(`checkins/${id}`), selfData('p001')), 'second create from another client');
    await denied(setDoc(anon.doc(`checkins/${id}`), selfData('p001'), { merge: true }), 'merge');
    assert.deepEqual(await ownerGet(`checkins/${id}`), first);
  });

  it('修改與刪除報到紀錄：失敗', async () => {
    await allowed(setDoc(anon.doc(`checkins/${id}`), selfData('p001')), 'first checkin');
    await denied(updateDoc(anon.doc(`checkins/${id}`), { by: 'desk' }), 'update');
    await denied(updateDoc(anon.doc(`checkins/${id}`), { at: serverTimestamp() }), 'update at');
    await denied(deleteDoc(anon.doc(`checkins/${id}`)), 'delete');
    assert.equal((await ownerGet(`checkins/${id}`)).by, 'self');
  });

  it('知道完整文件 ID 就能單筆讀取（用來顯示「已報到」），但不能列出', async () => {
    const none = await allowed(getDoc(anon.doc(`checkins/${id}`)), 'get before checkin');
    assert.equal(none.exists(), false);
    await allowed(setDoc(anon.doc(`checkins/${id}`), selfData('p001')), 'checkin');
    const got = await allowed(getDoc(anon.doc(`checkins/${id}`)), 'get after checkin');
    assert.equal(got.exists(), true);
    assert.equal(got.data().pid, 'p001');
    await denied(getDocs(anon.col('checkins')), 'list checkins');
  });

  it('報到碼不對的文件 ID 讀不到（包含沒有報到碼時報到桌用的 desk_ 開頭）', async () => {
    await ownerSet('checkins/desk_p001', { pid: 'p001', by: 'desk' });
    await denied(getDoc(anon.doc('checkins/desk_p001')), 'get desk_ checkin');
    await denied(getDoc(anon.doc('checkins/WRONG_p001')), 'get wrong code');
  });

  // 報到碼若是空字串，'_p001' 這種不含報到碼的 ID 就會通過，等於不用掃 QR 也能報到。
  it('報到碼被設成空字串時，不應該讓沒有報到碼的人報到', async () => {
    await ownerSet('config/secret', { checkinCode: '' });
    await denied(setDoc(anon.doc('checkins/_p001'), selfData('p001')), 'empty checkinCode');
  });
});

describe('已登入但不是管理員', () => {
  freshData();
  lockedOut(() => user, '非管理員');

  it('可以查自己是不是管理員（查無資料，但不是權限錯誤）', async () => {
    const snap = await allowed(getDoc(user.doc(`admins/${userUid}`)), 'get own admins doc');
    assert.equal(snap.exists(), false);
  });

  it('不能查別人是不是管理員，也不能列出 admins', async () => {
    await denied(getDoc(user.doc(`admins/${admin.uid}`)), 'get other admins doc');
    await denied(getDocs(user.col('admins')), 'list admins');
  });

  it('不能把自己加進 admins', async () => {
    await denied(setDoc(user.doc(`admins/${userUid}`), { email: 'teacher@test.local' }), 'self-promote');
    await denied(setDoc(user.doc('admins/other'), { email: 'x@x' }), 'create other admin');
    await denied(deleteDoc(user.doc(`admins/${admin.uid}`)), 'delete admin');
    assert.equal(await ownerGet(`admins/${userUid}`), null);
    assert.notEqual(await ownerGet(`admins/${admin.uid}`), null);
  });

  it('不能用 transaction 抽獎', async () => {
    await denied(runTransaction(user.db, async (tx) => {
      tx.update(user.doc('prizes2/b001'), { status: 'drawn', winnerId: 'p001' });
      tx.set(user.doc('config/state'), { seq: 1 }, { merge: true });
    }), 'non-admin transaction');
    assert.equal((await ownerGet('prizes2/b001')).status, 'pending');
  });
});

describe('管理員', () => {
  freshData();

  it('可以讀 people、prizes1、prizes2、guests、log 與所有 config', async () => {
    for (const c of ['people', 'prizes1', 'prizes2', 'guests', 'log', 'config', 'checkins']) {
      await allowed(getDocs(adm.col(c)), `list ${c}`);
    }
    assert.equal((await allowed(getDocs(adm.col('people')), 'list people')).size, 3);
    assert.equal((await allowed(getDoc(adm.doc('people/p001')), 'get person')).data().name, 'Teacher 1');
    assert.equal((await allowed(getDoc(adm.doc('prizes1/a001')), 'get prize1')).data().status, 'pending');
    assert.equal((await allowed(getDoc(adm.doc('prizes2/b001')), 'get prize2')).data().amount, 6000);
    assert.equal((await allowed(getDoc(adm.doc('config/public')), 'get public')).data().checkinOpen, true);
    assert.equal((await allowed(getDoc(adm.doc('config/secret')), 'get secret')).data().checkinCode, CODE);
    assert.equal((await allowed(getDoc(adm.doc('config/state')), 'get state')).data().testMode, true);
  });

  for (const [c, id] of [['people', 'p001'], ['prizes1', 'a001'], ['prizes2', 'b001'], ['guests', 'p001']]) {
    it(`可以新增、修改、刪除 ${c}`, async () => {
      await allowed(setDoc(adm.doc(`${c}/new1`), { name: 'New', nameZh: '新', status: 'pending', createdAt: serverTimestamp() }), `create ${c}`);
      await allowed(addDoc(adm.col(c), { name: 'Auto' }), `add ${c}`);
      await allowed(updateDoc(adm.doc(`${c}/${id}`), { note: 'edited' }), `update ${c}`);
      assert.equal((await ownerGet(`${c}/${id}`)).note, 'edited');
      await allowed(deleteDoc(adm.doc(`${c}/new1`)), `delete ${c}`);
      assert.equal(await ownerGet(`${c}/new1`), null);
    });
  }

  it('可以寫入 config/public、config/secret、config/state', async () => {
    await allowed(setDoc(adm.doc('config/public'), { checkinOpen: false, opener: '校長' }, { merge: true }), 'set public');
    await allowed(setDoc(adm.doc('config/secret'), { checkinCode: 'NEWCODE1' }, { merge: true }), 'set secret');
    await allowed(setDoc(adm.doc('config/state'), { testMode: false }, { merge: true }), 'set state');
    assert.equal((await ownerGet('config/public')).opener, '校長');
    assert.equal((await ownerGet('config/public')).titleZh, '測試抽獎');
    assert.equal((await ownerGet('config/secret')).checkinCode, 'NEWCODE1');
    assert.equal((await ownerGet('config/state')).testMode, false);
  });

  it('管理員關閉報到後，來賓立刻不能報到；換報到碼後舊碼失效', async () => {
    await allowed(setDoc(adm.doc('config/public'), { checkinOpen: false }, { merge: true }), 'close');
    await denied(setDoc(anon.doc(`checkins/${CODE}_p001`), selfData('p001')), 'checkin after close');
    await allowed(setDoc(adm.doc('config/public'), { checkinOpen: true }, { merge: true }), 'open');
    await allowed(setDoc(adm.doc('config/secret'), { checkinCode: 'NEWCODE1' }, { merge: true }), 'rotate code');
    await denied(setDoc(anon.doc(`checkins/${CODE}_p001`), selfData('p001')), 'old code');
    await allowed(setDoc(anon.doc('checkins/NEWCODE1_p001'), selfData('p001')), 'new code');
  });

  it("可以用 by: 'desk' 代為報到，也可以列出、重寫與刪除報到紀錄", async () => {
    // 與 store.js deskCheckin 相同：有報到碼用報到碼，沒有就用 desk。
    await allowed(setDoc(adm.doc(`checkins/${CODE}_p001`), { pid: 'p001', at: serverTimestamp(), by: 'desk' }), 'desk checkin');
    await allowed(setDoc(adm.doc('checkins/desk_p002'), { pid: 'p002', at: serverTimestamp(), by: 'desk' }), 'desk checkin without code');
    await allowed(setDoc(adm.doc(`checkins/${CODE}_p001`), { pid: 'p001', at: serverTimestamp(), by: 'desk' }), 'desk checkin again (update)');
    const list = await allowed(getDocs(adm.col('checkins')), 'list checkins');
    assert.deepEqual(list.docs.map((d) => d.id).sort(), [`${CODE}_p001`, 'desk_p002']);
    await allowed(deleteDoc(adm.doc(`checkins/${CODE}_p001`)), 'delete checkin');
    assert.equal(await ownerGet(`checkins/${CODE}_p001`), null);
    // 取消誤點之後，來賓還可以自己再報到一次。
    await allowed(setDoc(anon.doc(`checkins/${CODE}_p001`), selfData('p001')), 'self checkin after desk undo');
  });

  it('報到關閉時，報到桌仍然可以代為報到', async () => {
    await ownerSet('config/public', { checkinOpen: false });
    await allowed(setDoc(adm.doc(`checkins/${CODE}_p003`), { pid: 'p003', at: serverTimestamp(), by: 'desk' }), 'desk checkin while closed');
  });

  it('可以新增與讀取 log', async () => {
    const ref = await allowed(addDoc(adm.col('log'), { at: serverTimestamp(), seq: 2, stage: 2, action: 'DRAW', personId: 'p001' }), 'add log');
    const snap = await allowed(getDoc(ref), 'get log');
    assert.equal(snap.data().action, 'DRAW');
    assert.equal((await allowed(getDocs(adm.col('log')), 'list log')).size, 2);
  });

  it('不能修改 log（即使是管理員、即使在測試模式）', async () => {
    await denied(updateDoc(adm.doc('log/l001'), { personId: 'p002' }), 'update log');
    await denied(setDoc(adm.doc('log/l001'), { seq: 1, action: 'FAKE' }), 'overwrite log');
    await denied(setDoc(adm.doc('log/l001'), { note: 'x' }, { merge: true }), 'merge log');
    assert.equal((await ownerGet('log/l001')).personId, 'p001');
    assert.equal((await ownerGet('log/l001')).action, 'PICK_PERSON');
  });

  it('testMode == true 時可以刪除 log', async () => {
    await ownerSet('config/state', { seq: 0, testMode: true });
    await allowed(deleteDoc(adm.doc('log/l001')), 'delete log in test mode');
    assert.equal(await ownerGet('log/l001'), null);
  });

  it('testMode == false 時不能刪除 log', async () => {
    await ownerSet('config/state', { seq: 0, testMode: false });
    await denied(deleteDoc(adm.doc('log/l001')), 'delete log outside test mode');
    assert.notEqual(await ownerGet('log/l001'), null);
  });

  it('config/state 沒有 testMode 欄位或不存在時不能刪除 log', async () => {
    await ownerSet('config/state', { seq: 0 });
    await denied(deleteDoc(adm.doc('log/l001')), 'delete log, testMode missing');
    await ownerSet('config/state', { seq: 0, testMode: 'true' });
    await denied(deleteDoc(adm.doc('log/l001')), 'delete log, testMode is a string');
    await allowed(deleteDoc(adm.doc('config/state')), 'delete config/state');
    await denied(deleteDoc(adm.doc('log/l001')), 'delete log, config/state missing');
    assert.notEqual(await ownerGet('log/l001'), null);
  });

  it('非測試模式下，含有刪除 log 的批次會整批失敗，其他寫入也不會生效', async () => {
    await ownerSet('config/state', { seq: 0, testMode: false });
    const batch = writeBatch(adm.db);
    batch.update(adm.doc('prizes1/a001'), { status: 'hold' });
    batch.delete(adm.doc('log/l001'));
    await denied(batch.commit(), 'batch with log delete');
    assert.equal((await ownerGet('prizes1/a001')).status, 'pending');
    assert.notEqual(await ownerGet('log/l001'), null);
  });

  it('不能寫入 admins（只能在 Firebase 主控台改），也不能列出', async () => {
    await denied(setDoc(adm.doc(`admins/${userUid}`), { email: 'teacher@test.local' }), 'create admin');
    await denied(updateDoc(adm.doc(`admins/${admin.uid}`), { email: 'x@x' }), 'update own admin doc');
    await denied(deleteDoc(adm.doc(`admins/${admin.uid}`)), 'delete own admin doc');
    await denied(getDocs(adm.col('admins')), 'list admins');
    await denied(getDoc(adm.doc(`admins/${userUid}`)), 'get other admins doc');
    const own = await allowed(getDoc(adm.doc(`admins/${admin.uid}`)), 'get own admins doc');
    assert.equal(own.exists(), true);
    assert.equal(await ownerGet(`admins/${userUid}`), null);
  });

  it('從 admins 移除後立刻失去權限', async () => {
    await allowed(getDoc(adm.doc('people/p001')), 'before removal');
    // 用略過規則的方式把 admins 文件換成別人的，模擬在主控台移除。
    await resetData({ uid: 'someone-else', email: 'x@x' }, { code: CODE });
    await denied(getDoc(adm.doc('people/p001')), 'read after removal');
    await denied(updateDoc(adm.doc('prizes2/b001'), { status: 'drawn' }), 'write after removal');
  });

  it('一筆 transaction 同時更新獎項、人員、config/state 並新增 log：成功', async () => {
    const logRef = await allowed(runTransaction(adm.db, async (tx) => {
      const st = await tx.get(adm.doc('config/state'));
      const z = await tx.get(adm.doc('prizes1/a001'));
      const p = await tx.get(adm.doc('people/p001'));
      assert.equal(z.data().status, 'pending');
      const seq = (st.data().seq || 0) + 1;
      tx.update(adm.doc('prizes1/a001'), { status: 'drawn', winnerId: 'p001', winnerName: p.data().name, drawnAt: serverTimestamp(), drawnSeq: 1, proxy: false });
      tx.update(adm.doc('people/p001'), { s1PrizeId: 'a001' });
      tx.set(adm.doc('config/state'), { seq, s1: { step: 'PERSON', currentId: 'p001', history: [{ t: 'prize', id: 'p001', prizeId: 'a001' }] } }, { merge: true });
      const l = adm.doc(`log/tx-${seq}`);
      tx.set(l, { at: serverTimestamp(), seq, stage: 1, action: 'PICK_PRIZE', personId: 'p001', prizeId: 'a001' });
      return l;
    }), 'admin transaction');
    const z = await ownerGet('prizes1/a001');
    assert.equal(z.status, 'drawn');
    assert.equal(z.winnerId, 'p001');
    assert.ok(z.drawnAt);
    assert.equal((await ownerGet('people/p001')).s1PrizeId, 'a001');
    const st = await ownerGet('config/state');
    assert.equal(st.seq, 1);
    assert.equal(st.testMode, true, 'merge 不應該洗掉 testMode');
    assert.equal(st.s1.step, 'PERSON');
    assert.equal((await ownerGet(`log/${logRef.id}`)).action, 'PICK_PRIZE');
  });
});

// ---------- 同時抽獎 ----------
// 與 js/store.js s2Draw 相同的做法：transaction 內讀 config/state、獎項、得獎者，
// 確認獎項仍是 pending、得獎者仍可抽，再一次寫入。兩台裝置同時按，只會成立一筆。

class DrawConflict extends Error {
  constructor(what) {
    super('conflict: ' + what);
    this.what = what;
  }
}

function drawTx(client, { prizeId, winnerId, gate }) {
  let attempts = 0;
  return runTransaction(client.db, async (tx) => {
    attempts++;
    const stSnap = await tx.get(client.doc('config/state'));
    const zSnap = await tx.get(client.doc(`prizes2/${prizeId}`));
    const pSnap = await tx.get(client.doc(`people/${winnerId}`));
    // 第一次嘗試時等對方也讀完，兩邊手上都是「還沒抽」的舊資料才往下寫。
    if (gate && attempts === 1) await gate.arrive();
    const state = stSnap.data() || {};
    const z = zSnap.data();
    const p = pSnap.data();
    if (!z || z.status !== 'pending' || z.winnerId) throw new DrawConflict('prize');
    if (!p || !p.s2 || p.left || p.s2PrizeId) throw new DrawConflict('person');
    const seq = (state.seq || 0) + 1;
    const s2 = state.s2 || {};
    tx.update(client.doc(`prizes2/${prizeId}`), {
      status: 'drawn', winnerId, winnerName: p.name, winnerTable: p.table || '', drawnAt: serverTimestamp(), drawnSeq: (s2.drawnCount || 0) + 1,
    });
    tx.update(client.doc(`people/${winnerId}`), { s2PrizeId: prizeId });
    tx.set(client.doc('config/state'), {
      seq, s2: { drawnCount: (s2.drawnCount || 0) + 1, history: [...(s2.history || []), { items: [{ prizeId, winnerId }] }] },
    }, { merge: true });
    tx.set(client.doc(`log/${client.name}-${prizeId}-${winnerId}-${attempts}`), {
      at: serverTimestamp(), seq, stage: 2, action: 'DRAW', personId: winnerId, prizeId,
    });
    return winnerId;
  }).then(
    (value) => ({ ok: true, value, attempts, client: client.name }),
    (error) => ({ ok: false, error, attempts, client: client.name }),
  );
}

/** 輸的那一邊只能是：重試後看到資料已變而自己放棄，或被伺服器判定衝突。 */
function assertLostCleanly(r, what) {
  assert.equal(r.ok, false);
  if (r.error instanceof DrawConflict) {
    assert.equal(r.error.what, what);
  } else {
    assert.ok(['aborted', 'failed-precondition'].includes(r.error.code), `非預期的錯誤：${r.error.code || r.error.message}`);
  }
}

describe('兩台裝置同時抽獎（mirrors store.js s2Draw）', () => {
  freshData();

  const onePrize = async (id) => ownerSet(`prizes2/${id}`, {
    sponsor: '董事長', nameZh: '加碼紅包', nameEn: 'Bonus', amount: 2000, status: 'pending', order: 0, winnerId: null, winnerName: null, drawnAt: null,
  });

  it('同一個獎、兩邊各抽出不同的人：只有一位得獎', async () => {
    await onePrize('race');
    const gate = barrier(2);
    const results = await Promise.all([
      drawTx(adm, { prizeId: 'race', winnerId: 'p001', gate }),
      drawTx(adm2, { prizeId: 'race', winnerId: 'p002', gate }),
    ]);
    assert.equal(gate.arrived, 2, '兩筆 transaction 應該都先讀到尚未抽出的獎項');
    const won = results.filter((r) => r.ok);
    const lost = results.filter((r) => !r.ok);
    assert.equal(won.length, 1, `應該恰好一筆成立：${JSON.stringify(results.map((r) => [r.client, r.ok, r.attempts, r.error && (r.error.code || r.error.message)]))}`);
    assertLostCleanly(lost[0], 'prize');
    // 輸的那一邊第一次提交被擋下、重試時才看到獎項已抽出。
    if (lost[0].error instanceof DrawConflict) assert.ok(lost[0].attempts >= 2, `attempts = ${lost[0].attempts}`);

    const z = await ownerGet('prizes2/race');
    assert.equal(z.status, 'drawn');
    assert.equal(z.winnerId, won[0].value);
    const people = await ownerList('people');
    assert.deepEqual(people.filter((p) => p.s2PrizeId).map((p) => p.id), [won[0].value]);
    assert.equal(people.find((p) => p.id === won[0].value).s2PrizeId, 'race');
    const st = await ownerGet('config/state');
    assert.equal(st.seq, 1);
    assert.equal(st.s2.drawnCount, 1);
    assert.equal(st.s2.history.length, 1);
    const draws = (await ownerList('log')).filter((l) => l.action === 'DRAW');
    assert.equal(draws.length, 1, '失敗的那一筆不應該留下紀錄');
    assert.equal(draws[0].personId, won[0].value);
  });

  it('兩個不同的獎、兩邊剛好抽到同一個人：這個人只會拿到一個獎', async () => {
    await onePrize('r1');
    await onePrize('r2');
    const gate = barrier(2);
    const results = await Promise.all([
      drawTx(adm, { prizeId: 'r1', winnerId: 'p001', gate }),
      drawTx(adm2, { prizeId: 'r2', winnerId: 'p001', gate }),
    ]);
    const won = results.filter((r) => r.ok);
    const lost = results.filter((r) => !r.ok);
    assert.equal(won.length, 1);
    assertLostCleanly(lost[0], 'person');
    const [r1, r2] = [await ownerGet('prizes2/r1'), await ownerGet('prizes2/r2')];
    const drawn = [['r1', r1], ['r2', r2]].filter(([, z]) => z.status === 'drawn');
    assert.equal(drawn.length, 1);
    assert.equal(drawn[0][1].winnerId, 'p001');
    assert.equal((await ownerGet('people/p001')).s2PrizeId, drawn[0][0]);
    assert.equal((await ownerGet('config/state')).seq, 1);
  });

  it('兩個不同的獎、不同的人：因為都會改 config/state，會自動重試，兩筆都成立且序號不重複', async () => {
    await onePrize('r1');
    await onePrize('r2');
    const gate = barrier(2);
    const results = await Promise.all([
      drawTx(adm, { prizeId: 'r1', winnerId: 'p001', gate }),
      drawTx(adm2, { prizeId: 'r2', winnerId: 'p002', gate }),
    ]);
    assert.deepEqual(results.map((r) => r.ok), [true, true], JSON.stringify(results.map((r) => r.error && (r.error.code || r.error.message))));
    assert.ok(results.some((r) => r.attempts >= 2), '其中一筆應該重試過');
    const st = await ownerGet('config/state');
    assert.equal(st.seq, 2);
    assert.equal(st.s2.drawnCount, 2);
    assert.equal(st.s2.history.length, 2);
    const seqs = [(await ownerGet('prizes2/r1')).drawnSeq, (await ownerGet('prizes2/r2')).drawnSeq].sort();
    assert.deepEqual(seqs, [1, 2]);
    const logSeqs = (await ownerList('log')).filter((l) => l.action === 'DRAW').map((l) => l.seq).sort();
    assert.deepEqual(logSeqs, [1, 2]);
  });

  it('不加任何協調、連續五輪同時按：每一輪都恰好一位得獎', async () => {
    const ROUNDS = 5; // 輸的一方重試前會等約一秒，輪數太多測試會很慢。
    for (let round = 0; round < ROUNDS; round++) {
      const id = `free${round}`;
      await onePrize(id);
      await ownerSet('people/p001', { name: 'Teacher 1', s2: true, left: false, table: 'A', s2PrizeId: null });
      await ownerSet('people/p002', { name: 'Teacher 2', s2: true, left: false, table: 'B', s2PrizeId: null });
      const results = await Promise.all([
        drawTx(adm, { prizeId: id, winnerId: 'p001' }),
        drawTx(adm2, { prizeId: id, winnerId: 'p002' }),
      ]);
      const won = results.filter((r) => r.ok);
      assert.equal(won.length, 1, `第 ${round + 1} 輪應該恰好一筆成立`);
      assertLostCleanly(results.find((r) => !r.ok), 'prize');
      const z = await ownerGet(`prizes2/${id}`);
      assert.equal(z.winnerId, won[0].value);
      const holders = (await ownerList('people')).filter((p) => p.s2PrizeId === id).map((p) => p.id);
      assert.deepEqual(holders, [won[0].value]);
    }
    assert.equal((await ownerGet('config/state')).seq, ROUNDS);
    assert.equal((await ownerList('log')).filter((l) => l.action === 'DRAW').length, ROUNDS);
  });
});
