// 5. 報到：來賓用手機自助報到（網址帶報到碼）與報到桌代為報到。
import assert from 'node:assert/strict';
import { open, login, until, waitToast, clearToasts, waitDialog, dialogOk, dialogCancel, layoutIssues, VIEWPORTS } from '../lib.mjs';
import { ownerGet, ownerList, ownerSet, ownerDelete } from '../../helpers/emu.mjs';
import { seedEvent, person } from '../seed.mjs';

const CODE = 'QRCODE27';
const NAMES = ['Alice Wang', 'Bob Chen', '陳小明', '林美麗', 'Carol Davis', 'David Evans', 'Emma Foster', '王大同',
  'Frank Green', 'Grace Hall', 'Henry Irving', '張雅婷', '李志明', '貴賓 張董'];

function people() {
  return NAMES.map((name, i) => person(i + 1, {
    name,
    category: i === 13 ? '來賓' : i % 2 ? '中學部' : '小學部',
    table: i === 13 ? '主桌' : 'ABCD'[i % 4],
    adults: [0, 3, 13].includes(i) ? 2 : 1,
    kids: i === 0 ? 1 : 0,
    s1: i !== 13,
    s2: i !== 13,
  }));
}

const phoneOpen = (env, hash) => open(env.browser, env.base, 'index.html' + hash, VIEWPORTS.phone, 2);
const view = (page) => page.evaluate(() => {
  const card = document.querySelector('.ck-card');
  return {
    zh: card.querySelector('.ck-msg .zh, .ck-head .zh') ? card.querySelector('.ck-msg .zh, .ck-head .zh').textContent : null,
    en: card.querySelector('.ck-msg .en, .ck-head .en') ? card.querySelector('.ck-msg .en, .ck-head .en').textContent : null,
    hint: card.querySelector('.ck-hint') ? card.querySelector('.ck-hint').textContent : null,
    names: [...card.querySelectorAll('.ck-name')].map((b) => b.querySelector('span').textContent),
    result: card.querySelector('.ck-result') ? {
      who: card.querySelector('.who').textContent,
      status: card.querySelector('.status').textContent,
      table: card.querySelector('.table') ? card.querySelector('.table').textContent : null,
      party: card.querySelector('.party') ? card.querySelector('.party').textContent : null,
    } : null,
  };
});

async function pick(page, query, name) {
  await page.fill('.ck-search', query);
  await page.locator('.ck-name', { hasText: name }).click();
  await page.locator('.ck-msg .zh', { hasText: `確認報到：${name}？` }).waitFor();
}

