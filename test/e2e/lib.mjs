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
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (p.endsWith('/')) p += 'index.html';
      // 瀏覽器會自己要 favicon；專案沒有這個檔，回 204 避免無關的 console error。
      if (p === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      const file = path.join(ROOT, p);
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      fs.createReadStream(file).pipe(res);
    });
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${port}`,
      close: () => new Promise((r) => {
        server.closeAllConnections?.();
        server.close(r);
      }),
    }));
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

// 所有開過的分頁；測試結束後由執行器檢查各分頁有沒有非預期的錯誤。
const tracked = new Set();
const contexts = new Set();

/** 開一個新的瀏覽器環境（各自獨立的登入狀態與 localStorage）。 */
export async function newContext(browser, viewport = VIEWPORTS.laptop, scale = 1) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: scale, locale: 'zh-TW', timezoneId: 'Asia/Taipei', acceptDownloads: true });
  context.setDefaultTimeout(12000); // 找不到元素時快一點失敗，不要讓後面的案例全部各等 30 秒
  contexts.add(context);
  context.on('close', () => contexts.delete(context));
  return context;
}

/** 在既有的環境裡開一個分頁（與同環境的其他分頁共用登入）。 */
export async function openIn(context, base, file) {
  const page = await context.newPage();
  page.errors = [];
  page.label = file;
  page.on('pageerror', (e) => page.errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    // Firestore 的長連線在閒置或換頁後會重建，舊連線的請求回 400，SDK 會自動重連；只忽略這一種網址。
    if (m.type() === 'error' && /status of 400/.test(m.text()) && /Firestore\/Listen\/channel/.test(m.location().url)) return;
    if (m.type() === 'error') page.errors.push('console: ' + m.text() + (m.location().url ? ' @ ' + m.location().url : ''));
  });
  page.on('close', () => tracked.delete(page));
  tracked.add(page);
  await page.goto(`${base}/${file}`);
  return page;
}

/**
 * 開一個新分頁（新的環境）。回傳的 page 會把 console error 與未攔截的例外收集到 page.errors。
 * 模擬器環境下「permission-denied」之外的錯誤都算測試失敗的線索。
 */
export async function open(browser, base, file, viewport = VIEWPORTS.laptop, scale = 1) {
  const context = await newContext(browser, viewport, scale);
  return openIn(context, base, file);
}

/** 取出所有分頁到目前為止累積的錯誤並清空：[{ page, text }]。 */
export function drainErrors() {
  const out = [];
  for (const page of tracked) {
    for (const text of page.errors.splice(0)) out.push({ page: page.label, text });
  }
  return out;
}

/** 關掉所有測試開過的環境。 */
export async function closeAll() {
  for (const c of [...contexts]) await c.close().catch(() => {});
  contexts.clear();
  tracked.clear();
}

/** 在登入畫面輸入帳密（ui.js requireAdmin 產生的 #loginForm）。 */
export async function login(page, { email, password }) {
  await page.waitForSelector('#loginForm');
  await page.fill('#loginForm input[name=email]', email);
  await page.fill('#loginForm input[name=password]', password);
  await page.click('#loginForm button[type=submit]');
  await page.waitForSelector('#loginForm', { state: 'detached', timeout: 15000 });
}

export async function shot(page, name, opts = {}) {
  fs.mkdirSync(SHOTS, { recursive: true });
  const file = path.join(SHOTS, name + '.png');
  await page.screenshot({ path: file, ...opts });
  return file;
}

/** 等到條件成立（輪詢），逾時丟出帶訊息的錯誤。 */
export async function until(fn, message, timeout = 15000, interval = 150) {
  const start = Date.now();
  let last;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
      last = undefined;
    } catch (e) {
      last = e;
    }
    if (Date.now() - start > timeout) {
      throw new Error('timeout: ' + (typeof message === 'function' ? message() : message) + (last ? ` (${last.message})` : ''));
    }
    await new Promise((r) => setTimeout(r, interval));
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 等某種提示（toast）出現，回傳它的文字。kind：ok、error、info。 */
export async function waitToast(page, text, kind = '', timeout = 10000) {
  const sel = '.toast' + (kind ? '.' + kind : '');
  const loc = page.locator(sel, { hasText: text }).first();
  await loc.waitFor({ state: 'attached', timeout });
  return loc.textContent();
}

/** 目前畫面上所有提示的文字。 */
export function toasts(page, kind = '') {
  return page.locator('.toast' + (kind ? '.' + kind : '')).allTextContents();
}

/** 把畫面上的提示清掉，下一個斷言才不會看到上一步留下的訊息。 */
export function clearToasts(page) {
  return page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
}

/** 對話框（ui.js dialog / admin modal）：等它出現並回傳 locator。 */
export async function waitDialog(page, title) {
  const dlg = page.locator('.overlay form.dialog:not(#loginForm)', title ? { hasText: title } : undefined).last();
  await dlg.waitFor({ state: 'visible', timeout: 10000 });
  return dlg;
}

/** 按對話框的確定鍵，並等它關閉。 */
export async function dialogOk(page, title) {
  const dlg = await waitDialog(page, title);
  await dlg.locator('button[type=submit]').click();
  await dlg.waitFor({ state: 'detached', timeout: 15000 });
}

/** 按對話框的取消鍵，並等它關閉。 */
export async function dialogCancel(page, title) {
  const dlg = await waitDialog(page, title);
  await dlg.locator('.dialog-actions button[type=button]').click();
  await dlg.waitFor({ state: 'detached', timeout: 15000 });
}

/**
 * 讓多個分頁在同一個時間點按下各自的按鈕（模擬兩台裝置同時操作）。
 * 先在各分頁裡排好計時器，再一起觸發，誤差在幾毫秒內。targets：[[page, selector], ...]。
 */
export async function clickTogether(targets, delay = 400) {
  const at = Date.now() + delay;
  await Promise.all(targets.map(([page, selector]) => page.evaluate(([sel, when]) => {
    const btn = document.querySelector(sel);
    if (!btn) throw new Error('clickTogether: 找不到 ' + sel);
    if (btn.disabled) throw new Error('clickTogether: 按鈕是停用狀態 ' + sel);
    window.__clicked = false;
    setTimeout(() => {
      window.__clicked = true;
      btn.click();
    }, Math.max(0, when - Date.now()));
  }, [selector, at])));
  await sleep(Math.max(0, at - Date.now()) + 50);
}

/**
 * 版面檢查：回傳看得出來的問題清單（空陣列代表沒問題）。
 * - 整頁水平溢出
 * - selectors 指到的可見元素超出視窗、或文字被自己的框裁掉
 */
export function layoutIssues(page, selectors = []) {
  return page.evaluate((sels) => {
    const out = [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const de = document.documentElement;
    if (de.scrollWidth > vw + 1) out.push(`頁面水平溢出：scrollWidth ${de.scrollWidth} > 視窗 ${vw}`);
    for (const sel of sels) {
      document.querySelectorAll(sel).forEach((el, i) => {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || !el.getClientRects().length) return;
        const r = el.getBoundingClientRect();
        const tag = `${sel}[${i}]「${(el.textContent || '').trim().slice(0, 24)}」`;
        if (r.left < -1 || r.right > vw + 1) out.push(`${tag} 超出視窗左右（${Math.round(r.left)}..${Math.round(r.right)} / ${vw}）`);
        if (r.top < -1 || r.bottom > vh + 1) out.push(`${tag} 超出視窗上下（${Math.round(r.top)}..${Math.round(r.bottom)} / ${vh}）`);
        const clips = cs.overflowX !== 'visible' || cs.overflowY !== 'visible';
        if (clips && (el.scrollWidth > el.clientWidth + 1) && cs.textOverflow !== 'ellipsis' && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll') {
          out.push(`${tag} 內容寬度被裁掉（${el.scrollWidth} > ${el.clientWidth}）`);
        }
      });
    }
    return out;
  }, selectors);
}

/**
 * 測試登記與執行器。
 * - 每個案例獨立計成功或失敗；案例結束時檢查所有分頁的 console error / page error。
 * - known：已回報的應用程式問題。這類案例失敗時記為 KNOWN，不算非預期失敗（測試本身保留）。
 * - 案例裡可用 t.allow(/regex/) 宣告預期會出現的錯誤訊息（例如負面測試的 permission-denied）。
 */
export function suite({ timeout = 150000 } = {}) {
  const cases = [];
  let group = '';
  return {
    group(name) {
      group = name;
    },
    test(name, fn, opts = {}) {
      cases.push({ name: group ? `${group} › ${name}` : name, group, fn, known: opts.known || null, timeout: opts.timeout || timeout });
    },
    async run({ only = null, beforeGroup = null } = {}) {
      const res = { passed: 0, failed: 0, known: [], fixed: [], failures: [] };
      let current = null;
      for (const c of cases) {
        if (only && !only(c)) continue;
        if (c.group !== current) {
          current = c.group;
          console.log(`\n# ${current}`);
          if (beforeGroup) await beforeGroup(current);
        }
        const t0 = Date.now();
        const allowed = [];
        const t = { allow: (re) => allowed.push(re), name: c.name };
        let error = null;
        let timer;
        try {
          await Promise.race([
            c.fn(t),
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error(`案例逾時（超過 ${c.timeout} ms）`)), c.timeout);
            }),
          ]);
        } catch (e) {
          error = e;
        } finally {
          clearTimeout(timer);
        }
        const unexpected = drainErrors().filter((e) => !allowed.some((re) => re.test(e.text)));
        if (!error && unexpected.length) {
          error = new Error('頁面出現非預期的錯誤：\n' + unexpected.map((e) => `  [${e.page}] ${e.text}`).join('\n'));
        }
        const ms = Date.now() - t0;
        if (!error) {
          if (c.known) {
            res.fixed.push(c.name);
            res.passed++;
            console.log(`ok   - ${c.name} (${ms} ms)  [原本登記為已知問題，這次通過了：${c.known}]`);
          } else {
            res.passed++;
            console.log(`ok   - ${c.name} (${ms} ms)`);
          }
          continue;
        }
        const text = String(error && error.stack ? error.stack : error).split('\n').slice(0, 8).join('\n       ');
        if (c.known) {
          res.known.push({ name: c.name, bug: c.known, error: String(error.message || error).split('\n')[0] });
          console.log(`KNOWN- ${c.name} (${ms} ms)\n       已知問題：${c.known}\n       ${text}`);
        } else {
          res.failed++;
          res.failures.push(c.name);
          console.log(`FAIL - ${c.name} (${ms} ms)\n       ${text}`);
        }
      }
      console.log(`\n${res.passed} passed, ${res.failed} failed, ${res.known.length} known application bug(s)`);
      if (res.known.length) {
        console.log('\n已知的應用程式問題（測試保留，失敗不計入非預期失敗）：');
        for (const k of res.known) console.log(`  - ${k.name}\n      ${k.bug}`);
      }
      if (res.fixed.length) {
        console.log('\n登記為已知問題但這次通過的案例（可能已修好，請移除 known 標記）：');
        for (const n of res.fixed) console.log(`  - ${n}`);
      }
      if (res.failures.length) {
        console.log('\n非預期失敗：');
        for (const n of res.failures) console.log(`  - ${n}`);
      }
      return res;
    },
  };
}

