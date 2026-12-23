// 總覽分頁：連結、活動設定、報到開關與 QR、即時統計、測試與重設。
import { h, toast, confirmBox } from '../../ui.js';
import {
  AppError, savePublic, saveSecret, randomCode, setTestMode, clearResults, deleteUndrawnPrizes, deleteAllPeople,
} from '../../store.js';
import { s1Remaining, s2Pool, pendingQueue, holdList, drawnList, sponsorTotals, money } from '../../draw.js';
import { qrSvg } from '../../vendor/qr.js';
import { data, act, field, textInput, renderIf, attendedIds, modal, passwordField, withPassword } from './common.js';

const SETTING_FIELDS = ['titleZh', 'titleEn', 'theme', 'opener'];

const settings = {};
const dirty = new Set();
let settingsLoaded = false;
let dirtyBadge;
let checkinBox;
let statsBox;
let sponsorBox;
let testBox;

export function build() {
  return h('div', { class: 'page', id: 'page-overview' },
    linksCard(),
    h('div', { class: 'grid2' }, settingsCard(), checkinCard()),
    h('section', { class: 'card' },
      h('h2', null, '即時統計'),
      (statsBox = h('div', { id: 'stats' })),
      h('h2', { class: 'sub' }, '第二階段各贊助人'),
      (sponsorBox = h('div', { class: 'table-wrap' }))),
    h('section', { class: 'card' },
      h('h2', null, '測試與重設'),
      (testBox = h('div', { id: 'testBox' }))),
  );
}

function linksCard() {
  const link = (href, label) => h('a', { class: 'btn', href, target: '_blank', rel: 'noopener' }, label);
  return h('section', { class: 'card' },
    h('h2', null, '開啟畫面'),
    h('div', { class: 'links' },
      link('stage1.html', '第一階段抽獎畫面'),
      link('stage2.html', '第二階段抽獎畫面'),
      link('desk.html', '報到桌'),
      link('print.html', '列印與匯出')),
    h('p', { class: 'hint' }, '每個畫面都會開在新分頁。抽獎畫面請開在接投影機的那一台電腦上。'));
}

// ---------- 活動設定 ----------

function settingsCard() {
  const mark = (name) => () => {
    dirty.add(name);
    dirtyBadge.hidden = false;
  };
  settings.titleZh = textInput('titleZh', { oninput: mark('titleZh') });
  settings.titleEn = textInput('titleEn', { oninput: mark('titleEn') });
  settings.theme = textInput('theme', { oninput: mark('theme'), maxlength: 8 });
  settings.opener = textInput('opener', { oninput: mark('opener'), placeholder: '例如：董事長' });
  dirtyBadge = h('span', { class: 'badge warn', hidden: true }, '尚未儲存');
  const btn = h('button', { type: 'submit', class: 'btn primary' }, '儲存設定');
  const form = h('form', { id: 'settingsForm', onsubmit: (e) => {
    e.preventDefault();
    saveSettings(btn);
  } },
    field('活動名稱（中文）', settings.titleZh),
    field('活動名稱（英文）', settings.titleEn),
    field('主題圖示（顯示為畫面浮水印）', settings.theme, 'narrow'),
    field('第一階段開抽人（稱謂與姓名）', settings.opener),
    h('div', { class: 'row mid' }, btn, dirtyBadge),
    h('p', { class: 'hint' }, '開抽人不在抽獎名單上，只負責在開場抽出第一位。當天臨時換人，改這一欄後儲存即可。'));
  return h('section', { class: 'card' }, h('h2', null, '活動設定'), form);
}

async function saveSettings(btn) {
  const patch = {};
  for (const name of SETTING_FIELDS) patch[name] = settings[name].value.trim();
  if (!patch.titleZh) {
    toast('沒有儲存：請輸入活動名稱。', 'error');
    return;
  }
  const res = await act(btn, () => savePublic(patch), '活動設定已儲存。');
  if (res) {
    dirty.clear();
    dirtyBadge.hidden = true;
  }
}

/** 只在第一次快照、或該欄位沒有被改過也不在輸入中時才帶入，避免蓋掉正在打的字。 */
function fillSettings() {
  for (const name of SETTING_FIELDS) {
    const input = settings[name];
    if (settingsLoaded && (dirty.has(name) || document.activeElement === input)) continue;
    const v = data.pub[name] ?? '';
    if (input.value !== v) input.value = v;
  }
  settingsLoaded = true;
}

// ---------- 報到 ----------

function checkinCard() {
  return h('section', { class: 'card' }, h('h2', null, '報到'), (checkinBox = h('div', { id: 'checkinBox' })));
}

