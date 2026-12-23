// 抽獎畫面（stage1.html、stage2.html）的操作與讀取工具。
// 一律等 DOM 狀態（data-step、data-busy、class），不靠固定秒數。

// ---------- 第一階段 ----------

/** 等第一階段畫面停在某個步驟，而且動畫已經結束（沒有 data-busy）。 */
export async function s1Wait(page, step, timeout = 20000) {
  await page.waitForSelector(`#s1Center[data-step="${step}"]:not([data-busy])`, { timeout });
}

/** 讀出第一階段畫面上目前顯示的內容。 */
export function s1Read(page) {
  return page.evaluate(() => {
    const c = document.querySelector('#s1Center');
    const text = (sel, root = c) => {
      const el = root.querySelector(sel);
      return el ? el.textContent : null;
    };
    const cta = c.querySelector('#s1Cta');
    const proxy = document.querySelector('#s1Proxy');
    return {
      step: c.dataset.step,
      busy: c.dataset.busy === '1',
      eyebrow: text('.lead'),
      name: text('.bigname'),
      sponsor: text('.prize-card .sponsor'),
      prizeZh: c.querySelector('.prize-card') ? c.querySelector('.prize-card').dataset.zh : null,
      prizeEn: c.querySelector('.prize-card') ? c.querySelector('.prize-card').dataset.en : null,
      pickedBy: text('#s1PickedBy'),
      sublines: [...c.querySelectorAll('.subline')].map((e) => e.textContent),
      hint: text('.s1-hint'),
      cta: cta ? cta.dataset.zh : null,
      ctaDisabled: cta ? cta.disabled : null,
      proxyVisible: !!(proxy && proxy.isConnected && c.contains(proxy)),
      proxyChecked: !!(proxy && proxy.checked),
      count: document.querySelector('#s1Count').textContent,
      side: [...document.querySelectorAll('#s1Side .side-item')].map((it) => ({
        name: it.querySelector('.n').childNodes[0] ? it.querySelector('.n').childNodes[0].textContent : '',
        proxy: !!it.querySelector('.n .tag'),
        prize: it.querySelector('.z').textContent,
      })),
      testChip: !document.querySelector('#s1Test').hidden,
      mismatch: document.querySelector('#s1Mismatch').hidden ? null : document.querySelector('#s1Mismatch').title,
      conn: document.querySelector('.s1-conn span[title]').title,
    };
  });
}

/** 按第一階段的大按鈕，等到畫面停在 next 步驟。 */
export async function s1Press(page, next) {
  await page.click('#s1Cta'); // Playwright 會等按鈕可按（揭曉後有一秒冷卻）
  await s1Wait(page, next);
}

// ---------- 第二階段 ----------

/** 第二階段畫面目前的狀態：loading、ready、anim（抽獎動畫中）、show（得獎者停在畫面上）。 */
export function s2Read(page) {
  return page.evaluate(() => {
    const c = document.querySelector('.stage-main > .stage-center');
    if (!c) return { view: 'none' };
    const text = (sel, root = c) => {
      const el = root.querySelector(sel);
      return el ? el.textContent : null;
    };
    const foot = document.querySelector('.stage-foot');
    const base = {
      stats: foot.querySelector('.s2-chip') ? foot.querySelector('.s2-chip').title : null,
      testChip: !!foot.querySelector('.warn-chip'),
      conn: foot.textContent.includes('Connected'),
      count: document.querySelector('.stage-side .count').textContent,
      side: [...document.querySelectorAll('.stage-side .side-item')].map((it) => ({
        name: it.querySelector('.n').childNodes[0] ? it.querySelector('.n').childNodes[0].textContent : '',
        table: it.querySelector('.n .tag') ? it.querySelector('.n .tag').textContent : '',
        prize: it.querySelector('.z').textContent,
      })),
      sponsor: text('.prize-card .sponsor'),
      prizeZh: c.querySelector('.prize-card') ? c.querySelector('.prize-card').dataset.zh : null,
      prizeEn: c.querySelector('.prize-card') ? c.querySelector('.prize-card').dataset.en : null,
    };
    if (c.classList.contains('s2-show')) {
      return {
        ...base,
        view: c.classList.contains('s2-anim') ? 'anim' : 'show',
        eyebrow: text('.lead'),
        winners: [...c.querySelectorAll('.winner')].map((w) => ({ name: text('.w-name', w), table: text('.w-table', w) })),
        rolling: c.querySelectorAll('.s2-slot').length,
      };
    }
    const cta = c.querySelector('button.cta');
    if (!cta) return { ...base, view: 'loading' };
    return {
      ...base,
      view: 'ready',
      hasCard: !!c.querySelector('.prize-card'),
      eligible: text('.subline:not(.s2-why)'),
      why: text('.s2-why'),
      cta: cta.querySelector('small').textContent,
      ctaDisabled: cta.disabled,
      stepper: c.querySelector('.stepper') ? {
        n: Number(text('.stepper b')),
        minusDisabled: c.querySelector('.stepper button[aria-label="減少一名"]').disabled,
        plusDisabled: c.querySelector('.stepper button[aria-label="增加一名"]').disabled,
      } : null,
      note: text('.s2-note'),
    };
  });
}

export const S2_CTA = '.stage-main > .stage-center:not(.s2-show) button.cta';
export const S2_NEXT = '.stage-main > .stage-center.s2-show:not(.s2-anim) button.cta.secondary';

/** 等第二階段回到等待抽獎的畫面（抽獎鍵存在）。enabled = true 時還要等抽獎鍵可按。 */
export async function s2WaitReady(page, enabled = false, timeout = 20000) {
  await page.waitForSelector(S2_CTA + (enabled ? ':not([disabled])' : ''), { timeout });
}

/** 等得獎者停在畫面上（動畫結束）。 */
export async function s2WaitShow(page, timeout = 30000) {
  await page.waitForSelector('.stage-main > .stage-center.s2-show:not(.s2-anim) .winner .w-name', { timeout });
}

/** 按抽獎鍵並等得獎者揭曉，回傳畫面內容。 */
export async function s2Draw(page) {
  await page.click(S2_CTA + ':not([disabled])');
  await s2WaitShow(page);
  return s2Read(page);
}

/** 按「下一個」並等回到等待抽獎的畫面。 */
export async function s2Next(page) {
  await page.click(S2_NEXT);
  await s2WaitReady(page);
}
