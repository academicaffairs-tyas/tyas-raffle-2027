// 8. 列印頁：兩張簽收表列出正確的得獎者、贊助統計正確、CSV 下載內容正確。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { open, login, until, waitToast, layoutIssues, VIEWPORTS } from '../lib.mjs';
import { ownerGet } from '../../helpers/emu.mjs';
import { seedEvent, finishedEvent } from '../seed.mjs';

const rows = (page, sel) => page.locator(sel).evaluateAll((trs) => trs.map((tr) => [...tr.children].map((td) => td.innerText.replace(/\s+/g, ' ').trim())));

function parseCsv(text) {
  return text.replace(/^\uFEFF/, '').split('\r\n').map((line) => {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur);
    return out;
  });
}

export default function register(s, env) {
  s.group('8 列印與匯出');
  let page;

  s.test('第一階段簽收表：依抽出順序列出得獎者、代抽與開抽人註記', async () => {
    await seedEvent({ admins: [env.admin], pub: { titleZh: '2027 歲末抽獎', titleEn: 'TYAS 2027 Year End Raffle' }, ...finishedEvent() });
    page = await open(env.browser, env.base, 'print.html', VIEWPORTS.laptop);
    await login(page, env.admin);
    await page.waitForSelector('#stage1 table.sheet');
    assert.match(await page.locator('#stage1 .sheet-head').innerText(), /2027 歲末抽獎[\s\S]*第一階段 得獎名單與簽收表[\s\S]*活動日期：2027\/1\/25（一）/);
    assert.equal(await page.locator('#stage1 .summary').textContent(), '已抽出 6 / 8 個獎項，其中代抽 1 位（獎品需轉交）。');
    const r = await rows(page, '#stage1 table.sheet tbody tr');
    assert.deepEqual(r.map((x) => x[0]), ['1', '2', '3', '4', '5', '6']);
    assert.deepEqual(r.map((x) => x[1]), ['陳小明 由 董事長 抽出', 'Alice Wang', 'Bob Chen', 'David Evans', 'Carol Davis', '林美麗']);
    assert.deepEqual(r.map((x) => x[2]), ['小學部', '小學部', '中學部', '中學部', '小學部', '中學部']);
    assert.deepEqual(r.map((x) => x[3]), ['[學校] 第一階段獎品 1 Stage 1 gift 1', '[學校] 第一階段獎品 2 Stage 1 gift 2', '[學校] 第一階段獎品 3 Stage 1 gift 3',
      '[家長會] 第一階段獎品 4 Stage 1 gift 4', '[家長會] 第一階段獎品 5 Stage 1 gift 5', '[家長會] 第一階段獎品 6 Stage 1 gift 6']);
    assert.deepEqual(r.map((x) => x[4]), ['', '', '是', '', '', '']);
    assert.ok(r.every((x) => x[5] === ''), '簽收欄要留白');
    const heads = await page.locator('#stage1 table.sheet thead th').allTextContents();
    assert.deepEqual(heads, ['序No.', '得獎者Winner', '類別Category', '獎項Prize', '代抽Proxy', '簽收Signature']);
    const text = await page.locator('#stage1').innerText();
    assert.match(text, /尚未抽出的獎項（2 個）/);
    assert.match(text, /\[家長會\] 第一階段獎品 7 \/ Stage 1 gift 7\s*× 1/);
    assert.match(text, /尚未得獎的人（2 位）/);
    assert.match(text, /Emma Foster/);
    assert.match(text, /王大同/);
    assert.ok(!/Frank Green/.test(text) && !/貴賓 張董/.test(text), '不參加第一階段的人不應該列在「尚未得獎」');
  });

  s.test('第二階段簽收表：得獎者、桌號、贊助、金額正確；作廢造成的跳號有說明', async () => {
    assert.equal(await page.locator('#stage2 .summary').textContent(), '已抽出 4 / 8 個獎項，已抽出金額 $14,000。');
    const r = await rows(page, '#stage2 table.sheet.fixed tbody tr');
    assert.deepEqual(r, [
      ['1', 'Bob Chen', 'B', '統竣裝潢', '多功能電烤盤 Electric Griddle', '', ''],
      ['2', 'Frank Green', 'E', '董事長', '新台幣 $6,000 Cash $6,000', '$6,000', ''],
      ['3', 'Alice Wang', 'A', '董事長', '新台幣 $6,000 Cash $6,000', '$6,000', ''],
      ['5', '林美麗', 'D', '校長', '新台幣 $2,000 Cash $2,000', '$2,000', ''],
    ]);
    const text = await page.locator('#stage2').innerText();
    assert.match(text, /序號是抽出的順序。作廢重抽或復原過的序號不會再使用/);
    assert.match(text, /待抽的獎項（3 個，\$8,000）/);
    assert.match(text, /保留區的獎項（1 個，\$0）/);
    assert.ok(!/Carol Davis/.test(text), '被作廢的人不應該出現在簽收表');
  });

  s.test('贊助統計：各贊助人的已抽出數、金額與合計正確', async () => {
    const r = await rows(page, '#stage2 table.sheet.narrow tbody tr');
    const map = Object.fromEntries(r.map((x) => [x[0], x.slice(1)]));
    assert.deepEqual(map['董事長'], ['2 / 3', '$12,000', '$18,000']);
    assert.deepEqual(map['校長'], ['1 / 2', '$2,000', '$4,000']);
    assert.deepEqual(map['統竣裝潢'], ['1 / 1', '$0', '$0']);
    assert.deepEqual(map['家長會'], ['0 / 1', '$0', '$0']);
    assert.deepEqual(map['（未註明）'], ['0 / 1', '$0', '$0']);
    assert.deepEqual(map['合計'], ['4 / 8', '$14,000', '$22,000']);
    assert.equal(r.length, 6);
    assert.equal(r[r.length - 1][0], '合計', '合計排在最後');
    assert.equal(r[r.length - 2][0], '（未註明）', '未註明贊助的排在各贊助人之後');
  });

  s.test('得獎者對照表：兩階段合計，依姓名排序', async () => {
    assert.equal(await page.locator('#lookup .summary').textContent(), '兩個階段合計 10 筆得獎紀錄。');
    const r = await rows(page, '#lookup table.sheet tbody tr');
    assert.equal(r.length, 10);
    const alice = r.filter((x) => x[0] === 'Alice Wang');
    assert.deepEqual(alice.map((x) => [x[1], x[2], x[4]]), [['第一階段', '2', ''], ['第二階段', '3', '$6,000']]);
    assert.equal(r.find((x) => x[0] === 'Bob Chen' && x[1] === '第一階段')[5], '代抽');
    assert.equal(r.find((x) => x[0] === 'Frank Green')[5], '桌號 E');
  });

  s.test('CSV 按鈕存在；下載的內容與畫面一致', async () => {
    const b1 = page.locator('button', { hasText: '下載第一階段 CSV' });
    const b2 = page.locator('button', { hasText: '下載第二階段 CSV' });
    assert.equal(await b1.isEnabled(), true);
    assert.equal(await b2.isEnabled(), true);
    assert.equal(await page.locator('button', { hasText: '列印' }).first().isEnabled(), true);

    let [dl] = await Promise.all([page.waitForEvent('download'), b1.click()]);
    assert.equal(dl.suggestedFilename(), 'raffle-2027-stage1.csv');
    let raw = fs.readFileSync(await dl.path(), 'utf8');
    assert.equal(raw.charCodeAt(0), 0xfeff, '要有 BOM，Excel 才不會亂碼');
    let csv = parseCsv(raw);
    assert.deepEqual(csv[0], ['序', '得獎者', '類別', '贊助', '獎項', '英文名稱', '金額', '代抽', '由誰抽出', '抽出時間（台北）']);
    assert.equal(csv.length, 7);
    assert.deepEqual(csv[1].slice(0, 9), ['1', '陳小明', '小學部', '學校', '第一階段獎品 1', 'Stage 1 gift 1', '', '', '董事長']);
    assert.deepEqual(csv[3].slice(0, 9), ['3', 'Bob Chen', '中學部', '學校', '第一階段獎品 3', 'Stage 1 gift 3', '', '是', 'Alice Wang']);
    assert.equal(csv[1][9], '2027/01/25 10:00:00', '抽出時間以台北時間顯示');
    await waitToast(page, '已下載 raffle-2027-stage1.csv（6 筆）', 'ok');

    [dl] = await Promise.all([page.waitForEvent('download'), b2.click()]);
    assert.equal(dl.suggestedFilename(), 'raffle-2027-stage2.csv');
    raw = fs.readFileSync(await dl.path(), 'utf8');
    csv = parseCsv(raw);
    assert.deepEqual(csv[0], ['序', '得獎者', '類別', '桌號', '贊助', '獎項', '英文名稱', '金額', '抽獎人', '抽出時間（台北）']);
    assert.deepEqual(csv.slice(1).map((x) => x.slice(0, 8)), [
      ['1', 'Bob Chen', '中學部', 'B', '統竣裝潢', '多功能電烤盤', 'Electric Griddle', ''],
      ['2', 'Frank Green', '兼任', 'E', '董事長', '新台幣 $6,000', 'Cash $6,000', '6000'],
      ['3', 'Alice Wang', '小學部', 'A', '董事長', '新台幣 $6,000', 'Cash $6,000', '6000'],
      ['5', '林美麗', '中學部', 'D', '校長', '新台幣 $2,000', 'Cash $2,000', '2000'],
    ]);
  });

  s.test('列印樣式：工具列不會印出來，表格沒有超出紙張寬度', async () => {
    await page.emulateMedia({ media: 'print' });
    await page.setViewportSize({ width: 794, height: 1123 }); // A4 直式 @96dpi
    assert.equal(await page.locator('.panel-head.no-print').isVisible(), false);
    assert.equal(await page.locator('#stage1 table.sheet').isVisible(), true);
    const wide = await page.evaluate(() => [...document.querySelectorAll('table.sheet')].filter((t) => t.getBoundingClientRect().right > window.innerWidth + 1).length);
    assert.equal(wide, 0, '有表格比 A4 紙寬');
    assert.deepEqual((await layoutIssues(page)).filter((m) => m.includes('水平溢出')), []);
    await page.emulateMedia({ media: 'screen' });
    await page.setViewportSize(VIEWPORTS.laptop);
  });

  s.test('列印頁只讀資料：開啟與下載都不會寫入', async () => {
    const state = await ownerGet('config/state');
    assert.equal(state.seq, 20);
    await until(async () => (await page.locator('#stage1 table.sheet tbody tr').count()) === 6, '表格仍在');
  });
}
