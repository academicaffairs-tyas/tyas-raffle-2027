// 6. 第二階段（尾牙）：只有已報到且具資格的人會被抽到；單抽、一次抽多名、不在場作廢、復原、
//    現場加碼紅包、兩台同時按抽獎、沒有人或沒有獎可抽時的說明。
import assert from 'node:assert/strict';
import { open, login, until, sleep, waitToast, clearToasts, toasts, waitDialog, dialogOk, dialogCancel, clickTogether, VIEWPORTS, openIn, closeAll } from '../lib.mjs';
import { ownerGet, ownerList, ownerSet } from '../../helpers/emu.mjs';
import { seedEvent, person, prize, cash, snapshot } from '../seed.mjs';
import { s2Read, s2WaitReady, s2WaitShow, s2Draw, s2Next, S2_CTA } from '../stage.mjs';
import { tab } from './02-admin-setup.mjs';

const NAMES = ['Alice Wang', 'Bob Chen', '陳小明', '林美麗', 'Carol Davis', 'David Evans', 'Emma Foster', '王大同', 'Frank Green', '貴賓 張董'];
// p001..p006：已報到且具資格。p007、p008：具資格但沒報到。p009、p010：有報到但不具資格。
const POOL = ['p001', 'p002', 'p003', 'p004', 'p005', 'p006'];
const NEVER = ['p007', 'p008', 'p009', 'p010'];

function data() {
  const people = NAMES.map((name, i) => person(i + 1, { name, table: 'ABCD'[i % 4], s2: i < 8 }));
  people[0].s1PrizeId = 'a001'; // Alice 是第一階段得獎者，第二階段仍然可以得獎
  return {
    people,
    prizes1: [prize('a001', 1, { status: 'drawn', winnerId: 'p001', winnerName: 'Alice Wang', drawnAt: new Date(), drawnSeq: 1, proxy: false, pickedBy: '董事長' })],
    prizes2: [
      prize('b001', 1, { sponsor: '統竣裝潢', nameZh: '多功能電烤盤', nameEn: 'Electric Griddle' }),
      cash('b002', 2, '董事長', 6000),
      cash('b003', 3, '董事長', 6000),
      cash('b004', 4, '董事長', 6000),
      prize('b005', 5, { sponsor: '校長', nameZh: 'iPad', nameEn: 'iPad' }),
      prize('b006', 6, { sponsor: '家長會', nameZh: '氣炸鍋', nameEn: 'Air Fryer' }),
      prize('b007', 7, { sponsor: '家長會', nameZh: '氣炸鍋', nameEn: 'Air Fryer' }),
    ],
    checkins: [...POOL, 'p009', 'p010'].map((pid, i) => ({ pid, by: i % 2 ? 'self' : 'desk' })),
    state: { seq: 2, testMode: true, s1: { step: 'PERSON', currentId: 'p001', currentName: 'Alice Wang', pickedBy: '董事長', history: [{ t: 'person', id: 'p001', name: 'Alice Wang', by: '董事長' }, { t: 'prize', id: 'p001', name: 'Alice Wang', prizeId: 'a001' }] } },
  };
}

