// 畫面共用工具：元素建立、提示、對話框、登入畫面、滾動動畫、音效、彩帶。
import { configured, onAuth, signIn, signOut, isAdmin, AppError } from './store.js';

/** 建立元素。文字一律以 textContent 放入，資料不會被當成 HTML。 */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'checked' || k === 'disabled' || k === 'value' || k === 'selected') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const $ = (sel, root = document) => root.querySelector(sel);

export function errText(e) {
  if (e instanceof AppError) return e.message;
  const code = e && e.code ? String(e.code) : '';
  if (code.includes('permission-denied')) return '沒有權限執行這個動作（請確認已用管理員帳號登入）';
  if (code.includes('unavailable') || code.includes('network') || code.includes('deadline')) {
    return '網路連線有問題，無法確認這個動作是否完成。請先看畫面目前的狀態，再決定要不要重試';
  }
  if (code.includes('wrong-password') || code.includes('invalid-credential') || code.includes('user-not-found')) {
    return '帳號或密碼不正確';
  }
  if (code.includes('too-many-requests')) return '嘗試次數過多，請稍後再試';
  return '發生錯誤，這個動作沒有被記錄：' + (e && e.message ? e.message : e);
}

let toastBox;
export function toast(msg, kind = 'info', ms = 4000) {
  if (!toastBox) {
    toastBox = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.append(toastBox);
  }
  const t = h('div', { class: 'toast ' + kind }, msg);
  toastBox.append(t);
  setTimeout(() => t.remove(), kind === 'error' ? Math.max(ms, 8000) : ms);
}

/** 執行會寫入的動作：期間停用按鈕，失敗時明確提示「沒有被記錄」。成功回傳結果，失敗回傳 undefined。 */
export async function run(btn, fn) {
  if (btn && btn.disabled) return undefined;
  if (btn) btn.disabled = true;
  // 離線時一般寫入會排隊、抽獎類會重試，兩者都不會馬上失敗；超過 8 秒就說明狀況，避免重複按。
  const slow = setTimeout(() => {
    toast('連線較慢，還在等待伺服器確認。請先不要重複操作，結果出來後畫面會更新。', 'error');
  }, 8000);
  try {
    return await fn();
  } catch (e) {
    // 預期內的衝突（例如兩台同時按）只記警告，真正的錯誤才記 error。
    if (e instanceof AppError) console.warn(e.message);
    else console.error(e);
    toast(errText(e), 'error');
    return undefined;
  } finally {
    clearTimeout(slow);
    if (btn) btn.disabled = false;
  }
}

/**
 * 對話框。fields：[{ name, label, type, value, options, placeholder }]。
 * 按確定回傳 { name: value }（沒有欄位時回傳 {}），取消回傳 null。
 * validate(values)：回傳錯誤訊息時顯示在框內、不關閉，已經輸入的內容不會不見。
 */
export function dialog({ title, body, fields = [], okText = '確定', cancelText = '取消', danger = false, validate = null }) {
  return new Promise((resolve) => {
    const inputs = {};
    const msg = h('p', { class: 'dialog-error error-text', role: 'alert', hidden: true });
    const form = h('form', { class: 'dialog' },
      h('h3', null, title),
      body ? h('p', { class: 'dialog-body' }, body) : null,
      fields.map((f) => {
        let input;
        if (f.type === 'select') {
          input = h('select', { name: f.name }, f.options.map(([v, label]) => h('option', { value: v, selected: v === f.value }, label)));
        } else if (f.type === 'textarea') {
          input = h('textarea', { name: f.name, rows: f.rows || 8, placeholder: f.placeholder || '' });
          input.value = f.value || '';
        } else if (f.type === 'checkbox') {
          input = h('input', { type: 'checkbox', name: f.name, checked: !!f.value });
        } else {
          input = h('input', {
            type: f.type || 'text', name: f.name, value: f.value ?? '', placeholder: f.placeholder || '',
            autocomplete: f.type === 'password' ? 'current-password' : 'off', inputmode: f.type === 'number' ? 'numeric' : null,
          });
        }
        inputs[f.name] = input;
        return h('label', { class: f.type === 'checkbox' ? 'field check' : 'field' },
          f.type === 'checkbox' ? [input, h('span', null, f.label)] : [h('span', null, f.label), input]);
      }),
      msg,
      h('div', { class: 'dialog-actions' },
        h('button', { type: 'button', class: 'btn ghost', onclick: () => close(null) }, cancelText),
        h('button', { type: 'submit', class: 'btn ' + (danger ? 'danger' : 'primary') }, okText)),
    );
    const overlay = h('div', { class: 'overlay' }, form);
    function close(val) {
      overlay.remove();
      resolve(val);
    }
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const out = {};
      for (const [k, el] of Object.entries(inputs)) {
        // 貼上的表格不能整段 trim：第一格標題若是空的，開頭的 Tab 會被吃掉，整列標題就往左錯一欄。
        if (el.type === 'checkbox') out[k] = el.checked;
        else out[k] = el.tagName === 'TEXTAREA' ? el.value.replace(/^\n+|\s+$/g, '') : el.value.trim();
      }
      const bad = validate ? validate(out) : '';
      if (bad) {
        msg.textContent = bad;
        msg.hidden = false;
        return;
      }
      close(out);
    });
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(null); });
    document.body.append(overlay);
    const first = form.querySelector('input,select,textarea') || form.querySelector('button[type=submit]');
    first.focus();
  });
}

