// 2. 從空的資料庫開始，用後台把活動設定好：活動設定、名單匯入、兩階段獎項、紅包、報到碼。
import assert from 'node:assert/strict';
import { open, login, until, waitToast, clearToasts, waitDialog, dialogOk, VIEWPORTS } from '../lib.mjs';
import { ownerGet, ownerList, ownerSet, clearFirestore } from '../../helpers/emu.mjs';

export const PEOPLE_PASTE = [
  ['姓名', 'Category', '第一階段', 'S2', '尾牙', 'Table', '大人', 'Kids'],
  ['Alice Wang', 'Elementary', 'Y', 'Y', 'Y', 'A', '2', '1'],
  ['Bob Chen', 'Secondary', 'Y', 'Y', 'Y', 'A', '1', '0'],
  ['陳小明', '行政', 'Y', 'Y', 'Y', 'B', '1', '0'],
  ['林美麗', '行政', 'Y', 'Y', 'Y', 'B', '2', '0'],
  ['Carol Davis', 'Elementary', 'Y', 'Y', 'Y', 'C', '', ''],
  ['Bob Chen', 'Secondary', 'Y', 'Y', 'Y', 'Z', '1', '0'], // 重複的姓名：要被略過並說明
  ['David Evans', 'Secondary', 'Y', 'Y', 'N', 'C', '1', '0'], // 不出席尾牙
  ['Emma Foster', 'Kindergarten', 'yes', 'yes', 'yes', 'D', '1', '0'],
  ['王大同', '總務', 'Y', 'Y', 'Y', 'D', '1', '0'],
  ['Frank Green', 'Part-time', 'N', 'Y', 'Y', 'E', '1', '0'], // 不參加第一階段
  ['貴賓 張董', '來賓', 'N', 'N', 'Y', '主桌', '2', '0'], // 來賓：不抽獎，但受邀出席
].map((r) => r.join('\t')).join('\n');

export const PRIZES2_PASTE = [
  ['Sponsor', '獎項', 'Item Name EN', '金額', 'Qty'],
  ['董事長', '', '', '6,000', '3'], // 只有金額：當成現金獎
  ['統竣裝潢', '多功能電烤盤', 'Electric Griddle', '', '1'],
  ['[家長會]', '氣炸鍋', 'Air Fryer', '0', '2'],
  ['校長', 'iPad', 'iPad', '', '1'],
].map((r) => r.join('\t')).join('\n');

export async function tab(page, id) {
  await page.click(`.tab[data-tab=${id}]`);
  await page.waitForSelector(`#page-${id}:not([hidden])`);
}

const byName = (list) => Object.fromEntries(list.map((p) => [p.name, p]));

