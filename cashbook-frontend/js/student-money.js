/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - SPMMS FRONTEND CONTROLLER (ENTERPRISE V10.1 QUOTA-SHIELD)
 * File: js/student-money.js (Location: cashbook-frontend/js/student-money.js)
 *
 * 💡 Features:
 *   1. 🕒 STRICT MMT (UTC+06:30) TIMEZONE: Complete fix for midnight 1-day offset
 *   2. 👥 ACTIVE DEPOSITORS VIEW: Toggleable Active Depositors table (FY, ID, Name, Grade, Debit, Credit, Balance)
 *   3. ⚡ PHASE 4.1 QUOTA-SHIELD:
 *      - Lightweight 1-row `getStudentWalletBalance` lookup (with 350ms debounce & safe fallback)
 *      - 450ms search debounce across Main, Settlement & PM Cashier tabs
 *      - Conditional PM Cashier reload (only on Transfer mutations)
 *      - True Server-Side 20-Row Pagination for Main, PM Cashier, Statement & Settlement views
 *   4. 🔄 FULL EDIT & DELETE SUPPORT: Preserves FY, Cashier, original amounts & reloads fresh balances/numbers
 *   5. 🌙 RETROSPECTIVE SETTLEMENT RADAR + A4 Dual-Slip Print Vouchers
 * ==============================================================================
 */
var gStmFyFilter = '';
var gPmFyFilter = '';

// 🕒 Pure Non-Recursive MMT Date Helper (UTC+06:30)
function getMMTDateString(dInput) {
  if (dInput && typeof dInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dInput.trim())) {
    return dInput.trim();
  }
  const d = dInput ? new Date(dInput) : new Date();
  const targetMs = isNaN(d.getTime()) ? Date.now() : d.getTime();
  const mmt = new Date(targetMs + (6.5 * 60 * 60 * 1000));
  return mmt.toISOString().slice(0, 10);
}
window.getMMTDateString = getMMTDateString;

var gCurrentStudentMoneyTab = 'main'; // 'main', 'settlement', 'cashier', 'reconcile'

// Main Student Money & Active Depositors State
var gStudentMoneyHistoryData = [];
var gStudentMoneyPage = 1, gStudentMoneyLimit = 20, gStudentMoneyTotalRows = 0;
var gStudentMoneyStats = {};
var gIsDepositorsView = false;

// Edit Context Guards (Prevents false overdraft rejection during Edit)
var gEditingStmOriginalCredit = 0;
var gEditingStmOriginalStudentId = 0;
var gEditingStmWasTransfer = false;
var gEditingPmOriginalCredit = 0;

// Canteen Book State
var gCanteenBookData = [];
var gCanteenBookFilteredData = [];
var gCanteenPage = 1, gCanteenLimit = 20;

// Canteen Evening Settlement State (20-Row Server Pagination)
var gSettleHistoryData = [];
var gCanteenSettlementsData = [];
var gSettlePage = 1, gSettleLimit = 20, gSettleTotalRows = 0;
var settleSearchTimeout = null;

// PM Cashier Book State (20-Row Server Pagination)
var gPmCashierBookData = [];
var gPmCashierBookFilteredData = [];
var gPmCashierPage = 1, gPmCashierLimit = 20, gPmCashierTotalRows = 0;
var gPmCashierStats = {};
var pmSearchTimeout = null;

// Student Statement Modal State
var gStmtStudentId = null;
var gStmtPage = 1, gStmtLimit = 20, gStmtTotalRows = 0;

// Lookup Cache & Debounce Timers
var gStudentCacheForMoney = {};
var isSubmitting = false;
var searchTimeout = null;
var stmLookupTimer = null;
var pmLookupTimer = null;