export async function confirmBox(title, body, okText = '確定', danger = false, cancelText = '取消') {
  return (await dialog({ title, body, okText, danger, cancelText })) !== null;
}

/**
 * 需要管理員登入的頁面呼叫這個。登入並確認在 admins 名單內之後才會呼叫 onReady(user)。
 */
export function requireAdmin(onReady) {
  if (!configured) {
    document.body.append(h('div', { class: 'overlay' },
      h('div', { class: 'dialog' }, h('h3', null, '尚未設定 Firebase'),
        h('p', { class: 'dialog-body' }, '請先依 SETUP.md 建立 Firebase 專案，並把設定值填入 js/firebase-config.js。'))));
    return;
  }
  let started = false;
  let overlay = null;
  const show = (message) => {
    if (overlay) overlay.remove();
    const email = h('input', { type: 'email', name: 'email', placeholder: 'Email', autocomplete: 'username', required: true });
    const pass = h('input', { type: 'password', name: 'password', placeholder: '密碼', autocomplete: 'current-password', required: true });
    const msg = h('p', { class: 'dialog-body error-text' }, message || '');
    const btn = h('button', { type: 'submit', class: 'btn primary' }, '登入');
    const form = h('form', { class: 'dialog', id: 'loginForm' },
      h('h3', null, '管理員登入'), h('label', { class: 'field' }, h('span', null, 'Email'), email),
      h('label', { class: 'field' }, h('span', null, '密碼'), pass), msg,
      h('div', { class: 'dialog-actions' }, btn));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      btn.disabled = true;
      msg.textContent = '';
      try {
        await signIn(email.value.trim(), pass.value);
      } catch (err) {
        msg.textContent = errText(err);
        btn.disabled = false;
      }
    });
    overlay = h('div', { class: 'overlay solid' }, form);
    document.body.append(overlay);
    email.focus();
  };
  const wait = (title, body, withRetry) => {
    if (overlay) overlay.remove();
    overlay = h('div', { class: 'overlay solid', id: 'authWait' }, h('div', { class: 'dialog' },
      h('h3', null, title), body ? h('p', { class: 'dialog-body' }, body) : null,
      withRetry ? h('div', { class: 'dialog-actions' }, h('button', { type: 'button', class: 'btn primary', onclick: () => location.reload() }, '重新整理')) : null));
    document.body.append(overlay);
  };
  wait('載入中…', '');
  let latest = 0;
  let notice = '';
  onAuth(async (user) => {
    const turn = ++latest;
    if (!user) {
      if (started) location.reload();
      else show(notice);
      notice = '';
      return;
    }
    // 讀不到管理員名單時（網路問題）保留登入狀態並自動重試，不要登出：現場的人不一定知道密碼。
    for (;;) {
      let ok;
      try {
        ok = await isAdmin(user);
      } catch (e) {
        console.warn(e);
        if (turn !== latest) return;
        if (!started) wait('連線中，暫時無法確認管理員身分', '請確認網路。連線恢復後會自動繼續，不需要重新登入。', true);
        await new Promise((r) => setTimeout(r, 3000));
        if (turn !== latest) return;
        continue;
      }
      if (turn !== latest) return;
      if (!ok) {
        notice = '這個帳號不在管理員名單內。';
        await signOut();
        return;
      }
      if (overlay) overlay.remove();
      overlay = null;
      if (!started) {
        started = true;
        onReady(user);
      }
      return;
    }
  });
}

