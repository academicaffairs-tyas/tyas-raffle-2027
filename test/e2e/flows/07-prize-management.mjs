// 7. 後台獎項管理：排序（上移、下移、移到最前）、保留與移回、編輯、刪除；
//    每一步都確認抽獎畫面的「下一個獎」跟著變，資料庫的順序也一致。
import assert from 'node:assert/strict';
import { open, openIn, login, until, sleep, waitToast, clearToasts, waitDialog, dialogOk, VIEWPORTS } from '../lib.mjs';
import { ownerGet, ownerList } from '../../helpers/emu.mjs';
import { seedEvent, person, prize, snapshot } from '../seed.mjs';
import { s2Read, s2WaitReady, s2WaitShow, s2Next, S2_CTA } from '../stage.mjs';

const item = (page, zone, name) => page.locator(`#${zone} .pitem`).filter({ has: page.locator('.pt .a', { hasText: new RegExp(`^${name.replace(/[$.]/g, '\\$&')}$`) }) });
const press = (it, name) => it.first().getByRole('button', { name, exact: true }).click();
const names = (page, zone) => page.locator(`#${zone} .pitem .pt .a`).allTextContents();

async function dbQueue(status = 'pending') {
  const list = (await ownerList('prizes2')).filter((z) => z.status === status);
  return list.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)).map((z) => z.nameZh);
}

