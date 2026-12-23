// 4b. 第一階段：不會卡住、出狀況時操作人員可以自己補救。
import assert from 'node:assert/strict';
import { open, openIn, login, until, waitToast, clearToasts, waitDialog, dialogOk, VIEWPORTS } from '../lib.mjs';
import { ownerGet, ownerList } from '../../helpers/emu.mjs';
import { seedEvent, person, prize, snapshot } from '../seed.mjs';
import { s1Wait, s1Read, s1Press } from '../stage.mjs';
import { tab } from './02-admin-setup.mjs';

export default function register(s, env) {
  s.group('4b 第一階段：現場補救');
  let stage;
  let admin;

  s.test('還沒有名單與獎項：畫面說明要先到後台準備，不是空白或卡住', async () => {
    await seedEvent({ admins: [env.admin] });
    stage = await open(env.browser, env.base, 'stage1.html', VIEWPORTS.laptop);
    await login(stage, env.admin);
    await s1Wait(stage, 'EMPTY');
    assert.equal(await stage.locator('.s1-empty-title').textContent(), 'Add the staff list and prizes');
    assert.equal(await stage.locator('.s1-empty a.cta').getAttribute('href'), 'admin.html');
    assert.equal(await stage.locator('#s1Cta').count(), 0);
  });

  s.test('後台補上名單與獎項後，抽獎畫面自動變成開場', async () => {
    admin = await openIn(stage.context(), env.base, 'admin.html#people');
    await admin.waitForSelector('#page-people:not([hidden])');
    await admin.click('#importPeopleBtn');
    const dlg = await waitDialog(admin, '貼上匯入名單');
    await dlg.locator('textarea[name=text]').fill('Name\nAmy\nBen\nCat');
    await dlg.locator('button[type=submit]').click();
    await dialogOk(admin, '確認匯入名單');
    await waitToast(admin, '已匯入：新增 3 位', 'ok');
    await until(async () => (await stage.locator('.s1-empty-title').textContent().catch(() => '')) === 'Add the Stage 1 prizes', '畫面改為提示缺獎項');
    await tab(admin, 's1');
    await admin.fill('#itemForm1 input[name=nameZh]', '禮盒');
    await admin.fill('#itemForm1 input[name=count]', '2');
    await admin.click('#itemForm1 button[type=submit]');
    await waitToast(admin, '已新增 2 個獎項。', 'ok');
    await s1Wait(stage, 'OPENING');
    const scr = await s1Read(stage);
    assert.ok(scr.sublines.includes('3 staff, 2 prizes 3 位教職員，2 個獎項'));
    assert.equal(scr.mismatch, '獎項 2 個，待抽 3 人，數量不符', '抽獎畫面也要提醒數量不符');
    assert.equal(scr.name, '董事長');
  });

  s.test('輪到某人時待抽的獎項被刪光：按鈕停用並說明，補上獎項後可以繼續', async () => {
    await s1Press(stage, 'PRIZE');
    await s1Press(stage, 'PERSON');
    await s1Press(stage, 'PRIZE'); // 第二位上場，此時只剩一個待抽的獎
    // 後台把剩下的那一個獎刪掉。
    await clearToasts(admin);
    await admin.locator('#s1Undrawn .pitem').first().locator('button', { hasText: '刪除' }).click();
    await dialogOk(admin, '刪除獎項');
    await waitToast(admin, '已刪除 1 個獎項。', 'ok');
    await until(async () => (await s1Read(stage)).hint !== null, '抽獎畫面說明沒有待抽的獎項');
    await stage.waitForTimeout(1100); // 超過揭曉後的冷卻時間，確認按鈕是因為沒有獎項而停用
    const scr = await s1Read(stage);
    assert.equal(scr.step, 'PRIZE');
    assert.equal(scr.ctaDisabled, true);
    assert.match(scr.hint, /目前沒有待抽的獎項/);
    assert.equal(scr.mismatch, '獎項 0 個，待抽 2 人，數量不符');
    // 補上兩個獎項。
    await admin.fill('#itemForm1 input[name=nameZh]', '禮盒');
    await admin.fill('#itemForm1 input[name=count]', '2');
    await admin.click('#itemForm1 button[type=submit]');
    await until(async () => (await s1Read(stage)).ctaDisabled === false, '抽我的獎恢復');
    assert.equal((await s1Read(stage)).mismatch, null);
    assert.equal((await s1Read(stage)).hint, null);
  }, { timeout: 120000 });

  s.test('輪到的人正在抽獎時，後台不能刪除他或取消他的資格', async () => {
    const state = await ownerGet('config/state');
    await tab(admin, 'people');
    await clearToasts(admin);
    const row = admin.locator(`#peopleTable tbody tr[data-id="${state.s1.currentId}"]`);
    assert.match(await row.locator('td.name').textContent(), /抽獎中/);
    assert.equal(await row.locator('input[data-f=s1]').isDisabled(), true);
    await row.locator('button', { hasText: '刪除' }).click();
    await waitToast(admin, '第一階段正輪到這位抽獎，現在不能刪除', 'error');
    assert.ok(await ownerGet(`people/${state.s1.currentId}`));
  });

  s.test('三位都抽完，進入結束畫面', async () => {
    await s1Press(stage, 'PERSON');
    await s1Press(stage, 'PRIZE');
    await s1Press(stage, 'DONE');
    const people = await ownerList('people');
    assert.ok(people.every((p) => p.s1PrizeId));
  }, { timeout: 120000 });

  s.test('已得獎的人：後台不能刪除，也不能取消第一階段資格', async () => {
    await clearToasts(admin);
    const winner = (await ownerList('people'))[0];
    const row = admin.locator(`#peopleTable tbody tr[data-id="${winner.id}"]`);
    assert.equal(await row.locator('input[data-f=s1]').isDisabled(), true);
    await row.locator('button', { hasText: '刪除' }).click();
    await waitToast(admin, '這位已經有得獎紀錄，不能刪除', 'error');
    assert.ok(await ownerGet(`people/${winner.id}`));
  });

  s.test('已抽出的獎項：後台沒有編輯或刪除的入口', async () => {
    await tab(admin, 's1');
    assert.equal(await admin.locator('#s1Drawn tbody tr').count(), 3);
    assert.deepEqual([...new Set(await admin.locator('#s1Drawn button').allTextContents())], ['註記為代抽'], '只能補登代抽，不能編輯或刪除');
    assert.match(await admin.locator('#s1Undrawn').innerText(), /沒有未抽出的獎項/);
  });

  s.test('結束後才發現漏了一位：後台補上這位與一個獎項後，抽獎畫面應該可以接著抽', async () => {
    // 真實情境：名單漏了一位老師，全部抽完才發現。操作人員在後台新增這位，並加一個獎項。
    await tab(admin, 'people');
    await clearToasts(admin);
    await admin.click('#addPersonBtn');
    const dlg = await waitDialog(admin, '新增一位');
    await dlg.locator('input[name=name]').fill('Late Dan');
    await dlg.locator('button[type=submit]').click();
    await waitToast(admin, '已新增「Late Dan」。', 'ok');
    await tab(admin, 's1');
    await admin.fill('#itemForm1 input[name=nameZh]', '補發禮盒');
    await admin.fill('#itemForm1 input[name=count]', '1');
    await admin.click('#itemForm1 button[type=submit]');
    await waitToast(admin, '已新增 1 個獎項。', 'ok');
    await admin.locator('#s1Head .badge.ok', { hasText: '數量相符' }).waitFor();
    // 抽獎畫面自動出現「抽下一位」，已經公布的獎不需要收回。
    const before = await snapshot();
    await s1Wait(stage, 'PERSON');
    await s1Press(stage, 'PRIZE');
    assert.equal((await s1Read(stage)).name, 'Late Dan');
    await s1Press(stage, 'DONE');
    const db = await snapshot();
    assert.equal(db.people.length, 4);
    assert.equal(new Set(db.people.map((p) => p.s1PrizeId)).size, 4);
    assert.ok(db.people.every((p) => p.s1PrizeId));
    for (const z of before.prizes1.filter((x) => x.status === 'drawn')) {
      assert.equal(db.prizes1.find((x) => x.id === z.id).winnerId, z.winnerId, '原本公布的獎不應該改變');
    }
  }, { timeout: 120000 });

  s.test('事後補登代抽註記，再取消', async () => {
    await clearToasts(admin);
    await tab(admin, 's1');
    const z = (await snapshot()).prizes1.find((x) => x.status === 'drawn' && !x.proxy);
    const row = admin.locator('#s1Drawn tbody tr').filter({ has: admin.locator('td:nth-child(3)', { hasText: z.winnerName }) });
    await row.locator('button', { hasText: '註記為代抽' }).click();
    await waitToast(admin, '已註記為代抽。', 'ok');
    let now = await ownerGet(`prizes1/${z.id}`);
    assert.deepEqual([now.proxy, now.winnerId, now.status], [true, z.winnerId, 'drawn']);
    await row.locator('button', { hasText: '取消代抽註記' }).click();
    await waitToast(admin, '已取消代抽註記。', 'ok');
    now = await ownerGet(`prizes1/${z.id}`);
    assert.equal(now.proxy, false);
  });

  s.test('兩台同時復原同一步：只撤銷一步，另一台被擋下並提示', async () => {
    const other = await openIn(stage.context(), env.base, 'stage1.html');
    await s1Wait(other, 'DONE');
    await Promise.all([clearToasts(stage), clearToasts(other)]);
    const before = await snapshot();
    // 兩台都先打開確認視窗（看到的是同一步），再先後按下確認。
    await stage.click('#s1Undo');
    await other.click('#s1Undo');
    await waitDialog(stage, '復原上一步');
    await waitDialog(other, '復原上一步');
    await dialogOk(stage, '復原上一步');
    await waitToast(stage, '已復原上一步', 'ok');
    await dialogOk(other, '復原上一步');
    await waitToast(other, '畫面上的資料剛剛已經變更', 'error');
    const after = await snapshot();
    assert.equal(after.state.s1.history.length, before.state.s1.history.length - 1, '只能少一步');
    const drawn = (d) => d.prizes1.filter((z) => z.status === 'drawn').length;
    assert.equal(drawn(after), drawn(before) - 1);
    await other.close();
    await s1Wait(stage, 'PRIZE');
    await s1Press(stage, 'DONE');
  }, { timeout: 60000 });
}