export function logoutButton() {
  return h('button', { class: 'btn ghost small', onclick: () => signOut() }, '登出');
}

/** 讓文字剛好塞進容器：從 max 往下縮到不溢出為止。 */
export function fitText(el, max, min = 24) {
  const box = el.parentElement;
  // 尚未排版（隱藏或未掛上畫面）時量不到寬高，硬縮只會縮到最小，直接略過。
  if (!box || !box.clientWidth || !box.clientHeight) return;
  let size = max;
  el.style.fontSize = size + 'px';
  while (size > min && (el.scrollWidth > box.clientWidth || el.scrollHeight > box.clientHeight)) {
    size -= Math.max(2, Math.round(size * 0.06));
    el.style.fontSize = size + 'px';
  }
}

// ---------- 音效（WebAudio 合成，不需要任何音檔） ----------

let ctx;
function audio() {
  try {
    ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}
function tone(freq, start, dur, type = 'sine', gain = 0.15) {
  const a = audio();
  if (!a) return;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, a.currentTime + start);
  g.gain.exponentialRampToValueAtTime(gain, a.currentTime + start + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + start + dur);
  o.connect(g).connect(a.destination);
  o.start(a.currentTime + start);
  o.stop(a.currentTime + start + dur + 0.02);
}
export const sound = {
  tick: () => tone(880, 0, 0.04, 'square', 0.04),
  win: () => [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, i * 0.11, 0.5, 'triangle', 0.18)),
  pick: () => [659, 880].forEach((f, i) => tone(f, i * 0.12, 0.35, 'triangle', 0.16)),
};

/**
 * 滾動動畫：在 el 上快速輪播 names，逐漸變慢，最後停在 finalText。
 * 結果在呼叫前就已經由資料庫決定，動畫只是呈現。
 */
export function roll(el, names, finalText, ms = 2600) {
  return new Promise((resolve) => {
    const list = names.length ? names : [finalText];
    const startAt = performance.now();
    let last = '';
    el.classList.add('rolling');
    const step = () => {
      const t = Math.min(1, (performance.now() - startAt) / ms);
      if (t >= 1) {
        el.textContent = finalText;
        el.classList.remove('rolling');
        resolve();
        return;
      }
      let next = list[Math.floor(Math.random() * list.length)];
      if (next === last && list.length > 1) next = list[(list.indexOf(next) + 1) % list.length];
      last = next;
      el.textContent = next;
      sound.tick();
      setTimeout(step, 45 + 330 * t * t * t);
    };
    step();
  });
}

/** 簡單的彩帶效果。 */
export function confetti(ms = 3500) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const c = h('canvas', { class: 'confetti' });
  document.body.append(c);
  const g = c.getContext('2d');
  const W = (c.width = innerWidth);
  const H = (c.height = innerHeight);
  const colors = ['#ffd75e', '#ff6b5e', '#fff3c4', '#ffb347', '#ffffff'];
  const bits = Array.from({ length: 140 }, () => ({
    x: Math.random() * W, y: -20 - Math.random() * H * 0.5, r: 4 + Math.random() * 6,
    vx: -2 + Math.random() * 4, vy: 3 + Math.random() * 5, a: Math.random() * 6.28, va: -0.2 + Math.random() * 0.4,
    color: colors[Math.floor(Math.random() * colors.length)],
  }));
  const startAt = performance.now();
  (function frame() {
    const t = performance.now() - startAt;
    g.clearRect(0, 0, W, H);
    for (const b of bits) {
      b.x += b.vx; b.y += b.vy; b.a += b.va;
      g.save();
      g.translate(b.x, b.y);
      g.rotate(b.a);
      g.globalAlpha = Math.max(0, 1 - t / ms);
      g.fillStyle = b.color;
      g.fillRect(-b.r, -b.r / 2, b.r * 2, b.r);
      g.restore();
    }
    if (t < ms) requestAnimationFrame(frame);
    else c.remove();
  })();
}

export function fmtTime(ts) {
  if (!ts) return '';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return d.toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function watchError(e) {
  console.error(e);
  toast(errText(e), 'error');
}
