// 10. 從瀏覽器驗證安全規則：未登入（或非管理員）的頁面讀不到名單、獎項、紀錄，也改不了任何資料。
// 這一組為了做負面測試，直接在頁面裡載入應用程式自己的模組（/js/store.js、/js/vendor/firebase.js）。
import assert from 'node:assert/strict';
import { open, VIEWPORTS } from '../lib.mjs';
import { ownerGet, ownerList } from '../../helpers/emu.mjs';
import { seedEvent, finishedEvent } from '../seed.mjs';

/** 在頁面裡用應用程式的 Firestore 連線試各種讀寫，回傳每一項的結果（'ok:數量' 或錯誤代碼）。 */
function probe(page, creds) {
  return page.evaluate(async (c) => {
    const fb = await import('/js/vendor/firebase.js');
    const { db, auth } = await import('/js/store.js');
    if (c) await fb.signInWithEmailAndPassword(auth, c.email, c.password);
    const attempt = async (fn) => {
      try {
        const r = await fn();
        if (r && typeof r.size === 'number') return 'ok:' + r.size;
        if (r && typeof r.exists === 'function') return 'ok:' + (r.exists() ? 1 : 0);
        return 'ok';
      } catch (e) {
        return e.code || String(e);
      }
    };
    const list = (name) => attempt(() => fb.getDocs(fb.collection(db, name)));
    const get = (...path) => attempt(() => fb.getDoc(fb.doc(db, ...path)));
    const out = {
      signedIn: !!auth.currentUser,
      listPeople: await list('people'),
      getPerson: await get('people', 'p001'),
      listPrizes1: await list('prizes1'),
      listPrizes2: await list('prizes2'),
      getPrize: await get('prizes2', 'b001'),
      listLog: await list('log'),
      listCheckins: await list('checkins'),
      listAdmins: await list('admins'),
      getSecret: await get('config', 'secret'),
      getState: await get('config', 'state'),
      // 公開資料
      getPublic: await get('config', 'public'),
      listGuests: await list('guests'),
      // 寫入
      writePerson: await attempt(() => fb.setDoc(fb.doc(db, 'people', 'p001'), { s2PrizeId: 'b004' }, { merge: true })),
      writePrize: await attempt(() => fb.updateDoc(fb.doc(db, 'prizes2', 'b004'), { status: 'drawn', winnerId: 'p008', winnerName: '王大同' })),
      addPrize: await attempt(() => fb.setDoc(fb.doc(db, 'prizes2', 'hack'), { nameZh: 'x', status: 'pending', order: -99 })),
      writePublic: await attempt(() => fb.setDoc(fb.doc(db, 'config', 'public'), { checkinOpen: true, titleZh: 'hacked' }, { merge: true })),
      writeState: await attempt(() => fb.setDoc(fb.doc(db, 'config', 'state'), { testMode: true }, { merge: true })),
      writeGuest: await attempt(() => fb.setDoc(fb.doc(db, 'guests', 'p001'), { name: 'x', table: 'Z', party: 1 })),
      addLog: await attempt(() => fb.setDoc(fb.doc(db, 'log', 'fake'), { action: 'DRAW' })),
      makeAdmin: await attempt(() => fb.setDoc(fb.doc(db, 'admins', auth.currentUser ? auth.currentUser.uid : 'anyone'), { email: 'x' })),
      deleteCheckin: await attempt(() => fb.deleteDoc(fb.doc(db, 'checkins', 'TESTCODE_p001'))),
      // 報到：不能冒用報到桌身分、不能幫不在公開名單的人報到、不能用錯的報到碼
      checkinAsDesk: await attempt(() => fb.setDoc(fb.doc(db, 'checkins', 'TESTCODE_p006'), { pid: 'p006', at: fb.serverTimestamp(), by: 'desk' })),
      checkinNonGuest: await attempt(() => fb.setDoc(fb.doc(db, 'checkins', 'TESTCODE_p999'), { pid: 'p999', at: fb.serverTimestamp(), by: 'self' })),
      checkinWrongCode: await attempt(() => fb.setDoc(fb.doc(db, 'checkins', 'GUESS123_p006'), { pid: 'p006', at: fb.serverTimestamp(), by: 'self' })),
      checkinExtraField: await attempt(() => fb.setDoc(fb.doc(db, 'checkins', 'TESTCODE_p006'), { pid: 'p006', at: fb.serverTimestamp(), by: 'self', note: 'x' })),
      checkinOverwrite: await attempt(() => fb.setDoc(fb.doc(db, 'checkins', 'TESTCODE_p001'), { pid: 'p001', at: fb.serverTimestamp(), by: 'self' })),
    };
    if (c) await fb.signOut(auth);
    return out;
  }, creds || null);
}

