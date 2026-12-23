// 流程測試入口：對 Firebase Emulator 與本機靜態伺服器，用真的瀏覽器把整個活動流程跑一遍。
//
//   npm run test:e2e                      全部流程
//   node test/e2e/run.mjs 3 6             只跑第 3、6 組（需先自行啟動模擬器）
//   E2E_SHOTS=0 node test/e2e/run.mjs     不重拍展示用截圖
//
// 每個案例同時檢查「畫面顯示的」與「資料庫裡記錄的」。出現非預期失敗時以非 0 結束。
// 登記為 known 的案例是已回報的應用程式問題：失敗時列在報告最後，但不算非預期失敗。
import { serve, launch, suite, closeAll } from './lib.mjs';
import { clearAll, createAdmin, createUser, ownerList } from '../helpers/emu.mjs';

const FLOWS = [
  ['1', './flows/01-login.mjs'],
  ['2', './flows/02-admin-setup.mjs'],
  ['3', './flows/03-stage1-chain.mjs'],
  ['4', './flows/04-stage1-concurrency.mjs'],
  ['4', './flows/04b-stage1-recovery.mjs'],
  ['5', './flows/05-checkin.mjs'],
  ['6', './flows/06-stage2.mjs'],
  ['7', './flows/07-prize-management.mjs'],
  ['8', './flows/08-print.mjs'],
  ['9', './flows/09-reset.mjs'],
  ['10', './flows/10-security.mjs'],
  ['11', './flows/11-showcase.mjs'],
];

const args = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const wanted = args.length ? new Set(args) : null;

async function main() {
  try {
    await ownerList('config');
  } catch (e) {
    console.error('連不到 Firestore 模擬器（127.0.0.1:8080）。請用 npm run test:e2e 執行，或先啟動模擬器。\n' + e.message);
    process.exit(2);
  }
  const server = await serve();
  const browser = await launch();
  await clearAll();
  const env = {
    base: server.url,
    browser,
    admin: await createAdmin('admin@test.local', 'pass1234'),
    user: { email: 'visitor@test.local', password: 'pass5678' },
    shots: process.env.E2E_SHOTS !== '0',
    shotFiles: [],
    flags: {},
  };
  env.user.uid = await createUser(env.user.email, env.user.password);

  const s = suite();
  for (const [id, file] of FLOWS) {
    if (wanted && !wanted.has(id)) continue;
    const mod = await import(file);
    mod.default(s, env);
  }
  let res;
  try {
    // 每一組開始前把上一組留下的分頁全部關掉，互不干擾。
    res = await s.run({ beforeGroup: () => closeAll() });
  } finally {
    await closeAll();
    await browser.close();
    await server.close();
  }
  if (env.shotFiles.length) console.log(`\n截圖 ${env.shotFiles.length} 張：test/e2e/shots/`);
  process.exit(res.failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