// Safe Escape Helpers
const esc = window.escapeHtml || (s => s ? String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])) : '');
const escAttr = window.escapeJsAttr || (s => s ? String(s).replace(/'/g, "\\'") : '');

// 💡 Tab Loaded State Tracker (0 D1 Quota on repeat tab switches)
var gLoadedTabs = {
  main: false,
  settlement: false,
  cashier: false,
  reconcile: false
};

var gStmViewCache = { main: null, depositors: null };

function invalidateStmViewCache() {
  gStmViewCache.main = null;
  gStmViewCache.depositors = null;
}


// ==============================================================================
// 💡 SHARED LIGHTWEIGHT 1-ROW WALLET BALANCE HELPER (PHASE 4.1)
// ==============================================================================
async function fetchSingleStudentWalletBalance(fyVal, studentIdNum, fyidHint = '') {
  if (!navigator.onLine || !studentIdNum || studentIdNum <= 0) return null;

  // 🚀 1. Primary: 1-Row Indexed Lookup (`getStudentWalletBalance`)
  try {
    const res = await callApi('getStudentWalletBalance', {
      fy: fyVal,
      studentId: studentIdNum
    }, 'GET');

    if (res && res.success) {
      return Number(res.balance ?? res.data?.netBalance ?? res.data?.balance ?? 0);
    }
  } catch (e) { }

  // 🛡️ 2. Safe Fallback (if backend endpoint isn't deployed yet): Exact `studentId` Filter (No LIKE scan)
  try {
    const sumRes = await callApi('getStudentMoneySummary', {
      fy: fyVal,
      studentId: studentIdNum
    }, 'GET');

    if (sumRes && sumRes.success && Array.isArray(sumRes.data)) {
      const stu = sumRes.data.find(r => Number(r.studentId) === Number(studentIdNum));
      return stu ? Number(stu.netBalance || 0) : 0;
    }
  } catch (e) { }

  return null;
}

// ==============================================================================
// 💡 1. MAIN TAB SWITCHER (4 UNIFIED TABS + 0ms MEMORY HYDRATION)
// ==============================================================================

function syncStudentMoneyTabUI(activeTab) {
  const currentTab = activeTab || gCurrentStudentMoneyTab || 'main';
  const tabs = ['main', 'settlement', 'cashier', 'reconcile'];

  const container = document.getElementById('view-container');
  if (!container) return;

  tabs.forEach(t => {
    const isActive = (t === currentTab);
    const baseClass = `stm-tab-${t} stm-sub-tab-btn ca-sub-tab-btn w-full px-2.5 py-2 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 whitespace-nowrap`;
    const stateClass = isActive
      ? "bg-sky-500/10 text-white shadow-sm"
      : "text-slate-400 hover:text-white hover:bg-slate-800/30";

    const selector = `.stm-tab-${t}, #stm-tab-${t}, [data-stm-tab="${t}"], [onclick*="switchStudentMoneySubTab('${t}')"]`;
    container.querySelectorAll(selector).forEach(btn => {
      btn.className = `${baseClass} ${stateClass}`;
      btn.style.border = isActive ? "1.5px solid #38bdf8" : "none";
    });
  });
}

async function switchStudentMoneySubTab(tabName, forceReload = false) {
  gCurrentStudentMoneyTab = tabName || 'main';
  const tabs = ['main', 'settlement', 'cashier', 'reconcile'];

  // 1. View Toggle
  tabs.forEach(t => {
    const view = document.getElementById(`stm-${t}-view`);
    if (view) view.classList.toggle('hidden', t !== gCurrentStudentMoneyTab);
  });

  // 2. Tab Buttons Styling Sync
  syncStudentMoneyTabUI(gCurrentStudentMoneyTab);

  // 3. Add Button Visibility
  const btnAdd = document.getElementById('stm-btn-add');
  if (btnAdd) {
    btnAdd.classList.toggle('hidden', gCurrentStudentMoneyTab === 'reconcile');
  }

  // 4. DOM-Aware Instant Hydration (0ms, 0 D1 Quota when cached)
  if (gCurrentStudentMoneyTab === 'main') {
    updateDepositorsButtonUI();
    const tableBody = document.getElementById('stm-table-body');
    const isDomEmpty = !tableBody || tableBody.children.length === 0;

    if (!forceReload && gLoadedTabs.main && gStudentMoneyHistoryData) {
      if (isDomEmpty) {
        renderTopKPIs(
          gStudentMoneyStats.totalIncome,
          gStudentMoneyStats.totalExpense,
          gStudentMoneyStats.balance,
          gStudentMoneyStats.activeDepositors || 0
        );
        renderStudentMoneyTable();
      }
    } else {
      await loadStudentMoneyData(false, forceReload);
    }
  } else if (gCurrentStudentMoneyTab === 'settlement') {
    const todayStr = getMMTDateString();
    const dateInput = document.getElementById('adm-settle-date')?.value || todayStr;
    const settleBody = document.getElementById('adm-settle-history-body');
    const isDomEmpty = !settleBody || settleBody.children.length === 0;

    if (!forceReload && gLoadedTabs.settlement && gSettleHistoryData.length > 0) {
      if (isDomEmpty) renderAdminSettlementHistoryTable();
    } else {
      loadAdminSettlementDailyStats(dateInput);
      await loadAdminSettlementHistory(false, forceReload);
    }
  } else if (gCurrentStudentMoneyTab === 'cashier') {
    const cashierBody = document.getElementById('pm-cashier-table-body');
    const isDomEmpty = !cashierBody || cashierBody.children.length === 0;

    if (!forceReload && gLoadedTabs.cashier && gPmCashierBookData.length > 0) {
      if (isDomEmpty) {
        renderPmCashierKPIs(gPmCashierStats, gPmCashierBookData);
        renderPmCashierBookTable();
      }
    } else {
      await loadPmCashierBookData(false, forceReload);
    }
  } else if (gCurrentStudentMoneyTab === 'reconcile') {
    const recVirtual = document.getElementById('rec-total-virtual');
    const isDomEmpty = !recVirtual || recVirtual.textContent.trim() === '0 MMK';

    if (isDomEmpty || forceReload) {
      await loadSpmmsReconciliationData(false, forceReload);
    }
  }
}

// ==============================================================================
// 💡 2. STUDENT MONEY (MAIN FINANCE & ACTIVE DEPOSITORS VIEW)
// ==============================================================================

function renderTopKPIs(deposit, withdraw, bal, activeDepositors) {
  const elDep = document.getElementById('stm-total-deposit') || document.getElementById('stm-total-income');
  const elWith = document.getElementById('stm-total-withdraw') || document.getElementById('stm-total-expense');
  const elBal = document.getElementById('stm-balance');
  const elDepositors = document.getElementById('stm-active-depositors') || document.getElementById('stm-entries-count');

  if (elDep) elDep.textContent = `${Number(deposit || 0).toLocaleString('en-US')}`;
  if (elWith) elWith.textContent = `${Number(withdraw || 0).toLocaleString('en-US')}`;
  if (elBal) elBal.textContent = `${Number(bal || 0).toLocaleString('en-US')}`;
  if (elDepositors) elDepositors.textContent = Number(activeDepositors || 0).toLocaleString('en-US');
}

function updateDepositorsButtonUI() {
  const btn = document.getElementById('stm-btn-depositors');
  if (!btn) return;
  btn.removeAttribute('style');
  btn.className = gIsDepositorsView ? 'g-dep-btn is-active' : 'g-dep-btn';
  btn.innerHTML = `<i class="fa-solid fa-users" style="font-size: 11px; color: ${gIsDepositorsView ? '#7dd3fc' : '#38bdf8'};"></i><span>Depositors</span>`;
}

async function toggleDepositorsViewStudentMoney() {
  gIsDepositorsView = !gIsDepositorsView;
  gStudentMoneyPage = 1;
  updateDepositorsButtonUI();
  // 🚀 FIX: forceRefresh = false -> Uses 0ms In-Memory / GET Cache (0 D1 Reads!)
  await loadStudentMoneyData(false, false);
}

function renderStudentMoneyTableHeader() {
  const thead = document.getElementById('stm-table-head');
  const table = document.getElementById('stm-main-table');
  if (!thead) return;

  if (gIsDepositorsView) {
    if (table) table.className = "w-full text-left border-collapse";
    thead.innerHTML = `
      <tr class="bg-[#0e172a]" style="height: 52px;">
        <th scope="col" class="w-12 text-center text-slate-400 text-xs px-2 align-middle whitespace-nowrap">NO</th>
        <th scope="col" class="w-24 text-slate-400 text-xs px-2 align-middle whitespace-nowrap">FY</th>
        <th scope="col" class="w-20 text-slate-400 text-xs px-2 align-middle whitespace-nowrap">ID</th>
        <th scope="col" class="min-w-[200px] text-slate-400 text-xs px-2 align-middle whitespace-nowrap">NAME</th>
        <th scope="col" class="w-24 text-slate-400 text-xs px-2 align-middle whitespace-nowrap">GRADE</th>
        <th scope="col" class="w-32 text-right text-emerald-400 text-xs px-2 align-middle leading-tight whitespace-nowrap">
          <div>DEBIT</div>
          <div class="text-[10px] text-emerald-400/90 font-semibold mt-0.5">(TOTAL DEPOSIT)</div>
        </th>
        <th scope="col" class="w-32 text-right text-rose-400 text-xs px-2 align-middle leading-tight whitespace-nowrap">
          <div>CREDIT</div>
          <div class="text-[10px] text-rose-400/90 font-semibold mt-0.5">(TOTAL WITHDRAW)</div>
        </th>
        <th scope="col" class="w-36 text-right text-indigo-400 text-xs px-2 align-middle leading-tight whitespace-nowrap">
          <div>BALANCE</div>
          <div class="text-[10px] text-indigo-400/90 font-semibold mt-0.5">(ACTIVE WALLET)</div>
        </th>
        <th scope="col" class="w-24 text-center text-slate-400 text-xs px-2 right-0 sticky bg-[#0c1322] border-l border-slate-800 shadow-lg align-middle whitespace-nowrap">
          ACTION
        </th>
      </tr>
    `;
  } else {
    if (table) table.className = "w-full text-left border-collapse min-w-[1450px]";
    thead.innerHTML = `
      <tr class="bg-[#0e172a]" style="height: 52px;">
        <th scope="col" class="w-12 text-center text-slate-400 text-xs px-2 align-middle whitespace-nowrap">NO</th>
        <th scope="col" class="w-28 text-slate-400 text-xs px-2 align-middle whitespace-nowrap">DATE</th>
        <th scope="col" class="w-24 text-slate-400 text-xs px-2 align-middle whitespace-nowrap">FY</th>
        <th scope="col" class="w-20 text-slate-400 text-xs px-2 align-middle whitespace-nowrap">ID</th>
        <th scope="col" class="w-32 text-slate-400 text-xs px-2 align-middle whitespace-nowrap">FYID</th>
        <th scope="col" class="min-w-[200px] text-slate-400 text-xs px-2 align-middle whitespace-nowrap">FYID NAME</th>
        <th scope="col" class="w-24 text-slate-400 text-xs px-2 align-middle whitespace-nowrap">CLASS</th>
        <th scope="col" class="w-24 text-slate-400 text-xs px-2 align-middle whitespace-nowrap">METHOD</th>
        <th scope="col" class="w-32 text-right text-emerald-400 text-xs px-2 align-middle leading-tight whitespace-nowrap">
          <div>DEBIT</div>
          <div class="text-[10px] text-emerald-400/90 font-semibold mt-0.5">(DEPOSIT)</div>
        </th>
        <th scope="col" class="w-32 text-right text-rose-400 text-xs px-2 align-middle leading-tight whitespace-nowrap">
          <div>CREDIT</div>
          <div class="text-[10px] text-rose-400/90 font-semibold mt-0.5">(WITHDRAW)</div>
        </th>
        <th scope="col" class="w-36 text-right text-indigo-400 text-xs px-2 align-middle leading-tight whitespace-nowrap">
          <div>BALANCES</div>
          <div class="text-[10px] text-indigo-400/90 font-semibold mt-0.5">(TRUST WALLET)</div>
        </th>
        <th scope="col" class="min-w-[200px] text-slate-400 text-xs px-2 align-middle whitespace-nowrap">REMARK</th>
        <th scope="col" class="w-24 text-center text-slate-400 text-xs px-2 right-0 sticky bg-[#0c1322] border-l border-slate-800 shadow-lg align-middle whitespace-nowrap">
          ACTION
        </th>
      </tr>
    `;
  }
}

async function loadStudentMoneyData(isSilent = false, forceRefresh = false) {
  syncStudentMoneyTabUI(gCurrentStudentMoneyTab || 'main');
  updateDepositorsButtonUI();

  const searchVal = (document.getElementById('stm-search')?.value || '').trim();
  const dateFrom = document.getElementById('stm-date-from')?.value || '';
  const dateTo = document.getElementById('stm-date-to')?.value || '';
  const selectedFy = ensureStmFyFilterDropdown();

  const viewKey = gIsDepositorsView ? 'depositors' : 'main';
  const snapshotKey = `${selectedFy}|${gStudentMoneyPage}|${gStudentMoneyLimit}|${searchVal}|${dateFrom}|${dateTo}`;

  if (forceRefresh) {
    invalidateStmViewCache();
  } else if (gStmViewCache[viewKey] && gStmViewCache[viewKey].key === snapshotKey) {
    // ⚡ 0ms Instant Memory Hydration (Depositors <-> Student Money Toggle = 0 D1 Reads!)
    const snap = gStmViewCache[viewKey];
    gStudentMoneyHistoryData = snap.data;
    gStudentMoneyTotalRows = snap.totalRows;
    gStudentMoneyStats = snap.stats;
    gLoadedTabs.main = true;

    renderTopKPIs(
      gStudentMoneyStats.totalIncome,
      gStudentMoneyStats.totalExpense,
      gStudentMoneyStats.balance,
      gStudentMoneyStats.activeDepositors || 0
    );
    renderStudentMoneyTable();
    return;
  }

  try {
    if (!isSilent && typeof toggleLoading === 'function') toggleLoading(true);

    const res = await callApi('getStudentMoneyData', {
      fy: selectedFy,
      page: gStudentMoneyPage,
      limit: gStudentMoneyLimit,
      viewMode: gIsDepositorsView ? 'depositors' : '',
      searchVal,
      dateFrom,
      dateTo,
      forceRefresh: forceRefresh
    }, 'GET');

    if (res && res.success) {
      gStudentMoneyHistoryData = res.data || [];
      gStudentMoneyTotalRows = res.totalRows || 0;
      gStudentMoneyStats = res.stats || {};
      gLoadedTabs.main = true;

      // Save into view-specific memory cache
      gStmViewCache[viewKey] = {
        key: snapshotKey,
        data: gStudentMoneyHistoryData,
        totalRows: gStudentMoneyTotalRows,
        stats: gStudentMoneyStats
      };

      renderTopKPIs(
        gStudentMoneyStats.totalIncome,
        gStudentMoneyStats.totalExpense,
        gStudentMoneyStats.balance,
        gStudentMoneyStats.activeDepositors || 0
      );
      renderStudentMoneyTable();
    }
  } catch (err) {
    console.error("Student Money Load Error:", err);
  } finally {
    if (!isSilent && typeof toggleLoading === 'function') toggleLoading(false);
  }
}

function renderStudentMoneyTable() {
  renderStudentMoneyTableHeader();

  const tbody = document.getElementById('stm-table-body');
  if (!tbody) return;
  tbody.innerHTML = '';

  const colSpanCount = gIsDepositorsView ? 9 : 13;

  if (!gStudentMoneyHistoryData || gStudentMoneyHistoryData.length === 0) {
    tbody.innerHTML = `<tr><td colspan="${colSpanCount}" class="text-center py-8 text-slate-500 font-bold">${gIsDepositorsView ? 'လက်ရှိ မုန့်ဖိုးလက်ကျန်ရှိသော Active Depositor မရှိပါ။' : 'စာရင်း မရှိပါ။'}</td></tr>`;
    const info = document.getElementById('stm-pagination-info');
    if (info) info.textContent = gIsDepositorsView ? "Showing 0 active depositors" : "Showing 0 entries";
    const prevBtn = document.getElementById('stm-btn-prev');
    const nextBtn = document.getElementById('stm-btn-next');
    if (prevBtn) prevBtn.disabled = true;
    if (nextBtn) nextBtn.disabled = true;
    return;
  }

  let rowsHtml = '';

  // 👥 MODE A: ACTIVE DEPOSITORS TABLE (Single-Line, Main Table Width & Padding)
  if (gIsDepositorsView) {
    gStudentMoneyHistoryData.forEach((row, idx) => {
      const displayNo = ((gStudentMoneyPage - 1) * gStudentMoneyLimit) + idx + 1;
      const balStr = Number(row.balance || 0).toLocaleString('en-US', { minimumFractionDigits: 2 });

      rowsHtml += `
        <tr class="hover:bg-slate-800/30 text-slate-300 text-xs border-b border-slate-800/40">
          <td class="text-center font-mono py-3 px-2 font-bold text-slate-400">${displayNo}</td>
          <td class="font-mono font-bold text-indigo-300 py-3 px-2">${esc(row.fy || '-')}</td>
          <td class="font-mono font-bold text-slate-200 py-3 px-2">${row.studentId || '-'}</td>
          <td class="font-bold text-slate-100 py-3 px-2 whitespace-nowrap">${esc(row.name || '-')}</td>
          <td class="py-3 px-2 whitespace-nowrap">${esc(row.grade || row.class || '-')}</td>
          <td class="text-right text-emerald-400 font-mono font-bold py-3 px-2">${Number(row.debit || 0) > 0 ? Number(row.debit).toLocaleString('en-US') : '-'}</td>
          <td class="text-right text-rose-400 font-mono font-bold py-3 px-2">${Number(row.credit || 0) > 0 ? Number(row.credit).toLocaleString('en-US') : '-'}</td>
          <td class="text-right text-indigo-400 font-mono font-bold py-3 px-2">${balStr}</td>
          <td class="right-0 sticky bg-[#0c1322] border-l border-slate-800 text-center py-3 px-2">
            <button onclick="openStudentStatementModal(${row.studentId})" class="p-1 text-amber-400 hover:text-amber-300 transition" title="Statement">
              <i class="fa-solid fa-file-invoice"></i>
            </button>
          </td>
        </tr>
      `;
    });
  } else {
    // 📋 MODE B: STANDARD STUDENT MONEY LEDGER TABLE
    const userRole = localStorage.getItem('golden_user_role') || '';
    const isAdmin = (userRole === 'Admin' || userRole === 'Finance' || userRole === 'Accountant');

    const activeEditStyle = "color: #818cf8; cursor: pointer;";
    const disabledEditStyle = "color: #475569; opacity: 0.2; cursor: not-allowed; pointer-events: none;";
    const activeDelStyle = "color: #fb7185; cursor: pointer;";
    const disabledDelStyle = "color: #475569; opacity: 0.2; cursor: not-allowed; pointer-events: none;";

    gStudentMoneyHistoryData.forEach((row, idx) => {
      const displayNo = Math.floor(parseFloat(row.no || (gStudentMoneyTotalRows - ((gStudentMoneyPage - 1) * gStudentMoneyLimit + idx)))) || 1;
      const isTransfer = row.studentId === null || row.studentId === 0 || row.fyid === 'TRANSFER' || row.fyid === 'RETURN';
      const cleanFyid = typeof window.sanitizeFyidStr === 'function' ? window.sanitizeFyidStr(row.fyid) : (row.fyid || '');

      const isReturn = String(row.fyid || '').toUpperCase() === 'RETURN' || String(row.remark || '').includes('Return') || String(row.class || '').includes('Return');
      const isXferOut = String(row.fyid || '').toUpperCase() === 'TRANSFER' || String(row.remark || '').includes('Transfer') || String(row.class || '').includes('Transfer');

      const balStr = isTransfer
        ? '<span class="text-slate-500 font-mono">-</span>'
        : Number(row.balances || 0).toLocaleString('en-US', { minimumFractionDigits: 2 });

      // 🎯 Finance Transfer ကို Admin/Finance ပြင်/ဖျက်ခွင့်ရှိပြီး PM Cashier နှင့် Canteen POS စာရင်းများကိုသာ Edit Lock ထားသည်
      const isFinanceTransfer = String(row.remark || '').startsWith('[Finance Transfer]');
      const isPmCashierTx = !isFinanceTransfer && (
        String(row.remark || '').includes('[PM Cashier') ||
        String(row.class || '').includes('Vault Return') ||
        String(row.fyid || '').toUpperCase() === 'RETURN'
      );
      const isCanteenPosTx =
        String(row.remark || '').includes('[Canteen') ||
        String(row.remark || '').includes('POS Sales') ||
        String(row.uniqueId || '').startsWith('STM_CAN_') ||
        String(row.uniqueId || '').startsWith('STM_POS_') ||
        String(row.uniqueId || '').startsWith('POS_');

      const canEdit = isAdmin && !isPmCashierTx && !isCanteenPosTx;
      const canDelete = isAdmin && !isPmCashierTx;

      rowsHtml += `
        <tr class="hover:bg-slate-800/30 text-slate-300 text-xs border-b border-slate-800/40">
          <td class="text-center font-mono py-3 px-2 font-bold text-slate-400">${displayNo}</td>
          <td class="font-mono text-xs py-3 px-2">${esc(row.date)}</td>
          <td class="font-mono font-bold text-indigo-300 py-3 px-2">${esc(row.fy)}</td>
          <td class="font-mono font-bold py-3 px-2">
            ${isTransfer
          ? '<span class="px-2 py-0.5 rounded text-[10px] font-extrabold bg-purple-500/15 text-purple-300" style="border:none;">XFER</span>'
          : (row.studentId || '-')}
          </td>
          <td class="font-mono font-bold py-3 px-2 ${isReturn ? 'text-emerald-400' : (isXferOut ? 'text-rose-400' : 'text-indigo-400')}">${esc(cleanFyid)}</td>
          <td class="font-bold py-3 px-2 ${isReturn ? 'text-emerald-400' : (isXferOut ? 'text-rose-400' : 'text-slate-100')}">${esc(row.fyidName)}</td>
          <td class="py-3 px-2">${esc(row.class)}</td>
          <td class="font-semibold py-3 px-2">${esc(row.method)}</td>
          <td class="text-right text-emerald-400 font-mono font-bold py-3 px-2">${row.debit > 0 ? Number(row.debit).toLocaleString('en-US') : '-'}</td>
          <td class="text-right text-rose-400 font-mono font-bold py-3 px-2">${row.credit > 0 ? Number(row.credit).toLocaleString('en-US') : '-'}</td>
          <td class="text-right text-indigo-400 font-mono font-bold py-3 px-2">${balStr}</td>
          <td class="max-w-xs truncate text-[11px] text-slate-400 py-3 px-2" title="${esc(row.remark)}">${esc(row.remark || '-')}</td>
          <td class="right-0 sticky bg-[#0c1322] border-l border-slate-800 text-center py-3 px-2">
            <div class="flex justify-center items-center gap-2">
              ${isTransfer
          ? `<button onclick="printRowTransferVoucher('${escAttr(row.uniqueId)}', 'main')" class="p-1 text-sky-400 hover:text-sky-300 transition" title="Print Transfer Slip"><i class="fa-solid fa-print"></i></button>`
          : `<button onclick="openStudentStatementModal(${row.studentId})" class="p-1 text-amber-400 hover:text-amber-300 transition" title="Statement"><i class="fa-solid fa-file-invoice"></i></button>`}

              <button onclick="editStudentMoneyEntry('${escAttr(row.uniqueId)}')"
                      style="${canEdit ? activeEditStyle : disabledEditStyle}"
                      class="p-1 transition"
                      title="${isPmCashierTx ? 'PM Cashier စာရင်းအား ဤနေရာမှ ပြင်ခွင့်မရှိပါ' : 'Edit'}"
                      ${canEdit ? '' : 'disabled'}>
                <i class="fa-solid fa-pen-to-square"></i>
              </button>

              <button onclick="deleteStudentMoneyEntry('${escAttr(row.uniqueId)}')"
                      style="${canDelete ? activeDelStyle : disabledDelStyle}"
                      class="p-1 transition"
                      title="${isPmCashierTx ? 'PM Cashier စာရင်းအား ဤနေရာမှ ဖျက်ခွင့်မရှိပါ' : 'Delete'}"
                      ${canDelete ? '' : 'disabled'}>
                <i class="fa-solid fa-trash"></i>
              </button>
            </div>
          </td>
        </tr>
      `;
    });
  }

  tbody.innerHTML = rowsHtml;

  const start = (gStudentMoneyPage - 1) * gStudentMoneyLimit + 1;
  const end = Math.min(start + gStudentMoneyLimit - 1, gStudentMoneyTotalRows);
  const info = document.getElementById('stm-pagination-info');
  if (info) {
    const label = gIsDepositorsView ? 'active depositors' : 'entries';
    info.textContent = gStudentMoneyTotalRows === 0
      ? `Showing 0 ${label}`
      : `Showing ${start} to ${end} of ${gStudentMoneyTotalRows} ${label}`;
  }

  const prevBtn = document.getElementById('stm-btn-prev');
  const nextBtn = document.getElementById('stm-btn-next');
  if (prevBtn) prevBtn.disabled = (gStudentMoneyPage <= 1);
  if (nextBtn) nextBtn.disabled = (end >= gStudentMoneyTotalRows);
}

// 🚀 550ms Debounce + 3-Char Guard for FTS5 Trigram (Numbers search immediately as ID)
function onSearchInputStudentMoney() {
  clearTimeout(searchTimeout);
  searchTimeout = setTimeout(() => {
    const q = (document.getElementById('stm-search')?.value || '').trim();
    if (q.length > 0 && !/^\d+$/.test(q) && Array.from(q).length < 3) return;
    gStudentMoneyPage = 1;
    loadStudentMoneyData(true, false);
  }, 550);
}

function buildFyDropdownOptions(selectId, currentStateVal) {
  const currentFy = (typeof window.getCurrentAcademicYear === 'function')
    ? window.getCurrentAcademicYear()
    : '2026-2027';
  const cleanCur = String(currentFy).replace(/^FY\s*/i, '').trim();
  const startYear = parseInt(cleanCur.split('-')[0], 10) || 2026;
  const options = [
    `${startYear - 1}-${startYear}`,
    `${startYear}-${startYear + 1}`,
    `${startYear + 1}-${startYear + 2}`
  ];

  const select = document.getElementById(selectId);
  let activeFy = currentStateVal || (select && select.value) || cleanCur;
  if (!options.includes(activeFy)) activeFy = cleanCur;

  if (select) {
    select.innerHTML = options.map(fy => `<option value="${fy}" ${fy === activeFy ? 'selected' : ''}>${fy}</option>`).join('');
    select.value = activeFy;
  }
  return activeFy;
}

function ensureStmFyFilterDropdown() {
  gStmFyFilter = buildFyDropdownOptions('stm-filter-fy', gStmFyFilter);
  return gStmFyFilter;
}

function ensurePmFyFilterDropdown() {
  gPmFyFilter = buildFyDropdownOptions('pm-filter-fy', gPmFyFilter);
  return gPmFyFilter;
}

function onFyFilterChangeStudentMoney() {
  const sel = document.getElementById('stm-filter-fy');
  if (sel && sel.value) {
    gStmFyFilter = sel.value;
    gStudentMoneyPage = 1;
    loadStudentMoneyData(false, true);
  }
}

function onFyFilterChangePmCashier() {
  const sel = document.getElementById('pm-filter-fy');
  if (sel && sel.value) {
    gPmFyFilter = sel.value;
    gPmCashierPage = 1;
    loadPmCashierBookData(false, true);
  }
}

function applyQuickDateHelper(prefix, fromId, toId, popId, mode, onDone) {
  const fromEl = document.getElementById(fromId);
  const toEl = document.getElementById(toId);
  const pop = document.getElementById(popId);
  if (pop) pop.style.display = 'none';

  const now = new Date(Date.now() + (6.5 * 3600 * 1000));
  const todayStr = now.toISOString().slice(0, 10);

  if (mode === 'today') {
    if (fromEl) fromEl.value = todayStr;
    if (toEl) toEl.value = todayStr;
  } else if (mode === 'month') {
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    const lastDay = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
    if (fromEl) fromEl.value = `${y}-${m}-01`;
    if (toEl) toEl.value = `${y}-${m}-${String(lastDay).padStart(2, '0')}`;
  } else {
    if (fromEl) fromEl.value = '';
    if (toEl) toEl.value = '';
    mode = 'all';
  }

  ['all', 'today', 'month'].forEach(m => {
    const b = document.getElementById(`${prefix}-qdate-${m}`);
    if (b) b.className = (m === mode) ? 'g-qdate-btn is-active' : 'g-qdate-btn';
  });
  const cBtn = document.getElementById(`${prefix}-qdate-custom-btn`);
  if (cBtn) cBtn.className = (mode === 'custom') ? 'g-qdate-btn is-active' : 'g-qdate-btn';

  if (typeof onDone === 'function') onDone();
}

function updateCustomDateActiveState(prefix, fromId, toId) {
  const f = document.getElementById(fromId);
  const t = document.getElementById(toId);
  const mode = Boolean((f && f.value) || (t && t.value)) ? 'custom' : 'all';
  ['all', 'today', 'month'].forEach(m => {
    const b = document.getElementById(`${prefix}-qdate-${m}`);
    if (b) b.className = (m === mode) ? 'g-qdate-btn is-active' : 'g-qdate-btn';
  });
  const cBtn = document.getElementById(`${prefix}-qdate-custom-btn`);
  if (cBtn) cBtn.className = (mode === 'custom') ? 'g-qdate-btn is-active' : 'g-qdate-btn';
}

// Tab 1: Student Money Quick Date
function setQuickDateStudentMoney(mode) {
  applyQuickDateHelper('stm', 'stm-date-from', 'stm-date-to', 'stm-custom-date-popover', mode, () => {
    gStudentMoneyPage = 1;
    loadStudentMoneyData(false, false);
  });
}
function toggleCustomDatePopoverStudentMoney(e) {
  if (e && e.stopPropagation) e.stopPropagation();
  const pop = document.getElementById('stm-custom-date-popover');
  if (pop) pop.style.display = (pop.style.display === 'flex') ? 'none' : 'flex';
}
function onCustomDateChangeStudentMoney() {
  updateCustomDateActiveState('stm', 'stm-date-from', 'stm-date-to');
  gStudentMoneyPage = 1;
  loadStudentMoneyData(false, false);
}
function clearDateFilterStudentMoney() {
  setQuickDateStudentMoney('all');
}

// Tab 2: Settlement Quick Date
function setQuickDateSettlement(mode) {
  applyQuickDateHelper('settle', 'settle-history-date-from', 'settle-history-date-to', 'settle-custom-date-popover', mode, () => {
    gSettlePage = 1;
    loadAdminSettlementHistory(false, false);
  });
}
function toggleCustomDatePopoverSettlement(e) {
  if (e && e.stopPropagation) e.stopPropagation();
  const pop = document.getElementById('settle-custom-date-popover');
  if (pop) pop.style.display = (pop.style.display === 'flex') ? 'none' : 'flex';
}
function onCustomDateChangeSettlement() {
  updateCustomDateActiveState('settle', 'settle-history-date-from', 'settle-history-date-to');
  gSettlePage = 1;
  loadAdminSettlementHistory(false, false);
}
function clearDateFilterSettlement() {
  setQuickDateSettlement('all');
}

// Tab 3: PM Cashier Quick Date
function setQuickDatePmCashier(mode) {
  applyQuickDateHelper('pm', 'pm-cashier-date-from', 'pm-cashier-date-to', 'pm-custom-date-popover', mode, () => {
    gPmCashierPage = 1;
    loadPmCashierBookData(false, false);
  });
}
function toggleCustomDatePopoverPmCashier(e) {
  if (e && e.stopPropagation) e.stopPropagation();
  const pop = document.getElementById('pm-custom-date-popover');
  if (pop) pop.style.display = (pop.style.display === 'flex') ? 'none' : 'flex';
}
function onCustomDateChangePmCashier() {
  updateCustomDateActiveState('pm', 'pm-cashier-date-from', 'pm-cashier-date-to');
  gPmCashierPage = 1;
  loadPmCashierBookData(false, false);
}
function clearDateFilterPmCashierBook() {
  setQuickDatePmCashier('all');
}

document.addEventListener('click', function () {
  ['stm-custom-date-popover', 'settle-custom-date-popover', 'pm-custom-date-popover'].forEach(id => {
    const pop = document.getElementById(id);
    if (pop) pop.style.display = 'none';
  });
});

function changePageStudentMoney(delta) {
  gStudentMoneyPage = Math.max(1, gStudentMoneyPage + delta);
  loadStudentMoneyData(false, false);
}

function populateFYDropdownMoney() {
  const select = document.getElementById('stm-fy');
  if (!select) return;
  const currentFY = (typeof window.getCurrentAcademicYear === 'function') ? window.getCurrentAcademicYear() : '2026-2027';
  const startYear = parseInt(currentFY.split('-')[0], 10) || 2026;
  const prevFY = `${startYear - 1}-${startYear}`;
  const nextFY = `${startYear + 1}-${startYear + 2}`;
  const currentVal = select.value || currentFY;

  select.innerHTML = `
    <option value="${prevFY}" ${prevFY === currentVal ? 'selected' : ''}>${prevFY}</option>
    <option value="${currentFY}" ${currentFY === currentVal ? 'selected' : ''}>${currentFY}</option>
    <option value="${nextFY}" ${nextFY === currentVal ? 'selected' : ''}>${nextFY}</option>
  `;
  select.onchange = onStudentIdOrFYChangeMoney;
}

function openAddModalStudentMoney() {
  gEditingStmOriginalCredit = 0;
  gEditingStmOriginalStudentId = 0;
  gEditingStmWasTransfer = false;

  const form = document.getElementById('student-money-form');
  if (form) form.reset();

  const titleEl = document.getElementById('stm-form-title');
  if (titleEl) titleEl.textContent = "Add Student Money / Transfer";

  const uid = document.getElementById('stm-uniqueId');
  if (uid) uid.value = '';

  const dateEl = document.getElementById('stm-date');
  if (dateEl) dateEl.value = getMMTDateString();

  const deb = document.getElementById('stm-debit');
  const cred = document.getElementById('stm-credit');
  if (deb) { deb.disabled = false; deb.value = 0; }
  if (cred) { cred.disabled = false; cred.value = 0; }

  populateFYDropdownMoney();
  onStudentMoneyEntryTypeChange();

  const liveBadge = document.getElementById('stm-wallet-live-badge');
  if (liveBadge) liveBadge.classList.add('hidden');

  document.getElementById('student-money-modal')?.classList.remove('hidden');
}

function closeStudentMoneyModal() {
  document.getElementById('student-money-modal')?.classList.add('hidden');
}

function onStudentMoneyEntryTypeChange() {
  const type = document.getElementById('stm-entry-type')?.value || 'Deposit';
  const stuBox = document.getElementById('stm-student-fields');
  const respBox = document.getElementById('stm-resp-person-box');
  const deb = document.getElementById('stm-debit');
  const cred = document.getElementById('stm-credit');
  const desc = document.getElementById('stm-remark');

  const lockInput = (el) => {
    if (!el) return;
    el.disabled = true;
    el.value = 0;
    el.classList.add('opacity-40', 'cursor-not-allowed', 'bg-slate-900/80');
    el.classList.remove('focus:border-indigo-500', 'focus:border-emerald-500', 'focus:border-rose-500');
  };

  const unlockInput = (el) => {
    if (!el) return;
    el.disabled = false;
    el.classList.remove('opacity-40', 'cursor-not-allowed', 'bg-slate-900/80');
  };

  if (type === 'Transfer to PM Cashier') {
    if (stuBox) stuBox.classList.add('hidden');
    if (respBox) respBox.classList.remove('hidden');

    lockInput(deb);
    unlockInput(cred);
    if (desc && (!desc.value || desc.value.includes('မုန့်ဖိုးအပ်ငွေ') || desc.value.includes('ငွေပြန်ထုတ်'))) {
      desc.value = "Finance မှ PM Cashier သို့ အရင်းငွေလွှဲပေးခြင်း";
    }
  } else {
    if (stuBox) stuBox.classList.remove('hidden');
    if (respBox) respBox.classList.add('hidden');

    if (type === 'Deposit') {
      unlockInput(deb);
      lockInput(cred);
      if (desc && (!desc.value || desc.value.includes('ငွေပြန်ထုတ်') || desc.value.includes('အရင်းငွေလွှဲ'))) {
        desc.value = "ကျောင်းသား မုန့်ဖိုးအပ်ငွေ";
      }
    } else if (type === 'Withdraw') {
      lockInput(deb);
      unlockInput(cred);
      if (desc && (!desc.value || desc.value.includes('မုန့်ဖိုးအပ်ငွေ') || desc.value.includes('အရင်းငွေလွှဲ'))) {
        desc.value = "ကျောင်းသားအား ငွေသားပြန်ထုတ်ပေးခြင်း";
      }
    }
  }
}

function onDebitInputStudentMoney() {
  const debVal = parseFloat(document.getElementById('stm-debit')?.value || 0);
  if (debVal > 0) {
    const cred = document.getElementById('stm-credit');
    if (cred) cred.value = 0;
  }
}

function onCreditInputStudentMoney() {
  const credVal = parseFloat(document.getElementById('stm-credit')?.value || 0);
  if (credVal > 0) {
    const deb = document.getElementById('stm-debit');
    if (deb) deb.value = 0;
  }
}

/**
 * 💡 Student ID / FY Change Handler (Instant Cache Name + Debounced 1-Row Wallet Balance Lookup)
 */
async function onStudentIdOrFYChangeMoney() {
  const rawFy = document.getElementById('stm-fy')?.value || (typeof window.getCurrentAcademicYear === 'function' ? window.getCurrentAcademicYear() : '2026-2027');
  const fyVal = String(rawFy).trim().replace(/^FY\s*/i, '');
  const idVal = document.getElementById('stm-id-search')?.value.trim();

  const fyidShow = document.getElementById('stm-fyid-show');
  const fyidNameShow = document.getElementById('stm-fyidname-show');
  const classEl = document.getElementById('stm-class');
  const liveBadge = document.getElementById('stm-wallet-live-badge');
  const liveAmountEl = document.getElementById('stm-wallet-live-amount');

  clearTimeout(stmLookupTimer);

  if (!idVal) {
    if (fyidShow) fyidShow.value = "";
    if (fyidNameShow) fyidNameShow.value = "";
    if (classEl) classEl.value = "";
    if (liveBadge) liveBadge.classList.add('hidden');
    return;
  }

  const targetIdNum = parseInt(idVal, 10);
  if (isNaN(targetIdNum) || targetIdNum <= 0) return;

  // 1. Instant LocalStorage / Memory Cache hydration (0 D1 Quota)
  if (!window.gStudentCacheForMoney) window.gStudentCacheForMoney = {};
  if (!gStudentCacheForMoney[fyVal] || gStudentCacheForMoney[fyVal].length === 0) {
    try {
      const localMaster = localStorage.getItem(`golden_master_students_${fyVal}`);
      if (localMaster) gStudentCacheForMoney[fyVal] = JSON.parse(localMaster);
    } catch (e) { }
  }

  const list = gStudentCacheForMoney[fyVal] || [];
  let matched = list.find(s => {
    const sFy = String(s.fy || '').trim().replace(/^FY\s*/i, '');
    const sId = parseInt(s.studentId || s.student_id || s.id, 10);
    return (!sFy || sFy === fyVal) && sId === targetIdNum;
  });

  const applyMatchedStudentUI = (stu) => {
    const fyShort = (typeof window.getFyShortCode === 'function') ? window.getFyShortCode(fyVal) : '2627';
    const paddedId = String(targetIdNum).padStart(4, '0');
    const stuFyClean = String(stu.fy || fyVal).trim().replace(/^FY\s*/i, '');
    const rawFyid = (stuFyClean === fyVal && stu.fyid) ? stu.fyid : `${fyShort}-STU-${paddedId}`;
    const actualFyid = typeof window.sanitizeFyidStr === 'function' ? window.sanitizeFyidStr(rawFyid) : rawFyid;
    const rawName = stu.name || stu.fyidName || '';
    const cleanName = rawName.replace(/^(\[[^\]]+\]\s*)+/, '').trim();

    if (fyidShow) fyidShow.value = actualFyid;
    if (fyidNameShow) fyidNameShow.value = cleanName ? `[${actualFyid}] ${cleanName}` : `[${actualFyid}] ${rawName}`;
    if (classEl) classEl.value = stu.class || '';

    if (stu.balance !== undefined && liveBadge && liveAmountEl) {
      liveAmountEl.textContent = `${Number(stu.balance || 0).toLocaleString('en-US')} MMK`;
      liveBadge.classList.remove('hidden');
    }
    return actualFyid;
  };

  let actualFyid = matched ? applyMatchedStudentUI(matched) : '';

  // 2. 🚀 Debounced 1-Row Remote Lookup (350ms prevents 4x API calls while typing multi-digit IDs)
  stmLookupTimer = setTimeout(async () => {
    const currentTypedId = parseInt(document.getElementById('stm-id-search')?.value.trim() || '0', 10);
    if (currentTypedId !== targetIdNum) return;

    if (!matched && navigator.onLine) {
      try {
        const singleRes = await callApi('lookupStudentById', { studentId: targetIdNum, fy: fyVal }, 'GET');
        if (singleRes && singleRes.success && singleRes.data) {
          matched = singleRes.data;
          if (!Array.isArray(gStudentCacheForMoney[fyVal])) gStudentCacheForMoney[fyVal] = [];
          gStudentCacheForMoney[fyVal].push(matched);
          actualFyid = applyMatchedStudentUI(matched);
        }
      } catch (e) { }
    }

    if (matched) {
      const liveBal = await fetchSingleStudentWalletBalance(fyVal, targetIdNum, actualFyid);
      if (parseInt(document.getElementById('stm-id-search')?.value.trim() || '0', 10) !== targetIdNum) return;

      if (liveBal !== null && liveBadge && liveAmountEl) {
        liveAmountEl.textContent = `${Number(liveBal).toLocaleString('en-US')} MMK`;
        liveBadge.classList.remove('hidden');
      } else if (matched.balance === undefined && liveBadge && liveAmountEl) {
        liveAmountEl.textContent = "0 MMK";
        liveBadge.classList.remove('hidden');
      }
    } else {
      if (fyidShow) fyidShow.value = "Not Found";
      if (fyidNameShow) fyidNameShow.value = "ကျောင်းသား ရှာမတွေ့ပါ";
      if (classEl) classEl.value = "";
      if (liveBadge) liveBadge.classList.add('hidden');
    }
  }, 350);
}

// 🎯 ZERO-FREEZE FORM SUBMISSION (Conditional PM Cashier Reload + Edit-Safe Overdraft Guard)
async function saveStudentMoneyForm(e) {
  if (e && e.preventDefault) e.preventDefault();
  if (isSubmitting) return;

  const existingUid = document.getElementById('stm-uniqueId')?.value || '';
  const isUpdate = Boolean(existingUid);

  const entryTypeSelect = document.getElementById('stm-entry-type');
  const entryType = (entryTypeSelect?.value || 'Deposit').trim();
  let credit = parseFloat(document.getElementById('stm-credit')?.value || 0);
  let debit = parseFloat(document.getElementById('stm-debit')?.value || 0);
  const studentId = parseInt(document.getElementById('stm-id-search')?.value, 10) || 0;

  const isTransfer = entryType.toLowerCase().includes('transfer') || entryType.toLowerCase().includes('အရင်းလွှဲ');

  if (isTransfer) {
    debit = 0;
    if (credit <= 0) return showToast("ERROR", "PM Cashier သို့ လွှဲမည့် Credit ငွေပမာဏ ထည့်သွင်းပါ။");

    const baseVaultCash = Number(gStudentMoneyStats.financeVaultCash || 0);
    const effectiveVaultCash = (isUpdate && gEditingStmWasTransfer) ? (baseVaultCash + gEditingStmOriginalCredit) : baseVaultCash;

    if (effectiveVaultCash > 0 && credit > effectiveVaultCash) {
      return showToast("ERROR", `Finance Vault တွင် လက်ကျန်ငွေသား (${effectiveVaultCash.toLocaleString('en-US')} MMK) သာ ရှိသဖြင့် (${credit.toLocaleString('en-US')} MMK) ပိုမိုလွှဲပြောင်း၍ မရပါ!`);
    }
  } else {
    if (!studentId) return showToast("ERROR", "ကျောင်းသား ID အတိအကျ ထည့်ပါ။");

    if (entryType === 'Deposit') {
      credit = 0;
      if (debit <= 0) return showToast("ERROR", "ကျောင်းသား အပ်ငွေ (Deposit) ပမာဏ ထည့်သွင်းပါ။");
    } else if (entryType === 'Withdraw') {
      debit = 0;
      if (credit <= 0) return showToast("ERROR", "ကျောင်းသား ထုတ်ယူမည့် (Withdraw) ငွေပမာဏ ထည့်သွင်းပါ။");

      const liveBalText = document.getElementById('stm-wallet-live-amount')?.textContent || '0';
      const liveBal = parseFloat(liveBalText.replace(/[^0-9.-]+/g, "")) || 0;
      const effectiveStuBal = (isUpdate && gEditingStmOriginalStudentId === studentId)
        ? (liveBal + gEditingStmOriginalCredit)
        : liveBal;

      if (credit > effectiveStuBal) {
        return showToast("ERROR", `ကျောင်းသားတွင် လက်ရှိမုန့်ဖိုးလက်ကျန် (${effectiveStuBal.toLocaleString()} MMK) သာ ရှိသဖြင့် (${credit.toLocaleString()} MMK) ထုတ်ယူခွင့် မပြုပါ!`);
      }
    }
  }

  isSubmitting = true;
  closeStudentMoneyModal();
  if (typeof toggleLoading === 'function') toggleLoading(true);

  const shouldReloadCashier = isTransfer || gEditingStmWasTransfer;

  const payload = {
    uniqueId: existingUid,
    isUpdate: isUpdate,
    date: document.getElementById('stm-date')?.value || getMMTDateString(),
    fy: document.getElementById('stm-fy')?.value || (typeof window.getCurrentAcademicYear === 'function' ? window.getCurrentAcademicYear() : '2026-2027'),
    entryType: isTransfer ? 'Transfer to PM Cashier' : entryType,
    method: document.getElementById('stm-method')?.value || 'Cash',
    debit: debit,
    credit: credit,
    remark: document.getElementById('stm-remark')?.value || '',
    studentId: isTransfer ? null : studentId,
    fyid: document.getElementById('stm-fyid-show')?.value || '',
    name: (document.getElementById('stm-fyidname-show')?.value || '').replace(/^(\[[^\]]+\]\s*)+/, '').trim(),
    class: document.getElementById('stm-class')?.value || '',
    responsibilityPerson: document.getElementById('stm-responsibility-person')?.value || 'Cashier 1'
  };

  try {
    const res = await callApi('saveStudentMoneyEntry', payload);
    if (res && res.success) {
      showToast('SUCCESS', isTransfer
        ? 'PM Cashier သို့ အရင်းငွေလွှဲပြောင်းပြီးပါပြီ။'
        : (isUpdate ? 'ကျောင်းသားငွေစာရင်း ပြင်ဆင်ပြီးပါပြီ။' : 'ကျောင်းသားငွေစာရင်း မှတ်တမ်းတင်ပြီးပါပြီ။'));
      
      if (typeof window.clearAllApiCache === 'function') window.clearAllApiCache();
      await loadStudentMoneyData(false, true);

      // 🚀 PHASE 4.1: Transfer ဖြစ်မှသာ PM Cashier Book ကို Reload လုပ်သည် (သာမန် Deposit/Withdraw အတွက် 0 wasted reads)
      if (shouldReloadCashier) {
        gLoadedTabs.cashier = false;
        if (gCurrentStudentMoneyTab === 'cashier') {
          await loadPmCashierBookData(true, true);
        }
      }
    } else {
      showToast('ERROR', res?.message || 'သိမ်းဆည်းမှု မအောင်မြင်ပါ။');
    }
  } catch (err) {
    showToast('ERROR', err.message);
  } finally {
    isSubmitting = false;
    gEditingStmOriginalCredit = 0;
    gEditingStmOriginalStudentId = 0;
    gEditingStmWasTransfer = false;
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

async function deleteStudentMoneyEntry(uniqueId) {
  if (!confirm("ဤစာရင်းအား ဖျက်ပါက ဆက်စပ်နေသော Cashier / Canteen စာရင်းများပါ အလိုအလျောက် ပယ်ဖျက်သွားပါမည်။ သေချာပါသလား?")) return;
  if (typeof toggleLoading === 'function') toggleLoading(true);

  const targetRow = gStudentMoneyHistoryData.find(r => r.uniqueId === uniqueId);
  const wasTransfer = !targetRow || !targetRow.studentId || targetRow.fyid === 'TRANSFER' || targetRow.fyid === 'RETURN';

  try {
    const res = await callApi('deleteStudentMoneyEntry', { uniqueId });
    if (res && res.success) {
      showToast('SUCCESS', 'စာရင်းအားလုံးမှ ချိတ်ဆက်ဖျက်သိမ်းပြီးပါပြီ။');
      if (typeof window.clearAllApiCache === 'function') window.clearAllApiCache();
      await loadStudentMoneyData(false, true);
      if (wasTransfer) {
        gLoadedTabs.cashier = false;
      }
    } else {
      showToast('ERROR', res?.message || 'ဖျက်သိမ်းမှု မအောင်မြင်ပါ။');
    }
  } catch (err) {
    showToast('ERROR', err.message);
  } finally {
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

async function exportToCSVStudentMoney() {
  try {
    if (typeof toggleLoading === 'function') toggleLoading(true);
    const searchVal = (document.getElementById('stm-search')?.value || '').trim();
    const balanceFilter = (document.getElementById('stm-balance-filter')?.value || '').trim();
    const dateFrom = document.getElementById('stm-date-from')?.value || '';
    const dateTo = document.getElementById('stm-date-to')?.value || '';

    const chunkSize = 5000;
    let page = 1;
    let totalRows = 0;
    let allRecords = [];

    while (true) {
      const selectedFy = ensureStmFyFilterDropdown();
      const res = await callApi('getStudentMoneyData', {
        fy: selectedFy,
        page,
        limit: chunkSize,
        isExport: true,
        viewMode: gIsDepositorsView ? 'depositors' : '',
        searchVal,
        balanceFilter,
        dateFrom,
        dateTo,
        forceRefresh: true
      }, 'GET');

      if (!res || !res.success) {
        return showToast("ERROR", res?.message || "CSV Export ဒေတာ ရယူမှု မအောင်မြင်ပါ။");
      }

      const batch = res.data || [];
      if (page === 1) totalRows = res.totalRows || batch.length;
      allRecords = allRecords.concat(batch);

      if (batch.length < chunkSize || allRecords.length >= totalRows) break;
      page++;
    }

    if (allRecords.length === 0) return showToast("ERROR", "ထုတ်ယူရန် စာရင်း မရှိပါ။");

    const safeCell = window.safeCsvCell || (s => `"${String(s || '').replace(/"/g, '""')}"`);
    let csv = '';

    if (gIsDepositorsView) {
      csv = "NO,FY,ID,FYID,NAME,GRADE,DEBIT,CREDIT,BALANCE\n";
      allRecords.forEach((r, idx) => {
        const cleanId = typeof window.sanitizeFyidStr === 'function' ? window.sanitizeFyidStr(r.fyid) : (r.fyid || '');
        csv += `${idx + 1},${safeCell(r.fy || '')},${r.studentId || ''},${safeCell(cleanId)},${safeCell(r.name || '')},${safeCell(r.grade || r.class || '')},${r.debit || 0},${r.credit || 0},${r.balance || 0}\n`;
      });
    } else {
      csv = "NO,DATE,FY,ID,FYID,NAME,CLASS,METHOD,DEBIT,CREDIT,BALANCES,REMARK\n";
      allRecords.forEach((r, idx) => {
        const cleanId = typeof window.sanitizeFyidStr === 'function' ? window.sanitizeFyidStr(r.fyid) : (r.fyid || '');
        const rowNo = r.no || (idx + 1);
        csv += `${rowNo},${safeCell(r.date || '')},${safeCell(r.fy || '')},${r.studentId || ''},${safeCell(cleanId)},${safeCell(r.fyidName || '')},${safeCell(r.class || '')},${safeCell(r.method || '')},${r.debit || 0},${r.credit || 0},${r.balances || 0},${safeCell(r.remark || '')}\n`;
      });
    }

    const blob = new Blob(["\uFEFF" + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${gIsDepositorsView ? 'Active_Depositors' : 'Student_Money'}_${getMMTDateString()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) {
    showToast("ERROR", "CSV Export မအောင်မြင်ပါ။");
  } finally {
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

// ==============================================================================
// 💡 3. CANTEEN SALES BOOK (ALIGNED 4-KPIs & CLEAN RECEIVABLE RUNNING BALANCE)
// ==============================================================================

async function loadCanteenBookData(isSilent) {
  try {
    if (!isSilent && typeof toggleLoading === 'function') toggleLoading(true);
    const res = await callApi('getCanteenBookData', { forceRefresh: true }, 'GET');
    if (res && res.success) {
      gCanteenBookData = res.data || [];
      applyCanteenBookSearchAndRender();
    }
  } catch (err) {
    console.error("Canteen Load Error:", err);
  } finally {
    if (!isSilent && typeof toggleLoading === 'function') toggleLoading(false);
  }
}

function applyCanteenBookSearchAndRender() {
  const query = (document.getElementById('canteen-search')?.value || '').trim().toLowerCase();
  const fDate = document.getElementById('canteen-date-from')?.value || '';
  const tDate = document.getElementById('canteen-date-to')?.value || '';

  let todaySales = 0, todayWallet = 0, todayCash = 0;
  const todayStr = getMMTDateString();

  gCanteenBookFilteredData = gCanteenBookData.filter(row => {
    const isPosSale = (row.category === 'POS Sales');
    const d = Number(row.debit || 0);

    if (row.date === todayStr && isPosSale) {
      todaySales += d;
      if (row.method === 'Transfer') todayWallet += d;
      else todayCash += d;
    }

    if (typeof window.isDateInRange === 'function' && !window.isDateInRange(row.date, fDate, tDate)) return false;
    if (!query) return true;
    return String(row.description || '').toLowerCase().includes(query) || String(row.vrNo || '').toLowerCase().includes(query);
  });

  let filteredSales = 0;
  gCanteenBookFilteredData.forEach(r => {
    if (r.category === 'POS Sales') filteredSales += Number(r.debit || 0);
  });

  const todaySalesEl = document.getElementById('canteen-today-sales');
  const todayWalletEl = document.getElementById('canteen-today-wallet');
  const todayCashEl = document.getElementById('canteen-today-cash');
  const filteredSalesEl = document.getElementById('canteen-filtered-sales');
  const filteredCountEl = document.getElementById('canteen-filtered-count');

  if (todaySalesEl) todaySalesEl.textContent = `${todaySales.toLocaleString('en-US')} MMK`;
  if (todayWalletEl) todayWalletEl.textContent = `${todayWallet.toLocaleString('en-US')} MMK`;
  if (todayCashEl) todayCashEl.textContent = `${todayCash.toLocaleString('en-US')} MMK`;
  if (filteredSalesEl) filteredSalesEl.textContent = `${filteredSales.toLocaleString('en-US')} MMK`;
  if (filteredCountEl) filteredCountEl.textContent = Number(gCanteenBookFilteredData.length).toLocaleString('en-US');

  gCanteenPage = 1;
  renderCanteenBookTable();
}

function setFilterCanteenToday() {
  const t = getMMTDateString();
  const f = document.getElementById('canteen-date-from');
  const to = document.getElementById('canteen-date-to');
  if (f) f.value = t;
  if (to) to.value = t;
  applyCanteenBookSearchAndRender();
}

function renderCanteenBookTable() {
  const tbody = document.getElementById('canteen-table-body');
  if (!tbody) return;
  tbody.innerHTML = '';

  const total = gCanteenBookFilteredData.length;
  const start = (gCanteenPage - 1) * gCanteenLimit;
  const items = gCanteenBookFilteredData.slice(start, start + gCanteenLimit);

  if (items.length === 0) {
    tbody.innerHTML = `<tr><td colspan="11" class="text-center py-8 text-slate-500 font-bold">စာရင်း မရှိပါ။</td></tr>`;
    const info = document.getElementById('canteen-pagination-info');
    if (info) info.textContent = "Showing 0 entries";
    return;
  }

  let rowsHtml = '';
  items.forEach((row, idx) => {
    const displayNo = Math.floor(parseFloat(row.no || (total - (start + idx)))) || 1;
    const balStr = Number(row.balances || 0).toLocaleString('en-US', { minimumFractionDigits: 2 });

    rowsHtml += `
      <tr class="hover:bg-slate-800/30 text-slate-300 text-xs border-b border-slate-800/40">
        <td class="text-center font-mono py-3 px-2 font-bold text-slate-400">${displayNo}</td>
        <td class="font-mono text-xs py-3 px-2">${esc(row.date)}</td>
        <td class="py-3 px-2 font-bold text-emerald-400">${esc(row.category)}</td>
        <td class="py-3 px-2 truncate max-w-xs" title="${esc(row.description)}">${esc(row.description || '')}</td>
        <td class="py-3 px-2">
          <span class="px-2 py-0.5 rounded text-[10px] font-bold ${row.method === 'Cash' ? 'bg-teal-500/20 text-teal-400' : 'bg-indigo-500/20 text-indigo-400'}">
            ${esc(row.method)}
          </span>
        </td>
        <td class="text-right font-mono text-emerald-400 py-3 px-2 font-bold">${row.debit > 0 ? Number(row.debit).toLocaleString('en-US') : '-'}</td>
        <td class="text-right font-mono text-rose-400 py-3 px-2 font-bold">${row.credit > 0 ? Number(row.credit).toLocaleString('en-US') : '-'}</td>
        <td class="text-right font-mono text-indigo-400 font-bold py-3 px-2">${balStr}</td>
        <td class="font-mono text-slate-500 py-3 px-2">${esc(row.vrNo || '-')}</td>
        <td class="font-mono text-slate-500 py-3 px-2">${esc(row.fy)}</td>
        <td class="text-center right-0 sticky bg-[#0c1322] py-3 px-2 border-l border-slate-800 shadow-lg">
          <button onclick="deleteCanteenBookEntry('${escAttr(row.uniqueId)}')" class="text-rose-400 hover:text-rose-300 transition" title="Delete"><i class="fa-solid fa-trash"></i></button>
        </td>
      </tr>
    `;
  });
  tbody.innerHTML = rowsHtml;

  const info = document.getElementById('canteen-pagination-info');
  if (info) info.textContent = `Showing ${start + 1} to ${Math.min(start + gCanteenLimit, total)} of ${total} entries`;

  const prevBtn = document.getElementById('canteen-btn-prev');
  const nextBtn = document.getElementById('canteen-btn-next');
  if (prevBtn) prevBtn.disabled = (gCanteenPage <= 1);
  if (nextBtn) nextBtn.disabled = (start + gCanteenLimit >= total);
}

function onSearchInputCanteenBook() { clearTimeout(searchTimeout); searchTimeout = setTimeout(applyCanteenBookSearchAndRender, 250); }
function clearDateFilterCanteenBook() {
  const f = document.getElementById('canteen-date-from');
  const t = document.getElementById('canteen-date-to');
  if (f) f.value = '';
  if (t) t.value = '';
  applyCanteenBookSearchAndRender();
}
function changePageCanteenBook(delta) { gCanteenPage = Math.max(1, gCanteenPage + delta); renderCanteenBookTable(); }

async function deleteCanteenBookEntry(uniqueId) {
  if (!confirm("ဖျက်မည်မှာ သေချာပါသလား?")) return;
  if (typeof toggleLoading === 'function') toggleLoading(true);
  try {
    const res = await callApi('deleteCanteenBookEntry', { uniqueId });
    if (res && res.success){ 
      if (typeof window.clearAllApiCache === 'function') window.clearAllApiCache();
      loadCanteenBookData(false);}

  } catch (err) { } finally { if (typeof toggleLoading === 'function') toggleLoading(false); }
}

function exportToCSVCanteenBook() {
  if (!gCanteenBookData || gCanteenBookData.length === 0) return showToast("ERROR", "ထုတ်ယူရန် စာရင်း မရှိပါ။");
  let csv = "NO,DATE,CATEGORY,DESCRIPTION,METHOD,DEBIT,CREDIT,BALANCES,VR_NO,FY\n";
  const safeCell = window.safeCsvCell || (s => `"${String(s || '').replace(/"/g, '""')}"`);
  gCanteenBookData.forEach((r, idx) => {
    csv += `${idx + 1},${safeCell(r.date || '')},${safeCell(r.category || '')},${safeCell(r.description || '')},${safeCell(r.method || '')},${r.debit || 0},${r.credit || 0},${r.balances || 0},${safeCell(r.vrNo || '')},${safeCell(r.fy || '')}\n`;
  });
  const blob = new Blob(["\uFEFF" + csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `Canteen_Book_${getMMTDateString()}.csv`;
  a.click();
}

// ==============================================================================
// 💡 4. CANTEEN EVENING SETTLEMENT (20-ROW D1 QUOTA PAGINATED)
// ==============================================================================

async function loadAdminSettlementDailyStats(dateOverride) {
  let dateVal = dateOverride || document.getElementById('adm-settle-date')?.value || getMMTDateString();
  const targetDateEl = document.getElementById('adm-settle-date');
  if (targetDateEl && targetDateEl.value !== dateVal) targetDateEl.value = dateVal;

  try {
    const res = await callApi('getCanteenDailySummary', { date: dateVal }, 'POST');
    if (res && res.success && res.data) {
      const dt = res.data;
      const elOrders = document.getElementById('adm-set-orders');
      const elTotal = document.getElementById('adm-set-total');
      const elCash = document.getElementById('adm-set-cash');
      const elPocket = document.getElementById('adm-set-pocket');
      const elPayout = document.getElementById('adm-set-payout-input');

      if (elOrders) elOrders.textContent = `${dt.totalOrders || 0} စောင်`;
      if (elTotal) elTotal.textContent = `${Number(dt.totalSales || 0).toLocaleString('en-US')} MMK`;
      if (elCash) elCash.textContent = `${Number(dt.cashSalesShare || 0).toLocaleString('en-US')} MMK`;
      if (elPocket) elPocket.textContent = `${Number(dt.pocketMoneyShare || 0).toLocaleString('en-US')} MMK`;
      if (elPayout) elPayout.value = dt.pocketMoneyShare || 0;

      const elPayoutDisplay = document.getElementById('adm-set-payout-display');
      const elPocketPrev = document.getElementById('adm-set-pocket-preview');
      const elCashPrev = document.getElementById('adm-set-cash-preview');
      if (elPayoutDisplay) elPayoutDisplay.textContent = `${Number(dt.pocketMoneyShare || 0).toLocaleString('en-US')} MMK`;
      if (elPocketPrev) elPocketPrev.textContent = `${Number(dt.pocketMoneyShare || 0).toLocaleString('en-US')} MMK`;
      if (elCashPrev) elCashPrev.textContent = `${Number(dt.cashSalesShare || 0).toLocaleString('en-US')} MMK`;

      const banner = document.getElementById('adm-set-unsettled-banner');
      const label = document.getElementById('adm-set-unsettled-date-label');
      if (banner && label) {
        const unclosedPast = (dt.unclosedPastDays || []).find(d => d.date !== dateVal);
        if (unclosedPast) {
          label.textContent = unclosedPast.date;
          banner.classList.remove('hidden');
        } else {
          banner.classList.add('hidden');
        }
      }

      const badge = document.getElementById('adm-set-status-badge');
      const btnConfirm = document.getElementById('btn-adm-confirm-settle');

      if (dt.isSettled) {
        if (badge) {
          badge.style.border = "none";
          badge.className = "px-3 py-1 rounded-full text-xs font-bold bg-emerald-500/15 text-emerald-400 whitespace-nowrap";
          badge.textContent = `SETTLED (${dt.settlement?.settlement_no || dt.settlement?.settlementNo || 'DONE'})`;
        }
        if (btnConfirm) {
          btnConfirm.disabled = true;
          btnConfirm.classList.add('opacity-40', 'cursor-not-allowed');
          btnConfirm.innerHTML = '<i class="fa-solid fa-check text-xs"></i> <span>Settled</span>';
        }
      } else if (!dt.isClosed) {
        if (badge) {
          badge.style.border = "none";
          badge.className = "px-3 py-1 rounded-full text-xs font-bold bg-rose-500/15 text-rose-400 whitespace-nowrap animate-pulse";
          badge.textContent = "REGISTER NOT CLOSED";
        }
        if (btnConfirm) {
          btnConfirm.disabled = true;
          btnConfirm.classList.add('opacity-40', 'cursor-not-allowed');
          btnConfirm.innerHTML = '<i class="fa-solid fa-lock text-xs"></i> <span>Confirm</span>';
        }
      } else {
        if (badge) {
          badge.style.border = "none";
          badge.className = "px-3 py-1 rounded-full text-xs font-bold bg-amber-500/15 text-amber-400 whitespace-nowrap";
          badge.textContent = `REGISTER CLOSED (${dt.closure?.closedBy || 'Ready'})`;
        }
        if (btnConfirm) {
          btnConfirm.disabled = (dt.pocketMoneyShare <= 0 && dt.totalSales <= 0);
          btnConfirm.classList.remove('opacity-40', 'cursor-not-allowed');
          btnConfirm.innerHTML = '<i class="fa-solid fa-circle-check text-xs"></i> <span>Confirm</span>';
        }
      }
    }
  } catch (e) {
    console.error("Admin Settlement Summary Load Error:", e);
  }
}

async function selectAdminSettlementDate(date) {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date.trim())) return;
  const target = date.trim();
  const targetDateEl = document.getElementById('adm-settle-date');
  if (targetDateEl) targetDateEl.value = target;
  await loadAdminSettlementDailyStats(target);
}

async function loadAdminSettlementHistory(isSilent = false, forceRefresh = false) {
  try {
    if (!isSilent && typeof toggleLoading === 'function') toggleLoading(true);

    const searchVal = (document.getElementById('settle-history-search')?.value || '').trim();
    const dateFrom = document.getElementById('settle-history-date-from')?.value || '';
    const dateTo = document.getElementById('settle-history-date-to')?.value || '';

    const res = await callApi('getCanteenSettlements', {
      page: gSettlePage,
      limit: gSettleLimit,
      searchVal,
      dateFrom,
      dateTo,
      forceRefresh: forceRefresh
    }, 'GET');

    if (res && res.success) {
      gSettleHistoryData = res.data || [];
      gSettleTotalRows = res.totalRows || 0;
      gCanteenSettlementsData = gSettleHistoryData;
      gLoadedTabs.settlement = true;
      renderAdminSettlementHistoryTable();
    } else {
      gSettleHistoryData = [];
      gSettleTotalRows = 0;
      renderAdminSettlementHistoryTable();
    }
  } catch (err) {
    console.error("Settlement History Load Error:", err);
  } finally {
    if (!isSilent && typeof toggleLoading === 'function') toggleLoading(false);
  }
}

function renderAdminSettlementHistoryTable() {
  const tbody = document.getElementById('adm-settle-history-body');
  if (!tbody) return;
  tbody.innerHTML = '';

  if (!gSettleHistoryData || gSettleHistoryData.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="text-center py-6 text-slate-500 font-bold">ရှင်းလင်းပြီး မှတ်တမ်း မရှိသေးပါ။</td></tr>`;
    const info = document.getElementById('settle-pagination-info');
    if (info) info.textContent = "Showing 0 entries";
    const prevBtn = document.getElementById('settle-btn-prev');
    const nextBtn = document.getElementById('settle-btn-next');
    if (prevBtn) prevBtn.disabled = true;
    if (nextBtn) nextBtn.disabled = true;
    return;
  }

  let rowsHtml = '';
  gSettleHistoryData.forEach((r, idx) => {
    const displayNo = gSettleTotalRows - ((gSettlePage - 1) * gSettleLimit + idx);
    rowsHtml += `
      <tr class="hover:bg-slate-800/30 text-xs border-b border-slate-800/40">
        <td class="text-center font-mono py-2.5 px-3 text-slate-400">${displayNo}</td>
        <td class="font-mono py-2.5 px-3 text-slate-300">${esc(r.date)}</td>
        <td class="font-mono font-bold text-sky-400 py-2.5 px-3">${esc(r.settlementNo)}</td>
        <td class="text-right font-mono text-slate-300 py-2.5 px-3">${Number(r.totalSalesAmount || 0).toLocaleString('en-US')} MMK</td>
        <td class="text-right font-mono text-emerald-400 py-2.5 px-3">${Number(r.cashSalesShare || 0).toLocaleString('en-US')} MMK</td>
        <td class="text-right font-mono font-bold text-amber-400 py-2.5 px-3">${Number(r.pocketMoneyShare || 0).toLocaleString('en-US')} MMK</td>
        <td class="py-2.5 px-3 text-slate-400 truncate max-w-xs">${esc(r.handedOverBy || '-')}</td>
        <td class="py-2.5 px-3 text-slate-300 font-bold truncate max-w-xs">${esc(r.receivedBy || '-')}</td>
        <td class="text-center py-2.5 px-3 right-0 sticky bg-[#0c1322] border-l border-slate-800 shadow-lg">
          <button onclick="printCanteenSettlementVoucher('${escAttr(r.settlementNo)}')" class="p-1.5 text-sky-400 hover:text-sky-300 transition" title="ပြေစာထုတ်မည်">
            <i class="fa-solid fa-print"></i>
          </button>
        </td>
      </tr>
    `;
  });
  tbody.innerHTML = rowsHtml;

  const start = (gSettlePage - 1) * gSettleLimit + 1;
  const end = Math.min(start + gSettleLimit - 1, gSettleTotalRows);
  const info = document.getElementById('settle-pagination-info');
  if (info) info.textContent = gSettleTotalRows === 0 ? "Showing 0 entries" : `Showing ${start} to ${end} of ${gSettleTotalRows} entries`;

  const prevBtn = document.getElementById('settle-btn-prev');
  const nextBtn = document.getElementById('settle-btn-next');
  if (prevBtn) prevBtn.disabled = (gSettlePage <= 1);
  if (nextBtn) nextBtn.disabled = (end >= gSettleTotalRows);
}

function onSearchInputSettlement() {
  clearTimeout(settleSearchTimeout);
  settleSearchTimeout = setTimeout(() => {
    gSettlePage = 1;
    loadAdminSettlementHistory(true, false);
  }, 450);
}

function changePageSettlement(delta) {
  gSettlePage = Math.max(1, gSettlePage + delta);
  loadAdminSettlementHistory(false, false);
}

async function exportToCSVSettlements() {
  try {
    if (typeof toggleLoading === 'function') toggleLoading(true);
    const searchVal = (document.getElementById('settle-history-search')?.value || '').trim();
    const dateFrom = document.getElementById('settle-history-date-from')?.value || '';
    const dateTo = document.getElementById('settle-history-date-to')?.value || '';

    const res = await callApi('getCanteenSettlements', {
      page: 1,
      limit: 10000,
      searchVal,
      dateFrom,
      dateTo,
      forceRefresh: true
    }, 'GET');

    const records = res?.data || gSettleHistoryData;
    if (!records || records.length === 0) return showToast("ERROR", "ထုတ်ယူရန် စာရင်း မရှိပါ။");

    let csv = "NO,DATE,SETTLEMENT_NO,TOTAL_SALES,CASH_SALES,WALLET_SALES,PAYOUT_AMOUNT,HANDED_OVER_BY,RECEIVED_BY,REMARK\n";
    const safeCell = window.safeCsvCell || (s => `"${String(s || '').replace(/"/g, '""')}"`);
    records.forEach((r, idx) => {
      csv += `${idx + 1},${safeCell(r.date || '')},${safeCell(r.settlementNo || '')},${r.totalSalesAmount || 0},${r.cashSalesShare || 0},${r.pocketMoneyShare || 0},${r.netPayoutAmount || 0},${safeCell(r.handedOverBy || '')},${safeCell(r.receivedBy || '')},${safeCell(r.remark || '')}\n`;
    });
    const blob = new Blob(["\uFEFF" + csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `Canteen_Settlements_${getMMTDateString()}.csv`;
    a.click();
  } catch (e) {
    showToast("ERROR", "CSV Export မအောင်မြင်ပါ။");
  } finally {
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

function openSettlementActionModal() {
  const modal = document.getElementById('settlement-action-modal');
  if (modal) {
    modal.classList.remove('hidden');
    const todayStr = getMMTDateString();
    const dateInput = document.getElementById('adm-settle-date')?.value || todayStr;
    loadAdminSettlementDailyStats(dateInput);
  }
}

function closeSettlementActionModal() {
  const modal = document.getElementById('settlement-action-modal');
  if (modal) modal.classList.add('hidden');
}

async function submitAdminSettlement() {
  const dateVal = document.getElementById('adm-settle-date')?.value || getMMTDateString();
  const payout = parseFloat(document.getElementById('adm-set-payout-input')?.value || 0);
  const pocketShareText = document.getElementById('adm-set-pocket')?.textContent || '0';
  const pocketShare = parseFloat(pocketShareText.replace(/[^0-9.-]+/g, '')) || 0;
  const cashShareText = document.getElementById('adm-set-cash')?.textContent || '0';
  const cashShare = parseFloat(cashShareText.replace(/[^0-9.-]+/g, '')) || 0;
  const receiver = (document.getElementById('adm-set-receiver')?.value || 'Canteen Manager').trim();

  if (!confirm(`ရက်စွဲ (${dateVal}) အတွက် Finance မှ Canteen သို့ Pocket Money ရောင်းရငွေ လက်ငင်း (${Number(payout).toLocaleString('en-US')} MMK) ကို အမှန်တကယ် လက်ရောက် ပေးအပ်ပြီးပြီလား?`)) {
    return;
  }

  const payload = {
    date: dateVal,
    pocketMoneyShare: pocketShare,
    cashSalesShare: cashShare,
    netPayoutAmount: payout,
    receivedBy: receiver,
    handedOverBy: (window.AppState?.currentUser || 'Finance Dept')
  };

  try {
    if (typeof toggleLoading === 'function') toggleLoading(true);
    const res = await callApi('saveCanteenSettlement', payload);
    if (res && res.success) {
      showToast("SUCCESS", `ရက်စွဲ (${dateVal}) အတွက် Canteen ငွေရှင်းလင်းမှု မှတ်တမ်းတင်ပြီးပါပြီ (${res.settlementNo})`);
      if (typeof window.clearAllApiCache === 'function') window.clearAllApiCache();
      closeSettlementActionModal();
      await loadAdminSettlementDailyStats(dateVal);
      gSettlePage = 1;
      await loadAdminSettlementHistory(false, true);
      printCanteenSettlementVoucher(res.settlementNo);
    } else {
      showToast("ERROR", res?.message || "မအောင်မြင်ပါ။");
    }
  } catch (e) {
    showToast("ERROR", "ဆာဗာ အမှား: " + e.message);
  } finally {
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

function printCanteenSettlementVoucher(settlementNo) {
  let record = gCanteenSettlementsData.find(r => r.settlementNo === settlementNo);

  const todayStr = getMMTDateString();
  const dateStr = record ? record.date : (document.getElementById('adm-settle-date')?.value || todayStr);
  const totalSales = record ? record.totalSalesAmount : parseFloat(document.getElementById('adm-set-total')?.textContent.replace(/[^0-9.-]+/g, '') || 0);
  const cashShare = record ? record.cashSalesShare : parseFloat(document.getElementById('adm-set-cash')?.textContent.replace(/[^0-9.-]+/g, '') || 0);
  const pocketShare = record ? record.pocketMoneyShare : parseFloat(document.getElementById('adm-set-pocket')?.textContent.replace(/[^0-9.-]+/g, '') || 0);
  const payout = record ? record.netPayoutAmount : parseFloat(document.getElementById('adm-set-payout-input')?.value || pocketShare);
  const sNo = settlementNo || record?.settlementNo || 'SETTLE-' + dateStr.replace(/-/g, '') + '-01';
  const handedBy = record ? record.handedOverBy : (window.AppState?.currentUser || 'Finance Dept');
  const receivedBy = record ? record.receivedBy : (document.getElementById('adm-set-receiver')?.value || 'Canteen Manager');

  const renderSingleSlip = (copyTitle) => `
    <div style="border: 1.5px solid #1e293b; border-radius: 6px; padding: 18px 24px; background: #fff; color: #0f172a; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; box-sizing: border-box;">
      <div style="text-align: center; border-bottom: 1.5px solid #0f172a; padding-bottom: 6px; margin-bottom: 12px;">
        <h2 style="margin: 0; font-size: 15px; font-weight: 900; letter-spacing: 0.5px; text-transform: uppercase;">GOLDEN ERP CANTEEN MANAGEMENT SYSTEM</h2>
        <p style="margin: 3px 0 0 0; font-size: 11px; font-weight: 800; color: #334155; text-decoration: underline;">${copyTitle}</p>
      </div>

      <table style="width: 100%; font-size: 11px; margin-bottom: 10px; border-collapse: collapse;">
        <tr>
          <td style="padding: 2px 0; width: 60%;"><strong>ရှင်းလင်းသည့်ရက်စွဲ :</strong> ${dateStr}</td>
          <td style="padding: 2px 0; text-align: right;"><strong>Settlement No :</strong> ${sNo}</td>
        </tr>
        <tr>
          <td style="padding: 2px 0;"><strong>ငွေလွှဲပေးအပ်သူ :</strong> ${handedBy} (ဗဟိုဘဏ္ဍာ)</td>
          <td style="padding: 2px 0; text-align: right;"><strong>လက်ခံရရှိသူ :</strong> ${receivedBy} (ကန်တင်း)</td>
        </tr>
      </table>

      <table style="width: 100%; border-collapse: collapse; font-size: 11px; margin-bottom: 10px; border: 1px solid #334155;">
        <thead>
          <tr style="background-color: #f1f5f9; text-align: center; font-weight: 800; border-bottom: 1px solid #334155;">
            <th style="border: 1px solid #334155; padding: 6px; width: 40px;">စဉ်</th>
            <th style="border: 1px solid #334155; padding: 6px; text-align: left;">အကြောင်းအရာ</th>
            <th style="border: 1px solid #334155; padding: 6px; width: 140px; text-align: right;">ပမာဏ (ကျပ်)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style="border: 1px solid #334155; padding: 6px; text-align: center; font-family: monospace;">1</td>
            <td style="border: 1px solid #334155; padding: 6px;">Canteen နေ့စဉ် စုစုပေါင်း အရောင်းရငွေ (Gross Sales)</td>
            <td style="border: 1px solid #334155; padding: 6px; text-align: right; font-family: monospace; font-weight: bold;">${Number(totalSales).toLocaleString('en-US')} MMK</td>
          </tr>
          <tr>
            <td style="border: 1px solid #334155; padding: 6px; text-align: center; font-family: monospace;">2</td>
            <td style="border: 1px solid #334155; padding: 6px;">ဆိုင်တွင် တိုက်ရိုက်ရရှိသော ငွေသား (Direct Cash Sales)</td>
            <td style="border: 1px solid #334155; padding: 6px; text-align: right; font-family: monospace; color: #475569;">(-) ${Number(cashShare).toLocaleString('en-US')} MMK</td>
          </tr>
          <tr>
            <td style="border: 1px solid #334155; padding: 6px; text-align: center; font-family: monospace;">3</td>
            <td style="border: 1px solid #334155; padding: 6px; font-weight: bold; color: #0284c7;">ကျောင်းသား မုန့်ဖိုးကတ်အရောင်း (Student Wallet Share)</td>
            <td style="border: 1px solid #334155; padding: 6px; text-align: right; font-family: monospace; font-weight: bold; color: #0284c7;">${Number(pocketShare).toLocaleString('en-US')} MMK</td>
          </tr>
          <tr style="font-weight: 900; background: #fafafa;">
            <td colspan="2" style="border: 1px solid #334155; padding: 8px 6px; text-align: right;">Finance မှ ကန်တင်းသို့ အမှန်တကယ် လက်ရောက်ပေးအပ်ငွေ :</td>
            <td style="border: 1px solid #334155; padding: 8px 6px; text-align: right; font-family: monospace; font-size: 13px; color: #16a34a;">${Number(payout).toLocaleString('en-US')} MMK</td>
          </tr>
        </tbody>
      </table>

      <table style="width: 100%; font-size: 10px; font-weight: 800; margin-top: 30px; text-align: center;">
        <tr>
          <td style="width: 45%;">
            <div style="border-top: 1.5px dashed #475569; width: 85%; margin: 0 auto 4px auto;"></div>
            ငွေလွှဲပေးအပ်သူ (Finance Officer)
          </td>
          <td style="width: 10%;"></td>
          <td style="width: 45%;">
            <div style="border-top: 1.5px dashed #475569; width: 85%; margin: 0 auto 4px auto;"></div>
            ငွေလက်ခံရရှိသူ (Canteen Manager)
          </td>
        </tr>
      </table>
    </div>
  `;

  const fullPrintHtml = `
    <!DOCTYPE html><html><head><title>Print Settlement - ${sNo}</title>
    <style>
      @page { size: A4 portrait; margin: 10mm 12mm; }
      body { margin: 0; padding: 0; font-family: sans-serif; background: #fff; }
      .cut-line { text-align: center; font-size: 10px; color: #64748b; font-family: monospace; margin: 12px 0; letter-spacing: 2px; }
    </style></head><body>
      ${renderSingleSlip("FINANCE AUDIT COPY (ဗဟိုဘဏ္ဍာ စာရင်းစစ်မိတ္တူ)")}
      <div class="cut-line">✂ - - - - - - - - - - - - - - - - - - - - - Cut Here - - - - - - - - - - - - - - - - - - - - - ✂</div>
      ${renderSingleSlip("CANTEEN RECEIPT COPY (ကန်တင်းတာဝန်ခံ သိမ်းဆည်းရန်ပြေစာ)")}
    </body></html>
  `;

  const printWindow = window.open('', '_blank', 'width=850,height=950');
  if (!printWindow) return showToast("ERROR", "Browser မှ Pop-up ပိတ်ထားသဖြင့် Print Window မဖွင့်နိုင်ပါ။");

  printWindow.document.write(fullPrintHtml);
  printWindow.document.close();
  setTimeout(() => { printWindow.focus(); printWindow.print(); printWindow.close(); }, 400);
}

// ==============================================================================
// 💡 5. PM CASHIER BOOK (PHASE 4.1: TRUE SERVER-SIDE 20-ROW PAGINATION)
// ==============================================================================

function renderPmCashierKPIs(stats = {}, rows = []) {
  const c1Obj = stats.cashier1 || null;
  const c2Obj = stats.cashier2 || null;

  let totDeb = Number(stats.allTotalIn ?? stats.totalIn ?? 0);
  let totCred = Number(stats.allTotalOut ?? stats.totalOut ?? 0);
  let totBal = Number(stats.allBalance ?? stats.balance ?? (totDeb - totCred));
  let totalRows = Number(stats.allEntriesCount ?? stats.totalRows ?? rows.length);

  let c1Bal = c1Obj ? c1Obj.balance : stats.c1Balance;
  let c1In = c1Obj ? c1Obj.totalIn : (stats.c1In ?? 0);
  let c1Out = c1Obj ? c1Obj.totalOut : (stats.c1Out ?? 0);
  let c2Bal = c2Obj ? c2Obj.balance : stats.c2Balance;
  let c2In = c2Obj ? c2Obj.totalIn : (stats.c2In ?? 0);
  let c2Out = c2Obj ? c2Obj.totalOut : (stats.c2Out ?? 0);

  if (c1Bal === undefined || c2Bal === undefined) {
    let fC1Deb = 0, fC1Cred = 0, fC2Deb = 0, fC2Cred = 0;
    rows.forEach(r => {
      const d = Number(r.debit || 0);
      const c = Number(r.credit || 0);
      const resp = String(r.responsibility_person || '').trim().toLowerCase();
      if (resp.includes('1') || resp.includes('၁')) { fC1Deb += d; fC1Cred += c; }
      else if (resp.includes('2') || resp.includes('၂')) { fC2Deb += d; fC2Cred += c; }
    });
    c1In = fC1Deb; c1Out = fC1Cred; c1Bal = fC1Deb - fC1Cred;
    c2In = fC2Deb; c2Out = fC2Cred; c2Bal = fC2Deb - fC2Cred;
  }

  const c1BalEl = document.getElementById('pm-c1-balance');
  const c1InEl = document.getElementById('pm-c1-in');
  const c1OutEl = document.getElementById('pm-c1-out');
  if (c1BalEl) c1BalEl.textContent = `${Number(c1Bal || 0).toLocaleString('en-US')} MMK`;
  if (c1InEl) c1InEl.textContent = Number(c1In || 0).toLocaleString('en-US');
  if (c1OutEl) c1OutEl.textContent = Number(c1Out || 0).toLocaleString('en-US');

  const c2BalEl = document.getElementById('pm-c2-balance');
  const c2InEl = document.getElementById('pm-c2-in');
  const c2OutEl = document.getElementById('pm-c2-out');
  if (c2BalEl) c2BalEl.textContent = `${Number(c2Bal || 0).toLocaleString('en-US')} MMK`;
  if (c2InEl) c2InEl.textContent = Number(c2In || 0).toLocaleString('en-US');
  if (c2OutEl) c2OutEl.textContent = Number(c2Out || 0).toLocaleString('en-US');

  const totHandCashEl = document.getElementById('pm-total-hand-cash');
  const totInEl = document.getElementById('pm-total-in');
  const totOutEl = document.getElementById('pm-total-out');
  if (totHandCashEl) totHandCashEl.textContent = `${Number(totBal || 0).toLocaleString('en-US')} MMK`;
  if (totInEl) totInEl.textContent = Number(totDeb || 0).toLocaleString('en-US');
  if (totOutEl) totOutEl.textContent = Number(totCred || 0).toLocaleString('en-US');

  const entriesEl = document.getElementById('pm-cashier-entries-count');
  if (entriesEl) entriesEl.textContent = Number(totalRows || 0).toLocaleString('en-US');
}

async function loadPmCashierBookData(isSilent = false, forceRefresh = false) {
  try {
    if (!isSilent && typeof toggleLoading === 'function') toggleLoading(true);

    const searchVal = (document.getElementById('pm-cashier-search')?.value || '').trim();
    const dateFrom = document.getElementById('pm-cashier-date-from')?.value || '';
    const dateTo = document.getElementById('pm-cashier-date-to')?.value || '';
    const responsibilityPerson = document.getElementById('pm-cashier-resp-filter')?.value || '';

    // 🚀 PHASE 4.1: Server-Side 20-Row Pagination (No more LIMIT 5000 on page load)
    const selectedFy = ensurePmFyFilterDropdown();
    const res = await callApi('getPmCashierBookData', {
      fy: selectedFy,
      page: gPmCashierPage,
      limit: gPmCashierLimit,
      searchVal,
      dateFrom,
      dateTo,
      responsibilityPerson,
      forceRefresh: forceRefresh
    }, 'GET');

    if (res && res.success) {
      gPmCashierBookData = res.data || [];
      gPmCashierBookFilteredData = gPmCashierBookData;
      gPmCashierStats = res.stats || {};
      gPmCashierTotalRows = Number(res.totalRows ?? gPmCashierStats.totalRows ?? gPmCashierBookData.length);
      gLoadedTabs.cashier = true;

      renderPmCashierKPIs(gPmCashierStats, gPmCashierBookData);
      renderPmCashierBookTable();
    }
  } catch (err) {
    console.error("PM Cashier Load Error:", err);
  } finally {
    if (!isSilent && typeof toggleLoading === 'function') toggleLoading(false);
  }
}

function applyPmCashierBookSearchAndRender() {
  gPmCashierPage = 1;
  loadPmCashierBookData(true, false);
}

function renderPmCashierBookTable() {
  const tbody = document.getElementById('pm-cashier-table-body');
  if (!tbody) return;
  tbody.innerHTML = '';

  const items = gPmCashierBookData || [];
  const total = gPmCashierTotalRows || items.length;
  const start = (gPmCashierPage - 1) * gPmCashierLimit;

  if (items.length === 0) {
    tbody.innerHTML = `<tr><td colspan="12" class="text-center py-8 text-slate-500 font-bold">စာရင်း မရှိပါ။</td></tr>`;
    const info = document.getElementById('pm-cashier-pagination-info');
    if (info) info.textContent = "Showing 0 entries";
    const prevBtn = document.getElementById('pm-cashier-btn-prev');
    const nextBtn = document.getElementById('pm-cashier-btn-next');
    if (prevBtn) prevBtn.disabled = true;
    if (nextBtn) nextBtn.disabled = true;
    return;
  }

  const userRole = localStorage.getItem('golden_user_role') || '';
  const activeEditStyle = "color: #818cf8; cursor: pointer;";
  const disabledEditStyle = "color: #475569; opacity: 0.2; cursor: not-allowed; pointer-events: none;";
  const activeDelStyle = "color: #fb7185; cursor: pointer;";
  const disabledDelStyle = "color: #475569; opacity: 0.2; cursor: not-allowed; pointer-events: none;";

  let rowsHtml = '';
  items.forEach((row, idx) => {
    const displayNo = Math.floor(parseFloat(row.no || (total - (start + idx)))) || 1;
    const balStr = Number(row.balances || 0).toLocaleString('en-US', { minimumFractionDigits: 2 });

    const isOwnerCashier1 = (userRole === 'pm_cashier1' && row.responsibility_person === 'Cashier 1');
    const isOwnerCashier2 = (userRole === 'pm_cashier2' && row.responsibility_person === 'Cashier 2');
    const isOwnerCashier = (isOwnerCashier1 || isOwnerCashier2) && row.category !== 'Float Receive';

    rowsHtml += `
      <tr class="hover:bg-slate-800/30 text-slate-300 text-xs border-b border-slate-800/40">
        <td class="text-center font-mono py-3 px-2 font-bold text-slate-400">${displayNo}</td>
        <td class="font-mono text-xs py-3 px-2">${esc(row.date)}</td>
        <td class="font-bold text-sky-400 py-3 px-2">${esc(row.responsibility_person || '-')}</td>
        <td class="py-3 px-2 font-semibold">${esc(row.category)}</td>
        <td class="py-3 px-2 truncate max-w-xs" title="${esc(row.description)}">${esc(row.description || '')}</td>
        <td class="py-3 px-2">${esc(row.method)}</td>
        <td class="text-right font-mono text-emerald-400 py-3 px-2">${row.debit > 0 ? Number(row.debit).toLocaleString('en-US') : '-'}</td>
        <td class="text-right font-mono text-rose-400 py-3 px-2">${row.credit > 0 ? Number(row.credit).toLocaleString('en-US') : '-'}</td>
        <td class="text-right font-mono text-indigo-400 font-bold py-3 px-2">${balStr}</td>
        <td class="font-mono text-slate-500 py-3 px-2">${esc(row.vrNo || row.vr_no || '-')}</td>
        <td class="font-mono text-slate-500 py-3 px-2">${esc(row.fy)}</td>
        <td class="text-center right-0 sticky bg-[#0c1322] border-l border-slate-800 py-3 px-2">
          <div class="flex justify-center items-center gap-2">
            <button onclick="printRowTransferVoucher('${escAttr(row.uniqueId)}', 'cashier')" class="p-1 text-sky-400 hover:text-sky-300 transition" title="Print Voucher"><i class="fa-solid fa-print"></i></button>

            <button onclick="editPmCashierBookEntry('${escAttr(row.uniqueId)}')"
                    style="${isOwnerCashier ? activeEditStyle : disabledEditStyle}"
                    class="p-1 transition"
                    title="${isOwnerCashier ? 'Edit' : 'လုပ်ပိုင်ခွင့် မရှိပါ'}"
                    ${isOwnerCashier ? '' : 'disabled'}>
              <i class="fa-solid fa-pen-to-square"></i>
            </button>

            <button onclick="deletePmCashierBookEntry('${escAttr(row.uniqueId)}')"
                    style="${isOwnerCashier ? activeDelStyle : disabledDelStyle}"
                    class="p-1 transition"
                    title="${isOwnerCashier ? 'Delete' : 'လုပ်ပိုင်ခွင့် မရှိပါ'}"
                    ${isOwnerCashier ? '' : 'disabled'}>
              <i class="fa-solid fa-trash"></i>
            </button>
          </div>
        </td>
      </tr>
    `;
  });
  tbody.innerHTML = rowsHtml;

  const end = Math.min(start + gPmCashierLimit, total);
  const info = document.getElementById('pm-cashier-pagination-info');
  if (info) info.textContent = `Showing ${start + 1} to ${end} of ${total} entries`;

  const prevBtn = document.getElementById('pm-cashier-btn-prev');
  const nextBtn = document.getElementById('pm-cashier-btn-next');
  if (prevBtn) prevBtn.disabled = (gPmCashierPage <= 1);
  if (nextBtn) nextBtn.disabled = (end >= total);
}

// 🚀 PHASE 4.1: 450ms Debounce + Server-Side Filter/Pagination
function onSearchInputPmCashierBook() {
  clearTimeout(pmSearchTimeout);
  pmSearchTimeout = setTimeout(() => {
    gPmCashierPage = 1;
    loadPmCashierBookData(true, false);
  }, 450);
}

function onPmCashierFilterChange() {
  gPmCashierPage = 1;
  loadPmCashierBookData(false, false);
}

function changePagePmCashierBook(delta) {
  gPmCashierPage = Math.max(1, gPmCashierPage + delta);
  loadPmCashierBookData(false, false);
}

function openAddModalPmCashierBook() {
  gEditingPmOriginalCredit = 0;

  const form = document.getElementById('pm-cashier-form');
  if (form) form.reset();

  const uid = document.getElementById('pm-cashier-uniqueId');
  if (uid) uid.value = '';

  const dateEl = document.getElementById('pm-cashier-date');
  if (dateEl) dateEl.value = getMMTDateString();

  const badge = document.getElementById('pm-student-wallet-badge');
  if (badge) badge.classList.add('hidden');

  onPmCashierCategoryChange();
  document.getElementById('pm-cashier-modal')?.classList.remove('hidden');
}

function closePmCashierBookModal() {
  document.getElementById('pm-cashier-modal')?.classList.add('hidden');
}

function onPmCashierCategoryChange() {
  const cat = document.getElementById('pm-cashier-category')?.value || 'PM Withdraw';
  const stuBox = document.getElementById('pm-student-lookup-container');
  const desc = document.getElementById('pm-cashier-description');

  if (cat === 'Return to Finance') {
    if (stuBox) stuBox.classList.add('hidden');
    if (desc && !desc.value) desc.value = "PM Cashier မှ Finance သို့ လက်ကျန်ငွေ ပြန်လည်အပ်နှံခြင်း";
  } else {
    if (stuBox) stuBox.classList.remove('hidden');
    if (desc && desc.value === "PM Cashier မှ Finance သို့ လက်ကျန်ငွေ ပြန်လည်အပ်နှံခြင်း") desc.value = "";
  }
}

/**
 * 💡 PM Cashier Student Lookup (Instant Cache + Debounced 1-Row Wallet Balance)
 */
async function onPmStudentLookup() {
  const idVal = document.getElementById('pm-student-id-search')?.value.trim();
  const fyidShow = document.getElementById('pm-student-fyid');
  const nameShow = document.getElementById('pm-student-name');
  const classShow = document.getElementById('pm-student-class');
  const badge = document.getElementById('pm-student-wallet-badge');
  const balEl = document.getElementById('pm-student-wallet-bal');
  const desc = document.getElementById('pm-cashier-description');

  clearTimeout(pmLookupTimer);

  if (!idVal) {
    if (fyidShow) fyidShow.value = '';
    if (nameShow) nameShow.value = '';
    if (classShow) classShow.value = '';
    if (badge) badge.classList.add('hidden');
    return;
  }

  const targetId = parseInt(idVal, 10);
  if (isNaN(targetId) || targetId <= 0) return;

  const fyVal = typeof window.getCurrentAcademicYear === 'function' ? window.getCurrentAcademicYear() : '2026-2027';

  if (!window.gStudentCacheForMoney) window.gStudentCacheForMoney = {};
  if (!gStudentCacheForMoney[fyVal] || gStudentCacheForMoney[fyVal].length === 0) {
    try {
      const localMaster = localStorage.getItem(`golden_master_students_${fyVal}`);
      if (localMaster) gStudentCacheForMoney[fyVal] = JSON.parse(localMaster);
    } catch (e) { }
  }

  const list = gStudentCacheForMoney[fyVal] || [];
  let matched = list.find(s => parseInt(s.studentId || s.student_id || s.id, 10) === targetId);

  const applyPmMatchedUI = (stu) => {
    const cleanFyid = typeof window.sanitizeFyidStr === 'function' ? window.sanitizeFyidStr(stu.fyid || '') : (stu.fyid || '');
    const actualName = String(stu.name || stu.fyidName || '').replace(/^(\[[^\]]+\]\s*)+/, '').trim();

    if (fyidShow) fyidShow.value = cleanFyid;
    if (nameShow) nameShow.value = actualName;
    if (classShow) classShow.value = stu.class || '';
    if (desc && !desc.value) desc.value = `[${cleanFyid}] ${actualName} - မုန့်ဖိုးထုတ်ပေးငွေ`;
    return cleanFyid;
  };

  let cleanFyid = matched ? applyPmMatchedUI(matched) : '';

  pmLookupTimer = setTimeout(async () => {
    const currentTypedId = parseInt(document.getElementById('pm-student-id-search')?.value.trim() || '0', 10);
    if (currentTypedId !== targetId) return;

    if (!matched && navigator.onLine) {
      try {
        const singleRes = await callApi('lookupStudentById', { studentId: targetId, fy: fyVal }, 'GET');
        if (singleRes && singleRes.success && singleRes.data) {
          matched = singleRes.data;
          cleanFyid = applyPmMatchedUI(matched);
        }
      } catch (e) { }
    }

    if (matched) {
      const liveBal = await fetchSingleStudentWalletBalance(fyVal, targetId, cleanFyid);
      if (parseInt(document.getElementById('pm-student-id-search')?.value.trim() || '0', 10) !== targetId) return;

      if (balEl && badge) {
        balEl.textContent = `${Number(liveBal ?? 0).toLocaleString('en-US')} MMK`;
        badge.classList.remove('hidden');
      }
    } else {
      if (fyidShow) fyidShow.value = "Not Found";
      if (nameShow) nameShow.value = "ကျောင်းသား ရှာမတွေ့ပါ";
      if (classShow) classShow.value = "";
      if (badge) badge.classList.add('hidden');
    }
  }, 350);
}

// 🎯 ZERO-FREEZE PM CASHIER FORM SUBMISSION (Supports both Create & Edit)
async function savePmCashierBookForm(e) {
  if (e && e.preventDefault) e.preventDefault();
  if (isSubmitting) return;

  const existingPmUid = document.getElementById('pm-cashier-uniqueId')?.value || '';
  const isUpdate = Boolean(existingPmUid);

  const category = document.getElementById('pm-cashier-category')?.value || 'PM Withdraw';
  const credit = parseFloat(document.getElementById('pm-cashier-credit')?.value || 0);
  const studentId = parseInt(document.getElementById('pm-student-id-search')?.value, 10) || 0;
  const respPerson = document.getElementById('pm-cashier-responsibility-person')?.value || 'Cashier 1';

  if (category === 'PM Withdraw' && (!studentId || credit <= 0)) {
    return showToast("ERROR", "ကျောင်းသား ID နှင့် ထုတ်ပေးငွေ ထည့်ပါ။");
  }

  if (category === 'Return to Finance' && credit <= 0) {
    return showToast("ERROR", "Finance သို့ ပြန်လွှဲမည့် ငွေပမာဏ ထည့်သွင်းပါ။");
  }

  const c1Text = document.getElementById('pm-c1-balance')?.textContent || '0';
  const c2Text = document.getElementById('pm-c2-balance')?.textContent || '0';
  const c1Bal = parseFloat(c1Text.replace(/[^0-9.-]+/g, "")) || 0;
  const c2Bal = parseFloat(c2Text.replace(/[^0-9.-]+/g, "")) || 0;
  const baseTargetBal = (respPerson === 'Cashier 1') ? c1Bal : c2Bal;
  const effectiveTargetBal = isUpdate ? (baseTargetBal + gEditingPmOriginalCredit) : baseTargetBal;

  if (credit > effectiveTargetBal) {
    return showToast("ERROR", `${respPerson} တွင် လက်ကျန်ငွေ (${effectiveTargetBal.toLocaleString()} MMK) သာ ရှိသဖြင့် (${credit.toLocaleString()} MMK) ထုတ်ယူ/ပြန်လွှဲခွင့် မပြုပါ!`);
  }

  if (category === 'PM Withdraw') {
    const stuBalText = document.getElementById('pm-student-wallet-bal')?.textContent || '0';
    const stuBal = parseFloat(stuBalText.replace(/[^0-9.-]+/g, "")) || 0;
    const effectiveStuBal = isUpdate ? (stuBal + gEditingPmOriginalCredit) : stuBal;
    if (credit > effectiveStuBal) {
      return showToast("ERROR", `ကျောင်းသားတွင် လက်ရှိမုန့်ဖိုးလက်ကျန် (${effectiveStuBal.toLocaleString()} MMK) သာ ရှိသဖြင့် (${credit.toLocaleString()} MMK) ထုတ်ပေးခွင့် မပြုပါ!`);
    }
  }

  isSubmitting = true;
  closePmCashierBookModal();
  if (typeof toggleLoading === 'function') toggleLoading(true);

  const payload = {
    uniqueId: existingPmUid,
    isUpdate: isUpdate,
    date: document.getElementById('pm-cashier-date')?.value || getMMTDateString(),
    category: category,
    studentId: category === 'PM Withdraw' ? studentId : null,
    studentName: document.getElementById('pm-student-name')?.value || '',
    fyid: document.getElementById('pm-student-fyid')?.value || '',
    studentClass: document.getElementById('pm-student-class')?.value || '',
    responsibilityPerson: respPerson,
    method: document.getElementById('pm-cashier-method')?.value || 'Cash',
    debit: 0,
    credit: credit,
    description: document.getElementById('pm-cashier-description')?.value || ''
  };

  try {
    const res = await callApi('savePmCashierBookEntry', payload);
    if (res && res.success) {
      showToast('SUCCESS', category === 'Return to Finance'
        ? 'Finance သို့ လက်ကျန်ငွေ ပြန်လည်အပ်နှံပြီးပါပြီ။'
        : (isUpdate ? 'PM Cashier စာရင်း ပြင်ဆင်ပြီးပါပြီ။' : 'မုန့်ဖိုးထုတ်ပေးပြီးပါပြီ။'));
      
      if (typeof window.clearAllApiCache === 'function') window.clearAllApiCache();
      await loadPmCashierBookData(false, true);
      gLoadedTabs.main = false;
      invalidateStmViewCache();
    } else {
      showToast('ERROR', res?.message || 'သိမ်းဆည်းမှု မအောင်မြင်ပါ။');
    }
  } catch (err) {
    showToast('ERROR', err.message);
  } finally {
    isSubmitting = false;
    gEditingPmOriginalCredit = 0;
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

async function deletePmCashierBookEntry(uniqueId) {
  if (!confirm("ဤစာရင်းအား ဖျက်ပါက Student Money စာအုပ်ရှိ ကျောင်းသားလက်ကျန်ပါ အလိုအလျောက် ပြန်လည်ညှိသွားပါမည်။ သေချာပါသလား?")) return;
  if (typeof toggleLoading === 'function') toggleLoading(true);
  try {
    const res = await callApi('deletePmCashierBookEntry', { uniqueId });
    if (res && res.success) {
      showToast('SUCCESS', 'စာရင်းအားလုံးမှ ချိတ်ဆက်ဖျက်သိမ်းပြီးပါပြီ။');
      if (typeof window.clearAllApiCache === 'function') window.clearAllApiCache();
      await loadPmCashierBookData(false, true);
      gLoadedTabs.main = false;
      invalidateStmViewCache();
    } else {
      showToast('ERROR', res?.message || 'ဖျက်သိမ်းမှု မအောင်မြင်ပါ။');
    }
  } catch (err) {
    showToast('ERROR', err.message);
  } finally {
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

async function exportToCSVPmCashierBook() {
  try {
    if (typeof toggleLoading === 'function') toggleLoading(true);
    const searchVal = (document.getElementById('pm-cashier-search')?.value || '').trim();
    const dateFrom = document.getElementById('pm-cashier-date-from')?.value || '';
    const dateTo = document.getElementById('pm-cashier-date-to')?.value || '';
    const responsibilityPerson = document.getElementById('pm-cashier-resp-filter')?.value || '';

    const selectedFy = ensurePmFyFilterDropdown();
    const res = await callApi('getPmCashierBookData', {
      fy: selectedFy,
      page: 1,
      limit: 5000,
      isExport: true,
      searchVal,
      dateFrom,
      dateTo,
      responsibilityPerson,
      forceRefresh: true
    }, 'GET');

    const records = (res && res.success && res.data) ? res.data : gPmCashierBookData;
    if (!records || records.length === 0) return showToast("ERROR", "ထုတ်ယူရန် စာရင်း မရှိပါ။");

    let csv = "NO,DATE,RESPONSIBILITY_PERSON,CATEGORY,DESCRIPTION,METHOD,DEBIT,CREDIT,BALANCES,VR_NO,FY\n";
    const safeCell = window.safeCsvCell || (s => `"${String(s || '').replace(/"/g, '""')}"`);
    records.forEach((r, idx) => {
      csv += `${r.no || (idx + 1)},${safeCell(r.date || '')},${safeCell(r.responsibility_person || '')},${safeCell(r.category || '')},${safeCell(r.description || '')},${safeCell(r.method || '')},${r.debit || 0},${r.credit || 0},${r.balances || 0},${safeCell(r.vrNo || r.vr_no || '')},${safeCell(r.fy || '')}\n`;
    });

    const blob = new Blob(["\uFEFF" + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `PM_Cashier_Book_${getMMTDateString()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) {
    showToast("ERROR", "CSV Export မအောင်မြင်ပါ။");
  } finally {
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

// ==============================================================================
// 💡 6. RECONCILIATION AUDIT CONTROLLER
// ==============================================================================

async function loadSpmmsReconciliationData(isSilent = false, forceRefresh = false) {
  try {
    if (!isSilent && typeof toggleLoading === 'function') toggleLoading(true);

    const res = await callApi('getSpmmsReconciliation', { forceRefresh: forceRefresh }, 'GET');
    if (res && res.success) {
      const data = res.data;
      gLoadedTabs.reconcile = true;

      document.getElementById('rec-total-virtual').textContent = `${Number(data.totalVirtual).toLocaleString('en-US', { minimumFractionDigits: 2 })} MMK`;
      document.getElementById('rec-total-physical').textContent = `${Number(data.totalPhysicalCash).toLocaleString('en-US', { minimumFractionDigits: 2 })} MMK`;
      document.getElementById('rec-finance-cash').textContent = `${Number(data.totalFinance).toLocaleString('en-US')} MMK`;
      document.getElementById('rec-cashier-cash').textContent = `${Number(data.totalCashier).toLocaleString('en-US')} MMK`;
      document.getElementById('rec-variance').textContent = `${Number(Math.abs(data.variance)).toLocaleString('en-US', { minimumFractionDigits: 2 })} MMK`;

      document.getElementById('rec-eq-virtual').textContent = `${Number(data.totalVirtual).toLocaleString('en-US')} MMK`;
      document.getElementById('rec-eq-finance').textContent = `${Number(data.totalFinance).toLocaleString('en-US')} MMK`;
      document.getElementById('rec-eq-cashier').textContent = `${Number(data.totalCashier).toLocaleString('en-US')} MMK`;

      const badge = document.getElementById('rec-status-badge');
      const verdict = document.getElementById('rec-eq-verdict');
      const desc = document.getElementById('rec-status-desc');

      if (data.isMatched) {
        badge.className = "px-2 py-0.5 rounded text-[10px] font-black bg-emerald-500/10 text-emerald-400 border border-emerald-500/20";
        badge.textContent = "MATCHED";
        verdict.className = "text-xs font-mono font-black text-emerald-400 uppercase";
        verdict.textContent = "100% Balanced";
        desc.className = "text-[11px] text-emerald-400";
        desc.textContent = "စာရင်းနှင့် လက်ကျန်ငွေသား အတိအကျ ကိုက်ညီနေပါသည်။";
      } else {
        badge.className = "px-2 py-0.5 rounded text-[10px] font-black bg-rose-500/10 text-rose-400 border border-rose-500/20 animate-pulse";
        badge.textContent = "UNMATCHED";
        verdict.className = "text-xs font-mono font-black text-rose-400 uppercase";
        verdict.textContent = "Imbalanced!";
        desc.className = "text-[11px] text-rose-400";
        desc.textContent = "သတိပြုရန်! စာရင်းနှင့် ငွေသား ကိုက်ညီမှု မရှိပါ။";
      }
    }
  } catch (err) {
    console.error("Reconciliation Error:", err);
  } finally {
    if (!isSilent && typeof toggleLoading === 'function') toggleLoading(false);
  }
}

// ==============================================================================
// 💡 7. STATEMENT TIMELINE MODAL (SERVER-SIDE PAGINATION)
// ==============================================================================

async function openStudentStatementModal(studentId) {
  if (!studentId) return;
  gStmtStudentId = studentId;
  gStmtPage = 1;

  const fromEl = document.getElementById('stm-stmt-date-from');
  const toEl = document.getElementById('stm-stmt-date-to');
  if (fromEl) fromEl.value = '';
  if (toEl) toEl.value = '';

  document.getElementById('stm-statement-modal')?.classList.remove('hidden');
  await loadStudentStatementData();
}

async function loadStudentStatementData() {
  if (!gStmtStudentId) return;

  const dateFrom = document.getElementById('stm-stmt-date-from')?.value || '';
  const dateTo = document.getElementById('stm-stmt-date-to')?.value || '';
  const nameEl = document.getElementById('stm-stmt-student-name');
  const infoEl = document.getElementById('stm-stmt-student-info');

  try {
    if (typeof toggleLoading === 'function') toggleLoading(true);

    const res = await callApi('getStudentMoneyData', {
      studentId: parseInt(gStmtStudentId, 10),
      searchVal: '',
      page: gStmtPage,
      limit: gStmtLimit,
      dateFrom,
      dateTo,
      forceRefresh: true
    }, 'GET');

    if (res && res.success) {
      const records = res.data || [];
      gStmtTotalRows = res.totalRows || 0;

      if (records.length > 0) {
        const firstRow = records[0];
        if (nameEl) nameEl.textContent = `${firstRow.fyidName || firstRow.fyid || 'Student'} - Pocket Money Statement`;
        if (infoEl) infoEl.textContent = `FY: ${firstRow.fy || '-'} | Class: ${firstRow.class || '-'} | ID: ${firstRow.studentId || gStmtStudentId}`;
      } else {
        const currentFy = (typeof window.getCurrentAcademicYear === 'function') ? window.getCurrentAcademicYear() : '2026-2027';
        const cacheList = gStudentCacheForMoney[currentFy] || [];
        const cachedStu = cacheList.find(s => parseInt(s.studentId || s.student_id || s.id, 10) === parseInt(gStmtStudentId, 10));

        if (cachedStu) {
          const cleanFyid = typeof window.sanitizeFyidStr === 'function' ? window.sanitizeFyidStr(cachedStu.fyid) : (cachedStu.fyid || '');
          if (nameEl) nameEl.textContent = `[${cleanFyid}] ${cachedStu.name || 'Student'} - Pocket Money Statement`;
          if (infoEl) infoEl.textContent = `FY: ${currentFy} | Class: ${cachedStu.class || '-'} | ID: ${gStmtStudentId}`;
        } else if (nameEl && !nameEl.textContent.includes('Statement')) {
          if (nameEl) nameEl.textContent = `Student ID: ${gStmtStudentId} - Pocket Money Statement`;
          if (infoEl) infoEl.textContent = `FY: ${currentFy} | ID: ${gStmtStudentId}`;
        }
      }

      const stats = res.stats || {};
      const depEl = document.getElementById('stm-stmt-total-deposit');
      const withEl = document.getElementById('stm-stmt-total-withdraw');
      const balEl = document.getElementById('stm-stmt-current-balance');

      if (depEl) depEl.textContent = `${Number(stats.totalIncome || 0).toLocaleString('en-US')} MMK`;
      if (withEl) withEl.textContent = `${Number(stats.totalExpense || 0).toLocaleString('en-US')} MMK`;
      if (balEl) balEl.textContent = `${Number(stats.balance || 0).toLocaleString('en-US')} MMK`;

      const tbody = document.getElementById('stm-stmt-table-body');
      if (tbody) {
        tbody.innerHTML = '';
        if (records.length === 0) {
          tbody.innerHTML = `
            <tr>
              <td colspan="7" class="text-center py-8 text-slate-500 font-bold">
                <i class="fa-solid fa-calendar-xmark text-slate-600 text-base mb-1 block"></i>
                ရွေးချယ်ထားသော ရက်အတွင်း မှတ်တမ်း မရှိပါ။
              </td>
            </tr>
          `;
        } else {
          let rowsHtml = '';
          records.forEach((r, idx) => {
            const displayNo = gStmtTotalRows - ((gStmtPage - 1) * gStmtLimit + idx);
            const balStr = Number(r.balances || 0).toLocaleString('en-US', { minimumFractionDigits: 2 });
            const deb = Number(r.debit || 0);
            const cred = Number(r.credit || 0);

            rowsHtml += `
              <tr class="hover:bg-slate-800/30 text-xs border-b border-slate-800/30 transition-colors">
                <td class="text-center font-mono py-2.5 px-3 font-bold text-slate-400">${displayNo}</td>
                <td class="font-mono py-2.5 px-3 text-slate-300">${esc(r.date)}</td>
                <td class="py-2.5 px-3 font-semibold text-slate-300">${esc(r.method || 'Cash')}</td>
                <td class="text-right font-mono font-bold text-emerald-400 py-2.5 px-3">${deb > 0 ? deb.toLocaleString('en-US') : '-'}</td>
                <td class="text-right font-mono font-bold text-rose-400 py-2.5 px-3">${cred > 0 ? cred.toLocaleString('en-US') : '-'}</td>
                <td class="text-right font-mono font-bold text-indigo-400 py-2.5 px-3">${balStr}</td>
                <td class="py-2.5 px-3 text-slate-400 truncate max-w-xs" title="${esc(r.remark)}">${esc(r.remark || '-')}</td>
              </tr>
            `;
          });
          tbody.innerHTML = rowsHtml;
        }
      }

      updateStmtPaginationControls();
    }
  } catch (err) {
    console.error("Statement Load Error:", err);
    if (typeof showToast === 'function') {
      showToast("ERROR", "Statement စာရင်း ဆွဲယူရာတွင် အမှားဖြစ်ပေါ်ခဲ့သည်: " + err.message);
    }
  } finally {
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

function updateStmtPaginationControls() {
  const start = (gStmtPage - 1) * gStmtLimit + 1;
  const end = Math.min(start + gStmtLimit - 1, gStmtTotalRows);
  const infoEl = document.getElementById('stm-stmt-pagination-info');
  if (infoEl) infoEl.textContent = gStmtTotalRows === 0 ? "Showing 0 entries" : `Showing ${start} to ${end} of ${gStmtTotalRows} entries`;

  const prevBtn = document.getElementById('stm-stmt-btn-prev');
  const nextBtn = document.getElementById('stm-stmt-btn-next');
  if (prevBtn) prevBtn.disabled = (gStmtPage <= 1);
  if (nextBtn) nextBtn.disabled = (end >= gStmtTotalRows);
}

function changeStmtPage(delta) { gStmtPage = Math.max(1, gStmtPage + delta); loadStudentStatementData(); }
function onStmtDateFilterChange() { gStmtPage = 1; loadStudentStatementData(); }
function clearStmtDateFilter() {
  const f = document.getElementById('stm-stmt-date-from');
  const t = document.getElementById('stm-stmt-date-to');
  if (f) f.value = '';
  if (t) t.value = '';
  gStmtPage = 1;
  loadStudentStatementData();
}
function closeStudentStatementModal() { document.getElementById('stm-statement-modal')?.classList.add('hidden'); }

// ==============================================================================
// 💡 8. PRINT VOUCHER ENGINE (A4 DUAL COPIES WITH CUT LINE)
// ==============================================================================

function printRowTransferVoucher(uniqueId, source) {
  let row = null;
  let isFromFinance = false;

  if (source === 'main') {
    row = gStudentMoneyHistoryData.find(r => r.uniqueId === uniqueId);
    isFromFinance = row?.fyid === 'TRANSFER';
  } else {
    row = gPmCashierBookData.find(r => r.uniqueId === uniqueId);
    isFromFinance = row?.category === 'Float Receive';
  }

  if (!row) return showToast("ERROR", "ပြေစာထုတ်ရန် အချက်အလက် မတွေ့ပါ။");

  const amount = (row.credit > 0 ? row.credit : row.debit) || 0;
  const vrNo = row.vrNo || row.vr_no || ('TRF-' + String(row.date || '').replace(/-/g, '') + '-' + (row.no || '01'));
  const dateStr = row.date || getMMTDateString();
  const respPerson = row.responsibility_person || (row.remark?.includes('Cashier 2') ? 'Cashier 2' : 'Cashier 1');
  const method = row.method || 'Cash';
  const remark = row.remark || row.description || 'Internal Cash Transfer';
  const fyStr = row.fy || (typeof window.getCurrentAcademicYear === 'function' ? window.getCurrentAcademicYear() : '2026-2027');

  const topCopyTitle = isFromFinance ? "FINANCE COPY (ဗဟိုဘဏ္ဍာသိမ်းဆည်းရန်ပြေစာ)" : "FINANCE COPY (ဗဟိုဘဏ္ဍာလက်ခံပြေစာ)";
  const btmCopyTitle = isFromFinance ? "CASHIER COPY (ငွေကိုင်လက်ခံပြေစာ)" : "CASHIER COPY (ငွေကိုင်သိမ်းဆည်းရန်ပြေစာ)";
  const senderRole = isFromFinance ? "Finance Vault (ဗဟိုဘဏ္ဍာ)" : `${respPerson} (မုန့်ဖိုးငွေကိုင်)`;
  const receiverRole = isFromFinance ? `${respPerson} (မုန့်ဖိုးငွေကိုင်)` : "Finance Vault (ဗဟိုဘဏ္ဍာ)";

  const renderSingleSlip = (copyTitle) => `
    <div style="border: 1.5px solid #1e293b; border-radius: 6px; padding: 18px 24px; background: #fff; color: #0f172a; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; box-sizing: border-box;">
      <div style="text-align: center; border-bottom: 1.5px solid #0f172a; padding-bottom: 6px; margin-bottom: 12px;">
        <h2 style="margin: 0; font-size: 15px; font-weight: 900; letter-spacing: 0.5px; text-transform: uppercase;">GOLDEN ERP FINANCIAL MANAGEMENT SYSTEM</h2>
        <p style="margin: 3px 0 0 0; font-size: 11px; font-weight: 800; color: #334155; text-decoration: underline;">${copyTitle}</p>
      </div>

      <table style="width: 100%; font-size: 11px; margin-bottom: 10px; border-collapse: collapse;">
        <tr>
          <td style="padding: 2px 0; width: 60%;"><strong>လွှဲပြောင်းပေးသူ :</strong> ${senderRole}</td>
          <td style="padding: 2px 0; text-align: right;"><strong>Date :</strong> ${dateStr}</td>
        </tr>
        <tr>
          <td style="padding: 2px 0;"><strong>လက်ခံရရှိသူ :</strong> ${receiverRole}</td>
          <td style="padding: 2px 0; text-align: right;"><strong>Voucher No :</strong> ${vrNo}</td>
        </tr>
        <tr>
          <td style="padding: 2px 0;"><strong>အမျိုးအစား :</strong> ${isFromFinance ? 'အရင်းငွေလွှဲပြောင်းခြင်း (Float Receive)' : 'လက်ကျန်ငွေပြန်အပ်နှံခြင်း (Return Cash)'}</td>
          <td style="padding: 2px 0; text-align: right;"><strong>FY :</strong> ${fyStr}</td>
        </tr>
      </table>

      <table style="width: 100%; border-collapse: collapse; font-size: 11px; margin-bottom: 10px; border: 1px solid #334155;">
        <thead>
          <tr style="background-color: #f1f5f9; text-align: center; font-weight: 800; border-bottom: 1px solid #334155;">
            <th style="border: 1px solid #334155; padding: 6px; width: 40px;">NO</th>
            <th style="border: 1px solid #334155; padding: 6px; text-align: left;">DESCRIPTION (အကြောင်းအရာ)</th>
            <th style="border: 1px solid #334155; padding: 6px; width: 90px;">METHOD</th>
            <th style="border: 1px solid #334155; padding: 6px; width: 130px; text-align: right;">AMOUNT (ကျပ်)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style="border: 1px solid #334155; padding: 8px 6px; text-align: center; font-family: monospace;">1</td>
            <td style="border: 1px solid #334155; padding: 8px 6px;">${remark}</td>
            <td style="border: 1px solid #334155; padding: 8px 6px; text-align: center;">${method}</td>
            <td style="border: 1px solid #334155; padding: 8px 6px; text-align: right; font-family: monospace; font-weight: 800;">${Number(amount).toLocaleString('en-US')} MMK</td>
          </tr>
          <tr style="font-weight: 900; background: #fafafa;">
            <td colspan="3" style="border: 1px solid #334155; padding: 6px; text-align: right;">Total (စုစုပေါင်း) :</td>
            <td style="border: 1px solid #334155; padding: 6px; text-align: right; font-family: monospace; font-size: 12px;">${Number(amount).toLocaleString('en-US')} MMK</td>
          </tr>
        </tbody>
      </table>

      <table style="width: 100%; font-size: 10px; font-weight: 800; margin-top: 35px; text-align: center;">
        <tr>
          <td style="width: 45%;">
            <div style="border-top: 1.5px dashed #475569; width: 85%; margin: 0 auto 4px auto;"></div>
            Received By (ငွေလက်ခံသူ)
          </td>
          <td style="width: 10%;"></td>
          <td style="width: 45%;">
            <div style="border-top: 1.5px dashed #475569; width: 85%; margin: 0 auto 4px auto;"></div>
            Handed Over By (ငွေလွှဲပေးသူ)
          </td>
        </tr>
      </table>
    </div>
  `;

  const fullPrintHtml = `
    <!DOCTYPE html>
    <html>
    <head>
      <title>Print Transfer Voucher - ${vrNo}</title>
      <style>
        @page { size: A4 portrait; margin: 10mm 12mm; }
        body { margin: 0; padding: 0; font-family: sans-serif; background: #fff; }
        .cut-line { text-align: center; font-size: 10px; color: #64748b; font-family: monospace; margin: 12px 0; letter-spacing: 2px; }
      </style>
    </head>
    <body>
      ${renderSingleSlip(topCopyTitle)}
      <div class="cut-line">✂ - - - - - - - - - - - - - - - - - - - - - Cut Here - - - - - - - - - - - - - - - - - - - - - ✂</div>
      ${renderSingleSlip(btmCopyTitle)}
    </body>
    </html>
  `;

  const printWindow = window.open('', '_blank', 'width=850,height=950');
  if (!printWindow) return showToast("ERROR", "Browser မှ Pop-up ပိတ်ထားသဖြင့် Print Window မဖွင့်နိုင်ပါ။");

  printWindow.document.write(fullPrintHtml);
  printWindow.document.close();
  setTimeout(() => { printWindow.focus(); printWindow.print(); printWindow.close(); }, 400);
}

// ==============================================================================
// 💡 9. HIGH-CONTRAST TOAST NOTIFICATION (SCREEN CENTER)
// ==============================================================================

window.showToast = function (type, message) {
  const oldToast = document.getElementById('global-center-toast-wrapper');
  if (oldToast) oldToast.remove();

  const wrapper = document.createElement('div');
  wrapper.id = 'global-center-toast-wrapper';
  wrapper.className = 'fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-[999999] pointer-events-none flex flex-col items-center justify-center w-full max-w-md px-4';

  const isSuccess = (String(type).toUpperCase() === 'SUCCESS');
  const toast = document.createElement('div');
  toast.className = `pointer-events-auto flex items-center gap-4 px-6 py-4 rounded-2xl shadow-2xl border-2 backdrop-blur-xl transition-all duration-300 transform scale-90 opacity-0 ${isSuccess
    ? 'bg-[#061e18]/95 border-emerald-400 text-white shadow-[0_0_50px_rgba(16,185,129,0.4)] ring-4 ring-emerald-500/20'
    : 'bg-[#2a080c]/95 border-rose-500 text-white shadow-[0_0_50px_rgba(244,63,94,0.4)] ring-4 ring-rose-500/20'
    }`;

  const iconHtml = isSuccess
    ? '<div class="p-3 rounded-xl bg-emerald-500/20 text-emerald-400 border border-emerald-400/30 text-2xl shrink-0"><i class="fa-solid fa-circle-check"></i></div>'
    : '<div class="p-3 rounded-xl bg-rose-500/20 text-rose-400 border border-rose-500/30 text-2xl shrink-0 animate-bounce"><i class="fa-solid fa-triangle-exclamation"></i></div>';

  const titleText = isSuccess ? 'ACTION SUCCESSFUL' : 'ACTION DENIED / ERROR';
  const titleColor = isSuccess ? 'text-emerald-400' : 'text-rose-400';

  toast.innerHTML = `
    ${iconHtml}
    <div class="flex-1 min-w-0 pr-2">
      <span class="block uppercase text-[10px] tracking-widest font-black ${titleColor} mb-0.5">${titleText}</span>
      <p class="text-xs font-bold text-slate-100 leading-snug break-words">${esc(message)}</p>
    </div>
    <button onclick="dismissCenterToast()" class="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-white/10 transition shrink-0">
      <i class="fa-solid fa-xmark text-sm"></i>
    </button>
  `;

  wrapper.appendChild(toast);
  document.body.appendChild(wrapper);

  requestAnimationFrame(() => {
    toast.classList.remove('scale-90', 'opacity-0');
    toast.classList.add('scale-100', 'opacity-100');
  });

  window.toastDismissTimer = setTimeout(dismissCenterToast, 3500);
};

window.dismissCenterToast = function () {
  clearTimeout(window.toastDismissTimer);
  const wrapper = document.getElementById('global-center-toast-wrapper');
  if (!wrapper) return;
  const toast = wrapper.firstElementChild;
  if (toast) {
    toast.classList.remove('scale-100', 'opacity-100');
    toast.classList.add('scale-90', 'opacity-0');
  }
  setTimeout(() => wrapper.remove(), 250);
};

// 🎯 Backward-Compatible Settlement Modal Redirect
function openAdminSettlementModal(dateInput) {
  switchStudentMoneySubTab('settlement');
  if (dateInput && typeof selectAdminSettlementDate === 'function') {
    selectAdminSettlementDate(dateInput);
  }
}

function closeAdminSettlementModal() {
  closeSettlementActionModal();
  switchStudentMoneySubTab('settlement');
}

// ==============================================================================
// 💡 10. EDIT ENTRY CONTROLLERS (STUDENT MONEY & PM CASHIER)
// ==============================================================================

function editStudentMoneyEntry(uniqueId) {
  if (gIsDepositorsView) return;
  const row = gStudentMoneyHistoryData.find(r => r.uniqueId === uniqueId);
  if (!row) return showToast("ERROR", "မူရင်း အချက်အလက် ရှာမတွေ့ပါ။");

  openAddModalStudentMoney();

  // Save original context for edit-safe overdraft & cashier reload logic
  gEditingStmOriginalCredit = Number(row.credit || 0);
  gEditingStmOriginalStudentId = Number(row.studentId || 0);
  gEditingStmWasTransfer = !row.studentId || row.fyid === 'TRANSFER';

  const titleEl = document.getElementById('stm-form-title');
  if (titleEl) titleEl.textContent = "Edit Student Money / Transfer";

  document.getElementById('stm-uniqueId').value = row.uniqueId || '';
  document.getElementById('stm-date').value = row.date || getMMTDateString();

  const fySelect = document.getElementById('stm-fy');
  if (fySelect && row.fy) {
    const cleanRowFy = String(row.fy).replace(/^FY\s*/i, '');
    if (!Array.from(fySelect.options).some(opt => opt.value === cleanRowFy)) {
      const opt = document.createElement('option');
      opt.value = cleanRowFy;
      opt.textContent = cleanRowFy;
      fySelect.appendChild(opt);
    }
    fySelect.value = cleanRowFy;
  }

  if (row.studentId) {
    document.getElementById('stm-entry-type').value = (row.credit > 0) ? 'Withdraw' : 'Deposit';
    document.getElementById('stm-id-search').value = row.studentId;
    onStudentIdOrFYChangeMoney();
  } else {
    document.getElementById('stm-entry-type').value = 'Transfer to PM Cashier';
    const respSelect = document.getElementById('stm-responsibility-person');
    if (respSelect) {
      const hint = `${row.fyidName || ''} ${row.remark || ''}`;
      respSelect.value = hint.includes('Cashier 2') ? 'Cashier 2' : 'Cashier 1';
    }
  }

  onStudentMoneyEntryTypeChange();
  document.getElementById('stm-method').value = row.method || 'Cash';
  document.getElementById('stm-debit').value = row.debit || 0;
  document.getElementById('stm-credit').value = row.credit || 0;
  document.getElementById('stm-remark').value = row.remark || '';
}

function editPmCashierBookEntry(uniqueId) {
  const row = gPmCashierBookData.find(r => r.uniqueId === uniqueId);
  if (!row) return showToast("ERROR", "မူရင်း အချက်အလက် ရှာမတွေ့ပါ။");

  openAddModalPmCashierBook();
  gEditingPmOriginalCredit = Number(row.credit || 0);

  document.getElementById('pm-cashier-uniqueId').value = row.uniqueId || '';
  document.getElementById('pm-cashier-date').value = row.date || getMMTDateString();
  document.getElementById('pm-cashier-category').value = row.category || 'PM Withdraw';
  onPmCashierCategoryChange();

  const respSelect = document.getElementById('pm-cashier-responsibility-person');
  if (respSelect && row.responsibility_person) {
    respSelect.value = row.responsibility_person;
  }

  if (row.category === 'PM Withdraw') {
    const match = String(row.description || '').match(/(?:STU-|ID\s*[-:\s]*)0*(\d+)/i);
    if (match) {
      document.getElementById('pm-student-id-search').value = parseInt(match[1], 10);
      onPmStudentLookup();
    }
  }

  document.getElementById('pm-cashier-method').value = row.method || 'Cash';
  document.getElementById('pm-cashier-credit').value = row.credit || row.debit || 0;
  document.getElementById('pm-cashier-description').value = row.description || '';
}

// ==============================================================================
// 💡 GLOBAL EXPORTS (CLEAN & NON-DUPLICATE)
// ==============================================================================
window.switchStudentMoneySubTab = switchStudentMoneySubTab;
window.loadStudentMoneyData = loadStudentMoneyData;
window.toggleDepositorsViewStudentMoney = toggleDepositorsViewStudentMoney;
window.onSearchInputStudentMoney = onSearchInputStudentMoney;
window.clearDateFilterStudentMoney = clearDateFilterStudentMoney;
window.changePageStudentMoney = changePageStudentMoney;
window.openAddModalStudentMoney = openAddModalStudentMoney;
window.closeStudentMoneyModal = closeStudentMoneyModal;
window.onStudentMoneyEntryTypeChange = onStudentMoneyEntryTypeChange;
window.onStudentIdOrFYChangeMoney = onStudentIdOrFYChangeMoney;
window.saveStudentMoneyForm = saveStudentMoneyForm;
window.editStudentMoneyEntry = editStudentMoneyEntry;
window.deleteStudentMoneyEntry = deleteStudentMoneyEntry;
window.exportToCSVStudentMoney = exportToCSVStudentMoney;

window.loadCanteenBookData = loadCanteenBookData;
window.onSearchInputCanteenBook = onSearchInputCanteenBook;
window.clearDateFilterCanteenBook = clearDateFilterCanteenBook;
window.changePageCanteenBook = changePageCanteenBook;
window.setFilterCanteenToday = setFilterCanteenToday;
window.deleteCanteenBookEntry = deleteCanteenBookEntry;
window.exportToCSVCanteenBook = exportToCSVCanteenBook;

window.loadPmCashierBookData = loadPmCashierBookData;
window.onSearchInputPmCashierBook = onSearchInputPmCashierBook;
window.clearDateFilterPmCashierBook = clearDateFilterPmCashierBook;
window.changePagePmCashierBook = changePagePmCashierBook;
window.onPmCashierFilterChange = onPmCashierFilterChange;
window.openAddModalPmCashierBook = openAddModalPmCashierBook;
window.closePmCashierBookModal = closePmCashierBookModal;
window.onPmCashierCategoryChange = onPmCashierCategoryChange;
window.onPmStudentLookup = onPmStudentLookup;
window.savePmCashierBookForm = savePmCashierBookForm;
window.editPmCashierBookEntry = editPmCashierBookEntry;
window.deletePmCashierBookEntry = deletePmCashierBookEntry;
window.exportToCSVPmCashierBook = exportToCSVPmCashierBook;

window.loadSpmmsReconciliationData = loadSpmmsReconciliationData;
window.openStudentStatementModal = openStudentStatementModal;
window.closeStudentStatementModal = closeStudentStatementModal;
window.changeStmtPage = changeStmtPage;
window.onStmtDateFilterChange = onStmtDateFilterChange;
window.clearStmtDateFilter = clearStmtDateFilter;

window.onDebitInputStudentMoney = onDebitInputStudentMoney;
window.onCreditInputStudentMoney = onCreditInputStudentMoney;

window.printRowTransferVoucher = printRowTransferVoucher;

window.openAdminSettlementModal = openAdminSettlementModal;
window.closeAdminSettlementModal = closeAdminSettlementModal;
window.loadAdminSettlementDailyStats = loadAdminSettlementDailyStats;
window.selectAdminSettlementDate = selectAdminSettlementDate;
window.submitAdminSettlement = submitAdminSettlement;
window.printCanteenSettlementVoucher = printCanteenSettlementVoucher;
window.loadAdminSettlementHistory = loadAdminSettlementHistory;
window.onSearchInputSettlement = onSearchInputSettlement;
window.clearDateFilterSettlement = clearDateFilterSettlement;
window.changePageSettlement = changePageSettlement;
window.exportToCSVSettlements = exportToCSVSettlements;

window.openSettlementActionModal = openSettlementActionModal;
window.closeSettlementActionModal = closeSettlementActionModal;

window.onFyFilterChangeStudentMoney = onFyFilterChangeStudentMoney;
window.onFyFilterChangePmCashier = onFyFilterChangePmCashier;
window.setQuickDateStudentMoney = setQuickDateStudentMoney;
window.toggleCustomDatePopoverStudentMoney = toggleCustomDatePopoverStudentMoney;
window.onCustomDateChangeStudentMoney = onCustomDateChangeStudentMoney;
window.setQuickDateSettlement = setQuickDateSettlement;
window.toggleCustomDatePopoverSettlement = toggleCustomDatePopoverSettlement;
window.onCustomDateChangeSettlement = onCustomDateChangeSettlement;
window.setQuickDatePmCashier = setQuickDatePmCashier;
window.toggleCustomDatePopoverPmCashier = toggleCustomDatePopoverPmCashier;
window.onCustomDateChangePmCashier = onCustomDateChangePmCashier;