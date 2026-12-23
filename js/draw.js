// 純邏輯：資格篩選、隨機選取、匯入解析。不碰 Firebase，也不碰畫面，方便測試。

/** 0 <= 回傳值 < n 的均勻整數，使用 crypto 並以拒絕取樣避免偏差。 */
export function randInt(n) {
  if (!Number.isInteger(n) || n <= 0 || n > 0x100000000) {
    throw new Error('randInt: n must be a positive integer no larger than 2^32');
  }
  const limit = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  let x;
  do {
    globalThis.crypto.getRandomValues(buf);
    x = buf[0];
  } while (x >= limit);
  return x % n;
}

export function pickOne(list) {
  if (!list.length) return null;
  return list[randInt(list.length)];
}

/** 不重複地抽出 n 個（Fisher-Yates 前 n 步）。 */
export function pickMany(list, n) {
  const a = list.slice();
  const k = Math.max(0, Math.min(Math.floor(n) || 0, a.length));
  for (let i = 0; i < k; i++) {
    const j = i + randInt(a.length - i);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, k);
}

// ---------- 第一階段 ----------

/** 第一階段還沒拿到獎的人（含目前輪到的人）。 */
export function s1Remaining(people) {
  return people.filter((p) => p.s1 && !p.s1PrizeId);
}

/** 可以被抽為「下一位」的人：還沒拿到獎，且不是目前輪到的人。 */
export function s1Candidates(people, currentId) {
  return s1Remaining(people).filter((p) => p.id !== currentId);
}

// ---------- 第二階段 ----------

/** 第二階段可抽名單：已報到、具資格、未離場、尚未在第二階段得獎。與第一階段無關。 */
export function s2Pool(people, attendedIds) {
  return people.filter((p) => p.s2 && attendedIds.has(p.id) && !p.left && !p.s2PrizeId);
}

export function prizeKey(p) {
  return [p.sponsor || '', p.nameZh || '', p.nameEn || '', p.amount || 0].join('|');
}

export function byOrder(a, b) {
  return (a.order ?? 0) - (b.order ?? 0) || String(a.id).localeCompare(String(b.id));
}

export function pendingQueue(prizes) {
  return prizes.filter((p) => p.status === 'pending').sort(byOrder);
}

export function holdList(prizes) {
  return prizes.filter((p) => p.status === 'hold').sort(byOrder);
}

export function drawnList(prizes) {
  return prizes
    .filter((p) => p.status === 'drawn')
    .sort((a, b) => (b.drawnSeq ?? 0) - (a.drawnSeq ?? 0));
}

/** 佇列最前面連續幾個是同一種獎（可一次抽出的上限）。 */
export function batchMax(queue) {
  if (!queue.length) return 0;
  const key = prizeKey(queue[0]);
  let n = 0;
  while (n < queue.length && prizeKey(queue[n]) === key) n++;
  return n;
}

export function money(n) {
  return '$' + Number(n || 0).toLocaleString('en-US');
}

/** 桌號的中文說法：「A」變成「A 桌」，本身就有「桌」字的（例如「主桌」）不重複加。 */
export function tableZh(t) {
  const s = String(t ?? '').trim();
  return !s || s.endsWith('桌') ? s : `${s} 桌`;
}

/** 桌號的英文說法。「主桌」是 Head table，其餘為 Table X。 */
export function tableEn(t) {
  const s = String(t ?? '').trim();
  return !s ? '' : s === '主桌' ? 'Head table' : `Table ${s.replace(/\s*桌$/, '')}`;
}

/** 對外畫面以英文名稱為主；沒有英文名稱時才用中文當主要名稱。 */
export function prizeMain(z) {
  return z.nameEn || z.nameZh || '';
}
export function prizeSub(z) {
  // 中英文相同（例如 Apple AirPods 4）時不必再寫一次。
  return z.nameEn && z.nameZh !== z.nameEn ? z.nameZh || '' : '';
}

/** 現金獎的中英文名稱。 */
export function cashNames(amount) {
  return { nameZh: '新台幣 ' + money(amount), nameEn: 'Cash ' + money(amount) };
}

/** 各贊助人的統計。 */
export function sponsorTotals(prizes) {
  const map = new Map();
  for (const p of prizes) {
    const key = p.sponsor || '（未註明）';
    const row = map.get(key) || { sponsor: key, total: 0, drawn: 0, drawnAmount: 0, totalAmount: 0 };
    row.total++;
    row.totalAmount += Number(p.amount || 0);
    if (p.status === 'drawn') {
      row.drawn++;
      row.drawnAmount += Number(p.amount || 0);
    }
    map.set(key, row);
  }
  return [...map.values()];
}