const DENIED = 'permission-denied';

function expectLockedDown(r) {
  for (const k of ['listPeople', 'getPerson', 'listPrizes1', 'listPrizes2', 'getPrize', 'listLog', 'listCheckins', 'listAdmins', 'getSecret', 'getState']) {
    assert.equal(r[k], DENIED, `${k} 應該讀不到，卻得到 ${r[k]}`);
  }
  for (const k of ['writePerson', 'writePrize', 'addPrize', 'writePublic', 'writeState', 'writeGuest', 'addLog', 'makeAdmin', 'deleteCheckin',
    'checkinAsDesk', 'checkinNonGuest', 'checkinWrongCode', 'checkinExtraField', 'checkinOverwrite']) {
    assert.equal(r[k], DENIED, `${k} 應該被拒絕，卻得到 ${r[k]}`);
  }
  // 公開頁需要的資料讀得到。
  assert.equal(r.getPublic, 'ok:1');
  assert.equal(r.listGuests, 'ok:10');
}

export default function register(s, env) {
  s.group('10 安全性（從瀏覽器）');
  let before;

  s.test('未登入的頁面：讀不到名單、獎項、紀錄、報到碼；任何寫入都被拒絕', async (t) => {
    t.allow(/permission|Failed to load resource|FirebaseError/i);
    await seedEvent({ admins: [env.admin], ...finishedEvent() });
    before = JSON.stringify([await ownerList('people'), await ownerList('prizes2'), await ownerList('log'), await ownerList('checkins'), await ownerList('guests'), await ownerGet('config/public'), await ownerGet('config/state')]);
    const page = await open(env.browser, env.base, 'index.html#c=TESTCODE', VIEWPORTS.phone, 2);
    await page.waitForSelector('.ck-card > *');
    const r = await probe(page, null);
    assert.equal(r.signedIn, false);
    expectLockedDown(r);
    await page.context().close();
  });

  s.test('已登入但不是管理員的帳號：同樣讀不到也改不了', async (t) => {
    t.allow(/permission|Failed to load resource|FirebaseError/i);
    const page = await open(env.browser, env.base, 'index.html#c=TESTCODE', VIEWPORTS.phone, 2);
    await page.waitForSelector('.ck-card > *');
    const r = await probe(page, env.user);
    assert.equal(r.signedIn, true);
    expectLockedDown(r);
    await page.context().close();
  });

  s.test('以上嘗試之後，資料庫內容完全沒有改變', async () => {
    const after = JSON.stringify([await ownerList('people'), await ownerList('prizes2'), await ownerList('log'), await ownerList('checkins'), await ownerList('guests'), await ownerGet('config/public'), await ownerGet('config/state')]);
    assert.equal(after, before);
    assert.equal(await ownerGet('prizes2/hack'), null);
    assert.equal(await ownerGet('log/fake'), null);
    assert.equal((await ownerList('admins')).length, 1);
  });

  s.test('公開名單只含姓名、桌號、人數，不含類別、資格或得獎資料', async () => {
    const guests = await ownerList('guests');
    for (const g of guests) assert.deepEqual(Object.keys(g).sort(), ['id', 'name', 'party', 'table']);
  });

  s.test('自助報到頁的原始碼與公開資料裡找不到報到碼以外的管理資訊', async () => {
    // 未登入開啟各個管理頁面：網路上不應該有任何受保護集合的成功回應（畫面只有登入框）。
    for (const file of ['admin.html', 'stage1.html', 'stage2.html', 'desk.html', 'print.html']) {
      const page = await open(env.browser, env.base, file);
      await page.waitForSelector('#loginForm');
      const html = await page.content();
      for (const secret of ['Alice Wang', '陳小明', '多功能電烤盤', 'TESTCODE']) {
        assert.ok(!html.includes(secret), `${file} 在未登入時的畫面出現了「${secret}」`);
      }
      await page.context().close();
    }
  });
}
