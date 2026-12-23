// 1. 登入：密碼錯誤、非管理員帳號、管理員登入、登出，以及各個需登入的頁面都會擋下未登入者。
import assert from 'node:assert/strict';
import { open, login, until } from '../lib.mjs';
import { seedEvent } from '../seed.mjs';

export default function register(s, env) {
  s.group('1 登入');
  let page;

  s.test('未登入開啟後台：只看到登入畫面，沒有任何資料', async () => {
    await seedEvent({ admins: [env.admin] });
    page = await open(env.browser, env.base, 'admin.html');
    await page.waitForSelector('#loginForm');
    assert.equal(await page.locator('#loginForm h3').textContent(), '管理員登入');
    assert.equal(await page.locator('.panel-head').count(), 0, '登入前不應該出現後台');
  });

  s.test('密碼錯誤：顯示看得懂的錯誤，仍停在登入畫面', async (t) => {
    t.allow(/Failed to load resource.*400/);
    await page.fill('#loginForm input[name=email]', env.admin.email);
    await page.fill('#loginForm input[name=password]', 'wrong-password');
    await page.click('#loginForm button[type=submit]');
    await until(async () => (await page.locator('#loginForm .error-text').textContent()) !== '', '登入錯誤訊息');
    assert.equal(await page.locator('#loginForm .error-text').textContent(), '帳號或密碼不正確');
    assert.equal(await page.locator('.panel-head').count(), 0);
    assert.equal(await page.locator('#loginForm button[type=submit]').isDisabled(), false, '登入鍵要能再按');
  });

  s.test('不存在的帳號：同樣顯示帳號或密碼不正確', async (t) => {
    t.allow(/Failed to load resource.*400/);
    await page.fill('#loginForm input[name=email]', 'nobody@test.local');
    await page.fill('#loginForm input[name=password]', 'whatever1');
    await page.click('#loginForm button[type=submit]');
    await until(async () => (await page.locator('#loginForm .error-text').textContent()) !== '', '登入錯誤訊息');
    assert.equal(await page.locator('#loginForm .error-text').textContent(), '帳號或密碼不正確');
  });

  s.test('不在管理員名單的帳號：被拒絕並登出', async () => {
    await page.fill('#loginForm input[name=email]', env.user.email);
    await page.fill('#loginForm input[name=password]', env.user.password);
    await page.click('#loginForm button[type=submit]');
    await page.locator('#loginForm .error-text', { hasText: '這個帳號不在管理員名單內。' }).waitFor();
    assert.equal(await page.locator('.panel-head').count(), 0, '非管理員不應該看到後台');
    // 確認真的被登出，而不是只蓋了一層登入畫面。
    const signedIn = await page.evaluate(async () => {
      const { auth } = await import('/js/store.js');
      return !!auth.currentUser;
    });
    assert.equal(signedIn, false);
  });

  s.test('管理員登入：進入後台', async () => {
    await login(page, env.admin);
    await page.waitForSelector('#page-overview:not([hidden])');
    assert.equal(await page.locator('.panel-head h1').textContent(), '抽獎後台');
    assert.equal(await page.locator('#loginForm').count(), 0);
  });

  s.test('重新整理後仍是登入狀態', async () => {
    await page.reload();
    await page.waitForSelector('#page-overview:not([hidden])');
    assert.equal(await page.locator('#loginForm').count(), 0);
  });

  s.test('登出：回到登入畫面', async () => {
    await page.locator('.panel-head button', { hasText: '登出' }).click();
    await page.waitForSelector('#loginForm');
    assert.equal(await page.locator('#page-overview:not([hidden])').count(), 0);
  });

  for (const file of ['stage1.html', 'stage2.html', 'desk.html', 'print.html']) {
    s.test(`未登入開啟 ${file}：只有登入畫面`, async () => {
      const p = await open(env.browser, env.base, file);
      await p.waitForSelector('#loginForm');
      // 登入畫面後面不能先畫出任何名單或獎項。
      const text = await p.locator('#app').innerText();
      assert.equal(text.trim(), '', `${file} 在登入前不應該有內容：${text.slice(0, 80)}`);
      await p.context().close();
    });
  }
}