function checkinUrl(code) {
  const u = new URL('index.html', location.href);
  u.hash = 'c=' + code;
  return u.href;
}

function renderCheckin() {
  const open = !!data.pub.checkinOpen;
  const code = data.secret.checkinCode || '';
  renderIf(checkinBox, [open, code], () => {
    const toggleBtn = h('button', {
      class: 'btn' + (open ? '' : ' primary'),
      onclick: (e) => act(e.currentTarget, () => savePublic({ checkinOpen: !open }), open ? '已關閉自助報到。' : '已開放自助報到。'),
    }, open ? '關閉自助報到' : '開放自助報到');
    const head = h('div', { class: 'row mid' },
      h('span', { class: 'badge ' + (open ? 'ok' : 'warn') }, open ? '自助報到開放中' : '自助報到已關閉'),
      toggleBtn);
    const note = h('p', { class: 'hint' }, '關閉後來賓無法再用手機自行報到；報到桌仍然可以代為報到。活動結束後請關閉。');
    if (!code) {
      return [head, note,
        h('p', { class: 'hint' }, '還沒有報到碼。產生之後才會有自助報到的網址與 QR Code。'),
        h('button', { class: 'btn primary', onclick: (e) => act(e.currentTarget, () => saveSecret({ checkinCode: randomCode() }), '已產生報到碼。') }, '產生報到碼')];
    }
    const url = checkinUrl(code);
    // QR 的 SVG 只由網址編碼產生，不含其他資料，所以這裡可以直接放進 innerHTML。
    const svg = qrSvg(url);
    const qr = h('div', { class: 'qr-code' });
    qr.innerHTML = svg;
    return [head, note,
      h('div', { class: 'qr' },
        qr,
        h('div', { class: 'qr-side' },
          h('div', { class: 'k' }, '報到碼'),
          h('div', { class: 'mono code' }, code),
          h('div', { class: 'k' }, '自助報到網址'),
          h('div', { class: 'mono', id: 'checkinUrl' }, url),
          h('div', { class: 'row' },
            h('button', { class: 'btn small', onclick: () => copy(url) }, '複製網址'),
            h('button', { class: 'btn small', onclick: () => downloadSvg(svg) }, '下載 QR Code'),
            h('button', { class: 'btn small', onclick: (e) => regenerate(e.currentTarget) }, '重新產生報到碼')))),
      h('p', { class: 'hint' }, '把 QR Code 印出來放在入口或桌上，來賓掃描後搜尋自己的姓名即可報到。')];
  });
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('已複製網址。', 'ok');
  } catch {
    toast('這個瀏覽器無法自動複製，請直接選取上面的網址後複製。');
  }
}

