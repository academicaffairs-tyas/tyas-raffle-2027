// 流程測試共用：啟動靜態伺服器、開瀏覽器、登入、截圖。
// 需先啟動 Firebase Emulator（npm run test:e2e 會代為啟動）。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const SHOTS = path.join(ROOT, 'test/e2e/shots');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };

/** 啟動靜態伺服器，回傳 { url, close }。 */
export function serve(port = 5055) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (p.endsWith('/')) p += 'index.html';
      const file = path.join(ROOT, p);
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(port, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) }));
  });
}

export async function launch() {
  const { chromium } = require('playwright');
  return chromium.launch();
}

export const VIEWPORTS = {
  projector: { width: 1920, height: 1080 },
  ipad: { width: 1180, height: 820 },
  laptop: { width: 1366, height: 768 },
  phone: { width: 390, height: 844 },
};

/**
 * 開一個新分頁。回傳的 page 會把 console error 與未攔截的例外收集到 page.errors。
 * 模擬器環境下「permission-denied」之外的錯誤都算測試失敗的線索。
 */
export async function open(browser, base, file, viewport = VIEWPORTS.laptop, scale = 1) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: scale, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') page.errors.push('console: ' + m.text());
  });
  await page.goto(`${base}/${file}`);
  return page;
}

/** 在登入畫面輸入帳密（ui.js requireAdmin 產生的 #loginForm）。 */
export async function login(page, { email, password }) {
  await page.waitForSelector('#loginForm');
  await page.fill('#loginForm input[name=email]', email);
  await page.fill('#loginForm input[name=password]', password);
  await page.click('#loginForm button[type=submit]');
  await page.waitForSelector('#loginForm', { state: 'detached', timeout: 15000 });
}

export async function shot(page, name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  const file = path.join(SHOTS, name + '.png');
  await page.screenshot({ path: file });
  return file;
}

/** 等到條件成立（輪詢），逾時丟出帶訊息的錯誤。 */
export async function until(fn, message, timeout = 15000, interval = 150) {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - start > timeout) throw new Error('timeout: ' + message);
    await new Promise((r) => setTimeout(r, interval));
  }
}

/** 簡單的測試登記與執行器：每個案例獨立計成功或失敗，最後回傳失敗數。 */
export function suite() {
  const cases = [];
  return {
    test(name, fn) {
      cases.push({ name, fn });
    },
    async run() {
      let failed = 0;
      for (const c of cases) {
        const t0 = Date.now();
        try {
          await c.fn();
          console.log(`ok   - ${c.name} (${Date.now() - t0} ms)`);
        } catch (e) {
          failed++;
          console.log(`FAIL - ${c.name}\n       ${String(e && e.stack ? e.stack : e).split('\n').slice(0, 6).join('\n       ')}`);
        }
      }
      console.log(`\n${cases.length - failed} passed, ${failed} failed`);
      return failed;
    },
  };
}