/**
 * 抽獎畫面（stage1 / stage2）的版面檢查：中央區塊的每個元素都要在畫面內、彼此不重疊，
 * 大字不能被裁掉或溢出，按鈕都要按得到。回傳問題清單（空陣列代表沒問題）。
 */
export function stageLayout(page) {
  return page.evaluate(() => {
    const out = [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const vis = (el) => {
      const cs = getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden' && el.getClientRects().length > 0;
    };
    const label = (el) => {
      const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).join('.') : '';
      return `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${cls}「${(el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 22)}」`;
    };
    const R = (r) => `${Math.round(r.left)},${Math.round(r.top)}–${Math.round(r.right)},${Math.round(r.bottom)}`;
    const main = document.querySelector('.stage-main');
    const center = document.querySelector('.stage-main > .stage-center');
    const head = document.querySelector('.stage-head');
    const foot = document.querySelector('.stage-foot');
    const side = document.querySelector('.stage-side');
    if (!main || !center) return ['找不到抽獎畫面的主要區塊'];
    const de = document.documentElement;
    if (de.scrollWidth > vw + 1) out.push(`頁面水平溢出（${de.scrollWidth} > ${vw}）`);
    const mr = main.getBoundingClientRect();
    const kids = [...center.children].filter(vis);
    for (const k of kids) {
      const r = k.getBoundingClientRect();
      if (r.top < Math.max(0, mr.top) - 1 || r.bottom > Math.min(vh, mr.bottom) + 1) out.push(`${label(k)} 超出畫面上下（${R(r)}，可用範圍 ${Math.round(Math.max(0, mr.top))}–${Math.round(Math.min(vh, mr.bottom))}）`);
      if (r.left < mr.left - 1 || r.right > mr.right + 1) out.push(`${label(k)} 超出主畫面左右（${R(r)}，主畫面 ${Math.round(mr.left)}–${Math.round(mr.right)}）`);
    }
    const blocks = [head, ...kids, foot].filter((b) => b && vis(b));
    for (let i = 0; i < blocks.length; i++) {
      for (let j = i + 1; j < blocks.length; j++) {
        const a = blocks[i].getBoundingClientRect();
        const b = blocks[j].getBoundingClientRect();
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 3 && h > 3) out.push(`${label(blocks[i])} 與 ${label(blocks[j])} 重疊 ${Math.round(h)}px`);
      }
    }
    if (foot && vis(foot)) {
      const r = foot.getBoundingClientRect();
      if (r.bottom > vh + 1 || r.top < 0) out.push(`頁尾操作列超出畫面（${R(r)}，視窗高 ${vh}）`);
    }
    if (side && vis(side)) {
      const r = side.getBoundingClientRect();
      if (r.right > vw + 1) out.push(`側欄超出畫面右邊（${R(r)}）`);
    }
    for (const el of document.querySelectorAll('.stage-main .bigname, .stage-main .p-zh, .stage-main .p-en, .stage-main .sponsor, .stage-main .w-name, .stage-main .w-table, .stage-head .t-zh, .stage-head .t-en, .stage-main .cta span, .stage-main .cta small, .stage-main .s1-finale, .stage-main .subline')) {
      if (!vis(el)) continue;
      const scroller = el.closest('.winners.many');
      if (el.scrollWidth > el.clientWidth + 1) out.push(`${label(el)} 文字比自己的框寬（${el.scrollWidth} > ${el.clientWidth}）`);
      const box = el.parentElement;
      const pr = box.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      if (r.right > pr.right + 1.5 || r.left < pr.left - 1.5) out.push(`${label(el)} 超出外框左右（${R(r)}，外框 ${R(pr)}）`);
      if (!scroller && (r.bottom > pr.bottom + 1.5 || r.top < pr.top - 1.5) && getComputedStyle(box).overflow !== 'visible') out.push(`${label(el)} 被外框裁掉上下（${R(r)}，外框 ${R(pr)}）`);
      if (!scroller && (r.right > vw + 1 || r.bottom > vh + 1)) out.push(`${label(el)} 超出視窗（${R(r)}）`);
    }
    for (const b of document.querySelectorAll('.stage-main button, .stage-main a.btn, .stage-main a.cta, .stage-main .proxy')) {
      if (!vis(b) || b.closest('.winners.many')) continue;
      const r = b.getBoundingClientRect();
      if (r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1) out.push(`${label(b)} 按鈕超出視窗（${R(r)}）`);
    }
    // 姓名不應該從單字中間斷行（例如 Anderso / n）。量每個單字不換行時的寬度，比容器寬就代表被拆開了。
    for (const el of document.querySelectorAll('.stage-main .w-name, .stage-main .bigname')) {
      if (!vis(el)) continue;
      const cs = getComputedStyle(el);
      if (cs.whiteSpace === 'nowrap') continue;
      const probe = document.createElement('span');
      probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${cs.font};letter-spacing:${cs.letterSpacing}`;
      document.body.append(probe);
      for (const word of (el.textContent || '').split(/\s+/)) {
        if (!word || /[\u2e80-\u9fff]/.test(word)) continue;
        probe.textContent = word;
        if (probe.getBoundingClientRect().width > el.clientWidth + 1) {
          out.push(`${label(el)} 的「${word}」比欄位寬（${Math.round(probe.getBoundingClientRect().width)} > ${el.clientWidth}），會從單字中間斷行`);
          break;
        }
      }
      probe.remove();
    }
    const many = document.querySelector('.stage-main .winners.many');
    if (many && vis(many)) {
      const r = many.getBoundingClientRect();
      if (r.bottom > vh + 1) out.push(`得獎者區塊超出視窗下緣（${R(r)}）`);
      if (many.scrollHeight > many.clientHeight + 2) {
        const all = many.querySelectorAll('.winner, .s2-slot').length;
        const seen = [...many.querySelectorAll('.winner, .s2-slot')].filter((w) => w.getBoundingClientRect().bottom <= r.bottom + 2).length;
        out.push(`得獎者 ${all} 位一頁放不下，只看得到 ${seen} 位，其餘要捲動`);
      }
    }
    return out;
  });
}