function downloadSvg(svg) {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  const a = h('a', { href: url, download: 'checkin-qr.svg' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function regenerate(btn) {
  const ok = await confirmBox('重新產生報到碼',
    '重新產生後，已經印出來或傳出去的 QR Code 與網址會立刻失效，必須重新列印。\n已經完成的報到不受影響。\n\n確定要重新產生嗎？',
    '重新產生', true);
  if (!ok) return;
  await act(btn, () => saveSecret({ checkinCode: randomCode() }), '已重新產生報到碼，請重新列印 QR Code。');
}

// ---------- 即時統計 ----------

function stat(value, label, alert) {
  return h('div', { class: 'stat' + (alert ? ' alert' : '') }, h('div', { class: 'v' }, value), h('div', { class: 'k' }, label));
}

function renderStats() {
  const { people, prizes1, prizes2 } = data;
  const ids = new Set(people.map((p) => p.id));
  const attended = attendedIds();
  const eligible1 = people.filter((p) => p.s1).length;
  const drawn1 = people.filter((p) => p.s1PrizeId).length;
  const remaining1 = s1Remaining(people).length;
  const pending1 = prizes1.filter((z) => z.status !== 'drawn').length;
  const mismatch = prizes1.length !== eligible1 || remaining1 !== pending1;
  const nums = {
    total: people.length,
    eligible1, drawn1, prizes1: prizes1.length, remaining1, pending1, mismatch,
    party: people.filter((p) => p.party).length,
    checked: [...attended].filter((id) => ids.has(id)).length,
    pool: s2Pool(people, attended).length,
    pending2: pendingQueue(prizes2).length,
    hold2: holdList(prizes2).length,
    drawn2: drawnList(prizes2).length,
    left: people.filter((p) => p.left).length,
    // 正常情況永遠是空的；清除結果中途斷線時才可能出現，要讓操作的人看得到。
    broken: people.filter((p) => [['s1PrizeId', prizes1], ['s2PrizeId', prizes2]].some(([f, list]) => {
      const z = p[f] && list.find((x) => x.id === p[f]);
      return p[f] && !(z && z.status === 'drawn' && z.winnerId === p.id);
    })).map((p) => p.name),
  };
  renderIf(statsBox, nums, () => {
    const diff = nums.prizes1 - nums.eligible1;
    let hint = null;
    if (nums.mismatch) {
      const why = diff > 0 ? `獎項比具資格人數多 ${diff} 個` : diff < 0 ? `獎項比具資格人數少 ${-diff} 個` : '總數相同，但尚未抽的人數與未抽出的獎項數不一致';
      hint = h('p', { class: 'hint alert-text', id: 's1Mismatch' },
        `第一階段數量不符：${why}（尚未抽 ${nums.remaining1} 人，未抽出獎項 ${nums.pending1} 個）。`
        + '第一階段是人人有獎，獎項數必須等於具資格人數，否則會有人沒獎可抽，或有獎項抽不出去。請到「名單」或「第一階段獎項」調整。');
    }
    return [
      nums.broken.length ? h('p', { class: 'hint alert-text' }, `得獎資料不一致：${nums.broken.join('、')}。如果剛才執行過「清除抽獎結果」，請再執行一次。`) : null,
      h('h3', { class: 'stat-title' }, '名單'),
      h('div', { class: 'stats' }, stat(nums.total, '名單總人數')),
      h('h3', { class: 'stat-title' }, '第一階段（接龍，人人有獎）'),
      h('div', { class: 'stats' },
        stat(nums.eligible1, '具資格人數', nums.mismatch),
        stat(nums.drawn1, '已抽人數'),
        stat(nums.prizes1, '獎項數', nums.mismatch)),
      hint,
      h('h3', { class: 'stat-title' }, '第二階段（尾牙）'),
      h('div', { class: 'stats' },
        stat(nums.party, '受邀人數'),
        stat(nums.checked, '已報到'),
        stat(nums.pool, '可抽人數'),
        stat(nums.pending2, '待抽獎項'),
        stat(nums.hold2, '保留獎項'),
        stat(nums.drawn2, '已抽出獎項'),
        stat(nums.left, '離場人數')),
      h('p', { class: 'hint' }, '可抽人數＝已報到、具第二階段資格、未離場，且尚未在第二階段得獎的人。'),
    ];
  });

  const rows = sponsorTotals(prizes2).sort((a, b) => b.totalAmount - a.totalAmount || a.sponsor.localeCompare(b.sponsor, 'zh-Hant'));
  renderIf(sponsorBox, rows, () => {
    if (!rows.length) return h('div', { class: 'empty' }, '第二階段還沒有獎項。');
    const sum = rows.reduce((t, r) => ({
      total: t.total + r.total, drawn: t.drawn + r.drawn, drawnAmount: t.drawnAmount + r.drawnAmount, totalAmount: t.totalAmount + r.totalAmount,
    }), { total: 0, drawn: 0, drawnAmount: 0, totalAmount: 0 });
    const tr = (r, cls) => h('tr', { class: cls || null },
      h('td', null, r.sponsor),
      h('td', { class: 'num' }, `${r.drawn} / ${r.total}`),
      h('td', { class: 'num' }, `${money(r.drawnAmount)} / ${money(r.totalAmount)}`));
    return h('table', { class: 't', id: 'sponsorTable' },
      h('thead', null, h('tr', null,
        h('th', null, '贊助人'),
        h('th', { class: 'num' }, '已抽出 / 總數'),
        h('th', { class: 'num' }, '已抽出金額 / 總金額'))),
      h('tbody', null, rows.map((r) => tr(r)), tr({ sponsor: '合計', ...sum }, 'total')));
  });
}

// ---------- 測試與重設 ----------

function renderTest() {
  const on = data.state.testMode;
  renderIf(testBox, [on], () => [
    h('div', { class: 'row mid' },
      h('span', { class: 'badge ' + (on ? 'test' : '') }, on ? '測試模式開啟中' : '測試模式關閉'),
      h('button', {
        class: 'btn', id: 'testToggle',
        onclick: (e) => act(e.currentTarget, () => setTestMode(!on), on ? '已關閉測試模式。' : '已開啟測試模式。'),
      }, on ? '關閉測試模式' : '開啟測試模式')),
    h('p', { class: 'hint' }, '彩排時請開啟測試模式：各畫面會標示「測試模式」，期間產生的抽獎紀錄可以事後清除。彩排結束、清除測試資料後請關閉。'),
    h('div', { class: 'row danger-row' },
      h('button', { class: 'btn danger', id: 'clearBtn', onclick: clearDialog }, '清除抽獎結果'),
      h('button', { class: 'btn', onclick: () => deleteUndrawnDialog(1) }, '刪除第一階段所有未抽出的獎項'),
      h('button', { class: 'btn', onclick: () => deleteUndrawnDialog(2) }, '刪除第二階段所有未抽出的獎項'),
      h('button', { class: 'btn', id: 'deletePeopleBtn', onclick: deletePeopleDialog }, '刪除整份名單')),
    h('p', { class: 'hint' }, '以上動作都需要再輸入一次登入密碼，而且無法復原。清除抽獎結果時，名單與獎項本身會保留。'),
  ]);
}

function clearDialog() {
  const test = data.state.testMode;
  const n1 = data.prizes1.filter((z) => z.status === 'drawn').length;
  const n2 = data.prizes2.filter((z) => z.status === 'drawn').length;
  const check = (name, label, checked, disabled) => h('label', { class: 'field check' },
    h('input', { type: 'checkbox', name, checked, disabled }), h('span', null, label));
  const nLog = data.log.filter((l) => l.test).length;
  // 一律從「都沒勾」開始：第一階段的正式結果可能還在，不能因為順手按確定就被清掉。
  const content = [
    check('s1', `第一階段結果（已抽出 ${n1} 筆，並回到開場）`, false),
    check('s2', `第二階段結果（已抽出 ${n2} 筆，離場註記一併清除）`, false),
    check('checkins', `報到紀錄（${data.checkins.length} 筆）`, false),
    check('log', `測試期間的抽獎紀錄（${nLog} 筆）`, false, !test),
    n1 ? h('p', { class: 'hint alert-text' }, `注意：第一階段目前有 ${n1} 筆得獎結果。1/25 正式抽獎之後，請不要勾選第一階段。`) : null,
    h('p', { class: 'hint' }, '抽獎紀錄只會刪除測試模式期間產生的，正式紀錄一律保留。' + (test ? '' : '要清除測試紀錄，請先開啟測試模式。')),
    field('請再輸入一次登入密碼', passwordField()),
  ];
  return modal({
    title: '清除抽獎結果',
    body: (test ? '' : '目前不是測試模式。如果正式活動已經開始，請不要清除。\n')
      + '名單與獎項會保留，只清除勾選的項目。清除後無法復原。',
    content,
    okText: '清除',
    danger: true,
    submit: async (form) => {
      const el = form.elements;
      const scope = {
        s1: el.s1.checked,
        s2: el.s2.checked,
        checkins: el.checkins.checked,
        // 安全規則只允許測試模式刪除紀錄，這裡以送出當下的狀態再確認一次。
        log: el.log.checked && data.state.testMode,
      };
      if (!scope.s1 && !scope.s2 && !scope.checkins && !scope.log) throw new AppError('請至少勾選一項');
      await withPassword(form, () => clearResults(scope, {
        people: data.people, prizes1: data.prizes1, prizes2: data.prizes2, checkins: data.checkins, log: data.log,
      }));
    },
  }).then((ok) => {
    if (ok) toast('已清除勾選的項目。', 'ok');
  });
}

function deletePeopleDialog() {
  if (!data.people.length) {
    toast('名單是空的。');
    return null;
  }
  return modal({
    title: '刪除整份名單',
    body: `將刪除名單上全部 ${data.people.length} 位，以及 ${data.checkins.length} 筆報到紀錄。獎項不受影響。\n只有在沒有任何抽獎結果時才能執行。刪除後無法復原，需要重新匯入。`,
    content: field('請再輸入一次登入密碼', passwordField()),
    okText: '刪除',
    danger: true,
    submit: (form) => withPassword(form, () => deleteAllPeople(data)),
  }).then((ok) => {
    if (ok) toast('已刪除整份名單。', 'ok');
  });
}

function deleteUndrawnDialog(stage) {
  const name = stage === 1 ? '第一階段' : '第二階段';
  const count = data['prizes' + stage].filter((z) => z.status !== 'drawn').length;
  if (!count) {
    toast(`${name}沒有未抽出的獎項。`);
    return null;
  }
  return modal({
    title: `刪除${name}所有未抽出的獎項`,
    body: `將刪除${name}所有尚未抽出的獎項，共 ${count} 個${stage === 2 ? '（包含保留區）' : ''}。已抽出的獎項不受影響。\n刪除後無法復原，需要重新新增或匯入。`,
    content: field('請再輸入一次登入密碼', passwordField()),
    okText: '刪除',
    danger: true,
    submit: (form) => withPassword(form, () => deleteUndrawnPrizes(stage, data['prizes' + stage])),
  }).then((ok) => {
    if (ok) toast(`已刪除${name}未抽出的獎項。`, 'ok');
  });
}

export function render() {
  fillSettings();
  renderCheckin();
  renderStats();
  renderTest();
}
