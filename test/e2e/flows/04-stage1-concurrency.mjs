// 4. 第一階段：兩台裝置（兩個獨立的瀏覽器環境）在同一步同時按下按鈕，只會成立一筆；
//    另一台會看到提示，並自動跟上最新的畫面，可以繼續操作。
import assert from 'node:assert/strict';
import { open, login, clickTogether, clearToasts, toasts, VIEWPORTS } from '../lib.mjs';
import { ownerGet, ownerList } from '../../helpers/emu.mjs';
import { seedEvent, person, prize } from '../seed.mjs';
import { s1Wait, s1Read, s1Press } from '../stage.mjs';
import { crossCheck } from './03-stage1-chain.mjs';

const N = 6;

export default function register(s, env) {
  s.group('4 第一階段：兩台同時操作');
  let a;
  let b;

  /** 兩台同時按，等兩邊都停在 next；回傳 { winner, loser, msg }。 */
  async function race(t, next, action) {
    // 沒成立的那一筆交易會被伺服器以 400/409 拒絕，瀏覽器會把它記成一行 console error，屬於預期。
    t.allow(/Failed to load resource.*(400|409)/);
    await Promise.all([a.waitForSelector('#s1Cta:not([disabled])'), b.waitForSelector('#s1Cta:not([disabled])')]);
    await clearToasts(a);
    await clearToasts(b);
    const before = await ownerGet('config/state');
    const logBefore = (await ownerList('log')).length;
    await clickTogether([[a, '#s1Cta'], [b, '#s1Cta']]);
    await Promise.all([s1Wait(a, next), s1Wait(b, next)]);
    const after = await ownerGet('config/state');
    assert.equal(after.seq, (before.seq || 0) + 1, '同時按兩次，只能成立一步');
    const log = await ownerList('log');
    assert.equal(log.length, logBefore + 1, '只能多一筆紀錄');
    assert.equal(log.filter((l) => l.seq === after.seq)[0].action, action);
    const [ea, eb] = [await toasts(a, 'error'), await toasts(b, 'error')];
    assert.equal(ea.length + eb.length, 1, `應該剛好有一台看到提示：A=${JSON.stringify(ea)} B=${JSON.stringify(eb)}`);
    const msg = (ea[0] || eb[0]);
    assert.match(msg, /狀態已變更，請看畫面後再操作|剛剛有變動，請再按一次/);
    // 兩台畫面一致，而且都與資料庫一致。
    const ra = await crossCheck(a, N);
    const rb = await crossCheck(b, N);
    assert.equal(ra.scr.name, rb.scr.name);
    assert.equal(ra.scr.prizeZh, rb.scr.prizeZh);
    assert.equal(ra.scr.cta, rb.scr.cta);
    return { winner: ea.length ? b : a, loser: ea.length ? a : b, msg, scr: ra.scr };
  }

  s.test('兩台都開在開場畫面', async () => {
    await seedEvent({
      admins: [env.admin],
      people: Array.from({ length: N }, (_, i) => person(i + 1)),
      prizes1: Array.from({ length: N }, (_, i) => prize('a00' + (i + 1), i + 1)),
    });
    a = await open(env.browser, env.base, 'stage1.html', VIEWPORTS.laptop);
    b = await open(env.browser, env.base, 'stage1.html', VIEWPORTS.ipad);
    await Promise.all([login(a, env.admin), login(b, env.admin)]);
    await Promise.all([s1Wait(a, 'OPENING'), s1Wait(b, 'OPENING')]);
  });

  s.test('同時按「抽出第一位」：只抽出一位', async (t) => {
    const r = await race(t, 'PRIZE', 'PICK_PERSON');
    assert.equal((await ownerGet('config/state')).s1.history.length, 1);
    assert.equal(r.scr.cta, '抽我的獎');
  });

  s.test('同時按「抽我的獎」：只抽出一個獎', async (t) => {
    const r = await race(t, 'PERSON', 'PICK_PRIZE');
    const prizes = await ownerList('prizes1');
    assert.equal(prizes.filter((z) => z.status === 'drawn').length, 1);
    assert.equal(r.scr.cta, '抽下一位');
  });

  s.test('同時按「抽下一位」：只抽出一位，剛才沒成立的那一台可以接著操作', async (t) => {
    const r = await race(t, 'PRIZE', 'PICK_PERSON');
    // 沒成立的那一台已經跟上，直接由它繼續抽獎。
    await s1Press(r.loser, 'PERSON');
    await s1Wait(r.winner, 'PERSON');
    const ra = await crossCheck(r.loser, N);
    const rb = await crossCheck(r.winner, N);
    assert.equal(ra.drawn.length, 2);
    assert.equal(rb.scr.prizeZh, ra.scr.prizeZh);
  });

  s.test('同一台連按兩下：只成立一步', async () => {
    const before = await ownerGet('config/state');
    await a.waitForSelector('#s1Cta:not([disabled])');
    await a.evaluate(() => {
      const btn = document.querySelector('#s1Cta');
      btn.click();
      btn.click();
      btn.click();
    });
    await s1Wait(a, 'PRIZE');
    await s1Wait(b, 'PRIZE');
    assert.equal((await ownerGet('config/state')).seq, before.seq + 1);
    await crossCheck(a, N);
  });

  s.test('一台的動畫還在播，另一台先按了下一步：動畫結束後畫面跟上最新狀態', async () => {
    // A 按「抽我的獎」（動畫約 2.6 秒）；B 一收到結果就按「抽下一位」。
    await a.click('#s1Cta');
    await s1Wait(b, 'PERSON'); // B 由即時同步收到結果
    assert.equal((await s1Read(a)).busy, true, 'A 的動畫應該還在播');
    await s1Press(b, 'PRIZE');
    await s1Wait(a, 'PRIZE');
    const ra = await crossCheck(a, N);
    const rb = await crossCheck(b, N);
    assert.equal(ra.scr.name, rb.scr.name, 'A 的動畫結束後應該顯示 B 抽出的下一位');
    assert.equal(ra.drawn.length, 3);
  });

  s.test('兩台輪流抽到結束：一人一獎，兩台都停在結束畫面', async () => {
    let turn = 0;
    for (;;) {
      const page = turn++ % 2 ? a : b;
      const scr = await s1Read(page);
      if (scr.step === 'DONE') break;
      const state = await ownerGet('config/state');
      const drawn = state.s1.history.filter((h) => h.t === 'prize').length;
      const next = scr.step === 'PRIZE' ? (drawn + 1 >= N ? 'DONE' : 'PERSON') : 'PRIZE';
      await s1Press(page, next);
      await Promise.all([s1Wait(a, next), s1Wait(b, next)]);
    }
    const ra = await crossCheck(a, N);
    const rb = await crossCheck(b, N);
    assert.equal(ra.scr.step, 'DONE');
    assert.equal(rb.scr.step, 'DONE');
    assert.equal(ra.drawn.length, N);
    const people = await ownerList('people');
    assert.equal(new Set(people.map((p) => p.s1PrizeId)).size, N);
    assert.ok(people.every((p) => p.s1PrizeId));
    const log = await ownerList('log');
    assert.equal(log.filter((l) => l.action === 'PICK_PERSON').length, N);
    assert.equal(log.filter((l) => l.action === 'PICK_PRIZE').length, N);
  }, { timeout: 240000 });
}