/** 畫面與資料庫互相核對，並檢查第二階段的不變條件。 */
async function crossCheck(page) {
  const scr = await s2Read(page);
  const db = await snapshot();
  const people = new Map(db.people.map((p) => [p.id, p]));
  const attended = new Set(db.checkins.map((c) => c.pid));
  const drawn = db.prizes2.filter((z) => z.status === 'drawn').sort((a, b) => b.drawnSeq - a.drawnSeq);
  for (const z of drawn) {
    const p = people.get(z.winnerId);
    assert.ok(p, `獎項 ${z.id} 的得獎者不在名單上`);
    assert.equal(p.s2PrizeId, z.id, `${p.name} 的得獎紀錄與獎項 ${z.id} 對不上`);
    assert.equal(z.winnerName, p.name);
    assert.equal(z.winnerTable, p.table);
    assert.ok(p.s2, `${p.name} 不具第二階段資格卻得獎`);
    assert.ok(attended.has(p.id), `${p.name} 沒有報到卻得獎`);
    assert.ok(!NEVER.includes(p.id), `${p.name} 不應該得獎`);
  }
  assert.equal(new Set(drawn.map((z) => z.winnerId)).size, drawn.length, '有人在第二階段拿到兩個獎');
  for (const p of db.people) {
    if (!p.s2PrizeId) continue;
    const z = db.prizes2.find((x) => x.id === p.s2PrizeId);
    assert.ok(z && z.status === 'drawn' && z.winnerId === p.id, `${p.name} 名下的獎項 ${p.s2PrizeId} 並沒有記在他名下`);
  }
  for (const z of db.prizes2) if (z.status !== 'drawn') assert.equal(z.winnerId, null, `未抽出的獎項 ${z.id} 不應該有得獎者`);
  const pool = db.people.filter((p) => p.s2 && attended.has(p.id) && !p.left && !p.s2PrizeId);
  const pending = db.prizes2.filter((z) => z.status === 'pending').sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  // 畫面
  assert.equal(scr.stats, `已報到 ${[...attended].filter((id) => people.has(id)).length} 位，可抽 ${pool.length} 位，待抽獎項 ${pending.length} 個`);
  assert.equal(scr.count, `${drawn.length} / ${db.prizes2.filter((z) => z.status !== 'hold').length}`);
  assert.deepEqual(scr.side.map((x) => x.name), drawn.map((z) => z.winnerName), '側欄得獎名單與資料庫不同');
  if (scr.view === 'ready' && pending.length) {
    assert.equal(scr.prizeZh, pending[0].nameZh, '畫面上的下一個獎項與資料庫的佇列不同');
    assert.equal(scr.sponsor, pending[0].sponsor ? `From ${pending[0].sponsor}` : '');
  }
  if (scr.view === 'show') {
    for (const w of scr.winners) {
      const z = drawn.find((x) => x.winnerName === w.name);
      assert.ok(z, `畫面顯示 ${w.name} 得獎，但資料庫沒有這筆紀錄`);
      assert.equal(z.nameZh, scr.prizeZh);
      assert.equal(w.table, `Table ${z.winnerTable} ${z.winnerTable} 桌`);
    }
  }
  return { scr, db, drawn, pool, pending, people };
}