export default function register(s, env) {
  s.group('7 後台獎項管理');
  let admin;
  let stage;

  /** 等後台清單、資料庫佇列、抽獎畫面三邊都是預期的順序。 */
  async function expectQueue(expected, hold) {
    await until(async () => JSON.stringify(await names(admin, 's2Pending')) === JSON.stringify(expected), `後台待抽清單應為 ${expected.join('、')}`);
    await until(async () => JSON.stringify(await dbQueue()) === JSON.stringify(expected), '資料庫的待抽順序'); // 畫面會先更新，伺服器稍後才寫入完成
    if (hold) {
      assert.deepEqual(await names(admin, 's2Hold'), hold, '後台保留區');
      await until(async () => JSON.stringify(await dbQueue('hold')) === JSON.stringify(hold), '資料庫的保留區'); // 畫面會先更新，伺服器稍後才寫入完成
    }
    await until(async () => (await s2Read(stage)).prizeZh === expected[0], `抽獎畫面的下一個獎應為 ${expected[0]}`);
    // 「下一個」標記只在第一個。
    assert.equal(await admin.locator('#s2Pending .pitem.next').count(), 1);
    assert.equal(await admin.locator('#s2Pending .pitem').first().locator('.badge.ok').textContent(), '下一個');
  }

  s.test('後台與抽獎畫面同時開著：待抽順序一致', async () => {
    await seedEvent({
      admins: [env.admin],
      people: [1, 2, 3, 4].map((i) => person(i)),
      checkins: [{ pid: 'p001' }, { pid: 'p002' }],
      prizes2: [
        prize('b001', 1, { sponsor: '甲', nameZh: '電視', nameEn: 'TV' }),
        prize('b002', 2, { sponsor: '乙', nameZh: '音響', nameEn: 'Speaker' }),
        prize('b003', 3, { sponsor: '丙', nameZh: '腳踏車', nameEn: 'Bicycle' }),
        prize('b004', 4, { sponsor: '丁', nameZh: '咖啡機', nameEn: 'Coffee Maker' }),
        prize('b005', 5, { sponsor: '戊', nameZh: '保溫杯', nameEn: 'Tumbler', status: 'hold' }),
      ],
    });
    admin = await open(env.browser, env.base, 'admin.html#s2', VIEWPORTS.laptop);
    await login(admin, env.admin);
    await admin.waitForSelector('#page-s2:not([hidden])');
    stage = await openIn(admin.context(), env.base, 'stage2.html');
    await s2WaitReady(stage, true);
    await expectQueue(['電視', '音響', '腳踏車', '咖啡機'], ['保溫杯']);
    const first = admin.locator('#s2Pending .pitem').first();
    const lastItem = admin.locator('#s2Pending .pitem').last();
    assert.equal(await first.getByRole('button', { name: '上移', exact: true }).isDisabled(), true);
    assert.equal(await first.getByRole('button', { name: '移到最前', exact: true }).isDisabled(), true);
    assert.equal(await lastItem.getByRole('button', { name: '下移', exact: true }).isDisabled(), true);
    assert.match(await admin.locator('#page-s2 .zone.pending h3').textContent(), /待抽 4 個/);
    assert.match(await admin.locator('#page-s2 .zone.hold h3').textContent(), /保留區 1 個/);
  });

  s.test('下移：第一個往後一格，抽獎畫面的下一個獎跟著換', async () => {
    await press(item(admin, 's2Pending', '電視'), '下移');
    await expectQueue(['音響', '電視', '腳踏車', '咖啡機']);
  });

  s.test('上移：第三個往前一格', async () => {
    await press(item(admin, 's2Pending', '腳踏車'), '上移');
    await expectQueue(['音響', '腳踏車', '電視', '咖啡機']);
  });

  s.test('移到最前：最後一個變成下一個就抽', async () => {
    await press(item(admin, 's2Pending', '咖啡機'), '移到最前');
    await expectQueue(['咖啡機', '音響', '腳踏車', '電視']);
  });

  s.test('保留：移到保留區，抽獎畫面跳到下一個', async () => {
    await press(item(admin, 's2Pending', '咖啡機'), '保留');
    await expectQueue(['音響', '腳踏車', '電視'], ['保溫杯', '咖啡機']);
    assert.equal((await ownerGet('prizes2/b004')).status, 'hold');
    assert.equal((await s2Read(stage)).stats, '已報到 2 位，可抽 2 位，待抽獎項 3 個');
  });

  s.test('移回待抽：排到待抽區最後', async () => {
    await press(item(admin, 's2Hold', '咖啡機'), '移回待抽');
    await expectQueue(['音響', '腳踏車', '電視', '咖啡機'], ['保溫杯']);
  });

  s.test('保留區的「下一個就抽」：直接排到最前面', async () => {
    await press(item(admin, 's2Hold', '保溫杯'), '下一個就抽');
    await expectQueue(['保溫杯', '音響', '腳踏車', '電視', '咖啡機'], []);
    assert.match(await admin.locator('#s2Hold').innerText(), /保留區是空的/);
  });

  s.test('編輯：改名稱、贊助人、金額，抽獎畫面立即更新', async () => {
    await clearToasts(admin);
    await press(item(admin, 's2Pending', '保溫杯'), '編輯');
    const dlg = await waitDialog(admin, '編輯獎項');
    assert.equal(await dlg.locator('input[name=nameZh]').inputValue(), '保溫杯');
    await dlg.locator('input[name=sponsor]').fill('校友會');
    await dlg.locator('input[name=nameZh]').fill('特別獎');
    await dlg.locator('input[name=nameEn]').fill('Special Prize');
    await dlg.locator('input[name=amount]').fill('500');
    await dlg.locator('button[type=submit]').click();
    await waitToast(admin, '已儲存。', 'ok');
    const z = await ownerGet('prizes2/b005');
    assert.deepEqual([z.sponsor, z.nameZh, z.nameEn, z.amount, z.status], ['校友會', '特別獎', 'Special Prize', 500, 'pending']);
    await expectQueue(['特別獎', '音響', '腳踏車', '電視', '咖啡機']);
    const scr = await s2Read(stage);
    assert.deepEqual([scr.sponsor, scr.prizeEn], ['贊助：校友會', 'Special Prize']);
  });

  s.test('編輯：名稱留空不會儲存', async () => {
    await clearToasts(admin);
    await press(item(admin, 's2Pending', '特別獎'), '編輯');
    const dlg = await waitDialog(admin, '編輯獎項');
    await dlg.locator('input[name=nameZh]').fill('');
    await dlg.locator('button[type=submit]').click();
    await dlg.locator('.dialog-error', { hasText: '請輸入獎項名稱' }).waitFor();
    await dlg.locator('.dialog-actions button[type=button]').click();
    assert.equal((await ownerGet('prizes2/b005')).nameZh, '特別獎');
  });

  s.test('刪除：獎項消失，抽獎畫面換成下一個', async () => {
    await clearToasts(admin);
    await press(item(admin, 's2Pending', '特別獎'), '刪除');
    const dlg = await waitDialog(admin, '刪除獎項');
    assert.match(await dlg.locator('.dialog-body').textContent(), /確定要刪除「\[校友會\] 特別獎」嗎/);
    await dlg.locator('button[type=submit]').click();
    await waitToast(admin, '已刪除 1 個獎項。', 'ok');
    assert.equal(await ownerGet('prizes2/b005'), null);
    await expectQueue(['音響', '腳踏車', '電視', '咖啡機']);
  });

  s.test('三個相同的紅包排到最前面：抽獎畫面可一次抽的人數不超過可抽人數', async () => {
    await clearToasts(admin);
    await admin.fill('#cashForm2 input[name=sponsor]', '董事長');
    await admin.fill('#cashForm2 input[name=amountEach]', '2000');
    await admin.fill('#cashForm2 input[name=count]', '3');
    await admin.click('#cashForm2 button[type=submit]');
    await waitToast(admin, '已新增 3 包紅包（下一個就抽）。', 'ok');
    await expectQueue(['新台幣 $2,000', '新台幣 $2,000', '新台幣 $2,000', '音響', '腳踏車', '電視', '咖啡機']);
    await until(async () => (await s2Read(stage)).stepper !== null, '抽獎畫面出現一次抽出幾名');
    assert.equal((await s2Read(stage)).note, '同款獎項還有 3 個 / 3 of this prize left');
    await stage.click('.stepper button[aria-label="增加一名"]');
    const scr = await s2Read(stage);
    assert.deepEqual(scr.stepper, { n: 2, minusDisabled: false, plusDisabled: true }, '只有 2 位可抽，最多一次抽 2 名');
    assert.equal(scr.cta, '抽出 2 名');
    await stage.click('.stepper button[aria-label="減少一名"]');
  });

  s.test('編輯其中一個紅包並勾選一併修改：三個一起改，現金獎名稱跟著金額更新', async () => {
    await clearToasts(admin);
    await press(item(admin, 's2Pending', '新台幣 $2,000'), '編輯');
    const dlg = await waitDialog(admin, '編輯獎項');
    assert.match(await dlg.locator('.dialog-body').textContent(), /這是現金獎/);
    assert.equal(await dlg.locator('input[name=all]').isChecked(), true);
    assert.match(await dlg.textContent(), /一併修改其他 2 個相同的未抽出獎項/);
    await dlg.locator('input[name=amount]').fill('3000');
    await dlg.locator('button[type=submit]').click();
    await waitToast(admin, '已儲存。', 'ok');
    const red = (await ownerList('prizes2')).filter((z) => z.sponsor === '董事長');
    assert.equal(red.length, 3);
    for (const z of red) assert.deepEqual([z.amount, z.nameZh, z.nameEn], [3000, '新台幣 $3,000', 'Cash $3,000']);
    await expectQueue(['新台幣 $3,000', '新台幣 $3,000', '新台幣 $3,000', '音響', '腳踏車', '電視', '咖啡機']);
  });

  s.test('刪除其中一個紅包並勾選一併刪除：三個一起刪', async () => {
    await clearToasts(admin);
    await press(item(admin, 's2Pending', '新台幣 $3,000'), '刪除');
    const dlg = await waitDialog(admin, '刪除獎項');
    assert.equal(await dlg.locator('input[name=all]').isChecked(), false, '一併刪除預設不勾，避免誤刪整批');
    await dlg.locator('input[name=all]').check();
    await dlg.locator('button[type=submit]').click();
    await waitToast(admin, '已刪除 3 個獎項。', 'ok');
    await expectQueue(['音響', '腳踏車', '電視', '咖啡機']);
    assert.equal((await ownerList('prizes2')).length, 4);
  });

  s.test('抽獎鍵連按三下：只抽出一個獎', async () => {
    await s2WaitReady(stage, true);
    const before = await ownerGet('config/state');
    await stage.evaluate((sel) => {
      const btn = document.querySelector(sel);
      btn.click();
      btn.click();
      btn.click();
    }, S2_CTA);
    await s2WaitShow(stage);
    await sleep(300);
    const db = await snapshot();
    assert.equal(db.state.seq, (before.seq || 0) + 1);
    assert.equal(db.prizes2.filter((z) => z.status === 'drawn').length, 1);
    assert.equal(db.log.filter((l) => l.action === 'DRAW').length, 1);
    assert.equal((await s2Read(stage)).winners.length, 1);
  });

  s.test('已抽出的獎項：後台只能作廢，不能編輯或刪除', async () => {
    await until(async () => (await admin.locator('#s2Drawn .pitem').count()) === 1, '後台已抽出 1 個');
    const btns = await admin.locator('#s2Drawn .pitem button').allTextContents();
    assert.deepEqual(btns, ['不在場作廢']);
    assert.deepEqual(await names(admin, 's2Pending'), ['腳踏車', '電視', '咖啡機']);
  });

  s.test('後台作廢正停在抽獎畫面上的得獎者：抽獎畫面自動收掉這位，獎項回到最前面', async () => {
    await clearToasts(admin);
    const z = await ownerGet('prizes2/b002');
    const shown = await s2Read(stage);
    assert.equal(shown.view, 'show');
    assert.equal(shown.winners[0].name, z.winnerName);
    await admin.locator('#s2Drawn .pitem button', { hasText: '不在場作廢' }).click();
    const dlg = await waitDialog(admin, '不在場作廢');
    assert.match(await dlg.locator('.dialog-body').textContent(), new RegExp(`確定「${z.winnerName}」不在場`));
    await dlg.locator('button[type=submit]').click();
    await waitToast(admin, '「音響」回到待抽區。', 'ok');
    await s2WaitReady(stage);
    const scr = await s2Read(stage);
    assert.equal(scr.view, 'ready', '被作廢的得獎者不應該還停在抽獎畫面上');
    await expectQueue(['音響', '腳踏車', '電視', '咖啡機']);
    const p = await ownerGet(`people/${z.winnerId}`);
    assert.deepEqual([p.left, p.s2PrizeId], [true, null]);
    assert.equal(scr.side.length, 0);
  });

  s.test('後台的「復原上一筆」：抽獎畫面上的得獎者一併收掉', async () => {
    await clearToasts(admin);
    await s2WaitReady(stage, true);
    await stage.click(S2_CTA);
    await s2WaitShow(stage);
    const z = await ownerGet('prizes2/b002');
    assert.equal(z.status, 'drawn');
    await until(() => admin.locator('#s2UndoBtn').isEnabled(), '後台的復原鍵可按');
    await admin.click('#s2UndoBtn');
    const dlg = await waitDialog(admin, '復原上一筆');
    assert.match(await dlg.locator('.dialog-body').textContent(), new RegExp(`${z.winnerName}：音響`));
    await dlg.locator('button[type=submit]').click();
    await waitToast(admin, '已復原：', 'ok');
    await s2WaitReady(stage);
    assert.equal((await s2Read(stage)).view, 'ready');
    await expectQueue(['音響', '腳踏車', '電視', '咖啡機']);
    const p = await ownerGet(`people/${z.winnerId}`);
    assert.deepEqual([p.left, p.s2PrizeId], [false, null]);
    assert.equal((await ownerList('prizes2')).filter((x) => x.status === 'drawn').length, 0);
  });

  s.test('第一階段獎項：編輯與刪除', async () => {
    await admin.click('.tab[data-tab=s1]');
    await admin.waitForSelector('#page-s1:not([hidden])');
    await clearToasts(admin);
    await admin.fill('#itemForm1 input[name=sponsor]', '學校');
    await admin.fill('#itemForm1 input[name=nameZh]', '禮券');
    await admin.fill('#itemForm1 input[name=count]', '2');
    await admin.click('#itemForm1 button[type=submit]');
    await waitToast(admin, '已新增 2 個獎項。', 'ok');
    await clearToasts(admin);
    await press(item(admin, 's1Undrawn', '禮券'), '編輯');
    let dlg = await waitDialog(admin, '編輯獎項');
    await dlg.locator('input[name=all]').uncheck();
    await dlg.locator('input[name=nameZh]').fill('圖書禮券');
    await dlg.locator('button[type=submit]').click();
    await waitToast(admin, '已儲存。', 'ok');
    let list = await ownerList('prizes1');
    assert.deepEqual(list.map((z) => z.nameZh).sort(), ['圖書禮券', '禮券'].sort(), '沒勾一併修改時只改一個');
    await clearToasts(admin);
    await press(item(admin, 's1Undrawn', '圖書禮券'), '刪除');
    dlg = await waitDialog(admin, '刪除獎項');
    await dlg.locator('button[type=submit]').click();
    await waitToast(admin, '已刪除 1 個獎項。', 'ok');
    list = await ownerList('prizes1');
    assert.deepEqual(list.map((z) => z.nameZh), ['禮券']);
    await admin.locator('#s1Head .badge.bad', { hasText: '數量不符：獎項少 3 個' }).waitFor();
  });
}