// ---------- 匯入 ----------

export function truthy(v, fallback = false) {
  if (v === undefined || v === null) return fallback;
  const s = String(v).trim().toLowerCase();
  if (s === '') return fallback;
  return ['y', 'yes', 'true', '1', 'v', '是', '✓', '✔', 'o'].includes(s);
}

/** 從試算表複製貼上的文字（Tab 分隔；沒有 Tab 時退而用逗號）。 */
export function parseTable(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n').filter((l) => l.trim() !== '');
  if (!lines.length) return [];
  // 沒有 Tab 時，只有標題列本身含逗號才當成 CSV；單欄貼上的「Smith, John」不會被切開。
  const sep = lines.some((l) => l.includes('\t')) ? '\t' : lines[0].includes(',') ? ',' : '\t';
  return lines.map((l) => l.split(sep).map((c) => c.trim()));
}

const PEOPLE_ALIASES = {
  name: ['name', 'full name', '姓名', '名字'],
  category: ['category', '類別', '部門', 'dept', 'department', 'division'],
  s1: ['s1', 'stage 1', 'stage1', '1/25', '第一階段', '接龍'],
  s2: ['s2', 'stage 2', 'stage2', '1/29', '第二階段', 'receiving prize', '抽獎資格'],
  party: ['party', '尾牙', '出席尾牙', 'invited', '受邀'],
  table: ['table', '桌號', '桌次', '桌'],
  adults: ['adult #', 'adults', 'adult', '大人'],
  kids: ['kids #', 'kids', 'kid', '小孩'],
};

const PRIZE_ALIASES = {
  sponsor: ['sponsor', '贊助', '贊助人', '贊助單位', '提供者'],
  nameZh: ['item name cn', 'name cn', 'name zh', '中文', '中文名稱', '獎項', '品名', 'prize', 'prize name'],
  nameEn: ['item name en', 'name en', '英文', '英文名稱'],
  amount: ['amount', '金額', 'cash'],
  qty: ['qty', 'quantity', '數量'],
};

function headerIndex(header, aliases) {
  const norm = header.map((h) => String(h).trim().toLowerCase());
  const idx = {};
  for (const [field, names] of Object.entries(aliases)) {
    idx[field] = norm.findIndex((h) => names.includes(h));
  }
  return idx;
}

/** 回傳 { rows, errors }。欄位依標題列對應，順序不拘；缺少的資格欄預設為「是」。 */
export function mapPeopleRows(table) {
  if (table.length < 2) return { rows: [], errors: ['需要一列標題加上至少一列資料'], present: [], unknown: [] };
  const idx = headerIndex(table[0], PEOPLE_ALIASES);
  // present：這次貼上實際有的欄位；unknown：看不懂的標題。更新既有的人時只能動 present 的欄位。
  const present = Object.keys(idx).filter((f) => idx[f] >= 0);
  const used = new Set(Object.values(idx));
  const unknown = table[0].filter((t, i) => String(t).trim() && !used.has(i));
  if (idx.name < 0) return { rows: [], errors: ['找不到姓名欄（標題需為 Name 或 姓名）'], present, unknown };
  const get = (r, f) => (idx[f] >= 0 ? r[idx[f]] : undefined);
  const rows = [];
  const errors = [];
  const seen = new Set();
  table.slice(1).forEach((r, i) => {
    const name = (get(r, 'name') || '').trim();
    if (!name) return;
    if (seen.has(name)) {
      errors.push(`第 ${i + 2} 列：「${name}」重複，已略過`);
      return;
    }
    seen.add(name);
    rows.push({
      name,
      category: (get(r, 'category') || '').trim(),
      s1: truthy(get(r, 's1'), idx.s1 < 0),
      s2: truthy(get(r, 's2'), idx.s2 < 0),
      party: truthy(get(r, 'party'), idx.party < 0),
      table: (get(r, 'table') || '').trim(),
      adults: Number(get(r, 'adults')) || 1,
      kids: Number(get(r, 'kids')) || 0,
    });
  });
  return { rows, errors, present, unknown };
}

