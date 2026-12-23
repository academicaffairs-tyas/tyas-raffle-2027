// 報到桌（需管理員登入）。工作人員在 iPad 或筆電上搜尋姓名、點一下就完成報到，點錯可以取消。
import {
  watchPublic, watchSecret, watchGuests, watchCheckins, watchPeople, deskCheckin, undoCheckin, AppError,
} from '../store.js';
import { tableZh } from '../draw.js';
import { h, run, toast, dialog, requireAdmin, logoutButton, fmtTime, errText, watchError } from '../ui.js';

// 離線時 Firestore 的寫入不會失敗而是一直等，所以要自己計時，按鈕才不會卡住。
const WAIT_MS = 10000;

requireAdmin(start);

function start() {
  const app = document.getElementById('app');
  let pub = {};
  let secret = null; // 尚未收到時為 null，用來區分「還沒載入」與「沒有報到碼」
  let guests = null;
  let checkins = null;
  let people = [];
  let filter = 'all'; // all、todo、done
  const busy = new Set(); // 正在送出報到的名單 ID

  // ---------- 只建立一次的外框（搜尋框不會被重畫） ----------
  const eventEl = h('small', { class: 'desk-event' });
  const countsEl = h('span', { class: 'desk-counts' }, '載入中…');
  const search = h('input', {
    class: 'ck-search', type: 'text', placeholder: '輸入姓名搜尋', 'aria-label': '輸入姓名搜尋',
    autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'search',
    oninput: renderList, onkeydown: onSearchKey,
  });
  const filterBtns = [['all', '全部'], ['todo', '未報到'], ['done', '已報到']].map(([key, label]) => {
    const btn = h('button', {
      type: 'button', class: 'btn', dataset: { filter: key }, onclick: () => {
        filter = key;
        render();
      },
    }, label);
    return { key, label, btn };
  });
  const selfBadge = h('span', { class: 'badge' }, '');
  const notice = h('div', { class: 'desk-notice', hidden: true },
    '尚未產生報到碼，來賓目前無法用 QR Code 自助報到。請到',
    h('a', { href: 'admin.html' }, '後台'),
    '的報到設定產生報到碼。報到桌的點選報到不受影響，可以照常使用。');
  const orphanEl = h('p', { class: 'hint', hidden: true });
  const listEl = h('div', { class: 'desk-list' });

  app.append(
    h('header', { class: 'panel-head' },
      h('h1', null, '報到桌', eventEl),
      countsEl,
      h('a', { class: 'btn small', href: 'admin.html' }, '後台'),
      logoutButton()),
    h('main', { class: 'page' },
      h('section', { class: 'card' },
        h('div', { class: 'desk-bar' },
          search,
          h('div', { class: 'desk-filter', role: 'group', 'aria-label': '篩選' }, filterBtns.map((f) => f.btn)),
          selfBadge),
        notice, orphanEl, listEl)));
  search.focus();

  // ---------- 資料整理 ----------

  const millis = (c) => (c.at && c.at.toMillis ? c.at.toMillis() : c.at ? +new Date(c.at) : Infinity);
  const norm = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  const partyOf = (g) => Math.max(1, Number(g.party) || 1);
  // 英文姓名排前面、中文姓名排後面（瀏覽器預設會把中文排在英文之前）。
  const hanFirst = (s) => (/^[\u3400-\u9fff]/.test(s) ? 1 : 0);
  const byName = (a, b) => {
    const x = String(a.name || '').trim();
    const y = String(b.name || '').trim();
    return hanFirst(x) - hanFirst(y) || x.localeCompare(y, 'zh-Hant') || String(a.id).localeCompare(String(b.id));
  };

  /**
   * 每位來賓的報到狀態。同一人可能有兩筆紀錄（自助與報到桌），取最早確認的一筆。
   * 沒有時間的紀錄代表本機已送出、伺服器還沒確認，不算已報到（未確認的結果不顯示）。
   */
  function statusMap() {
    const best = new Map();
    for (const c of checkins || []) {
      const cur = best.get(c.pid);
      if (!cur || millis(c) < millis(cur)) best.set(c.pid, c);
    }
    return best;
  }

  function stateOf(id, best) {
    const c = best.get(id);
    if (c && c.at) return 'done';
    if (c || busy.has(id)) return 'pending';
    return 'none';
  }

  function matched(best) {
    const q = norm(search.value);
    const tight = q.replace(/ /g, '');
    const cat = new Map(people.map((p) => [p.id, p.category || '']));
    return guests.slice().sort(byName).filter((g) => {
      const st = stateOf(g.id, best);
      if (filter === 'todo' && st === 'done') return false;
      if (filter === 'done' && st !== 'done') return false;
      if (!q) return true;
      const n = norm(g.name);
      return n.includes(q) || n.replace(/ /g, '').includes(tight) || norm(cat.get(g.id)).includes(q);
    });
  }

  // ---------- 畫面 ----------

  function render() {
    renderHead();
    renderList();
  }

  function renderHead() {
    eventEl.textContent = pub.titleZh || '';
    selfBadge.textContent = pub.checkinOpen ? '自助報到：開放中' : '自助報到：未開放';
    selfBadge.className = 'badge ' + (pub.checkinOpen ? 'ok' : 'warn');
    notice.hidden = !(secret && !secret.checkinCode);
    const ready = !!(guests && checkins);
    let done = 0;
    let headsIn = 0;
    let headsAll = 0;
    if (ready) {
      const best = statusMap();
      for (const g of guests) {
        headsAll += partyOf(g);
        if (stateOf(g.id, best) === 'done') {
          done++;
          headsIn += partyOf(g);
        }
      }
      countsEl.textContent = `已報到 ${done} / 受邀 ${guests.length} 位，總人數含同行 ${headsIn}（預計 ${headsAll}）`;
      // 報到後又被移出受邀名單的人：列出來提醒，避免人數對不起來。
      const ids = new Set(guests.map((g) => g.id));
      const names = new Map(people.map((p) => [p.id, p.name]));
      const orphans = [...new Set(checkins.map((c) => c.pid))].filter((id) => !ids.has(id));
      orphanEl.hidden = !orphans.length;
      orphanEl.textContent = orphans.length
        ? `另有 ${orphans.length} 筆報到不在受邀名單內（${orphans.map((id) => names.get(id) || id).join('、')}），未計入上方人數。`
        : '';
    }
    const total = ready ? guests.length : 0;
    const num = { all: total, todo: total - done, done };
    for (const f of filterBtns) {
      f.btn.textContent = ready ? `${f.label} ${num[f.key]}` : f.label;
      f.btn.classList.toggle('on', filter === f.key);
      f.btn.setAttribute('aria-pressed', String(filter === f.key));
    }
  }

  function renderList() {
    // 三份資料都到齊才列出，避免把已報到的人先畫成未報到而被重複點選。
    if (!guests || !checkins || !secret) {
      listEl.replaceChildren(h('div', { class: 'empty desk-empty' }, '載入中…'));
      return;
    }
    if (!guests.length) {
      listEl.replaceChildren(h('div', { class: 'empty desk-empty' }, '受邀名單是空的，請先到後台匯入名單。'));
      return;
    }
    const best = statusMap();
    const rows = matched(best);
    if (!rows.length) {
      listEl.replaceChildren(h('div', { class: 'empty desk-empty' },
        search.value.trim() ? '找不到符合的姓名。' : '這個分類目前沒有人。'));
      return;
    }
    const cat = new Map(people.map((p) => [p.id, p.category || '']));
    listEl.replaceChildren(...rows.map((g) => row(g, best.get(g.id), stateOf(g.id, best), cat.get(g.id))));
  }

  function row(g, c, state, category) {
    const party = partyOf(g);
    const sub = [category, party > 1 ? `同行共 ${party} 位` : '1 位'].filter(Boolean).join(' · ');
    const table = h('span', { class: 'desk-table' }, g.table ? [g.table, String(g.table).trim().endsWith('桌') ? null : h('small', null, '桌')] : h('small', null, '未排桌'));
    if (state === 'done') {
      const cancelBtn = h('button', { type: 'button', class: 'btn small', onclick: () => cancel(g, cancelBtn) }, '取消');
      const when = [fmtTime(c.at), c.by === 'self' ? '自助' : '報到桌'].filter(Boolean).join(' · ');
      return h('div', { class: 'desk-row done', dataset: { id: g.id } },
        h('span', { class: 'desk-who' },
          h('span', { class: 'n' }, g.name),
          h('span', { class: 's' }, sub),
          h('span', { class: 's' }, `已報到 ${when}`)),
        table,
        h('span', { class: 'desk-side' }, cancelBtn));
    }
    const who = h('span', { class: 'desk-who' }, h('span', { class: 'n' }, g.name), h('span', { class: 's' }, sub));
    if (state === 'pending') {
      return h('div', { class: 'desk-row pending', dataset: { id: g.id } },
        who, table, h('span', { class: 'desk-side' }, h('span', { class: 'badge warn' }, '記錄中…')));
    }
    const btn = h('button', { type: 'button', class: 'desk-row', dataset: { id: g.id }, onclick: () => checkIn(g, btn) },
      who, table, h('span', { class: 'desk-side' }, h('span', { class: 'badge' }, '未報到')));
    return btn;
  }

  // ---------- 動作 ----------

  /** 等 ms 毫秒還沒有結果就丟出逾時；原本的寫入仍在排隊，連線恢復後會補送。 */
  function withTimeout(promise, ms, text) {
    let t;
    const timer = new Promise((_, reject) => {
      t = setTimeout(() => reject(Object.assign(new AppError(text), { timedOut: true })), ms);
    });
    return Promise.race([promise, timer]).finally(() => clearTimeout(t));
  }

  async function checkIn(g, btn) {
    // 以最新資料再確認一次，避免畫面更新前的連點蓋掉既有的報到時間。
    if (busy.has(g.id) || stateOf(g.id, statusMap()) !== 'none') return;
    busy.add(g.id);
    let late = false;
    const ok = await run(btn, async () => {
      const p = deskCheckin(secret && secret.checkinCode, g.id);
      try {
        await withTimeout(p, WAIT_MS, `網路不穩，「${g.name}」的報到還沒有送達。請先不要重新整理，連線恢復後會自動補送；請確認這一列變成「已報到」。`);
      } catch (e) {
        if (e.timedOut) {
          late = true;
          // 逾時之後才有結果時，補一個明確的提示。
          p.then(() => toast(welcome(g), 'ok'), (err) => toast(`「${g.name}」${errText(err)}`, 'error'));
        }
        throw e;
      }
      return true;
    });
    busy.delete(g.id);
    if (ok) {
      toast(welcome(g), 'ok');
      // 清空並回到搜尋框，直接接待下一位。
      search.value = '';
      search.focus();
    } else if (!late) {
      search.focus();
    }
    render();
  }

  const welcome = (g) => (g.table ? `${g.name} 已報到，${tableZh(g.table)}` : `${g.name} 已報到`);

  async function cancel(g, btn) {
    const person = people.find((p) => p.id === g.id);
    const won = person && person.s2PrizeId ? '\n注意：這位已經在第二階段得獎，取消報到不會收回獎項。' : '';
    const yes = await dialog({
      title: '取消報到',
      body: `確定要取消「${g.name}」的報到嗎？\n取消後這位不會在第二階段的可抽名單內，直到重新報到。${won}`,
      okText: '取消報到', cancelText: '返回', danger: true,
    });
    if (!yes) return;
    const ok = await run(btn, async () => {
      // 用按下確定當下的最新報到紀錄，才不會漏刪剛同步進來的另一筆。
      await withTimeout(undoCheckin(checkins || [], g.id), WAIT_MS,
        `網路不穩，取消「${g.name}」報到的動作還沒有送達。請先不要重新整理，連線恢復後會自動補送；請確認這一列的狀態。`);
      return true;
    });
    if (ok) toast(`已取消 ${g.name} 的報到`);
    search.focus();
  }

  function onSearchKey(e) {
    // 中文輸入法選字時的 Enter 不算。
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    if (!guests || !checkins || !secret || !search.value.trim()) return;
    const best = statusMap();
    const rows = matched(best);
    // 畫面上只有一位、而且尚未報到時，按 Enter 才等於點選。有其他人（即使已報到）就不自動選，避免報到到別人。
    if (rows.length === 1 && stateOf(rows[0].id, best) === 'none') checkIn(rows[0], listEl.querySelector('button.desk-row'));
    else if (rows.length > 1) toast('符合的不只一位，請直接點選姓名。');
  }

  // ---------- 即時資料 ----------

  watchPublic((d) => {
    pub = d;
    renderHead();
  }, watchError);
  watchSecret((d) => {
    secret = d;
    render();
  }, (e) => {
    // 讀不到報到碼時仍可報到（deskCheckin 會改用 desk 當代碼），不要卡住名單。
    secret = secret || { checkinCode: '', failed: true };
    watchError(e);
    render();
  });
  watchGuests((d) => {
    guests = d.filter((g) => g && g.name);
    render();
  }, watchError);
  watchCheckins((d) => {
    checkins = d;
    render();
  }, watchError);
  watchPeople((d) => {
    people = d;
    render();
  }, watchError);
  render();
}
