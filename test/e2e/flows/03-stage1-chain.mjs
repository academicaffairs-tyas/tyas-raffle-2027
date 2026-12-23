// 3. 第一階段完整接龍（8 位）：開場、長官開抽、每人抽獎再抽下一位、代抽、復原、重新整理接續、結束。
// 若「2 後台設定」全部通過，就直接用後台建立出來的資料；否則改用一份相同形狀的資料。
import assert from 'node:assert/strict';
import { open, openIn, login, until, waitToast, clearToasts, waitDialog, dialogOk, dialogCancel, VIEWPORTS } from '../lib.mjs';
import { ownerGet } from '../../helpers/emu.mjs';
import { seedEvent, setupEquivalent, snapshot } from '../seed.mjs';
import { s1Wait, s1Read, s1Press } from '../stage.mjs';

const ELIGIBLE = ['Alice Wang', 'Bob Chen', '陳小明', '林美麗', 'Carol Davis', 'David Evans', 'Emma Foster', '王大同'];
const OPENER = '董事長 王大明';

/** 畫面與資料庫互相核對，並檢查「一人一獎」的不變條件。回傳 { scr, db, drawn }。 */
export async function crossCheck(page, total) {
  const scr = await s1Read(page);
  const db = await snapshot();
  const s1 = db.state.s1 || { step: 'OPENING', history: [] };
  assert.equal(scr.busy, false, '動畫應該已經結束');
  assert.equal(scr.step, s1.step || 'OPENING', '畫面步驟與資料庫不同');
  const people = new Map(db.people.map((p) => [p.id, p]));
  const prizes = new Map(db.prizes1.map((z) => [z.id, z]));
  const drawn = db.prizes1.filter((z) => z.status === 'drawn').sort((a, b) => b.drawnSeq - a.drawnSeq);
  // 不變條件：得獎紀錄兩邊一致、沒有人重複、沒有獎重複。
  for (const z of drawn) {
    const p = people.get(z.winnerId);
    assert.ok(p, `獎項 ${z.id} 的得獎者不在名單上`);
    assert.equal(p.s1PrizeId, z.id, `${p.name} 的得獎紀錄與獎項 ${z.id} 對不上`);
    assert.equal(p.s1, true, `${p.name} 不具第一階段資格卻得獎`);
    assert.equal(z.winnerName, p.name);
  }
  assert.equal(new Set(drawn.map((z) => z.winnerId)).size, drawn.length, '有人拿到兩個獎');
  assert.deepEqual(drawn.map((z) => z.drawnSeq).sort((a, b) => a - b), drawn.map((_, i) => i + 1), '抽出序號應該連續');
  for (const p of db.people) {
    if (!p.s1PrizeId) continue;
    const z = prizes.get(p.s1PrizeId);
    assert.ok(z && z.status === 'drawn' && z.winnerId === p.id, `${p.name} 名下的獎項 ${p.s1PrizeId} 並沒有記在他名下`);
  }
  for (const z of db.prizes1) {
    if (z.status !== 'drawn') assert.equal(z.winnerId, null, `未抽出的獎項 ${z.id} 不應該有得獎者`);
  }
  // 畫面
  assert.equal(scr.count, `${drawn.length} / ${total}`);
  assert.deepEqual(scr.side.map((x) => x.name), drawn.map((z) => z.winnerName), '側欄名單與資料庫不同');
  assert.deepEqual(scr.side.map((x) => x.proxy), drawn.map((z) => !!z.proxy), '側欄的代抽標記與資料庫不同');
  if (scr.step !== 'OPENING') {
    assert.equal(scr.name, s1.currentName, '畫面上的姓名與資料庫不同');
    assert.equal(people.get(s1.currentId).name, s1.currentName);
  }
  if (scr.step === 'PRIZE') {
    assert.equal(people.get(s1.currentId).s1PrizeId, null, '輪到的人還沒抽，不應該有獎');
  }
  if (scr.step === 'PERSON' || scr.step === 'DONE') {
    const z = prizes.get(people.get(s1.currentId).s1PrizeId);
    assert.ok(z, '畫面顯示恭喜，但資料庫裡這位沒有獎');
    assert.equal(scr.prizeZh, z.nameZh, '畫面上的獎項與資料庫不同');
    assert.equal(scr.prizeEn, z.nameEn);
    assert.equal(scr.sponsor, z.sponsor ? `From ${z.sponsor}` : '');
  }
  return { scr, db, drawn, s1, people, prizes };
}

