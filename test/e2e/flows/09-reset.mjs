// 9. 重設：測試模式下輸入密碼清除結果（得獎、報到、紀錄清空，名單與獎項保留）；
//    非測試模式下抽獎紀錄刪不掉。
import assert from 'node:assert/strict';
import { open, openIn, login, until, waitToast, clearToasts, waitDialog, VIEWPORTS } from '../lib.mjs';
import { ownerGet, ownerList, ownerSet, ownerDelete } from '../../helpers/emu.mjs';
import { seedEvent, finishedEvent, snapshot } from '../seed.mjs';
import { s1Wait, s1Read, s2Read, s2WaitReady } from '../stage.mjs';

export default function register(s, env) {
  s.group('9 清除與重設');
  let admin;
  let stage1;
  let stage2;

  const seed = () => seedEvent({ admins: [env.admin], ...finishedEvent() });
  /** 重新準備資料。整個資料庫會先清空（連管理員名單），所以先讓頁面離開，準備好再回來。 */
  async function reseed() {
    const pages = [[admin, 'admin.html'], [stage1, 'stage1.html'], [stage2, 'stage2.html']];
    await Promise.all(pages.map(([p]) => p.goto('about:blank')));
    await seed();
    await Promise.all(pages.map(([p, file]) => p.goto(`${env.base}/${file}`)));
  }
  const labels = (dlg) => dlg.locator('label.check').evaluateAll((ls) => ls.map((l) => ({
    name: l.querySelector('input').name, checked: l.querySelector('input').checked, disabled: l.querySelector('input').disabled, text: l.textContent,
  })));

  s.test('測試模式：清除對話框預設都不勾選，顯示筆數，並提醒第一階段已有結果', async () => {
    await seed();
    admin = await open(env.browser, env.base, 'admin.html', VIEWPORTS.laptop);
    await login(admin, env.admin);
    await admin.waitForSelector('#page-overview:not([hidden])');
    stage1 = await openIn(admin.context(), env.base, 'stage1.html');
    stage2 = await openIn(admin.context(), env.base, 'stage2.html');
    await s1Wait(stage1, 'PERSON');
    assert.equal((await s1Read(stage1)).count, '6 / 8');
    await s2WaitReady(stage2);
    assert.equal(await admin.locator('#testBadge').isVisible(), true);
    await admin.click('#clearBtn');
    const dlg = await waitDialog(admin, '清除抽獎結果');
    assert.deepEqual(await labels(dlg), [
      { name: 's1', checked: false, disabled: false, text: '第一階段結果（已抽出 6 筆，並回到開場）' },
      { name: 's2', checked: false, disabled: false, text: '第二階段結果（已抽出 4 筆，離場註記一併清除）' },
      { name: 'checkins', checked: false, disabled: false, text: '報到紀錄（7 筆）' },
      { name: 'log', checked: false, disabled: false, text: '測試期間的抽獎紀錄（4 筆）' },
    ]);
    assert.match(await dlg.textContent(), /第一階段目前有 6 筆得獎結果/);
    for (const n of ['s1', 's2', 'checkins', 'log']) await dlg.locator(`input[name=${n}]`).check();
    // 一筆不是測試模式產生的正式紀錄：清除時必須留下。
    await ownerSet('log/real', { at: new Date(), seq: 99, stage: 1, action: 'PICK_PRIZE', personName: '正式紀錄', test: false });
  });

  s.test('沒輸入密碼或密碼錯誤：不會清除，對話框留著讓人重試', async (t) => {
    t.allow(/Failed to load resource.*400|auth\/|FirebaseError/);
    const dlg = await waitDialog(admin, '清除抽獎結果');
    await dlg.locator('button[type=submit]').click();
    await dlg.locator('.error-text', { hasText: '請輸入登入密碼' }).waitFor();
    await dlg.locator('input[name=password]').fill('not-the-password');
    await dlg.locator('button[type=submit]').click();
    await dlg.locator('.error-text', { hasText: '帳號或密碼不正確' }).waitFor();
    const db = await snapshot();
    assert.equal(db.prizes1.filter((z) => z.status === 'drawn').length, 6);
    assert.equal(db.prizes2.filter((z) => z.status === 'drawn').length, 4);
    assert.equal(db.checkins.length, 7);
    assert.equal(db.log.length, 5);
    assert.equal(await dlg.locator('button[type=submit]').isEnabled(), true);
  });

  s.test('輸入正確密碼：得獎、報到、紀錄清空；名單與獎項保留；抽獎畫面回到開場', async () => {
    await clearToasts(admin);
    const dlg = await waitDialog(admin, '清除抽獎結果');
    await dlg.locator('input[name=password]').fill(env.admin.password);
    await dlg.locator('button[type=submit]').click();
    await waitToast(admin, '已清除勾選的項目。', 'ok');
    const db = await snapshot();
    assert.equal(db.people.length, 10, '名單保留');
    assert.equal(db.guests.length, 10);
    assert.equal(db.prizes1.length, 8, '第一階段獎項保留');
    assert.equal(db.prizes2.length, 8, '第二階段獎項保留');
    for (const p of db.people) assert.deepEqual([p.s1PrizeId, p.s2PrizeId, p.left], [null, null, false], `${p.name} 的得獎或離場註記沒清掉`);
    for (const z of db.prizes1) assert.deepEqual([z.status, z.winnerId, z.winnerName, z.drawnAt, z.drawnSeq, z.proxy || false], ['pending', null, null, null, z.drawnSeq === undefined ? undefined : null, false]);
    for (const z of db.prizes2) {
      assert.deepEqual([z.winnerId, z.winnerName, z.drawnAt], [null, null, null]);
      assert.equal(z.status, z.id === 'b008' ? 'hold' : 'pending', '保留區的獎項仍在保留區');
    }
    assert.equal(db.checkins.length, 0, '報到紀錄清空');
    assert.deepEqual(db.log.map((l) => l.id), ['real'], '只清除測試期間的紀錄，正式紀錄保留');
    await ownerDelete('log/real');
    assert.deepEqual([db.state.s1.step, db.state.s1.currentId, db.state.s1.history.length], ['OPENING', null, 0]);
    assert.deepEqual([db.state.s2.drawnCount, db.state.s2.history.length], [0, 0]);
    assert.equal(db.state.testMode, true);
    assert.equal(db.pub.titleZh, '測試抽獎', '活動設定保留');
    assert.equal(db.secret.checkinCode, 'TESTCODE', '報到碼保留');
    // 開著的抽獎畫面自動回到開場，不必重新整理。
    await s1Wait(stage1, 'OPENING');
    const scr = await s1Read(stage1);
    assert.equal(scr.count, '0 / 8');
    assert.ok(scr.sublines.includes('8 位教職員，8 個獎項 / 8 staff, 8 prizes'));
    await until(async () => (await s2Read(stage2)).count === '0 / 7', '第二階段得獎名單清空');
    assert.equal((await s2Read(stage2)).stats, '已報到 0 位，可抽 0 位，待抽獎項 7 個');
    // 後台統計歸零。
    await admin.click('.tab[data-tab=log]');
    await admin.waitForSelector('#page-log:not([hidden])');
    assert.match(await admin.locator('#logTable tbody').innerText(), /還沒有任何紀錄/);
    await admin.click('.tab[data-tab=overview]');
  });

  s.test('清除後可以立刻重新彩排：第一階段從開場重新開始', async () => {
    await stage1.click('#s1Cta');
    await s1Wait(stage1, 'PRIZE');
    const state = await ownerGet('config/state');
    assert.equal(state.s1.history.length, 1);
    assert.equal((await ownerList('log')).length, 1);
  });

  s.test('非測試模式：抽獎紀錄那一項不能勾選，其餘預設不勾', async () => {
    await reseed();
    await admin.waitForSelector('#page-overview:not([hidden])');
    await s1Wait(stage1, 'PERSON');
    await clearToasts(admin);
    await admin.click('#testToggle');
    await waitToast(admin, '已關閉測試模式。', 'ok');
    assert.equal((await ownerGet('config/state')).testMode, false);
    await until(() => admin.locator('#testBadge').isHidden(), '測試模式標示消失');
    await until(async () => (await s1Read(stage1)).testChip === false, '抽獎畫面的測試模式標示消失');
    await admin.click('#clearBtn');
    const dlg = await waitDialog(admin, '清除抽獎結果');
    assert.match(await dlg.locator('.dialog-body').first().textContent(), /目前不是測試模式。如果正式活動已經開始，請不要清除。/);
    const ls = await labels(dlg);
    assert.deepEqual(ls.map((l) => [l.name, l.checked, l.disabled]), [['s1', false, false], ['s2', false, false], ['checkins', false, false], ['log', false, true]]);
    assert.match(await dlg.textContent(), /要清除測試紀錄，請先開啟測試模式/);
    // 什麼都沒勾就送出：擋下。
    await dlg.locator('input[name=password]').fill(env.admin.password);
    await dlg.locator('button[type=submit]').click();
    await dlg.locator('.error-text', { hasText: '請至少勾選一項' }).waitFor();
    assert.equal((await ownerList('prizes1')).filter((z) => z.status === 'drawn').length, 6);
  });

  s.test('非測試模式：清除結果後，抽獎紀錄仍然保留', async () => {
    await clearToasts(admin);
    const dlg = await waitDialog(admin, '清除抽獎結果');
    // 即使硬把停用的勾選框打勾，也刪不掉紀錄。
    await dlg.locator('input[name=log]').evaluate((el) => { el.disabled = false; el.checked = true; });
    await dlg.locator('input[name=s1]').check();
    await dlg.locator('input[name=s2]').check();
    await dlg.locator('input[name=checkins]').check();
    await dlg.locator('button[type=submit]').click();
    await waitToast(admin, '已清除勾選的項目。', 'ok');
    const db = await snapshot();
    assert.equal(db.log.length, 4, '非測試模式下抽獎紀錄不能被清除');
    assert.equal(db.prizes1.filter((z) => z.status === 'drawn').length, 0);
    assert.equal(db.prizes2.filter((z) => z.status === 'drawn').length, 0);
    assert.equal(db.checkins.length, 0);
    assert.equal(db.people.length, 10);
    assert.equal(db.state.testMode, false);
  });

  s.test('非測試模式：直接呼叫程式刪除紀錄也會被安全規則擋下', async (t) => {
    t.allow(/permission|Failed to load resource/i);
    const res = await admin.evaluate(async () => {
      const store = await import('/js/store.js');
      const fb = await import('/js/vendor/firebase.js');
      const out = {};
      try {
        await store.clearResults({ log: true }, { people: [], prizes1: [], prizes2: [], checkins: [], log: [{ id: 'seed000', test: true }] });
        out.clear = 'ok';
      } catch (e) {
        out.clear = e.code;
      }
      try {
        await fb.updateDoc(fb.doc(store.db, 'log', 'seed001'), { personName: '竄改' });
        out.update = 'ok';
      } catch (e) {
        out.update = e.code;
      }
      return out;
    });
    assert.deepEqual(res, { clear: 'permission-denied', update: 'permission-denied' });
    const log = await ownerList('log');
    assert.equal(log.length, 4);
    assert.equal(log.find((l) => l.id === 'seed001').personName, '陳小明');
  });

  s.test('刪除第二階段所有未抽出的獎項：需要密碼，已抽出的不受影響', async () => {
    await reseed();
    await admin.waitForSelector('#page-overview:not([hidden])');
    await until(async () => (await admin.locator('#stats').innerText()).replace(/\s+/g, ' ').includes('4 已抽出獎項'), '後台載入新的資料');
    await clearToasts(admin);
    await admin.locator('#testBox button', { hasText: '刪除第二階段所有未抽出的獎項' }).click();
    const dlg = await waitDialog(admin, '刪除第二階段所有未抽出的獎項');
    assert.match(await dlg.locator('.dialog-body').first().textContent(), /共 4 個（包含保留區）/);
    await dlg.locator('input[name=password]').fill(env.admin.password);
    await dlg.locator('button[type=submit]').click();
    await waitToast(admin, '已刪除第二階段未抽出的獎項。', 'ok');
    const prizes = await ownerList('prizes2');
    assert.equal(prizes.length, 4);
    assert.ok(prizes.every((z) => z.status === 'drawn'));
    assert.equal((await ownerList('prizes1')).length, 8, '第一階段不受影響');
  });

  s.test('刪除整份名單：還有抽獎結果時拒絕；清除結果後才能刪除', async () => {
    await clearToasts(admin);
    await admin.click('#deletePeopleBtn');
    let dlg = await waitDialog(admin, '刪除整份名單');
    await dlg.locator('input[name=password]').fill(env.admin.password);
    await dlg.locator('button[type=submit]').click();
    await dlg.locator('.error-text', { hasText: '還有抽獎結果，不能刪除名單' }).waitFor();
    assert.equal((await ownerList('people')).length, 10);
    await dlg.locator('.dialog-actions button[type=button]').click();

    await admin.click('#clearBtn');
    dlg = await waitDialog(admin, '清除抽獎結果');
    await dlg.locator('input[name=s1]').check();
    await dlg.locator('input[name=s2]').check();
    await dlg.locator('input[name=password]').fill(env.admin.password);
    await dlg.locator('button[type=submit]').click();
    await waitToast(admin, '已清除勾選的項目。', 'ok');

    await admin.click('#deletePeopleBtn');
    dlg = await waitDialog(admin, '刪除整份名單');
    await dlg.locator('input[name=password]').fill(env.admin.password);
    await dlg.locator('button[type=submit]').click();
    await waitToast(admin, '已刪除整份名單。', 'ok');
    const db = await snapshot();
    assert.deepEqual([db.people.length, db.guests.length, db.checkins.length], [0, 0, 0]);
    assert.ok(db.prizes1.length > 0, '獎項不受影響');
  });
}