export function mapPrizeRows(table) {
  if (table.length < 2) return { rows: [], errors: ['需要一列標題加上至少一列資料'] };
  const idx = headerIndex(table[0], PRIZE_ALIASES);
  if (idx.nameZh < 0 && idx.amount < 0) {
    return { rows: [], errors: ['找不到獎項名稱欄（標題需為 Item Name CN、獎項 或 金額）'] };
  }
  const get = (r, f) => (idx[f] >= 0 ? r[idx[f]] : undefined);
  const rows = [];
  const errors = [];
  table.slice(1).forEach((r, i) => {
    const amount = Number(String(get(r, 'amount') || '').replace(/[^0-9.]/g, '')) || 0;
    let nameZh = (get(r, 'nameZh') || '').trim();
    let nameEn = (get(r, 'nameEn') || '').trim();
    if (!nameZh && nameEn) nameZh = nameEn; // 只有英文名稱的獎項也要收
    if (!nameZh && !amount) return;
    if (!nameZh) ({ nameZh, nameEn } = cashNames(amount));
    const qty = idx.qty >= 0 ? Number(get(r, 'qty')) : 1;
    if (!Number.isInteger(qty) || qty < 1 || qty > 500) {
      errors.push(`第 ${i + 2} 列：「${nameZh}」數量不正確，已略過`);
      return;
    }
    rows.push({
      sponsor: (get(r, 'sponsor') || '').trim().replace(/^\[(.*)\]$/, '$1').trim(),
      nameZh,
      nameEn,
      amount,
      qty,
    });
  });
  return { rows, errors };
}

/** 穩定的短雜湊，用來產生匯入獎項的 ID，重複匯入同一列不會產生重複獎項。 */
export function shortHash(str) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
}

export function toCSV(rows) {
  const esc = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return rows.map((r) => r.map(esc).join(',')).join('\r\n');
}

// ---------- 匯入計畫（預覽與實際寫入共用，兩者才不會不一致） ----------

const PERSON_FIELDS = ['category', 's1', 's2', 'party', 'table', 'adults', 'kids'];

/**
 * 決定每一列名單要怎麼寫入。以姓名比對：
 * 新的人寫入全部欄位（缺的用預設值）；既有的人只更新貼上內容裡真的有的欄位，
 * 否則只貼「姓名＋桌號」就會把手動取消的抽獎資格全部改回 Y。
 * lockedId：第一階段正輪到的人，資格不能被取消（已得第一階段獎的人也一樣）。
 */
export function planPeopleImport(existing, rows, present, lockedId = null) {
  const byName = new Map(existing.map((p) => [p.name, p]));
  return rows.map((r) => {
    const old = byName.get(r.name) || null;
    if (!old) return { old: null, name: r.name, data: { ...r }, merged: { ...r }, changed: [] };
    const data = {};
    for (const f of PERSON_FIELDS) if (present.includes(f)) data[f] = r[f];
    if (data.s1 === false && (old.s1PrizeId || old.id === lockedId)) delete data.s1;
    const changed = Object.keys(data).filter((f) => (old[f] ?? '') !== (data[f] ?? ''));
    return { old, name: r.name, data, merged: { ...old, ...data }, changed };
  });
}

/**
 * 決定匯入獎項要新增哪些。以「目前的內容」計數（含已抽出的），只補足不夠的數量，
 * 所以同一份清單重複貼上不會多出獎項。回傳 { adds: [{ id, row }], skipped }。
 */
export function planPrizeImport(stage, existing, rows) {
  const ids = new Set(existing.map((p) => p.id));
  const have = new Map();
  for (const p of existing) have.set(prizeKey(p), (have.get(prizeKey(p)) || 0) + 1);
  const merged = new Map();
  for (const r of rows) {
    const k = prizeKey(r);
    if (merged.has(k)) merged.get(k).qty += r.qty;
    else merged.set(k, { ...r });
  }
  const adds = [];
  let skipped = 0;
  for (const [k, row] of merged) {
    const already = Math.min(row.qty, have.get(k) || 0);
    skipped += already;
    const hash = shortHash(stage + '|' + k);
    let j = 0;
    for (let n = already; n < row.qty; n++) {
      // 找還沒用過的編號：匯入後又改過內容的獎項仍佔用舊編號，不能覆蓋。
      while (ids.has(`imp_${hash}_${j}`)) j++;
      const id = `imp_${hash}_${j}`;
      ids.add(id);
      adds.push({ id, row });
    }
  }
  return { adds, skipped };
}
