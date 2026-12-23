// 測試共用：直接操作 Firebase Emulator（需先啟動 firestore:8080 與 auth:9099，專案 demo-raffle）。
// 以 "Bearer owner" 呼叫 Firestore REST 會略過安全規則，用來準備與檢查資料。
export const PROJECT = 'demo-raffle';
export const FS = `http://127.0.0.1:8080/v1/projects/${PROJECT}/databases/(default)/documents`;
const OWNER = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };

function enc(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(enc) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } };
}
function dec(v) {
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('stringValue' in v) return v.stringValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(dec);
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)]));
  return undefined;
}

/** 清空 Firestore 與 Auth 模擬器。 */
export async function clearAll() {
  await fetch(`http://127.0.0.1:8080/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  await fetch(`http://127.0.0.1:9099/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
}

/** 只清空 Firestore，保留 Auth 帳號。 */
export async function clearFirestore() {
  await fetch(`http://127.0.0.1:8080/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
}

/** 略過規則刪除一份文件。 */
export async function ownerDelete(path) {
  await fetch(`${FS}/${path}`, { method: 'DELETE', headers: OWNER });
}

/** 略過規則寫入一份文件，例如 ownerSet('people/p001', {...})。 */
export async function ownerSet(path, data) {
  const r = await fetch(`${FS}/${path}`, { method: 'PATCH', headers: OWNER, body: JSON.stringify({ fields: enc(data).mapValue.fields }) });
  if (!r.ok) throw new Error(`ownerSet ${path}: ${r.status} ${await r.text()}`);
}

/** 略過規則讀取一份文件，不存在回傳 null。 */
export async function ownerGet(path) {
  const r = await fetch(`${FS}/${path}`, { headers: OWNER });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`ownerGet ${path}: ${r.status}`);
  return dec({ mapValue: { fields: (await r.json()).fields || {} } });
}

/** 略過規則列出整個集合：[{ id, ...data }]。 */
export async function ownerList(collection) {
  const out = [];
  let token = '';
  do {
    const r = await fetch(`${FS}/${collection}?pageSize=300${token ? '&pageToken=' + token : ''}`, { headers: OWNER });
    if (!r.ok) throw new Error(`ownerList ${collection}: ${r.status}`);
    const j = await r.json();
    for (const d of j.documents || []) out.push({ id: d.name.split('/').pop(), ...dec({ mapValue: { fields: d.fields || {} } }) });
    token = j.nextPageToken || '';
  } while (token);
  return out;
}

/** 在 Auth 模擬器建立帳號，回傳 uid。 */
export async function createUser(email, password) {
  const r = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  if (!r.ok) throw new Error('createUser: ' + (await r.text()));
  return (await r.json()).localId;
}

/** 建立帳號並加入 admins 名單。 */
export async function createAdmin(email = 'admin@test.local', password = 'pass1234') {
  const uid = await createUser(email, password);
  await ownerSet(`admins/${uid}`, { email });
  return { uid, email, password };
}

/** 準備一組標準測試資料。回傳 { people, prizes1, prizes2, code }。 */
export async function seedBasic({ nPeople = 8, code = 'TESTCODE' } = {}) {
  await ownerSet('config/public', { titleZh: '測試抽獎', titleEn: 'Test Raffle', theme: '🐐', opener: '董事長', checkinOpen: true });
  await ownerSet('config/secret', { checkinCode: code });
  await ownerSet('config/state', { seq: 0, testMode: true });
  const people = [];
  for (let i = 1; i <= nPeople; i++) {
    const id = 'p' + String(i).padStart(3, '0');
    const p = { name: `Teacher ${i}`, category: '教職員', s1: true, s2: true, party: true, table: 'ABCD'[i % 4], adults: 1, kids: 0, left: false, s1PrizeId: null, s2PrizeId: null };
    await ownerSet(`people/${id}`, p);
    await ownerSet(`guests/${id}`, { name: p.name, table: p.table, party: 1 });
    people.push({ id, ...p });
  }
  const prizes1 = [];
  for (let i = 1; i <= nPeople; i++) {
    const id = 'a' + String(i).padStart(3, '0');
    const z = { sponsor: '學校', nameZh: `禮物 ${i}`, nameEn: `Gift ${i}`, amount: 0, status: 'pending', order: i, winnerId: null, winnerName: null, drawnAt: null };
    await ownerSet(`prizes1/${id}`, z);
    prizes1.push({ id, ...z });
  }
  const prizes2 = [];
  const defs = [['董事長', '新台幣 $6,000', 'Cash $6,000', 6000], ['董事長', '新台幣 $6,000', 'Cash $6,000', 6000], ['董事長', '新台幣 $6,000', 'Cash $6,000', 6000], ['統竣裝潢', '多功能電烤盤', 'Electric Griddle', 0]];
  for (let i = 0; i < defs.length; i++) {
    const id = 'b' + String(i + 1).padStart(3, '0');
    const [sponsor, nameZh, nameEn, amount] = defs[i];
    const z = { sponsor, nameZh, nameEn, amount, status: 'pending', order: i + 1, winnerId: null, winnerName: null, drawnAt: null };
    await ownerSet(`prizes2/${id}`, z);
    prizes2.push({ id, ...z });
  }
  return { people, prizes1, prizes2, code };
}
