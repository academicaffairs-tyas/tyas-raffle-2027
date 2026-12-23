// 後台各分頁共用：最新資料快照、清單同步、寫入包裝、需要密碼的對話框、獎項共用對話框。
import { h, run, toast, errText, dialog, confirmBox } from '../../ui.js';
import { AppError, editPrize, deletePrize, importPrizes, reauth } from '../../store.js';
import { prizeKey, cashNames, money, parseTable, mapPrizeRows } from '../../draw.js';

/** 各個 watch 的最新快照。事件處理一律在觸發當下讀這裡，不要用畫面建立時留下的舊資料。 */
export const data = {
  pub: null,
  secret: {},
  state: null,
  people: [],
  prizes1: [],
  prizes2: [],
  checkins: [],
  log: [],
};

export function attendedIds() {
  return new Set(data.checkins.map((c) => c.pid));
}

export function sponsorNames() {
  const set = new Set();
  for (const z of [...data.prizes2, ...data.prizes1]) if (z.sponsor) set.add(z.sponsor);
  return [...set].sort((a, b) => a.localeCompare(b, 'zh-Hant'));
}

// ---------- 畫面小工具 ----------

export function field(label, input, cls) {
  return h('label', { class: 'field' + (cls ? ' ' + cls : '') }, h('span', null, label), input);
}

export function textInput(name, attrs) {
  return h('input', { type: 'text', name, autocomplete: 'off', ...(attrs || {}) });
}

export function numInput(name, attrs) {
  return h('input', { type: 'number', name, inputmode: 'numeric', min: 1, step: 1, autocomplete: 'off', ...(attrs || {}) });
}

export function selectInput(name, options, value) {
  return h('select', { name }, options.map(([v, label]) => h('option', { value: v, selected: v === value }, label)));
}

export const POSITIONS = [['front', '下一個就抽'], ['end', '排到最後'], ['hold', '保留區']];

/** 只有內容真的變了才重畫，避免每次快照都把正在執行中的按鈕換掉。 */
export function renderIf(el, sig, build) {
  const s = typeof sig === 'string' ? sig : JSON.stringify(sig);
  if (el._sig === s) return;
  el._sig = s;
  // build 可以回傳節點、字串或巢狀陣列；null 與 false 會被略過。
  el.replaceChildren(...[build()].flat(Infinity).filter((n) => n !== null && n !== undefined && n !== false));
}

/**
 * 以 key 對應的清單同步：內容沒變的列沿用原本的節點，只搬動或重建有變的列。
 * 這樣快照進來時不會打斷使用者正在操作的那一列，也不會整張表閃動。
 */
export function syncList(container, items, { key, sig, build, empty }) {
  const cache = container._rows || new Map();
  const next = new Map();
  const nodes = [];
  if (!items.length && empty) {
    const old = cache.get('__empty');
    const node = old ? old.node : empty();
    next.set('__empty', { sig: '', node });
    nodes.push(node);
  }
  items.forEach((item, i) => {
    const k = key(item);
    const s = sig(item, i);
    const old = cache.get(k);
    const node = old && old.sig === s ? old.node : build(item, i);
    next.set(k, { sig: s, node });
    nodes.push(node);
  });
  container._rows = next;
  let ref = container.firstChild;
  for (const n of nodes) {
    if (n === ref) ref = ref.nextSibling;
    else container.insertBefore(n, ref);
  }
  while (ref) {
    const gone = ref;
    ref = ref.nextSibling;
    gone.remove();
  }
}

// ---------- 寫入 ----------

const SLOW_MS = 8000;

/**
 * 執行一個寫入動作。成功回傳 { value }，失敗回傳 null（run 已經顯示「沒有被記錄」）。
 * 離線時 Firestore 的一般寫入不會失敗而是一直等待，所以超過幾秒就先說明狀況，避免使用者以為當掉而重複按。
 */
export async function act(btn, fn, okMsg) {
  const slow = setTimeout(() => {
    toast('連線較慢或已中斷，這個動作還沒有送達伺服器。恢復連線後會自動送出，請不要重複操作。', 'info', 9000);
  }, SLOW_MS);
  try {
    const res = await run(btn, async () => ({ value: await fn() }));
    if (res && okMsg) toast(okMsg, 'ok');
    return res || null;
  } finally {
    clearTimeout(slow);
  }
}

/** 勾選框的寫入：沒寫成功就把勾選改回去，畫面不會留下沒有被記錄的狀態。 */
export async function toggle(box, fn) {
  const want = box.checked;
  const res = await act(box, () => fn(want));
  if (!res) box.checked = !want;
  return res;
}

/**
 * 可以放自訂內容的對話框。submit 丟出錯誤時訊息顯示在框內、對話框不關閉，方便修正後重試（例如密碼打錯）。
 * 確定後回傳 submit 的結果（沒有回傳值時為 true），取消回傳 null。
 */
