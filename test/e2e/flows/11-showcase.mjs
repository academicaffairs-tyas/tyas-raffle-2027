// 11. 展示用截圖與版面檢查：用接近實際規模的資料（60 位教職員、中英文姓名、較長的獎項名稱），
//     在投影（1920×1080）、筆電（1366×768）、iPad 橫向（1180×820）、手機（390×844）各拍一輪，
//     同時用程式檢查有沒有溢出、裁切、重疊或按不到的按鈕。截圖存到 test/e2e/shots/。
import assert from 'node:assert/strict';
import { open, login, until, shot, layoutIssues, stageLayout, closeAll, VIEWPORTS } from '../lib.mjs';
import { ownerList } from '../../helpers/emu.mjs';
import { seedEvent, showcasePeople, showcasePrizes1, showcasePrizes2, fastForwardS1, LONG_NAME } from '../seed.mjs';
import { s1Wait, s1Press, s2WaitReady, s2WaitShow, s2Next, s2Read, S2_CTA } from '../stage.mjs';

const PUB = { titleZh: '2027 桃園美國學校歲末抽獎', titleEn: 'TYAS 2027 Year End Raffle', theme: '🐑', opener: '董事長 王大明', checkinOpen: true };

export default function register(s, env) {
  s.group('11 展示截圖與版面');

  /** 拍一張並做版面檢查；問題先收集起來，案例最後一起回報，這樣每張圖都拍得到。 */
  function collector() {
    const issues = [];
    return {
      issues,
      async snap(page, name, check = 'stage', opts = {}) {
        // 彩帶與提示會蓋住畫面，等它們消失再拍。
        await page.waitForSelector('canvas.confetti', { state: 'detached', timeout: 12000 }).catch(() => {});
        await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
        if (env.shots) env.shotFiles.push(await shot(page, name, opts));
        const found = check === 'stage' ? await stageLayout(page) : await layoutIssues(page, Array.isArray(check) ? check : []);
        for (const f of found) issues.push(`[${name}] ${f}`);
      },
      done() {
        assert.deepEqual(issues, [], '版面問題：\n  ' + issues.join('\n  '));
      },
    };
  }

  s.test('第一階段（投影 1920×1080 與 iPad）：開場、輪到某人、獎項揭曉', async () => {
    const c = collector();
    await seedEvent({ admins: [env.admin], pub: PUB, people: showcasePeople(60), prizes1: showcasePrizes1(60) });
    const page = await open(env.browser, env.base, 'stage1.html', VIEWPORTS.projector);
    await login(page, env.admin);
    await s1Wait(page, 'OPENING');
    await c.snap(page, 'stage1-opening');
    await s1Press(page, 'PRIZE');
    await c.snap(page, 'stage1-person-up');
    await s1Press(page, 'PERSON');
    await c.snap(page, 'stage1-prize-revealed');

    const ipad = await open(env.browser, env.base, 'stage1.html', VIEWPORTS.ipad);
    await login(ipad, env.admin);
    await s1Wait(ipad, 'PERSON');
    await c.snap(ipad, 'ipad-stage1-prize-revealed');
    await s1Press(ipad, 'PRIZE');
    await c.snap(ipad, 'ipad-stage1-person-up');
    await s1Wait(page, 'PRIZE');
    c.done();
  });

  s.test('第一階段（投影與 iPad）：60 位抽到最後兩位，進入結束畫面', async () => {
    const c = collector();
    const people = showcasePeople(60);
    const prizes1 = showcasePrizes1(60);
    const s1 = fastForwardS1(people, prizes1, 58, PUB.opener);
    await closeAll(); // 重新準備資料前先關掉上一個案例的分頁
    await seedEvent({ admins: [env.admin], pub: PUB, people, prizes1, state: { seq: 116, testMode: false, s1 } });
    const page = await open(env.browser, env.base, 'stage1.html', VIEWPORTS.projector);
    await login(page, env.admin);
    await s1Wait(page, 'PERSON');
    await c.snap(page, 'stage1-midway-long-list');
    await s1Press(page, 'PRIZE');
    await s1Press(page, 'PERSON');
    await s1Press(page, 'PRIZE');
    await s1Press(page, 'DONE');
    await c.snap(page, 'stage1-done');
    const ipad = await open(env.browser, env.base, 'stage1.html', VIEWPORTS.ipad);
    await login(ipad, env.admin);
    await s1Wait(ipad, 'DONE');
    await c.snap(ipad, 'ipad-stage1-done');
    const drawn = (await ownerList('prizes1')).filter((z) => z.status === 'drawn');
    assert.equal(drawn.length, 60);
    c.done();
  }, { timeout: 240000 });

  let stage2Ready = false;

  s.test('第二階段（投影 1920×1080）：等待抽獎、單一得獎者、一次十位得獎者', async () => {
    const c = collector();
    const people = showcasePeople(60);
    const prizes1 = showcasePrizes1(60);
    const s1 = { ...fastForwardS1(people, prizes1, 60, PUB.opener), step: 'DONE' };
    const checkins = people.filter((p, i) => i % 5 !== 2 && i < 60).map((p, i) => ({ pid: p.id, by: i % 3 ? 'self' : 'desk' }));
    await closeAll();
    await seedEvent({ admins: [env.admin], pub: PUB, people, prizes1, prizes2: showcasePrizes2(), checkins, state: { seq: 120, testMode: false, s1 } });
    const page = await open(env.browser, env.base, 'stage2.html', VIEWPORTS.projector);
    await login(page, env.admin);
    await s2WaitReady(page, true);
    await c.snap(page, 'stage2-ready');
    await page.click(S2_CTA);
    await s2WaitShow(page);
    await c.snap(page, 'stage2-single-winner');
    await s2Next(page);
    await s2WaitReady(page, true);
    for (let i = 0; i < 9; i++) await page.click('.stepper button[aria-label="增加一名"]');
    assert.equal((await s2Read(page)).cta, '抽出 10 名');
    await c.snap(page, 'stage2-ready-batch');
    await page.click(S2_CTA);
    await s2WaitShow(page);
    await page.waitForFunction(() => document.querySelectorAll('.stage-center.s2-show:not(.s2-anim) .winner').length === 10, null, { timeout: 30000 });
    await c.snap(page, 'stage2-batch-winners');
    await s2Next(page);
    stage2Ready = true;
    c.done();
  }, { timeout: 240000 });

  s.test('第二階段（iPad 1180×820）：等待抽獎、單一得獎者、一次五位得獎者', async () => {
    const c = collector();
    assert.ok(stage2Ready, '上一個案例沒有完成');
    const ipad = await open(env.browser, env.base, 'stage2.html', VIEWPORTS.ipad);
    await login(ipad, env.admin);
    await s2WaitReady(ipad, true);
    await c.snap(ipad, 'ipad-stage2-ready');
    await ipad.click(S2_CTA);
    await s2WaitShow(ipad);
    await c.snap(ipad, 'ipad-stage2-single-winner');
    await s2Next(ipad);
    await s2WaitReady(ipad, true);
    for (let i = 0; i < 4; i++) await ipad.click('.stepper button[aria-label="增加一名"]');
    await ipad.click(S2_CTA);
    await s2WaitShow(ipad);
    await ipad.waitForFunction(() => document.querySelectorAll('.stage-center.s2-show:not(.s2-anim) .winner').length === 5, null, { timeout: 30000 });
    await c.snap(ipad, 'ipad-stage2-batch-winners');
    await s2Next(ipad);
    c.done();
  }, { timeout: 240000 });

  s.test('後台（筆電 1366×768）：總覽、名單、第一與第二階段獎項、紀錄', async () => {
    const c = collector();
    const page = await open(env.browser, env.base, 'admin.html', VIEWPORTS.laptop);
    await login(page, env.admin);
    await page.waitForSelector('#page-overview:not([hidden])');
    await page.waitForSelector('#sponsorTable');
    const wide = ['.panel-head', '.tabs', '.card', '.btn', 'table.t', '.qr', '#checkinUrl', '.stat', '.pitem', '.pitem .acts', '.field input', '.zone'];
    const noVertical = (list) => list.filter((m) => !m.includes('超出視窗上下'));
    const snapPage = async (name) => {
      if (env.shots) env.shotFiles.push(await shot(page, name));
      if (env.shots) env.shotFiles.push(await shot(page, name + '-full', { fullPage: true }));
      for (const f of noVertical(await layoutIssues(page, wide))) c.issues.push(`[${name}] ${f}`);
    };
    await snapPage('admin-overview');
    for (const [tabId, name, ready] of [
      ['people', 'admin-people', '#peopleTable tbody tr[data-id]'],
      ['s1', 'admin-stage1-prizes', '#s1Drawn tbody tr'],
      ['s2', 'admin-stage2-prizes', '#s2Pending .pitem'],
      ['log', 'admin-log', '#logTable tbody tr'],
    ]) {
      await page.click(`.tab[data-tab=${tabId}]`);
      await page.waitForSelector(`#page-${tabId}:not([hidden])`);
      await page.waitForSelector(ready);
      await snapPage(name);
    }
    c.done();
  });

  s.test('後台（iPad 1180×820）：第二階段獎項分頁（當天多半用 iPad 操作加碼）', async () => {
    const c = collector();
    const page = await open(env.browser, env.base, 'admin.html#s2', VIEWPORTS.ipad);
    await login(page, env.admin);
    await page.waitForSelector('#s2Pending .pitem');
    if (env.shots) env.shotFiles.push(await shot(page, 'ipad-admin-stage2-prizes'));
    for (const f of (await layoutIssues(page, ['.panel-head', '.tabs', '.card', '.btn', '.pitem', '.pitem .acts', '.field input', '.zone'])).filter((m) => !m.includes('超出視窗上下'))) c.issues.push(`[ipad-admin-stage2-prizes] ${f}`);
    c.done();
  });

  s.test('報到桌（筆電與 iPad）', async () => {
    const c = collector();
    for (const [vp, name] of [[VIEWPORTS.laptop, 'desk'], [VIEWPORTS.ipad, 'ipad-desk']]) {
      const page = await open(env.browser, env.base, 'desk.html', vp);
      await login(page, env.admin);
      await page.waitForSelector('.desk-list .desk-row');
      await until(async () => (await page.locator('.desk-row').count()) >= 60, '報到桌名單載入');
      if (env.shots) env.shotFiles.push(await shot(page, name));
      for (const f of (await layoutIssues(page, ['.panel-head', '.desk-bar', '.desk-row', '.desk-counts', '.desk-table'])).filter((m) => !m.includes('超出視窗上下'))) c.issues.push(`[${name}] ${f}`);
      await page.fill('.ck-search', 'rodriguez');
      await until(async () => (await page.locator('.desk-row').count()) === 1, '搜尋長姓名');
      if (env.shots) env.shotFiles.push(await shot(page, name + '-search'));
      for (const f of (await layoutIssues(page, ['.desk-row', '.desk-who .n'])).filter((m) => !m.includes('超出視窗上下'))) c.issues.push(`[${name}-search] ${f}`);
    }
    c.done();
  });

  s.test('列印頁（筆電 1366×768 與 A4 列印樣式）', async () => {
    const c = collector();
    const page = await open(env.browser, env.base, 'print.html', VIEWPORTS.laptop);
    await login(page, env.admin);
    await page.waitForSelector('#stage1 table.sheet tbody tr');
    if (env.shots) env.shotFiles.push(await shot(page, 'print'));
    if (env.shots) env.shotFiles.push(await shot(page, 'print-full', { fullPage: true }));
    for (const f of (await layoutIssues(page, ['.panel-head', 'table.sheet', '.sheet-head', '.left-list'])).filter((m) => !m.includes('超出視窗上下'))) c.issues.push(`[print] ${f}`);
    await page.emulateMedia({ media: 'print' });
    await page.setViewportSize({ width: 794, height: 1123 });
    if (env.shots) env.shotFiles.push(await shot(page, 'print-a4'));
    for (const f of (await layoutIssues(page, ['table.sheet', '.sheet-head'])).filter((m) => !m.includes('超出視窗上下'))) c.issues.push(`[print-a4] ${f}`);
    const cut = await page.evaluate(() => [...document.querySelectorAll('table.sheet td')].filter((td) => td.scrollWidth > td.clientWidth + 1).map((td) => td.textContent.slice(0, 30)));
    if (cut.length) c.issues.push(`[print-a4] 有 ${cut.length} 個儲存格的內容比欄位寬：${cut.slice(0, 3).join('、')}`);
    c.done();
  });

  s.test('自助報到（手機 390×844）：搜尋、確認、成功', async () => {
    const c = collector();
    const page = await open(env.browser, env.base, 'index.html#c=TESTCODE', VIEWPORTS.phone, 2);
    await page.locator('.ck-head .zh').waitFor();
    const sel = ['.ck-title', '.ck-card', '.ck-search', '.ck-name', '.ck-btn', '.ck-result', '.ck-result .who', '.ck-result .table'];
    const snap = async (name) => {
      if (env.shots) env.shotFiles.push(await shot(page, name));
      for (const f of (await layoutIssues(page, sel)).filter((m) => !m.includes('超出視窗上下'))) c.issues.push(`[${name}] ${f}`);
    };
    await snap('checkin-start');
    await page.fill('.ck-search', 'an');
    await until(async () => (await page.locator('.ck-name').count()) > 2, '搜尋結果');
    await snap('checkin-search');
    await page.fill('.ck-search', 'maria');
    await page.locator('.ck-name', { hasText: LONG_NAME }).click();
    await page.locator('.ck-msg .zh', { hasText: '確認報到' }).waitFor();
    await snap('checkin-confirm');
    await page.locator('.ck-btn.primary', { hasText: '確認' }).click();
    await page.locator('.ck-result').waitFor();
    await snap('checkin-success');
    // 桌號是「主桌」這種中文字時的成功畫面。
    const guest = await open(env.browser, env.base, 'index.html#c=TESTCODE', VIEWPORTS.phone, 2);
    await guest.locator('.ck-head .zh').waitFor();
    await guest.fill('.ck-search', '董事長');
    await guest.locator('.ck-name', { hasText: '董事長 王大明' }).click();
    await guest.locator('.ck-btn.primary', { hasText: '確認' }).click();
    await guest.locator('.ck-result').waitFor();
    if (env.shots) env.shotFiles.push(await shot(guest, 'checkin-success-guest'));
    for (const f of (await layoutIssues(guest, sel)).filter((m) => !m.includes('超出視窗上下'))) c.issues.push(`[checkin-success-guest] ${f}`);
    c.done();
  });
}