export default function register(s, env) {
  s.group('2 後台設定（從空的資料庫開始）');
  let page;

  s.test('空的資料庫：後台可以開啟，統計都是 0', async () => {
    await clearFirestore();
    await ownerSet(`admins/${env.admin.uid}`, { email: env.admin.email });
    page = await open(env.browser, env.base, 'admin.html', VIEWPORTS.laptop);
    await login(page, env.admin);
    await page.waitForSelector('#page-overview:not([hidden])');
    assert.equal(await page.locator('#stats .stat .v').first().textContent(), '0');
    assert.equal(await page.locator('#testBadge').isHidden(), true, '預設不是測試模式');
    // 預設的活動名稱會先帶入表單。
    assert.equal(await page.inputValue('#settingsForm input[name=titleZh]'), '2027 歲末抽獎');
  });

  s.test('活動設定：儲存名稱、主題、開抽人', async () => {
    await page.fill('#settingsForm input[name=titleZh]', '2027 桃園美國學校歲末抽獎');
    await page.fill('#settingsForm input[name=titleEn]', 'TYAS 2027 Year End Raffle');
    await page.fill('#settingsForm input[name=theme]', '🐑');
    await page.fill('#settingsForm input[name=opener]', '董事長 王大明');
    assert.equal(await page.locator('#settingsForm .badge.warn').isVisible(), true, '改了還沒存要有提示');
    await page.click('#settingsForm button[type=submit]');
    await waitToast(page, '活動設定已儲存。', 'ok');
    const pub = await ownerGet('config/public');
    assert.equal(pub.titleZh, '2027 桃園美國學校歲末抽獎');
    assert.equal(pub.titleEn, 'TYAS 2027 Year End Raffle');
    assert.equal(pub.theme, '🐑');
    assert.equal(pub.opener, '董事長 王大明');
    assert.equal(await page.locator('#settingsForm .badge.warn').isHidden(), true);
  });

  s.test('活動設定：名稱留空不會儲存', async () => {
    await clearToasts(page);
    await page.fill('#settingsForm input[name=titleZh]', '');
    await page.click('#settingsForm button[type=submit]');
    await waitToast(page, '沒有儲存：請輸入活動名稱。', 'error');
    assert.equal((await ownerGet('config/public')).titleZh, '2027 桃園美國學校歲末抽獎');
    await page.fill('#settingsForm input[name=titleZh]', '2027 桃園美國學校歲末抽獎');
    await page.click('#settingsForm button[type=submit]');
    await waitToast(page, '活動設定已儲存。', 'ok');
  });

  s.test('名單貼上匯入：中英文標題混用、重複姓名略過、資格欄正確', async () => {
    await tab(page, 'people');
    assert.match(await page.locator('#peopleTable tbody').innerText(), /沒有符合的名單/);
    await page.click('#importPeopleBtn');
    const dlg = await waitDialog(page, '貼上匯入名單');
    await dlg.locator('textarea[name=text]').fill(PEOPLE_PASTE);
    await dlg.locator('button[type=submit]').click();
    const confirm = await waitDialog(page, '確認匯入名單');
    const body = await confirm.locator('.dialog-body').textContent();
    assert.match(body, /讀到 10 位：新增 10 位，名單上已有 0 位/);
    assert.match(body, /第一階段具資格 8 位，第二階段具資格 9 位，受邀尾牙 9 位/);
    assert.match(body, /有 1 列會被略過/);
    assert.match(body, /「Bob Chen」重複，已略過/);
    // 還沒按匯入之前，資料庫不能有任何名單。
    assert.equal((await ownerList('people')).length, 0);
    await confirm.locator('button[type=submit]').click();
    await waitToast(page, '已匯入：新增 10 位，更新 0 位。', 'ok');

    const people = await ownerList('people');
    assert.equal(people.length, 10);
    const p = byName(people);
    assert.equal(p['Bob Chen'].table, 'A', '重複的第二筆不應該蓋掉第一筆');
    assert.deepEqual([p['Alice Wang'].s1, p['Alice Wang'].s2, p['Alice Wang'].party, p['Alice Wang'].adults, p['Alice Wang'].kids], [true, true, true, 2, 1]);
    assert.deepEqual([p['Emma Foster'].s1, p['Emma Foster'].s2, p['Emma Foster'].party], [true, true, true], 'yes 也算 Y');
    assert.deepEqual([p['Frank Green'].s1, p['Frank Green'].s2, p['Frank Green'].party], [false, true, true]);
    assert.deepEqual([p['貴賓 張董'].s1, p['貴賓 張董'].s2, p['貴賓 張董'].party], [false, false, true]);
    assert.deepEqual([p['David Evans'].s1, p['David Evans'].s2, p['David Evans'].party], [true, true, false]);
    assert.equal(p['Carol Davis'].adults, 1, '人數留空預設 1');
    for (const x of people) {
      assert.equal(x.s1PrizeId, null);
      assert.equal(x.s2PrizeId, null);
      assert.equal(x.left, false);
    }
    // 公開名單只有受邀尾牙的人，而且只含姓名、桌號、人數。
    const guests = await ownerList('guests');
    assert.equal(guests.length, 9);
    const g = byName(guests);
    assert.equal(g['David Evans'], undefined);
    assert.deepEqual(Object.keys(g['Alice Wang']).sort(), ['id', 'name', 'party', 'table']);
    assert.equal(g['Alice Wang'].party, 3);
    assert.equal(g['貴賓 張董'].table, '主桌');

    // 畫面
    await until(async () => (await page.locator('#peopleTable tbody tr[data-id]').count()) === 10, '名單表格 10 列');
    const counts = await page.locator('#peopleCounts').innerText();
    for (const want of ['共 10 人', '一階具資格 8 人', '二階具資格 9 人', '受邀尾牙 9 人', '已報到 0 人']) assert.ok(counts.includes(want), `${want}｜${counts}`);
  });

  s.test('名單：同一份資料再匯入一次只會更新，不會多出人', async () => {
    await clearToasts(page);
    await page.click('#importPeopleBtn');
    const dlg = await waitDialog(page, '貼上匯入名單');
    await dlg.locator('textarea[name=text]').fill(PEOPLE_PASTE);
    await dlg.locator('button[type=submit]').click();
    const confirm = await waitDialog(page, '確認匯入名單');
    assert.match(await confirm.locator('.dialog-body').textContent(), /新增 0 位，名單上已有 10 位/);
    await confirm.locator('button[type=submit]').click();
    await waitToast(page, '已匯入：新增 0 位，更新 10 位。', 'ok');
    assert.equal((await ownerList('people')).length, 10);
    assert.equal((await ownerList('guests')).length, 9);
  });

  s.test('名單：只貼姓名與桌號時，預覽列出誰會改變，而且不會動到抽獎資格與人數', async () => {
    await clearToasts(page);
    const before = byName(await ownerList('people'));
    await page.click('#importPeopleBtn');
    const dlg = await waitDialog(page, '貼上匯入名單');
    await dlg.locator('textarea[name=text]').fill('Name\tTable\nFrank Green\tZ');
    await dlg.locator('button[type=submit]').click();
    const confirm = await waitDialog(page, '確認匯入名單');
    const body = await confirm.locator('.dialog-body').textContent();
    assert.match(body, /桌號會改變：Frank Green/);
    assert.doesNotMatch(body, /資格會改變/);
    await confirm.locator('button[type=submit]').click();
    await waitToast(page, '已匯入：新增 0 位，更新 1 位。', 'ok');
    const after = byName(await ownerList('people'))['Frank Green'];
    assert.deepEqual(after, { ...before['Frank Green'], table: 'Z' });
    assert.equal(after.s1, false, '第一階段資格不應該被改回 Y');
    const g = byName(await ownerList('guests'))['Frank Green'];
    assert.equal(g.table, 'Z');
    await ownerSet(`people/${after.id}`, Object.fromEntries(Object.entries(before['Frank Green']).filter(([k]) => k !== 'id')));
  });

  s.test('名單：沒有姓名欄的內容會被擋下並說明', async () => {
    await clearToasts(page);
    await page.click('#importPeopleBtn');
    const dlg = await waitDialog(page, '貼上匯入名單');
    await dlg.locator('textarea[name=text]').fill('Teacher\tDept\nSomeone\tX');
    await dlg.locator('button[type=submit]').click();
    await waitToast(page, '沒有匯入：找不到姓名欄', 'error');
    // 對話框會再開一次，內容還在，可以直接修正。
    const again = await waitDialog(page, '貼上匯入名單');
    assert.equal(await again.locator('textarea[name=text]').inputValue(), 'Teacher\tDept\nSomeone\tX');
    await again.locator('.dialog-actions button[type=button]').click();
    assert.equal((await ownerList('people')).length, 10);
  });

  s.test('名單：逐筆勾選資格立即儲存；新增同名會被擋下；新增與刪除', async () => {
    await clearToasts(page);
    const row = page.locator('#peopleTable tbody tr', { hasText: '王大同' });
    await row.locator('input[data-f=s2]').uncheck();
    await until(async () => (await ownerList('people')).find((x) => x.name === '王大同').s2 === false, '王大同 s2 = false');
    await until(async () => (await page.locator('#peopleCounts').innerText()).includes('二階具資格 8 人'), '二階具資格 8 人');

    await page.click('#addPersonBtn');
    const dlg = await waitDialog(page, '新增一位');
    await dlg.locator('input[name=name]').fill('Bob Chen');
    await dlg.locator('button[type=submit]').click();
    // 錯誤顯示在對話框內、對話框不關閉，已經輸入的內容可以直接修正。
    await dlg.locator('.dialog-error', { hasText: '名單上已經有「Bob Chen」' }).waitFor();
    assert.equal((await ownerList('people')).length, 10);
    await dlg.locator('input[name=name]').fill('臨時新增 Zoe');
    await dlg.locator('input[name=category]').fill('代課');
    await dlg.locator('input[name=table]').fill('F');
    await dlg.locator('button[type=submit]').click();
    await waitToast(page, '已新增「臨時新增 Zoe」。', 'ok');
    const zoe = (await ownerList('people')).find((x) => x.name === '臨時新增 Zoe');
    assert.deepEqual([zoe.name, zoe.category, zoe.table, zoe.s1, zoe.s2, zoe.party, zoe.left, zoe.s1PrizeId], ['臨時新增 Zoe', '代課', 'F', true, true, true, false, null]);
    assert.equal((await ownerGet(`guests/${zoe.id}`)).name, '臨時新增 Zoe');

    const zrow = page.locator('#peopleTable tbody tr', { hasText: '臨時新增 Zoe' });
    await zrow.locator('button', { hasText: '刪除' }).click();
    await dialogOk(page, '刪除名單');
    await waitToast(page, '已刪除「臨時新增 Zoe」。', 'ok');
    assert.equal(await ownerGet(`people/${zoe.id}`), null);
    assert.equal(await ownerGet(`guests/${zoe.id}`), null);
    assert.equal((await ownerList('people')).length, 10);
  });

  s.test('第一階段獎項：數量不符時有警告，補到與具資格人數相同後消失', async () => {
    await tab(page, 'overview');
    const warn = page.locator('#page-overview #s1Mismatch');
    await warn.waitFor();
    assert.match(await warn.textContent(), /第一階段數量不符：獎項比具資格人數少 8 個/);
    assert.equal(await page.locator('#stats .stat.alert').count(), 2);

    await tab(page, 's1');
    assert.match(await page.locator('#s1Head').innerText(), /獎項 0 個[\s\S]*具資格 8 人[\s\S]*數量不符：獎項少 8 個/);
    await page.fill('#itemForm1 input[name=sponsor]', '學校');
    await page.fill('#itemForm1 input[name=nameZh]', '百貨禮券');
    await page.fill('#itemForm1 input[name=nameEn]', 'Gift Voucher');
    await page.fill('#itemForm1 input[name=count]', '5');
    await page.click('#itemForm1 button[type=submit]');
    await waitToast(page, '已新增 5 個獎項。', 'ok');
    await page.locator('#s1Head .badge.bad', { hasText: '數量不符：獎項少 3 個' }).waitFor();
    assert.equal((await ownerList('prizes1')).length, 5);

    // 多加一個再刪掉，確認「獎項多」也會警告。
    await page.fill('#cashForm1 input[name=sponsor]', '家長會');
    await page.fill('#cashForm1 input[name=amountEach]', '1000');
    await page.fill('#cashForm1 input[name=count]', '4');
    assert.equal(await page.locator('#cashForm1 .total').textContent(), '合計 $4,000（$1,000 × 4 包）');
    await page.click('#cashForm1 button[type=submit]');
    await waitToast(page, '已新增 4 包紅包。', 'ok');
    await page.locator('#s1Head .badge.bad', { hasText: '數量不符：獎項多 1 個' }).waitFor();
    await clearToasts(page);
    await page.locator('#s1Undrawn .pitem', { hasText: '新台幣 $1,000' }).first().locator('button', { hasText: '刪除' }).click();
    await dialogOk(page, '刪除獎項');
    await waitToast(page, '已刪除 1 個獎項。', 'ok');
    await page.locator('#s1Head .badge.ok', { hasText: '數量相符' }).waitFor();

    const prizes = await ownerList('prizes1');
    assert.equal(prizes.length, 8);
    assert.equal(prizes.filter((z) => z.nameZh === '百貨禮券' && z.nameEn === 'Gift Voucher' && z.sponsor === '學校' && z.amount === 0).length, 5);
    assert.equal(prizes.filter((z) => z.nameZh === '新台幣 $1,000' && z.nameEn === 'Cash $1,000' && z.sponsor === '家長會' && z.amount === 1000).length, 3);
    for (const z of prizes) assert.deepEqual([z.status, z.winnerId], ['pending', null]);

    await tab(page, 'overview');
    await until(async () => (await page.locator('#page-overview #s1Mismatch').count()) === 0, '總覽的數量不符警告消失');
    assert.equal(await page.locator('#stats .stat.alert').count(), 0);
  });

  s.test('第一階段獎項：數量不是正整數會被擋下', async () => {
    await tab(page, 's1');
    await clearToasts(page);
    await page.fill('#itemForm1 input[name=nameZh]', '不該出現的獎');
    await page.fill('#itemForm1 input[name=count]', '0');
    // 繞過瀏覽器內建的 min 檢查，直接測程式自己的檢查。
    await page.evaluate(() => document.querySelector('#itemForm1').setAttribute('novalidate', ''));
    await page.click('#itemForm1 button[type=submit]');
    await waitToast(page, '數量必須是 1 到 200 的整數', 'error');
    assert.equal((await ownerList('prizes1')).length, 8);
    await page.fill('#itemForm1 input[name=nameZh]', '');
    await page.fill('#itemForm1 input[name=count]', '1');
  });

  s.test('第二階段獎項：貼上匯入兩次，第二次不會多出任何獎項', async () => {
    await tab(page, 's2');
    const importOnce = async () => {
      await clearToasts(page);
      await page.click('#importPrizes2Btn');
      const dlg = await waitDialog(page, '貼上匯入第二階段獎項');
      await dlg.locator('textarea[name=text]').fill(PRIZES2_PASTE);
      await dlg.locator('button[type=submit]').click();
      const confirm = await waitDialog(page, '確認匯入獎項');
      assert.match(await confirm.locator('.dialog-body').textContent(), /讀到 4 列，合計 7 個。[\s\S]*位置：排到最後/);
      await confirm.locator('button[type=submit]').click();
    };
    await importOnce();
    await waitToast(page, '已新增 7 個獎項。', 'ok');
    const first = await ownerList('prizes2');
    assert.equal(first.length, 7);
    assert.equal(first.filter((z) => z.sponsor === '董事長' && z.nameZh === '新台幣 $6,000' && z.nameEn === 'Cash $6,000' && z.amount === 6000).length, 3);
    assert.equal(first.filter((z) => z.sponsor === '家長會' && z.nameZh === '氣炸鍋').length, 2, '贊助人的方括號要去掉');
    assert.equal(first.filter((z) => z.sponsor === '統竣裝潢' && z.nameZh === '多功能電烤盤' && z.nameEn === 'Electric Griddle').length, 1);
    assert.equal(new Set(first.map((z) => z.order)).size, 7, '排序值不能重複');
    for (const z of first) assert.deepEqual([z.status, z.winnerId], ['pending', null]);

    await importOnce();
    await waitToast(page, '已新增 0 個獎項，略過 7 個已經存在的獎項。');
    const second = await ownerList('prizes2');
    assert.equal(second.length, 7);
    assert.deepEqual(second.map((z) => z.id).sort(), first.map((z) => z.id).sort());
    await until(async () => (await page.locator('#s2Pending .pitem').count()) === 7, '待抽清單 7 個');
    // 依貼上的順序排列：最前面是三個相同的紅包。
    assert.equal(await page.locator('#s2Pending .pitem.next .pt .a').textContent(), '新台幣 $6,000');
    assert.match(await page.locator('#page-s2 .zone.pending h3').innerText(), /待抽 7 個[\s\S]*最前面 3 個相同，可以一次抽出/);
  });

  s.test('加碼紅包：金額 × 包數，插到待抽區最前面', async () => {
    await clearToasts(page);
    await page.fill('#cashForm2 input[name=sponsor]', '校長');
    await page.fill('#cashForm2 input[name=amountEach]', '2000');
    await page.fill('#cashForm2 input[name=count]', '3');
    assert.equal(await page.locator('#cashForm2 select[name=position]').inputValue(), 'front', '紅包預設下一個就抽');
    assert.equal(await page.locator('#cashForm2 .total').textContent(), '合計 $6,000（$2,000 × 3 包）');
    await page.click('#cashForm2 button[type=submit]');
    await waitToast(page, '已新增 3 包紅包（下一個就抽）。', 'ok');
    const prizes = await ownerList('prizes2');
    assert.equal(prizes.length, 10);
    const red = prizes.filter((z) => z.sponsor === '校長' && z.amount === 2000 && z.nameZh === '新台幣 $2,000' && z.nameEn === 'Cash $2,000');
    assert.equal(red.length, 3);
    const others = prizes.filter((z) => !red.includes(z));
    assert.ok(Math.max(...red.map((z) => z.order)) < Math.min(...others.map((z) => z.order)), '紅包的排序值要比其他獎項都小');
    await until(async () => (await page.locator('#s2Pending .pitem').count()) === 10, '待抽清單 10 個');
    const names = await page.locator('#s2Pending .pitem .pt .a').allTextContents();
    assert.deepEqual(names.slice(0, 4), ['新台幣 $2,000', '新台幣 $2,000', '新台幣 $2,000', '新台幣 $6,000']);
    assert.equal(await page.locator('#cashForm2 input[name=amountEach]').inputValue(), '', '送出後金額清空，避免連按重複加碼');
  });

  s.test('加碼紅包：沒填金額不會新增', async () => {
    await clearToasts(page);
    await page.fill('#cashForm2 input[name=amountEach]', '');
    await page.click('#cashForm2 button[type=submit]');
    await waitToast(page, '請輸入每包金額', 'error');
    assert.equal((await ownerList('prizes2')).length, 10);
  });

  s.test('總覽：第二階段各贊助人統計正確', async () => {
    await tab(page, 'overview');
    await page.waitForSelector('#sponsorTable');
    const rows = await page.locator('#sponsorTable tbody tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((td) => td.textContent)));
    const map = Object.fromEntries(rows.map((r) => [r[0], r.slice(1)]));
    assert.deepEqual(map['董事長'], ['0 / 3', '$0 / $18,000']);
    assert.deepEqual(map['校長'], ['0 / 4', '$0 / $6,000']);
    assert.deepEqual(map['家長會'], ['0 / 2', '$0 / $0']);
    assert.deepEqual(map['統竣裝潢'], ['0 / 1', '$0 / $0']);
    assert.deepEqual(map['合計'], ['0 / 10', '$0 / $24,000']);
    const stats = await page.locator('#stats').innerText();
    assert.match(stats.replace(/\s+/g, ' '), /10 待抽獎項/);
  });

  s.test('報到碼：產生後出現網址與 QR Code；重新產生會換一組', async () => {
    await clearToasts(page);
    assert.match(await page.locator('#checkinBox').innerText(), /還沒有報到碼/);
    assert.equal(await page.locator('#checkinBox .qr-code').count(), 0);
    await page.locator('#checkinBox button', { hasText: '產生報到碼' }).click();
    await waitToast(page, '已產生報到碼。', 'ok');
    await page.waitForSelector('#checkinUrl');
    const code = (await ownerGet('config/secret')).checkinCode;
    assert.match(code, /^[A-HJ-NP-Z2-9]{8}$/);
    assert.equal(await page.locator('#checkinBox .code').textContent(), code);
    assert.equal(await page.locator('#checkinUrl').textContent(), `${env.base}/index.html#c=${code}`);
    const qr = await page.locator('#checkinBox .qr-code svg').boundingBox();
    assert.ok(qr && qr.width >= 120 && Math.abs(qr.width - qr.height) < 2, 'QR Code 要是看得見的正方形');
    assert.ok((await page.locator('#checkinBox .qr-code svg path, #checkinBox .qr-code svg rect').count()) > 0, 'QR Code 要有內容');

    await page.locator('#checkinBox button', { hasText: '重新產生報到碼' }).click();
    await dialogOk(page, '重新產生報到碼');
    await waitToast(page, '已重新產生報到碼', 'ok');
    const code2 = (await ownerGet('config/secret')).checkinCode;
    assert.notEqual(code2, code);
    await until(async () => (await page.locator('#checkinUrl').textContent()) === `${env.base}/index.html#c=${code2}`, '網址換成新的報到碼');
    env.flags.checkinCode = code2;
  });

  s.test('報到開關：開放後，QR 網址在手機上可以看到搜尋畫面', async () => {
    await clearToasts(page);
    assert.match(await page.locator('#checkinBox .badge').first().textContent(), /自助報到已關閉/);
    const url = await page.locator('#checkinUrl').textContent();
    const phone = await open(env.browser, env.base, url.replace(env.base + '/', ''), VIEWPORTS.phone, 2);
    await phone.locator('.ck-msg .zh', { hasText: '報到尚未開放或已結束' }).waitFor();
    await page.locator('#checkinBox button', { hasText: '開放自助報到' }).click();
    await waitToast(page, '已開放自助報到。', 'ok');
    assert.equal((await ownerGet('config/public')).checkinOpen, true);
    // 手機上不用重新整理就會換成搜尋畫面，並顯示活動名稱。
    await phone.locator('.ck-head .zh', { hasText: '請找到自己的姓名並點選' }).waitFor();
    assert.equal(await phone.locator('.ck-title .zh').textContent(), '2027 桃園美國學校歲末抽獎');
    await until(async () => (await phone.locator('.ck-name').count()) === 9, '9 位受邀來賓都列出');
    await phone.context().close();
  });

  s.test('測試模式：開啟後後台標示「測試模式」', async () => {
    await clearToasts(page);
    await page.click('#testToggle');
    await waitToast(page, '已開啟測試模式。', 'ok');
    assert.equal((await ownerGet('config/state')).testMode, true);
    await until(() => page.locator('#testBadge').isVisible(), '測試模式標示');
    env.flags.setupDone = true;
  });
}