export function modal({ title, body, content, okText = '確定', cancelText = '取消', danger = false, submit }) {
  return new Promise((resolve) => {
    let busy = false;
    let closed = false;
    const msg = h('p', { class: 'dialog-body error-text', role: 'alert' });
    const ok = h('button', { type: 'submit', class: 'btn ' + (danger ? 'danger' : 'primary') }, okText);
    const cancel = h('button', { type: 'button', class: 'btn ghost', onclick: () => close(null, true) }, cancelText);
    const form = h('form', { class: 'dialog' },
      h('h3', null, title),
      body ? h('p', { class: 'dialog-body' }, body) : null,
      content,
      msg,
      h('div', { class: 'dialog-actions' }, cancel, ok));
    const overlay = h('div', { class: 'overlay' }, form);
    function close(val, byUser) {
      if (closed || (busy && byUser && cancel.disabled)) return;
      closed = true;
      overlay.remove();
      resolve(val);
    }
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      busy = true;
      ok.disabled = true;
      cancel.disabled = true;
      msg.textContent = '';
      // 離線時一般寫入不會失敗而是一直等待：說明狀況並讓使用者可以先關閉，不要卡在這個視窗。
      const slow = setTimeout(() => {
        msg.textContent = '連線較慢或已中斷，還在等待伺服器回應。恢復連線後會自動完成；也可以先關閉這個視窗，請不要重複操作。';
        cancel.textContent = '關閉';
        cancel.disabled = false;
      }, SLOW_MS);
      try {
        const val = await submit(form);
        busy = false;
        if (closed) toast('剛才等待中的動作已經完成。', 'ok');
        close(val === undefined ? true : val);
      } catch (err) {
        if (!(err instanceof AppError)) console.error(err);
        busy = false;
        if (closed) {
          toast(errText(err), 'error');
          return;
        }
        ok.disabled = false;
        cancel.disabled = false;
        cancel.textContent = cancelText;
        msg.textContent = errText(err);
      } finally {
        clearTimeout(slow);
      }
    });
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(null, true); });
    document.body.append(overlay);
    (form.querySelector('input:not([disabled]), select, textarea') || ok).focus();
  });
}

export function passwordField() {
  return h('input', { type: 'password', name: 'password', autocomplete: 'current-password', placeholder: '登入密碼' });
}

/** 危險動作：先重新驗證密碼，通過後才執行 fn。兩者任一失敗都留在對話框內顯示原因。 */
export async function withPassword(form, fn) {
  const pw = form.elements.password.value;
  if (!pw) throw new AppError('請輸入登入密碼');
  await reauth(pw);
  return fn();
}

// ---------- 獎項共用 ----------

export function prizeSub(z) {
  // 現金獎的名稱本身已經有金額，不必再重複一次。
  const amount = z.amount && !String(z.nameZh || '').includes(money(z.amount)) ? money(z.amount) : '';
  return [z.sponsor, z.nameEn, amount].filter(Boolean).join('・');
}

function sameUndrawn(list, z) {
  const k = prizeKey(z);
  return list.filter((x) => x.id !== z.id && x.status !== 'drawn' && prizeKey(x) === k);
}

/** 逐一套用到多個獎項；中途失敗時說清楚完成了幾個。 */
async function eachPrize(targets, fn) {
  let done = 0;
  try {
    for (const t of targets) {
      await fn(t);
      done++;
    }
  } catch (e) {
    if (!done) throw e;
    throw new AppError(`只完成 ${done} / ${targets.length} 個，其餘沒有被記錄：${errText(e)}`);
  }
  return done;
}

export async function editPrizeDialog(stage, id, btn) {
  const list = data['prizes' + stage];
  const z = list.find((x) => x.id === id);
  if (!z) {
    toast('這個獎項已經不存在。', 'error');
    return;
  }
  const others = sameUndrawn(list, z);
  const isCash = z.amount > 0 && z.nameZh === cashNames(z.amount).nameZh;
  const r = await dialog({
    title: '編輯獎項',
    body: isCash ? '這是現金獎：只修改金額時，中英文名稱會自動跟著更新。' : '',
    fields: [
      { name: 'sponsor', label: '贊助人', value: z.sponsor || '' },
      { name: 'nameZh', label: '獎項名稱（中文）', value: z.nameZh || '' },
      { name: 'nameEn', label: '獎項名稱（英文）', value: z.nameEn || '' },
      { name: 'amount', label: '金額（實體獎填 0，用於贊助金額統計）', type: 'number', value: z.amount || 0 },
      ...(others.length
        ? [{ name: 'all', type: 'checkbox', label: `一併修改其他 ${others.length} 個相同的未抽出獎項`, value: true }]
        : []),
    ],
    okText: '儲存',
  });
  if (!r) return;
  const amount = Number(r.amount || 0);
  if (!r.nameZh) {
    toast('沒有儲存：請輸入獎項名稱。', 'error');
    return;
  }
  if (!Number.isFinite(amount) || amount < 0) {
    toast('沒有儲存：金額必須是 0 或正數。', 'error');
    return;
  }
  const patch = { sponsor: r.sponsor, nameZh: r.nameZh, nameEn: r.nameEn, amount };
  const namesKept = r.nameZh === (z.nameZh || '') && r.nameEn === (z.nameEn || '');
  if (isCash && namesKept && amount > 0 && amount !== z.amount) Object.assign(patch, cashNames(amount));
  const targets = r.all ? [z, ...others] : [z];
  await act(btn, () => eachPrize(targets, (t) => editPrize(stage, t.id, patch)), '已儲存。');
}