export default function register(s, env) {
  s.group('5 報到');
  let phone;
  let desk;
  let firstAt;

  s.test('沒有報到碼的網址：提示掃描 QR Code，不顯示名單', async () => {
    await seedEvent({ admins: [env.admin], code: CODE, people: people() });
    const p = await phoneOpen(env, '');
    await p.locator('.ck-msg .zh', { hasText: '請掃描會場的 QR Code 報到' }).waitFor();
    const v = await view(p);
    assert.equal(v.en, 'Please scan the QR code at the venue');
    assert.deepEqual(v.names, []);
    assert.equal(await p.locator('.ck-search').count(), 0);
    await p.context().close();
  });

  s.test('手機掃碼進入：要先輸入姓名才列出名單，搜尋不分大小寫與空白', async () => {
    phone = await phoneOpen(env, '#c=' + CODE);
    await phone.locator('.ck-head .zh', { hasText: '請找到自己的姓名並點選' }).waitFor();
    await until(async () => (await view(phone)).hint === '請輸入姓名的任何一部分Type any part of your name', '提示輸入姓名');
    assert.deepEqual((await view(phone)).names, [], '名單超過 12 人時不應該整份列出');
    assert.equal(await phone.locator('.ck-title .zh').textContent(), '測試抽獎');
    await phone.fill('.ck-search', 'a');
    assert.ok((await view(phone)).names.length > 3);
    await phone.fill('.ck-search', 'ALICEW');
    assert.deepEqual((await view(phone)).names, ['Alice Wang']);
    await phone.fill('.ck-search', '小明');
    assert.deepEqual((await view(phone)).names, ['陳小明']);
    await phone.fill('.ck-search', 'zzz');
    assert.match((await view(phone)).hint, /找不到符合的姓名/);
    assert.deepEqual(await layoutIssues(phone, ['.ck-search', '.ck-card']), []);
  });

  s.test('確認畫面按返回：不會報到', async () => {
    await pick(phone, 'alice', 'Alice Wang');
    await phone.locator('.ck-btn', { hasText: '返回' }).click();
    await phone.locator('.ck-head .zh').waitFor();
    assert.equal(await phone.inputValue('.ck-search'), 'alice', '返回後搜尋文字還在');
    assert.equal((await ownerList('checkins')).length, 0);
  });

  s.test('自助報到成功：顯示桌號與同行人數，資料庫有一筆紀錄', async () => {
    await pick(phone, 'alice', 'Alice Wang');
    await phone.locator('.ck-btn.primary', { hasText: '確認' }).click();
    await phone.locator('.ck-result').waitFor();
    const v = await view(phone);
    assert.equal(v.result.who, 'Alice Wang');
    assert.match(v.result.status, /已完成報到/);
    assert.equal(v.result.table, 'A');
    assert.match(v.result.party, /同行共 3 位/);
    const list = await ownerList('checkins');
    assert.equal(list.length, 1);
    assert.equal(list[0].id, `${CODE}_p001`);
    assert.deepEqual([list[0].pid, list[0].by], ['p001', 'self']);
    assert.ok(list[0].at, '要有報到時間');
    firstAt = list[0].at;
    assert.deepEqual(await layoutIssues(phone, ['.ck-result', '.ck-result .who', '.ck-result .table', '.ck-btn']), []);
  });

  s.test('重新整理手機：直接顯示剛才的報到結果', async () => {
    await phone.reload();
    await phone.locator('.ck-result').waitFor();
    const v = await view(phone);
    assert.equal(v.result.who, 'Alice Wang');
    assert.equal(v.result.table, 'A');
    assert.equal((await ownerList('checkins')).length, 1);
  });

  s.test('同一支手機再報到一次：顯示先前已報到，紀錄不會重複也不會被改寫', async () => {
    await phone.locator('.ck-btn', { hasText: '幫其他人報到' }).click();
    await phone.locator('.ck-head .zh').waitFor();
    await phone.fill('.ck-search', 'alice');
    const item = phone.locator('.ck-name', { hasText: 'Alice Wang' });
    assert.match(await item.textContent(), /已報到 Checked in/);
    await item.click();
    await phone.locator('.ck-btn.primary', { hasText: '確認' }).click();
    await phone.locator('.ck-result').waitFor();
    assert.match((await view(phone)).result.status, /您先前已報到/);
    const list = await ownerList('checkins');
    assert.equal(list.length, 1);
    assert.equal(list[0].at, firstAt, '報到時間不應該被第二次報到改掉');
  });

  s.test('另一支手機替同一人報到：顯示先前已報到', async () => {
    const other = await phoneOpen(env, '#c=' + CODE);
    await other.locator('.ck-head .zh').waitFor();
    await pick(other, 'alice w', 'Alice Wang');
    await other.locator('.ck-btn.primary', { hasText: '確認' }).click();
    await other.locator('.ck-result').waitFor();
    const v = await view(other);
    assert.match(v.result.status, /您先前已報到/);
    assert.equal(v.result.table, 'A');
    const list = await ownerList('checkins');
    assert.equal(list.length, 1);
    assert.equal(list[0].at, firstAt);
    await other.context().close();
  });

  s.test('同一支手機幫第二個人報到：兩位都記錄，畫面列出兩位', async () => {
    await phone.locator('.ck-btn', { hasText: '幫其他人報到' }).click();
    await pick(phone, '美麗', '林美麗');
    await phone.locator('.ck-btn.primary', { hasText: '確認' }).click();
    await phone.locator('.ck-result').waitFor();
    const v = await view(phone);
    assert.equal(v.result.who, '林美麗');
    assert.match(v.result.party, /同行共 2 位/);
    assert.match(await phone.locator('.ck-others').textContent(), /Alice Wang/);
    const list = await ownerList('checkins');
    assert.deepEqual(list.map((c) => c.id).sort(), [`${CODE}_p001`, `${CODE}_p004`]);
  });

  s.test('報到碼錯誤：報到失敗並說明，資料庫沒有紀錄', async (t) => {
    t.allow(/報到未成功|permission|Failed to load resource/i);
    const bad = await phoneOpen(env, '#c=WRONG999');
    await bad.locator('.ck-head .zh').waitFor();
    await pick(bad, 'bob', 'Bob Chen');
    await bad.locator('.ck-btn.primary', { hasText: '確認' }).click();
    await bad.locator('.ck-msg .zh', { hasText: '報到未成功' }).waitFor();
    const v = await view(bad);
    assert.equal(v.zh, '報到未成功：報到尚未開放，或這個 QR Code 已失效。請洽報到桌。');
    assert.equal(v.en, 'Check-in was not recorded. Please ask at the check-in desk.');
    assert.equal(v.result, null, '失敗時不能顯示桌號');
    assert.equal((await ownerList('checkins')).filter((c) => c.pid === 'p002').length, 0);
    // 重新整理後不能變成「已報到」。
    await bad.reload();
    await bad.locator('.ck-head .zh').waitFor();
    assert.equal(await bad.locator('.ck-result').count(), 0);
    await bad.context().close();
  });

  s.test('報到關閉：新開的手機看到「尚未開放或已結束」；正在搜尋的手機立刻換畫面', async () => {
    const searching = await phoneOpen(env, '#c=' + CODE);
    await searching.locator('.ck-head .zh').waitFor();
    await searching.fill('.ck-search', 'bob');
    const confirming = await phoneOpen(env, '#c=' + CODE);
    await confirming.locator('.ck-head .zh').waitFor();
    await pick(confirming, 'bob', 'Bob Chen');

    await ownerSet('config/public', { titleZh: '測試抽獎', titleEn: 'Test Raffle', theme: '🐐', opener: '董事長', checkinOpen: false });
    await searching.locator('.ck-msg .zh', { hasText: '報到尚未開放或已結束' }).waitFor();
    await confirming.locator('.ck-msg .zh', { hasText: '報到尚未開放或已結束' }).waitFor();
    assert.equal(await confirming.locator('.ck-btn.primary').count(), 0, '關閉後不能再按確認');

    const fresh = await phoneOpen(env, '#c=' + CODE);
    await fresh.locator('.ck-msg .zh', { hasText: '報到尚未開放或已結束' }).waitFor();
    assert.equal((await view(fresh)).en, 'Check-in is closed');
    assert.equal(await fresh.locator('.ck-search').count(), 0);
    assert.equal((await ownerList('checkins')).filter((c) => c.pid === 'p002').length, 0);

    // 已經報到的人，關閉後仍看得到自己的桌號。
    await phone.reload();
    await phone.locator('.ck-result').waitFor();

    // 重新開放後，不必重新整理就能繼續。
    await ownerSet('config/public', { titleZh: '測試抽獎', titleEn: 'Test Raffle', theme: '🐐', opener: '董事長', checkinOpen: true });
    await fresh.locator('.ck-head .zh', { hasText: '請找到自己的姓名並點選' }).waitFor();
    for (const p of [searching, confirming, fresh]) await p.context().close();
  });

  s.test('報到桌：顯示人數統計，自助報到的人標示「自助」', async () => {
    desk = await open(env.browser, env.base, 'desk.html', VIEWPORTS.ipad);
    await login(desk, env.admin);
    await desk.waitForSelector('.desk-list .desk-row');
    await until(async () => (await desk.locator('.desk-row').count()) === 14, '報到桌列出 14 位');
    assert.equal(await desk.locator('.desk-counts').textContent(), '已報到 2 / 受邀 14 位，總人數含同行 5（預計 18）');
    assert.match(await desk.locator('.desk-row.done[data-id=p001]').textContent(), /已報到[\s\S]*自助/);
    assert.match(await desk.locator('.desk-bar .badge').textContent(), /自助報到：開放中/);
    assert.equal(await desk.locator('.desk-notice').isHidden(), true);
    assert.deepEqual(await layoutIssues(desk, ['.desk-bar', '.desk-row']).then((x) => x.filter((m) => !m.includes('超出視窗上下'))), []);
  });

  s.test('報到桌：搜尋後點一下完成報到', async () => {
    await clearToasts(desk);
    await desk.fill('.ck-search', 'bob');
    await until(async () => (await desk.locator('.desk-row').count()) === 1, '搜尋只剩一位');
    await desk.click('button.desk-row[data-id=p002]');
    await waitToast(desk, 'Bob Chen 已報到，B 桌', 'ok');
    await desk.locator('.desk-row.done[data-id=p002]').waitFor();
    const c = await ownerGet(`checkins/${CODE}_p002`);
    assert.deepEqual([c.pid, c.by], ['p002', 'desk']);
    assert.ok(c.at);
    assert.equal(await desk.inputValue('.ck-search'), '', '報到後搜尋框清空，接待下一位');
    await until(async () => (await desk.locator('.desk-counts').textContent()).startsWith('已報到 3 / 受邀 14 位'), '人數更新');
  });

  s.test('報到桌：取消報到要再確認；按返回不取消，按取消報到才刪除', async () => {
    await clearToasts(desk);
    const row = desk.locator('.desk-row.done[data-id=p002]');
    await row.locator('button', { hasText: '取消' }).click();
    const dlg = await waitDialog(desk, '取消報到');
    assert.match(await dlg.locator('.dialog-body').textContent(), /確定要取消「Bob Chen」的報到嗎/);
    await dialogCancel(desk, '取消報到');
    assert.ok(await ownerGet(`checkins/${CODE}_p002`), '按返回不應該取消');

    await row.locator('button', { hasText: '取消' }).click();
    await dialogOk(desk, '取消報到');
    await waitToast(desk, '已取消 Bob Chen 的報到');
    await desk.locator('button.desk-row[data-id=p002]').waitFor();
    assert.equal(await ownerGet(`checkins/${CODE}_p002`), null);
    await until(async () => (await desk.locator('.desk-counts').textContent()).startsWith('已報到 2 / 受邀 14 位'), '人數更新');
  });

  s.test('報到桌：輸入姓名按 Enter 也能報到；篩選「未報到」「已報到」', async () => {
    await clearToasts(desk);
    await desk.fill('.ck-search', 'carol');
    await until(async () => (await desk.locator('.desk-row').count()) === 1, '搜尋只剩一位');
    await desk.press('.ck-search', 'Enter');
    await waitToast(desk, 'Carol Davis 已報到，A 桌', 'ok');
    assert.equal((await ownerGet(`checkins/${CODE}_p005`)).by, 'desk');
    await desk.click('[data-filter=done]');
    await until(async () => (await desk.locator('.desk-row').count()) === 3, '已報到 3 位');
    assert.equal(await desk.locator('[data-filter=done]').textContent(), '已報到 3');
    await desk.click('[data-filter=todo]');
    await until(async () => (await desk.locator('.desk-row').count()) === 11, '未報到 11 位');
    await desk.click('[data-filter=all]');
  });

  s.test('報到桌：手機自助報到的人會即時出現在報到桌', async () => {
    const p = await phoneOpen(env, '#c=' + CODE);
    await p.locator('.ck-head .zh').waitFor();
    await pick(p, 'grace', 'Grace Hall');
    await p.locator('.ck-btn.primary', { hasText: '確認' }).click();
    await p.locator('.ck-result').waitFor();
    await desk.locator('.desk-row.done[data-id=p010]').waitFor();
    assert.match(await desk.locator('.desk-row.done[data-id=p010]').textContent(), /自助/);
    await p.context().close();
  });

  s.test('報到桌取消某人的報到後，那個人的手機重新開啟不應該再顯示「已完成報到」', async () => {
    // Alice 用手機自助報到過；工作人員在報到桌把她取消（或彩排後清除了報到紀錄）。
    // 之後她再打開報到頁：資料庫已經沒有她的報到，她也不在第二階段的可抽名單上。
    await clearToasts(desk);
    await desk.locator('.desk-row.done[data-id=p001] button', { hasText: '取消' }).click();
    await dialogOk(desk, '取消報到');
    await desk.locator('button.desk-row[data-id=p001]').waitFor();
    assert.equal(await ownerGet(`checkins/${CODE}_p001`), null);
    await ownerDelete(`checkins/${CODE}_p004`);
    await phone.reload();
    await phone.waitForSelector('.ck-card > *');
    // 給頁面一點時間向伺服器確認。
    const shown = await until(async () => (await phone.locator('.ck-result').count()) === 0, '手機仍顯示「已完成報到」，但資料庫裡已經沒有這筆報到', 6000).then(() => false, () => true);
    const v = await view(phone);
    assert.equal(shown, false, `手機仍顯示「${v.result && v.result.who} ${v.result && v.result.status}」，但資料庫裡已經沒有這筆報到（這位不會在可抽名單上）`);
  });
}
