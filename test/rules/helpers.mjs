// 規則測試共用：用「真正的」用戶端 SDK 連到 Emulator，這樣測到的就是瀏覽器實際會遇到的行為。
// 這個檔案在 import 時不做任何事（不開連線），即使被測試執行器當成測試檔載入也不會卡住。
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import { getFirestore, connectFirestoreEmulator, terminate, setLogLevel, doc, collection } from 'firebase/firestore';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import { PROJECT, ownerSet, seedBasic } from '../helpers/emu.mjs';

// 被拒絕的寫入 SDK 會印警告，測試裡這是預期行為，只留真正的錯誤。
setLogLevel('error');

const clients = [];

/** 建立一個獨立的 App（等於一台裝置或一個瀏覽器分頁）。 */
export function makeClient(name) {
  const app = initializeApp({ projectId: PROJECT, apiKey: 'demo-key' }, name);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const c = { name, app, db, auth, doc: (path) => doc(db, path), col: (path) => collection(db, path) };
  clients.push(c);
  return c;
}

export async function signIn(client, email, password) {
  const cred = await signInWithEmailAndPassword(client.auth, email, password);
  return cred.user.uid;
}

/** 關掉所有連線，否則 gRPC 連線會讓測試程序結束不了。 */
export async function closeAll() {
  for (const c of clients.splice(0)) {
    await terminate(c.db).catch(() => {});
    await deleteApp(c.app).catch(() => {});
  }
}

/** 只清 Firestore，不清 Auth：帳號留著，已登入的用戶端才能繼續用。 */
export async function clearFirestore() {
  const r = await fetch(`http://127.0.0.1:8080/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  if (!r.ok) throw new Error('clearFirestore: ' + r.status);
}

/** 每個測試前回到同一組資料，測試之間互不影響。 */
export async function resetData(admin, opts = {}) {
  await clearFirestore();
  await ownerSet(`admins/${admin.uid}`, { email: admin.email });
  return seedBasic({ nPeople: 3, ...opts });
}

/** 必須被安全規則擋下（而不是因為其他原因失敗）。 */
export function denied(promise, label = '') {
  return assert.rejects(promise, (e) => {
    assert.equal(e && e.code, 'permission-denied', `${label} 應該是 permission-denied，實際是 ${e && (e.code || e.message)}`);
    return true;
  }, `${label} 應該被規則擋下，卻成功了`);
}

/** 必須成功；失敗時把是哪一個動作一併印出來。 */
export async function allowed(promise, label = '') {
  try {
    return await promise;
  } catch (e) {
    assert.fail(`${label} 應該被允許，卻失敗：${e && (e.code || e.message)}`);
  }
}

/** 讓兩筆 transaction 都讀完資料後才一起往下寫，確保真的撞在一起。逾時就放行，避免卡死。 */
export function barrier(n, ms = 3000) {
  let arrived = 0;
  let open;
  const gate = new Promise((res) => { open = res; });
  const timer = setTimeout(open, ms);
  gate.then(() => clearTimeout(timer));
  return {
    arrive() {
      arrived++;
      if (arrived >= n) open();
      return gate;
    },
    get arrived() { return arrived; },
  };
}