export async function deletePrizeDialog(stage, id, btn) {
  const list = data['prizes' + stage];
  const z = list.find((x) => x.id === id);
  if (!z) {
    toast('這個獎項已經不存在。', 'error');
    return;
  }
  const others = sameUndrawn(list, z);
  const label = [z.sponsor ? `[${z.sponsor}]` : '', z.nameZh].filter(Boolean).join(' ');
  const r = await dialog({
    title: '刪除獎項',
    body: `確定要刪除「${label}」嗎？刪除後無法復原。`,
    fields: others.length
      ? [{ name: 'all', type: 'checkbox', label: `一併刪除其他 ${others.length} 個相同的未抽出獎項`, value: false }]
      : [],
    okText: '刪除',
    danger: true,
  });
  if (!r) return;
  const targets = r.all ? [z, ...others] : [z];
  await act(btn, () => eachPrize(targets, (t) => deletePrize(stage, t.id)), `已刪除 ${targets.length} 個獎項。`);
}

/** 同一批貼上的資料裡若有內容完全相同的列，先合併數量；否則匯入時會被當成重複而少算。 */
function mergeSameRows(rows) {
  const map = new Map();
  for (const r of rows) {
    const k = [r.sponsor, r.nameZh, r.nameEn, r.amount].join('|');
    const old = map.get(k);
    if (old) old.qty += r.qty;
    else map.set(k, { ...r });
  }
  return [...map.values()];
}

const PRIZE_IMPORT_HELP = [
  '從試算表選取含標題列的範圍，複製後貼在下面。欄位依標題對應，順序不拘：',
  'Sponsor／贊助、Item Name CN／獎項、Item Name EN／英文、Amount／金額、Qty／數量。',
  '只有金額沒有名稱的列會當成現金獎；沒有數量欄時每列算 1 個。',
  '重複匯入相同的列不會增加獎項（系統以內容辨識），所以補貼或誤按兩次都不會多出來。',
].join('\n');

/** 貼上匯入獎項。positions 有給時讓使用者選位置，否則一律排到最後。 */
export async function importPrizeDialog(stage, positions) {
  let text = '';
  let position = 'end';
  for (;;) {
    const r = await dialog({
      title: `貼上匯入第${stage === 1 ? '一' : '二'}階段獎項`,
      body: PRIZE_IMPORT_HELP,
      fields: [
        { name: 'text', label: '貼上內容', type: 'textarea', value: text, rows: 10, placeholder: 'Sponsor\tItem Name CN\tItem Name EN\tAmount\tQty' },
        ...(positions ? [{ name: 'position', label: '匯入後的位置', type: 'select', options: positions, value: position }] : []),
      ],
      okText: '預覽',
    });
    if (!r) return;
    text = r.text;
    position = r.position || 'end';
    const parsed = mapPrizeRows(parseTable(text));
    const rows = mergeSameRows(parsed.rows);
    if (!rows.length) {
      toast('沒有匯入：' + (parsed.errors[0] || '找不到可以匯入的資料。'), 'error');
      continue;
    }
    const total = rows.reduce((n, x) => n + x.qty, 0);
    const errs = parsed.errors.length
      ? `\n\n有 ${parsed.errors.length} 列會被略過：\n` + parsed.errors.slice(0, 8).join('\n') + (parsed.errors.length > 8 ? '\n（其餘省略）' : '')
      : '';
    const where = positions ? `\n位置：${(positions.find(([v]) => v === position) || ['', ''])[1]}` : '';
    const ok = await confirmBox('確認匯入獎項', `讀到 ${rows.length} 種獎項，合計 ${total} 個。${where}\n已經匯入過的相同獎項會自動略過。${errs}`, '匯入');
    if (!ok) continue;
    const res = await act(null, () => importPrizes(stage, data['prizes' + stage], rows, position));
    if (res) {
      const { added, skipped } = res.value;
      toast(`已新增 ${added} 個獎項` + (skipped ? `，略過 ${skipped} 個已經存在的獎項。` : '。'), added ? 'ok' : 'info');
    }
    return;
  }
}