export default function register(s, env) {
  s.group('6 第二階段（尾牙）');
  let page;
  let admin;
  let other;
  let single; // 單抽的得獎者
  let batch = []; // 一次抽三名的得獎者
  let voided; // 被作廢的人
  let last; // 作廢後重抽到的人
  const winnersSeen = new Set();

  s.test('等待抽獎畫面：顯示目前獎項、可抽人數（只算已報到且具資格的人）', async () => {
    await seedEvent({ admins: [env.admin], ...data() });
    page = await open(env.browser, env.base, 'stage2.html', VIEWPORTS.projector);
    await login(page, env.admin);
    await s2WaitReady(page, true);
    const { scr, pool } = await crossCheck(page);
    assert.deepEqual(pool.map((p) => p.id).sort(), POOL);
    assert.equal(scr.prizeZh, '多功能電烤盤');
    assert.equal(scr.prizeEn, 'Electric Griddle');
    assert.equal(scr.sponsor, 'From 統竣裝潢');
    assert.equal(scr.eligible, '6 people in the draw 可抽人數 6 位');
    assert.equal(scr.stats, '已報到 8 位，可抽 6 位，待抽獎項 7 個');
    assert.equal(scr.cta, '抽獎');
    assert.equal(scr.stepper, null, '只有一個的獎不需要選數量');
    assert.equal(scr.why, null);
    assert.equal(scr.testChip, true);
    assert.equal(scr.conn, true);
    assert.equal(scr.count, '0 / 7');
  });

  s.test('單抽：動畫中不標示得獎者；揭曉後得獎者與桌號停在畫面上，直到按「下一個」', async () => {
    await page.click(S2_CTA);
    await page.waitForSelector('.stage-center.s2-anim');
    const mid = await s2Read(page);
    assert.equal(mid.view, 'anim');
    assert.deepEqual(mid.winners, [], '滾動中的名字不能被標成得獎者');
    assert.equal(mid.rolling, 1);
    // 動畫開始時結果已經寫入資料庫（先記錄、再演出）。
    const z0 = await ownerGet('prizes2/b001');
    assert.equal(z0.status, 'drawn');
    await s2WaitShow(page);
    const { scr, db } = await crossCheck(page);
    assert.equal(scr.view, 'show');
    assert.equal(scr.winners.length, 1);
    assert.equal(scr.winners[0].name, z0.winnerName, '揭曉的名字必須是動畫開始前就記錄的那一位');
    assert.equal(scr.prizeZh, '多功能電烤盤');
    const p = db.people.find((x) => x.id === z0.winnerId);
    assert.ok(POOL.includes(p.id));
    assert.deepEqual([z0.drawnSeq, z0.winnerTable], [1, p.table]);
    assert.equal(db.state.s2.drawnCount, 1);
    assert.deepEqual(db.state.s2.history, [{ items: [{ prizeId: 'b001', winnerId: p.id }] }]);
    const log = db.log.filter((l) => l.action === 'DRAW');
    assert.equal(log.length, 1);
    assert.deepEqual([log[0].stage, log[0].personId, log[0].prizeId, log[0].pool], [2, p.id, 'b001', 6]);
    single = p.id;
    winnersSeen.add(p.id);

    // 其他裝置的資料更新進來（例如後台改了標題），得獎者仍然留在畫面上。
    await ownerSet('config/public', { titleZh: '測試抽獎（更新）', titleEn: 'Test Raffle', theme: '🐐', opener: '董事長', checkinOpen: true });
    await until(async () => (await page.locator('.stage-head .t-zh').textContent()) === '測試抽獎（更新）', '標題更新');
    await sleep(1200);
    const still = await s2Read(page);
    assert.equal(still.view, 'show');
    assert.equal(still.winners[0].name, z0.winnerName);

    await s2Next(page);
    const next = await crossCheck(page);
    assert.equal(next.scr.view, 'ready');
    assert.equal(next.scr.prizeZh, '新台幣 $6,000');
    assert.equal(next.scr.eligible, '5 people in the draw 可抽人數 5 位');
  });

  s.test('一次抽出三個相同的紅包：三位不同的得獎者', async () => {
    await s2WaitReady(page, true);
    let scr = await s2Read(page);
    assert.deepEqual(scr.stepper, { n: 1, minusDisabled: true, plusDisabled: false });
    assert.equal(scr.note, '3 of this prize left 同款獎項還有 3 個');
    await page.click('.stepper button[aria-label="增加一名"]');
    await page.click('.stepper button[aria-label="增加一名"]');
    scr = await s2Read(page);
    assert.deepEqual(scr.stepper, { n: 3, minusDisabled: false, plusDisabled: true }, '最多只能抽到同款獎項的數量');
    assert.equal(scr.cta, '抽出 3 名');
    await page.click(S2_CTA);
    await s2WaitShow(page);
    await page.waitForFunction(() => document.querySelectorAll('.stage-center.s2-show:not(.s2-anim) .winner').length === 3);
    const r = await crossCheck(page);
    assert.equal(r.scr.winners.length, 3);
    assert.equal(r.scr.prizeZh, '新台幣 $6,000');
    assert.equal(r.scr.sponsor, 'From 董事長');
    const zs = ['b002', 'b003', 'b004'].map((id) => r.db.prizes2.find((z) => z.id === id));
    assert.deepEqual(zs.map((z) => z.status), ['drawn', 'drawn', 'drawn']);
    assert.deepEqual(zs.map((z) => z.drawnSeq), [2, 3, 4]);
    assert.deepEqual(r.scr.winners.map((w) => w.name), zs.map((z) => z.winnerName), '畫面上的三位與資料庫的三筆依序相同');
    batch = zs.map((z) => z.winnerId);
    assert.equal(new Set(batch).size, 3);
    for (const id of batch) {
      assert.ok(POOL.includes(id) && id !== single, `${id} 不應該在這一輪得獎`);
      winnersSeen.add(id);
    }
    assert.equal(r.db.state.s2.history.length, 2);
    assert.equal(r.db.state.s2.history[1].items.length, 3);
    assert.equal(r.db.log.filter((l) => l.action === 'DRAW').length, 4);
    await s2Next(page);
  });

  s.test('不在場作廢：先按取消不會有變動', async () => {
    await s2WaitReady(page, true);
    const scr = await s2Draw(page);
    assert.equal(scr.prizeZh, 'iPad');
    const r = await crossCheck(page);
    voided = r.db.prizes2.find((z) => z.id === 'b005').winnerId;
    assert.ok(POOL.includes(voided) && !winnersSeen.has(voided));
    await page.locator('.winner button', { hasText: '不在場，重抽' }).click();
    const dlg = await waitDialog(page, `Is ${scr.winners[0].name} not here?`);
    assert.match(await dlg.locator('.dialog-body').textContent(), /這一筆會作廢[\s\S]*標記為離場[\s\S]*「iPad」回到待抽/);
    await dialogCancel(page);
    const again = await crossCheck(page);
    assert.equal(again.scr.view, 'show');
    assert.equal((await ownerGet('prizes2/b005')).winnerId, voided);
  });

  s.test('不在場作廢：獎項回到待抽，該員標記離場，之後不會再被抽到', async () => {
    await clearToasts(page);
    const name = NAMES[Number(voided.slice(1)) - 1];
    await page.locator('.winner button', { hasText: '不在場，重抽' }).click();
    await dialogOk(page, `Is ${name} not here?`);
    await waitToast(page, `已作廢，${name} 標記為離場，獎項回到待抽`, 'ok');
    await s2WaitReady(page, true);
    const r = await crossCheck(page);
    assert.equal(r.scr.view, 'ready');
    assert.equal(r.scr.prizeZh, 'iPad', '作廢的獎項要回到最前面可以重抽');
    assert.equal(r.scr.eligible, '1 person in the draw 可抽人數 1 位');
    const z = r.db.prizes2.find((x) => x.id === 'b005');
    assert.deepEqual([z.status, z.winnerId, z.winnerName, z.winnerTable, z.drawnAt, z.drawnSeq], ['pending', null, null, null, null, null]);
    const p = r.people.get(voided);
    assert.deepEqual([p.left, p.s2PrizeId], [true, null]);
    assert.ok(!r.pool.some((x) => x.id === voided), '離場的人不應該在可抽名單');
    const log = r.db.log.filter((l) => l.action === 'VOID_ABSENT');
    assert.equal(log.length, 1);
    assert.deepEqual([log[0].personId, log[0].prizeId], [voided, 'b005']);
    assert.ok(!r.scr.side.some((x) => x.name === name), '側欄不應該還列著被作廢的人');

    // 重抽：只會抽到還在場的人。
    const scr = await s2Draw(page);
    const r2 = await crossCheck(page);
    last = r2.db.prizes2.find((x) => x.id === 'b005').winnerId;
    assert.notEqual(last, voided, '被作廢的人又被抽到了');
    assert.ok(POOL.includes(last) && !winnersSeen.has(last));
    assert.equal(scr.winners[0].name, NAMES[Number(last.slice(1)) - 1]);
    winnersSeen.add(last);
    assert.equal(r2.pool.length, 0);
  });

  s.test('沒有人可抽時：抽獎鍵停用並說明原因', async () => {
    await s2Next(page);
    const r = await crossCheck(page);
    assert.equal(r.scr.view, 'ready');
    assert.equal(r.scr.prizeZh, '氣炸鍋');
    assert.equal(r.scr.ctaDisabled, true);
    assert.equal(r.scr.why, 'No one left in the draw. 沒有可抽的人');
    const before = await ownerGet('config/state');
    await page.locator(S2_CTA).click({ force: true, timeout: 2000 }).catch(() => {});
    await page.evaluate((sel) => document.querySelector(sel).click(), S2_CTA);
    await sleep(500);
    assert.equal((await ownerGet('config/state')).seq, before.seq, '沒有人可抽時不應該有任何寫入');
    assert.equal((await s2Read(page)).view, 'ready');
  });

  s.test('復原上一筆：得獎者回到可抽名單，獎項回到待抽', async () => {
    await clearToasts(page);
    const name = NAMES[Number(last.slice(1)) - 1];
    await page.locator('.stage-foot button', { hasText: '復原上一筆' }).click();
    const dlg = await waitDialog(page, '復原上一筆抽獎？');
    assert.match(await dlg.locator('.dialog-body').textContent(), new RegExp(`${name}（iPad）`));
    await dialogOk(page, '復原上一筆抽獎？');
    await waitToast(page, '已復原上一筆抽獎', 'ok');
    await s2WaitReady(page, true);
    const r = await crossCheck(page);
    assert.equal(r.scr.prizeZh, 'iPad');
    assert.equal(r.scr.eligible, '1 person in the draw 可抽人數 1 位');
    assert.deepEqual(r.pool.map((p) => p.id), [last]);
    const z = r.db.prizes2.find((x) => x.id === 'b005');
    assert.deepEqual([z.status, z.winnerId], ['pending', null]);
    assert.equal(r.people.get(last).s2PrizeId, null);
    assert.equal(r.people.get(last).left, false, '復原不是作廢，不應該標記離場');
    assert.equal(r.db.log.filter((l) => l.action === 'UNDO' && l.stage === 2).length, 1);
    assert.equal(r.db.state.s2.history.length, 3, '復原清單少一筆');
    winnersSeen.delete(last);
  });

  s.test('後台現場加碼紅包：抽獎畫面不用重新整理，下一個獎就是紅包', async () => {
    admin = await open(env.browser, env.base, 'admin.html#s2', VIEWPORTS.laptop);
    await login(admin, env.admin);
    await admin.waitForSelector('#page-s2:not([hidden])');
    await admin.fill('#cashForm2 input[name=sponsor]', '校長');
    await admin.fill('#cashForm2 input[name=amountEach]', '2000');
    await admin.fill('#cashForm2 input[name=count]', '1');
    await admin.click('#cashForm2 button[type=submit]');
    await waitToast(admin, '已新增 1 包紅包（下一個就抽）。', 'ok');
    await until(async () => (await s2Read(page)).prizeZh === '新台幣 $2,000', '抽獎畫面出現加碼的紅包');
    const r = await crossCheck(page);
    assert.equal(r.scr.view, 'ready');
    assert.equal(r.scr.sponsor, 'From 校長');
    assert.equal(r.scr.prizeEn, 'Cash $2,000');
    assert.equal(r.scr.stats, '已報到 8 位，可抽 1 位，待抽獎項 4 個');
    assert.equal(r.scr.ctaDisabled, false);
    assert.equal(r.pending[0].amount, 2000);
  });

  s.test('兩台同時按抽獎：獎只頒出一次，另一台看到提示並更新畫面', async (t) => {
    t.allow(/Failed to load resource.*(400|409)/);
    other = await open(env.browser, env.base, 'stage2.html', VIEWPORTS.ipad);
    await login(other, env.admin);
    await s2WaitReady(other, true);
    await until(async () => (await s2Read(other)).prizeZh === '新台幣 $2,000', '第二台也顯示紅包');
    await s2WaitReady(page, true);
    await clearToasts(page);
    const before = await snapshot();
    const envelope = before.prizes2.find((z) => z.amount === 2000);
    await clickTogether([[page, S2_CTA], [other, S2_CTA]]);
    // 成立的那一台會播動畫並顯示得獎者；沒成立的那一台回到等待畫面。
    await until(async () => {
      const [x, y] = [await s2Read(page), await s2Read(other)];
      return [x.view, y.view].sort().join() === 'ready,show';
    }, '一台顯示得獎者、另一台回到等待畫面', 30000);
    const [x, y] = [await s2Read(page), await s2Read(other)];
    const winner = x.view === 'show' ? page : other;
    const loser = x.view === 'show' ? other : page;
    const after = await snapshot();
    const z = after.prizes2.find((q) => q.id === envelope.id);
    assert.equal(z.status, 'drawn');
    assert.equal(z.winnerId, last, '這時只剩一位可抽');
    assert.equal(after.log.filter((l) => l.action === 'DRAW' && l.prizeId === envelope.id).length, 1, '同一個獎只能有一筆抽出紀錄');
    assert.equal(after.log.filter((l) => l.action === 'DRAW').length, before.log.filter((l) => l.action === 'DRAW').length + 1);
    assert.equal(after.prizes2.filter((q) => q.status === 'drawn').length, before.prizes2.filter((q) => q.status === 'drawn').length + 1);
    assert.equal(after.state.seq, before.state.seq + 1);
    assert.equal((x.view === 'show' ? x : y).winners[0].name, NAMES[Number(last.slice(1)) - 1]);
    const msgs = await toasts(loser, 'error');
    assert.equal(msgs.length, 1, '沒成立的那一台要有提示');
    assert.match(msgs[0], /這個獎項已經抽出或被移走了，畫面將更新|名單剛剛有變動，請再按一次/);
    assert.deepEqual(await toasts(winner, 'error'), []);
    // 沒成立的那一台已經更新：下一個獎是 iPad，而且沒有人可抽。
    await until(async () => (await s2Read(loser)).prizeZh === 'iPad', '另一台更新到下一個獎');
    const lr = await crossCheck(loser);
    assert.equal(lr.scr.ctaDisabled, true);
    assert.equal(lr.scr.why, 'No one left in the draw. 沒有可抽的人');
    await crossCheck(winner);
    winnersSeen.add(last);
    await s2Next(winner);
  });

  s.test('後台把離場的人改回在場：立刻回到可抽名單', async () => {
    await tab(admin, 'people');
    const row = admin.locator(`#peopleTable tbody tr[data-id=${voided}]`);
    assert.equal(await row.locator('input[data-f=left]').isChecked(), true, '後台要看得到離場註記');
    await row.locator('input[data-f=left]').uncheck();
    await until(async () => (await ownerGet(`people/${voided}`)).left === false, '離場註記取消');
    await until(async () => (await s2Read(page)).eligible === '1 person in the draw 可抽人數 1 位', '抽獎畫面的可抽人數更新');
    await s2WaitReady(page, true); // 剛按過「下一個」時抽獎鍵會短暫停用，等它恢復
    const r = await crossCheck(page);
    assert.deepEqual(r.pool.map((p) => p.id), [voided]);
    assert.equal(r.scr.ctaDisabled, false);
    assert.equal(r.scr.why, null);
  });

  s.test('沒有待抽獎項時：抽獎鍵停用並說明原因；獎項移回來後可以繼續抽', async () => {
    // 後台把剩下的獎項全部移到保留區。
    await tab(admin, 's2');
    for (;;) {
      const n = await admin.locator('#s2Pending .pitem').count();
      if (!n) break;
      await admin.locator('#s2Pending .pitem').first().getByRole('button', { name: '保留', exact: true }).click();
      await until(async () => (await admin.locator('#s2Pending .pitem').count()) === n - 1, '待抽清單少一個');
    }
    await until(async () => (await s2Read(page)).why === 'No prizes waiting. Add one on the admin page. 目前沒有待抽獎項', '抽獎畫面說明沒有待抽獎項');
    const r = await crossCheck(page);
    assert.equal(r.scr.ctaDisabled, true);
    assert.equal(r.scr.hasCard, false, '沒有獎項時不應該留著上一個獎的卡片');
    assert.equal(r.pending.length, 0);
    assert.equal(r.pool.length, 1);
    const before = await ownerGet('config/state');
    await page.evaluate((sel) => document.querySelector(sel).click(), S2_CTA);
    await sleep(400);
    assert.equal((await ownerGet('config/state')).seq, before.seq);

    // 從保留區指定「下一個就抽」。
    await admin.locator('#s2Hold .pitem', { hasText: 'iPad' }).getByRole('button', { name: '下一個就抽' }).click();
    await until(async () => (await s2Read(page)).prizeZh === 'iPad', '抽獎畫面出現 iPad');
    const scr = await s2Draw(page);
    assert.equal(scr.winners[0].name, NAMES[Number(voided.slice(1)) - 1], '改回在場的人可以得獎');
    winnersSeen.add(voided);
    await crossCheck(page);
    await s2Next(page);
  });

  s.test('最後結果：沒報到或不具資格的人從未得獎；第一階段得獎者也得獎了', async () => {
    const db = await snapshot();
    const draws = db.log.filter((l) => l.action === 'DRAW' && l.stage === 2);
    assert.equal(draws.length, 8, '單抽 1 + 三名 3 + iPad 2 + 紅包 1 + iPad 1');
    for (const l of draws) assert.ok(POOL.includes(l.personId), `${l.personName} 不在已報到且具資格的名單內，卻被抽到`);
    for (const id of NEVER) {
      const p = db.people.find((x) => x.id === id);
      assert.equal(p.s2PrizeId, null, `${p.name} 不應該有第二階段的獎`);
      assert.ok(!draws.some((l) => l.personId === id));
    }
    // 六位都得獎了，包含第一階段的得獎者 Alice。
    assert.deepEqual([...winnersSeen].sort(), POOL);
    const alice = db.people.find((p) => p.id === 'p001');
    assert.equal(alice.s1PrizeId, 'a001');
    assert.ok(alice.s2PrizeId, '第一階段得獎者在第二階段也可以得獎');
    // 被作廢的人在改回在場之前沒有再被抽到。
    const seqVoid = db.log.find((l) => l.action === 'VOID_ABSENT').seq;
    const again = draws.filter((l) => l.personId === voided && l.seq > seqVoid);
    assert.equal(again.length, 1, '被作廢的人只在後台改回在場之後才又被抽到一次');
    assert.equal(again[0].seq, Math.max(...draws.map((l) => l.seq)));
    // 每個獎最多一位得獎者，每個人最多一個第二階段的獎。
    const drawn = db.prizes2.filter((z) => z.status === 'drawn');
    assert.equal(drawn.length, 6);
    assert.equal(new Set(drawn.map((z) => z.winnerId)).size, 6);
    assert.equal(db.checkins.length, 8, '抽獎不會動到報到紀錄');
  });

  s.test('兩台裝置的競態：同時復原只撤銷一筆；過期的作廢視窗不會作廢到新的得獎者；動畫中被復原就不公布', async () => {
    await closeAll();
    await seedEvent({ admins: [env.admin], ...data() });
    const st = await open(env.browser, env.base, 'stage2.html', VIEWPORTS.laptop);
    await login(st, env.admin);
    const ad = await openIn(st.context(), env.base, 'admin.html#s2');
    await ad.waitForSelector('#page-s2:not([hidden])');
    const drawnCount = async () => (await ownerList('prizes2')).filter((z) => z.status === 'drawn').length;
    await s2WaitReady(st, true);
    await s2Draw(st);
    await s2Next(st);
    await s2WaitReady(st, true);
    await s2Draw(st);
    assert.equal(await drawnCount(), 2);

    // (1) 兩台都打開「復原上一筆」，先後按下確認。
    await st.locator('.stage-foot button', { hasText: '復原上一筆' }).click();
    await waitDialog(st, '復原上一筆抽獎？');
    await ad.click('#s2UndoBtn');
    await waitDialog(ad, '復原上一筆');
    await dialogOk(st, '復原上一筆抽獎？');
    await waitToast(st, '已復原上一筆抽獎', 'ok');
    await dialogOk(ad, '復原上一筆');
    await waitToast(ad, '畫面上的資料剛剛已經變更', 'error');
    assert.equal(await drawnCount(), 1, '只能撤銷一筆，先前公布的得獎者要保留');

    // (2) 後台打開作廢視窗後，抽獎畫面已經作廢並重抽給別人：後台按確認不能作廢到新的得獎者。
    await s2WaitReady(st, true);
    const w1 = (await s2Draw(st)).winners[0].name;
    await ad.locator('#s2Drawn .pitem', { hasText: w1 }).locator('button', { hasText: '不在場作廢' }).click();
    await waitDialog(ad, '不在場作廢');
    await st.locator('.winner button', { hasText: '不在場' }).click();
    await dialogOk(st, '不在場');
    await s2WaitReady(st, true);
    const w2 = (await s2Draw(st)).winners[0].name;
    assert.notEqual(w1, w2);
    await clearToasts(ad);
    await dialogOk(ad, '不在場作廢');
    await waitToast(ad, '畫面上的資料剛剛已經變更', 'error');
    const p2 = (await ownerList('people')).find((p) => p.name === w2);
    assert.ok(p2.s2PrizeId && !p2.left, `${w2} 的獎不應該被作廢`);

    // (3) 抽獎動畫進行中，後台復原這一筆：動畫結束後不能宣布沒有紀錄的得獎者。
    await s2Next(st);
    await s2WaitReady(st, true);
    const before = await drawnCount();
    await clearToasts(st);
    await st.click(S2_CTA);
    await st.waitForSelector('.stage-center.s2-anim');
    await until(async () => (await ad.locator('#s2Drawn .pitem').count()) === before + 1, '後台看到這一筆');
    await ad.click('#s2UndoBtn');
    await dialogOk(ad, '復原上一筆');
    await waitToast(ad, '已復原', 'ok');
    await waitToast(st, '這次抽獎剛剛已經從其他裝置復原或作廢', 'error');
    assert.equal(await st.locator('.winner').count(), 0);
    assert.equal(await drawnCount(), before);
    await st.context().close();
  }, { timeout: 120000 });
}