export default function register(s, env) {
  s.group('3 第一階段完整接龍');
  let page;
  const order = []; // 依序抽出的人（最後成立的順序）
  let proxyName = null;

  s.test('開場畫面：顯示開抽人、人數與獎項數', async () => {
    if (!env.flags.setupDone) {
      console.log('       （「2 後台設定」沒有完成，改用預先準備的相同資料）');
      await seedEvent({ admins: [env.admin], ...setupEquivalent() });
    }
    page = await open(env.browser, env.base, 'stage1.html', VIEWPORTS.projector);
    await login(page, env.admin);
    await s1Wait(page, 'OPENING');
    const { scr } = await crossCheck(page, 8);
    assert.equal(scr.name, OPENER);
    assert.equal(scr.eyebrow, 'Opening draw by 開抽');
    assert.ok(scr.sublines.includes('8 staff, 8 prizes 8 位教職員，8 個獎項'), scr.sublines.join('｜'));
    assert.equal(scr.cta, '抽出第一位');
    assert.equal(scr.ctaDisabled, false);
    assert.equal(scr.proxyVisible, false, '開場不應該出現代抽勾選');
    assert.equal(scr.mismatch, null, '人數與獎項數相同，不應該有警告');
    assert.equal(scr.testChip, true);
    assert.match(scr.conn, /已連線/);
    assert.equal(await page.locator('.stage-head .t-zh').textContent(), '2027 桃園美國學校歲末抽獎');
    assert.equal(await page.locator('#s1Side .side-empty').count(), 1);
  });

  s.test('開場時按復原：只提示沒有可以復原的步驟', async () => {
    await page.click('#s1Undo');
    await waitToast(page, '沒有可以復原的步驟');
    assert.equal(await page.locator('.overlay').count(), 0);
    assert.equal((await ownerGet('config/state')).seq || 0, 0);
  });

  s.test('長官開抽：抽出第一位，畫面換成「抽我的獎」', async () => {
    await page.click('#s1Cta');
    // 動畫期間：標記為 busy，按鈕藏起來不能按。
    await page.waitForSelector('#s1Center[data-busy="1"]');
    assert.equal(await page.locator('#s1Cta').isDisabled(), true);
    await s1Wait(page, 'PRIZE');
    const { scr, db, s1 } = await crossCheck(page, 8);
    assert.ok(ELIGIBLE.includes(scr.name), `抽到名單外的人：${scr.name}`);
    assert.equal(scr.cta, '抽我的獎');
    assert.equal(scr.pickedBy, `Picked by ${OPENER} 由 ${OPENER} 抽出`);
    assert.equal(scr.proxyVisible, true);
    assert.equal(scr.proxyChecked, false);
    assert.equal(s1.pickedBy, OPENER);
    assert.equal(s1.history.length, 1);
    assert.equal(db.prizes1.filter((z) => z.status === 'drawn').length, 0, '還沒有人抽獎');
    const log = db.log.filter((l) => l.action === 'PICK_PERSON');
    assert.equal(log.length, 1);
    assert.deepEqual([log[0].stage, log[0].personName, log[0].by, log[0].pool], [1, scr.name, OPENER, 8]);
    order.push(scr.name);
  });

  s.test('第一位抽獎：獎項揭曉，畫面與資料庫一致；揭曉後按鈕先冷卻一秒', async () => {
    await page.click('#s1Cta');
    await s1Wait(page, 'PERSON');
    // 剛揭曉：按鈕短暫不能按，避免老師連按時直接抽了下一位。
    assert.equal(await page.locator('#s1Cta').isDisabled(), true, '揭曉後按鈕應該先冷卻');
    const { scr, drawn } = await crossCheck(page, 8);
    assert.equal(scr.name, order[0]);
    assert.equal(scr.cta, '抽下一位');
    assert.equal(drawn.length, 1);
    assert.deepEqual([drawn[0].winnerName, drawn[0].drawnSeq, drawn[0].proxy, drawn[0].pickedBy], [order[0], 1, false, OPENER]);
    assert.ok(drawn[0].drawnAt, '要有抽出時間');
    assert.equal(scr.proxyVisible, false);
    await page.waitForSelector('#s1Cta:not([disabled])', { timeout: 5000 });
    assert.equal((await ownerGet('config/state')).seq, 2, '到目前為止只成立兩步');
  });

  s.test('第二位由他人代抽：代抽註記寫入獎項與紀錄', async () => {
    await s1Press(page, 'PRIZE');
    let r = await crossCheck(page, 8);
    assert.notEqual(r.scr.name, order[0]);
    assert.equal(r.scr.pickedBy, `Picked by ${order[0]} 由 ${order[0]} 抽出`);
    order.push(r.scr.name);
    proxyName = r.scr.name;
    await page.check('#s1Proxy');
    await s1Press(page, 'PERSON');
    r = await crossCheck(page, 8);
    assert.equal(r.drawn[0].winnerName, proxyName);
    assert.equal(r.drawn[0].proxy, true, '代抽註記沒有寫入獎項');
    assert.ok(r.scr.sublines.some((x) => x.includes('代抽，獎項會轉交本人')), '畫面要標示代抽');
    assert.equal(r.scr.side[0].proxy, true);
    const log = r.db.log.filter((l) => l.action === 'PICK_PRIZE' && l.personName === proxyName);
    assert.equal(log.length, 1);
    assert.equal(log[0].proxy, true);
  });

  s.test('第三位：代抽勾選不會沿用上一位的設定', async () => {
    await s1Press(page, 'PRIZE');
    const r = await crossCheck(page, 8);
    assert.equal(r.scr.proxyChecked, false, '換人之後代抽勾選要清掉');
    assert.ok(!order.includes(r.scr.name), '已經得獎的人又被抽到');
    order.push(r.scr.name);
    await s1Press(page, 'PERSON');
    const r2 = await crossCheck(page, 8);
    assert.equal(r2.drawn.length, 3);
    assert.equal(r2.drawn[0].proxy, false);
  });

  s.test('復原（獎項那一步）：按取消不會有任何變動', async () => {
    const before = await ownerGet('config/state');
    await page.click('#s1Undo');
    const dlg = await waitDialog(page, '復原上一步');
    assert.match(await dlg.locator('.dialog-body').textContent(), new RegExp(`將取消「${order[2]}」抽到的`));
    await dialogCancel(page, '復原上一步');
    assert.equal((await ownerGet('config/state')).seq, before.seq);
    await crossCheck(page, 8);
  });

  s.test('復原（獎項那一步）：獎項回到待抽，畫面回到這一位的「抽我的獎」', async () => {
    await clearToasts(page);
    const before = await crossCheck(page, 8);
    const prizeId = before.drawn[0].id;
    await page.click('#s1Undo');
    await dialogOk(page, '復原上一步');
    await waitToast(page, '已復原上一步', 'ok');
    await s1Wait(page, 'PRIZE');
    const r = await crossCheck(page, 8);
    assert.equal(r.scr.name, order[2]);
    assert.equal(r.scr.cta, '抽我的獎');
    assert.equal(r.scr.pickedBy, `Picked by ${order[1]} 由 ${order[1]} 抽出`);
    assert.equal(r.drawn.length, 2);
    const z = r.prizes.get(prizeId);
    assert.deepEqual([z.status, z.winnerId, z.winnerName, z.drawnAt, z.drawnSeq, z.proxy], ['pending', null, null, null, null, false]);
    const undo = r.db.log.filter((l) => l.action === 'UNDO');
    assert.equal(undo.length, 1);
    assert.deepEqual([undo[0].personName, undo[0].prizeId], [order[2], prizeId]);
  });

  s.test('復原（抽人那一步）：回到上一位的「抽下一位」，被取消的人回到名單', async () => {
    await clearToasts(page);
    await page.click('#s1Undo');
    const dlg = await waitDialog(page, '復原上一步');
    assert.match(await dlg.locator('.dialog-body').textContent(), new RegExp(`將取消抽出「${order[2]}」`));
    await dialogOk(page, '復原上一步');
    await waitToast(page, '已復原上一步', 'ok');
    await s1Wait(page, 'PERSON');
    const r = await crossCheck(page, 8);
    assert.equal(r.scr.name, order[1], '應該回到第二位');
    assert.equal(r.scr.cta, '抽下一位');
    assert.ok(r.scr.sublines.some((x) => x.includes('代抽')), '第二位的代抽標示要還在');
    assert.equal(r.s1.history.length, 4);
    assert.equal(r.db.log.filter((l) => l.action === 'UNDO').length, 2);
    order.pop();
  });

  s.test('復原後繼續：再抽下一位，然後在「抽我的獎」重新整理，畫面接續同一位', async () => {
    await s1Press(page, 'PRIZE');
    const r = await crossCheck(page, 8);
    assert.ok(!order.includes(r.scr.name));
    order.push(r.scr.name);
    await page.reload();
    await s1Wait(page, 'PRIZE');
    const r2 = await crossCheck(page, 8);
    assert.equal(r2.scr.name, order[2]);
    assert.equal(r2.scr.cta, '抽我的獎');
    assert.equal(r2.scr.ctaDisabled, false);
    assert.equal(r2.scr.pickedBy, `Picked by ${order[1]} 由 ${order[1]} 抽出`);
    assert.equal(r2.db.state.seq, r.db.state.seq, '重新整理不應該產生任何寫入');
  });

  s.test('在「恭喜」畫面重新整理：仍顯示同一位與他的獎', async () => {
    await s1Press(page, 'PERSON');
    const r = await crossCheck(page, 8);
    await page.reload();
    await s1Wait(page, 'PERSON');
    const r2 = await crossCheck(page, 8);
    assert.equal(r2.scr.name, order[2]);
    assert.equal(r2.scr.prizeZh, r.scr.prizeZh);
    assert.equal(r2.scr.cta, '抽下一位');
    assert.equal(r2.drawn.length, 3);
  });

  s.test('接龍到最後一位：每一步畫面與資料庫都一致，最後自動進入結束畫面', async () => {
    for (let k = 4; k <= 8; k++) {
      await s1Press(page, 'PRIZE');
      const r = await crossCheck(page, 8);
      assert.ok(ELIGIBLE.includes(r.scr.name), `抽到名單外的人：${r.scr.name}`);
      assert.ok(!order.includes(r.scr.name), `已經得獎的人又被抽到：${r.scr.name}`);
      assert.equal(r.scr.pickedBy, `Picked by ${order[order.length - 1]} 由 ${order[order.length - 1]} 抽出`);
      order.push(r.scr.name);
      await s1Press(page, k === 8 ? 'DONE' : 'PERSON');
      const r2 = await crossCheck(page, 8);
      assert.equal(r2.drawn.length, k);
      assert.equal(r2.drawn[0].winnerName, r.scr.name);
    }
    const scr = await s1Read(page);
    assert.equal(scr.step, 'DONE');
    assert.equal(scr.cta, null, '結束畫面不應該再有抽獎按鈕');
    assert.equal(await page.locator('.s1-finale').textContent(), 'Everyone has a prize!');
    assert.equal(scr.name, order[7], '結束畫面保留最後一位與他的獎');
    assert.equal(scr.count, '8 / 8');
    assert.equal(scr.mismatch, null);
  }, { timeout: 240000 });

  s.test('最後結果：具資格的 8 位各有一個不同的獎，不具資格的人沒有獎', async () => {
    const db = await snapshot();
    const eligible = db.people.filter((p) => p.s1);
    assert.equal(eligible.length, 8);
    assert.deepEqual(eligible.map((p) => p.name).sort(), ELIGIBLE.slice().sort());
    for (const p of eligible) assert.ok(p.s1PrizeId, `${p.name} 沒有獎`);
    assert.equal(new Set(eligible.map((p) => p.s1PrizeId)).size, 8, '有兩個人拿到同一個獎');
    for (const p of db.people.filter((x) => !x.s1)) assert.equal(p.s1PrizeId, null, `${p.name} 不具資格卻有獎`);
    assert.equal(db.prizes1.length, 8);
    assert.equal(db.prizes1.filter((z) => z.status === 'drawn').length, 8, '已抽出的獎項數要等於人數');
    assert.deepEqual(db.prizes1.map((z) => z.drawnSeq).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
    // 抽出的順序與畫面上經歷的順序相同。
    const bySeq = db.prizes1.slice().sort((a, b) => a.drawnSeq - b.drawnSeq);
    assert.deepEqual(bySeq.map((z) => z.winnerName), order);
    // 第一位由開抽人抽出，之後每一位由上一位抽出。
    assert.deepEqual(bySeq.map((z) => z.pickedBy), [OPENER, ...order.slice(0, 7)]);
    // 代抽只有一位。
    assert.deepEqual(db.prizes1.filter((z) => z.proxy).map((z) => z.winnerName), [proxyName]);
    // 紀錄：9 次抽人、9 次抽獎（各有一次被復原）、2 次復原。
    const count = (a) => db.log.filter((l) => l.stage === 1 && l.action === a).length;
    assert.deepEqual([count('PICK_PERSON'), count('PICK_PRIZE'), count('UNDO')], [9, 9, 2]);
    assert.equal(db.log.length, 20);
    assert.equal(new Set(db.log.map((l) => l.seq)).size, 20, '每筆紀錄的序號都不同');
    for (const l of db.log) assert.ok(l.at, '紀錄要有時間');
    assert.equal(db.state.seq, 20);
    assert.equal(db.state.s1.step, 'DONE');
    assert.equal(db.state.s1.history.length, 16);
  });

  s.test('結束後重新整理：仍是結束畫面', async () => {
    await page.reload();
    await s1Wait(page, 'DONE');
    const r = await crossCheck(page, 8);
    assert.equal(r.scr.name, order[7]);
    assert.equal(await page.locator('.s1-finale').count(), 1);
  });

  s.test('結束後仍可復原最後一步並重抽（操作人員補救用）', async () => {
    await clearToasts(page);
    await page.click('#s1Undo');
    await dialogOk(page, '復原上一步');
    await s1Wait(page, 'PRIZE');
    const r = await crossCheck(page, 8);
    assert.equal(r.scr.name, order[7]);
    assert.equal(r.drawn.length, 7);
    await s1Press(page, 'DONE');
    const r2 = await crossCheck(page, 8);
    assert.equal(r2.drawn.length, 8);
    assert.equal(r2.drawn[0].winnerName, order[7]);
  });

  s.test('後台同步顯示第一階段結果', async () => {
    const admin = await openIn(page.context(), env.base, 'admin.html#s1');
    await admin.waitForSelector('#page-s1:not([hidden])');
    await until(async () => (await admin.locator('#s1Drawn tbody tr').count()) === 8, '後台已抽出 8 列');
    const rows = await admin.locator('#s1Drawn tbody tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((td) => td.textContent)));
    assert.deepEqual(rows.map((r) => r[2]), order.slice().reverse(), '後台的已抽出清單（新到舊）');
    const proxyRow = rows.find((r) => r[2] === proxyName);
    assert.match(proxyRow[3], /代抽/);
    assert.match(rows[rows.length - 1][3], new RegExp(`由 ${OPENER} 抽出`));
    assert.match(await admin.locator('#s1Head').innerText(), /數量相符/);
    await admin.close();
  });
}
