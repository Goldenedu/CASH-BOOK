/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - SPMMS FRONTEND CONTROLLER (ENTERPRISE V9.7 FULL EDITION)
 * File: js/student-money.js (Location: cashbook-frontend/js/student-money.js)
 * 
 * 💡 Features:
 *   1. 🕒 STRICT MMT (UTC+06:30) TIMEZONE: Complete fix for midnight 1-day offset
 *   2. 🎯 WALLET BALANCE FILTER: Instant filtering for students with remaining wallet balance (> 0)
 *   3. 🌙 RETROSPECTIVE SETTLEMENT RADAR: Smart clearing of past/unsettled canteen shifts
 *   4. ⚡ QUOTA-SHIELD: True Server-Side 20-Row Pagination for Main, Statement & Settlement Views
 *   5. ⚖️ CLEAN INTER-DEPARTMENT RECEIVABLE: Cash sales do not inflate Canteen Book Balance
 *   6. 🛡️ ZERO-FREEZE VALIDATION: Form validation completes before loading/closing modals
 *   7. 🎯 HIGH-CONTRAST CENTER TOAST: Dead-center Z-index 999999 alert notifications
 *   8. 📄 DUAL-SLIP A4 TRANSFER VOUCHER: Clean printable vouchers with cut markers
 *   9. 🔄 INSTANT CACHE & LOOKUP: Client-side student directory cache
 * ==============================================================================
 */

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

// Main Student Money State
var gStudentMoneyHistoryData = [];
var gStudentMoneyPage = 1, gStudentMoneyLimit = 20, gStudentMoneyTotalRows = 0;
var gStudentMoneyStats = {}; // 💡 Memory-backed Stats Cache

// Canteen Book State
var gCanteenBookData = [];
var gCanteenBookFilteredData = [];
var gCanteenPage = 1, gCanteenLimit = 20;

// Canteen Evening Settlement State (20-Row Server Pagination D1 Quota Safe)
var gSettleHistoryData = [];
var gSettlePage = 1, gSettleLimit = 20, gSettleTotalRows = 0;
var settleSearchTimeout = null;

// PM Cashier Book State
var gPmCashierBookData = [];
var gPmCashierBookFilteredData = [];
var gPmCashierPage = 1, gPmCashierLimit = 20;

// Student Statement Modal State
var gStmtStudentId = null;
var gStmtPage = 1, gStmtLimit = 20, gStmtTotalRows = 0;

var gStudentCacheForMoney = {};
var isSubmitting = false;
var searchTimeout = null;

// Safe Escape Helpers
const esc = window.escapeHtml || (s => s ? String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])) : '');
const escAttr = window.escapeJsAttr || (s => s ? String(s).replace(/'/g, "\\'") : '');

// 💡 Tab များ ဒေတာခေါ်ယူပြီးခြင်း ရှိ/မရှိ မှတ်သားထားမည့် State (0 D1 Quota)
var gLoadedTabs = {
  main: false,
  settlement: false,
  cashier: false,
  reconcile: false
};

// ==============================================================================
// 💡 1. MAIN TAB SWITCHER (5 CORE UNIFIED TABS)
// ==============================================================================

/**
 * ==============================================================================
 * 💡 UNIFIED STUDENT MONEY SUB-TAB SWITCHER & SYNCHRONIZER (100% CONFLICT-FREE)
 * ==============================================================================
 */
function syncStudentMoneyTabUI(activeTab) {
  const currentTab = activeTab || gCurrentStudentMoneyTab || 'main';
  const tabs = ['main', 'settlement', 'cashier', 'reconcile'];

  // 🎯 Sidebar ကို လုံးဝ မထိခိုက်စေရန် #view-container အတွင်း၌သာ ကန့်သတ်ရှာဖွေသည်
  const container = document.getElementById('view-container');
  if (!container) return;

  tabs.forEach(t => {
    const isActive = (t === currentTab);
    const baseClass = `stm-tab-${t} stm-sub-tab-btn ca-sub-tab-btn w-full px-2.5 py-2 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 whitespace-nowrap`;
    const stateClass = isActive
      ? "bg-sky-500/10 text-white shadow-sm"
      : "text-slate-400 hover:text-white hover:bg-slate-800/30";

    // View ၄ ခုစလုံးရှိ သက်ဆိုင်ရာ Tab ခလုတ်များကို တစ်ပြိုင်နက်တည်း Active/Inactive ပြောင်းပေးသည်
    const selector = `.stm-tab-${t}, #stm-tab-${t}, [data-stm-tab="${t}"], [onclick*="switchStudentMoneySubTab('${t}')"]`;
    container.querySelectorAll(selector).forEach(btn => {
      btn.className = `${baseClass} ${stateClass}`;
      btn.style.border = isActive ? "1.5px solid #38bdf8" : "none";
    });
  });
}

/**
 * ==============================================================================
 * 💡 UNIFIED STUDENT MONEY SUB-TAB SWITCHER (Zero-Freeze & Instant 0ms Memory Hydration)
 * ==============================================================================
 */
async function switchStudentMoneySubTab(tabName, forceReload = false) {
  gCurrentStudentMoneyTab = tabName || 'main';
  const tabs = ['main', 'settlement', 'cashier', 'reconcile'];

  // 1. View Toggle (Visible / Hidden)
  tabs.forEach(t => {
    const view = document.getElementById(`stm-${t}-view`);
    if (view) view.classList.toggle('hidden', t !== gCurrentStudentMoneyTab);
  });

  // 2. Tab Buttons Styling & Border Synchronization
  syncStudentMoneyTabUI(gCurrentStudentMoneyTab);

  // 3. Dynamic Add Button Visibility Control
  const btnAdd = document.getElementById('stm-btn-add');
  if (btnAdd) {
    if (gCurrentStudentMoneyTab === 'reconcile') {
      btnAdd.classList.add('hidden');
    } else {
      btnAdd.classList.remove('hidden');
    }
  }

  // 4. 🎯 DOM-AWARE INSTANT HYDRATION (ဒုတိယအကြိမ် ဝင်ချိန်တွင် Freeze မဖြစ်စေရန် 0ms Render ပြုလုပ်ခြင်း)
  if (gCurrentStudentMoneyTab === 'main') {
    const tableBody = document.getElementById('stm-table-body');
    const isDomEmpty = !tableBody || tableBody.children.length === 0;

    if (!forceReload && gStudentMoneyHistoryData && gStudentMoneyHistoryData.length > 0) {
      // Memory ထဲတွင် ရှိပြီးသားဖြစ်ပါက DOM ပေါ်သို့ ချက်ချင်း ရေးဆွဲသည် (0ms, 0 D1 Quota)
      if (isDomEmpty) {
        renderTopKPIs(gStudentMoneyStats.totalIncome, gStudentMoneyStats.totalExpense, gStudentMoneyStats.balance, gStudentMoneyStats.activeDepositors || 0);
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

    if (!forceReload && gSettleHistoryData && gSettleHistoryData.length > 0) {
      if (isDomEmpty) renderAdminSettlementHistoryTable();
    } else {
      loadAdminSettlementDailyStats(dateInput);
      await loadAdminSettlementHistory(false, forceReload);
    }
  } else if (gCurrentStudentMoneyTab === 'cashier') {
    const cashierBody = document.getElementById('pm-cashier-table-body');
    const isDomEmpty = !cashierBody || cashierBody.children.length === 0;

    if (!forceReload && gPmCashierBookData && gPmCashierBookData.length > 0) {
      if (isDomEmpty) applyPmCashierBookSearchAndRender();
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

/**
 * 💡 Render Aligned 4-KPI Stats for Student Money (Main Finance)
 */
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

/**
 * 💡 Load Main Student Money Data
 */
async function loadStudentMoneyData(isSilent = false, forceRefresh = false) {
  syncStudentMoneyTabUI(gCurrentStudentMoneyTab || 'main');

  try {
    if (!isSilent && typeof toggleLoading === 'function') toggleLoading(true);

    const searchVal = (document.getElementById('stm-search')?.value || '').trim();
    const dateFrom = document.getElementById('stm-date-from')?.value || '';
    const dateTo = document.getElementById('stm-date-to')?.value || '';

    // 🎯 forceRefresh ကို dynamic ပြောင်းထားသဖြင့် Cache ရှိပါက D1 သို့ မခေါ်ပါ
    const res = await callApi('getStudentMoneyData', {
      page: gStudentMoneyPage,
      limit: gStudentMoneyLimit,
      searchVal,
      dateFrom,
      dateTo,
      forceRefresh: forceRefresh
    }, 'GET');

    if (res && res.success) {
      gStudentMoneyHistoryData = res.data || [];
      gStudentMoneyTotalRows = res.totalRows || 0;
      gStudentMoneyStats = res.stats || {};
      gLoadedTabs.main = true; // Tab Loaded အဖြစ် မှတ်သားသည်

      renderTopKPIs(gStudentMoneyStats.totalIncome, gStudentMoneyStats.totalExpense, gStudentMoneyStats.balance, gStudentMoneyStats.activeDepositors || 0);
      renderStudentMoneyTable();
    }
  } catch (err) {
    console.error("Student Money Load Error:", err);
  } finally {
    if (!isSilent && typeof toggleLoading === 'function') toggleLoading(false);
  }
}

function renderStudentMoneyTable() {
  const tbody = document.getElementById('stm-table-body');
  if (!tbody) return;
  tbody.innerHTML = '';

  if (gStudentMoneyHistoryData.length === 0) {
    tbody.innerHTML = `<tr><td colspan="13" class="text-center py-8 text-slate-500 font-bold">စာရင်း မရှိပါ။</td></tr>`;
    const info = document.getElementById('stm-pagination-info');
    if (info) info.textContent = "Showing 0 entries";
    return;
  }

  gStudentMoneyHistoryData.forEach((row, idx) => {
    const displayNo = Math.floor(parseFloat(row.no || (gStudentMoneyTotalRows - ((gStudentMoneyPage - 1) * gStudentMoneyLimit + idx)))) || 1;
    const isTransfer = row.studentId === null || row.studentId === 0 || row.fyid === 'TRANSFER' || row.fyid === 'RETURN';
    const cleanFyid = typeof window.sanitizeFyidStr === 'function' ? window.sanitizeFyidStr(row.fyid) : (row.fyid || '');

    const isReturn = String(row.fyid || '').toUpperCase() === 'RETURN' || String(row.remark || '').includes('Return') || String(row.class || '').includes('Return');
    const isXferOut = String(row.fyid || '').toUpperCase() === 'TRANSFER' || String(row.remark || '').includes('Transfer') || String(row.class || '').includes('Transfer');

    const balStr = isTransfer
      ? '<span class="text-slate-500 font-mono">-</span>'
      : Number(row.balances || 0).toLocaleString('en-US', { minimumFractionDigits: 2 });

    // 🎯 ၁။ PM Cashier စာရင်း ဟုတ်/မဟုတ် တိကျစွာ စစ်ဆေးခြင်း
    const isPmCashierTx = String(row.remark || '').includes('PM Cashier') ||
      String(row.fyidName || '').includes('PM Cashier') ||
      String(row.class || '').includes('Vault Transfer') ||
      String(row.class || '').includes('Vault Return');

    // 🎯 ၂။ Admin ဖြစ်စေကာမူ PM Cashier စာရင်းဖြစ်ပါက Edit/Delete လုံးဝ ခွင့်မပြုပါ
    const userRole = localStorage.getItem('golden_user_role') || '';
    const isAdmin = (userRole === 'Admin' || userRole === 'Owner' || userRole === 'Finance' || userRole === 'Accountant');

    const canEdit = isAdmin && !isPmCashierTx;
    const canDelete = isAdmin && !isPmCashierTx;

    // 🎯 ၃။ Inline Style ဖြင့် သေချာစွာ မှိန်ချခြင်း (Tailwind CSS သီးသန့် အားမကိုးဘဲ 100% သေချာစေသည်)
    const activeEditStyle = "color: #818cf8; cursor: pointer;";
    const disabledEditStyle = "color: #475569; opacity: 0.2; cursor: not-allowed; pointer-events: none;";

    const activeDelStyle = "color: #fb7185; cursor: pointer;";
    const disabledDelStyle = "color: #475569; opacity: 0.2; cursor: not-allowed; pointer-events: none;";

    tbody.innerHTML += `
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
            
            <!-- 🎯 Edit Button (PM Cashier စာရင်းဆိုပါက မီးခိုးရောင် အမှိန် ဖြစ်နေမည်) -->
            <button onclick="editStudentMoneyEntry('${escAttr(row.uniqueId)}')" 
                    style="${canEdit ? activeEditStyle : disabledEditStyle}" 
                    class="p-1 transition" 
                    title="${isPmCashierTx ? 'PM Cashier စာရင်းအား ဤနေရာမှ ပြင်ခွင့်မရှိပါ' : 'Edit'}"
                    ${canEdit ? '' : 'disabled'}>
              <i class="fa-solid fa-pen-to-square"></i>
            </button>
            
            <!-- 🎯 Delete Button (PM Cashier စာရင်းဆိုပါက မီးခိုးရောင် အမှိန် ဖြစ်နေမည်) -->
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

  const start = (gStudentMoneyPage - 1) * gStudentMoneyLimit + 1;
  const end = Math.min(start + gStudentMoneyLimit - 1, gStudentMoneyTotalRows);
  const info = document.getElementById('stm-pagination-info');
  if (info) info.textContent = gStudentMoneyTotalRows === 0 ? "Showing 0 entries" : `Showing ${start} to ${end} of ${gStudentMoneyTotalRows} entries`;

  const prevBtn = document.getElementById('stm-btn-prev');
  const nextBtn = document.getElementById('stm-btn-next');
  if (prevBtn) prevBtn.disabled = (gStudentMoneyPage <= 1);
  if (nextBtn) nextBtn.disabled = (end >= gStudentMoneyTotalRows);
}

function onSearchInputStudentMoney() {
  clearTimeout(searchTimeout);
  searchTimeout = setTimeout(() => { gStudentMoneyPage = 1; loadStudentMoneyData(true); }, 250);
}

function clearDateFilterStudentMoney() {
  document.getElementById('stm-date-from').value = '';
  document.getElementById('stm-date-to').value = '';
  gStudentMoneyPage = 1;
  loadStudentMoneyData(false);
}

function changePageStudentMoney(delta) {
  gStudentMoneyPage += delta;
  loadStudentMoneyData(false);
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
}

function openAddModalStudentMoney() {
  const form = document.getElementById('student-money-form');
  if (form) form.reset();

  const uid = document.getElementById('stm-uniqueId');
  if (uid) uid.value = '';

  const dateEl = document.getElementById('stm-date');
  if (dateEl) dateEl.value = getMMTDateString(); // 🕒 Strict MMT Today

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
    if (desc) desc.value = "Finance မှ PM Cashier သို့ အရင်းငွေလွှဲပေးခြင်း";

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
 * 💡 Student ID / Academic Year Change Handler
 * Features: 100% Original Parity + Offline Pre-cached Balance Support + Zero D1 Quota Cost
 */
async function onStudentIdOrFYChangeMoney() {
  const fyVal = document.getElementById('stm-fy')?.value || (typeof window.getCurrentAcademicYear === 'function' ? window.getCurrentAcademicYear() : '2026-2027');
  const idVal = document.getElementById('stm-id-search')?.value.trim();

  const fyidShow = document.getElementById('stm-fyid-show');
  const fyidNameShow = document.getElementById('stm-fyidname-show');
  const classEl = document.getElementById('stm-class');
  const liveBadge = document.getElementById('stm-wallet-live-badge');
  const liveAmountEl = document.getElementById('stm-wallet-live-amount');

  // ၁။ ID အလွတ်ဖြစ်ပါက အားလုံးအား မူရင်းအတိုင်း Reset ပြုလုပ်ခြင်း
  if (!idVal) {
    if (fyidShow) fyidShow.value = "";
    if (fyidNameShow) fyidNameShow.value = "";
    if (classEl) classEl.value = "";
    if (liveBadge) liveBadge.classList.add('hidden');
    return;
  }

  const targetIdNum = parseInt(idVal, 10);
  if (isNaN(targetIdNum) || targetIdNum <= 0) return;

  // ၂။ Memory Cache စစ်ဆေးခြင်း + အော့ဖ်လိုင်း Pre-cached LocalStorage ချိတ်ဆက်ခြင်း
  if (!window.gStudentCacheForMoney) window.gStudentCacheForMoney = {};

  if (!gStudentCacheForMoney[fyVal] || gStudentCacheForMoney[fyVal].length === 0) {
    // 📶 အော့ဖ်လိုင်းအတွက် Pre-cache ထားသော LocalStorage မှ အရင်ဆုံး ဖတ်ယူသည် (0 D1 Quota)
    try {
      const localMaster = localStorage.getItem(`golden_master_students_${fyVal}`);
      if (localMaster) {
        gStudentCacheForMoney[fyVal] = JSON.parse(localMaster);
      }
    } catch (e) { }

    // Cache တွင် မရှိသေးဘဲ အွန်လိုင်းဖြစ်နေမှသာ D1 Database သို့ API လှမ်းခေါ်သည်
    if ((!gStudentCacheForMoney[fyVal] || gStudentCacheForMoney[fyVal].length === 0) && navigator.onLine) {
      try {
        const res = await callApi('getStudentData', { fy: fyVal, limit: 5000 }, 'GET');
        if (res && res.success && res.data) {
          gStudentCacheForMoney[fyVal] = res.data;
        }
      } catch (e) { }
    }
  }

  const list = gStudentCacheForMoney[fyVal] || [];
  let matched = list.find(s => parseInt(s.studentId || s.student_id || s.id, 10) === targetIdNum);

  // ၃။ Cache တွင် မတွေ့ရှိပါက အွန်လိုင်းဖြစ်နေလျှင် Single Lookup ထပ်မံလုပ်ဆောင်ခြင်း (မူရင်းအတိုင်း)
  if (!matched && navigator.onLine) {
    try {
      const singleRes = await callApi('lookupStudentById', { studentId: targetIdNum, fy: fyVal }, 'GET');
      if (singleRes && singleRes.success && singleRes.data) {
        matched = singleRes.data;
      }
    } catch (e) { }
  }

  // ၄။ ကျောင်းသားတွေ့ရှိပါက အချက်အလက်များ ဖြည့်သွင်းခြင်း
  if (matched) {
    const actualFyid = typeof window.sanitizeFyidStr === 'function' ? window.sanitizeFyidStr(matched.fyid || '') : (matched.fyid || '');
    const rawName = matched.name || matched.fyidName || '';
    // နာမည်ရှေ့တွင် [ID...] နှစ်ထပ်ကွမ်း မဖြစ်စေရန် သန့်စင်ခြင်း
    const cleanName = rawName.replace(/^(\[[^\]]+\]\s*)+/, '').trim();

    if (fyidShow) fyidShow.value = actualFyid;
    if (fyidNameShow) fyidNameShow.value = cleanName ? `[${actualFyid}] ${cleanName}` : `[${actualFyid}] ${rawName}`;
    if (classEl) classEl.value = matched.class || '';

    // 🎯 ၄.၁။ Offline / Fast Render: Cache ထဲတွင် လက်ကျန်ငွေ ပါရှိပြီးဖြစ်ပါက ချက်ချင်းပြသပေးသည် (0ms)
    if (matched.balance !== undefined && liveBadge && liveAmountEl) {
      liveAmountEl.textContent = `${Number(matched.balance || 0).toLocaleString('en-US')} MMK`;
      liveBadge.classList.remove('hidden');
    }

    // 🎯 ၄.၂။ အွန်လိုင်းဖြစ်နေပါက နောက်ဆုံးရ Real-time Balance ကို D1 မှ လှမ်းယူပြီး Update လုပ်သည် (မူရင်းအတိုင်း)
    if (navigator.onLine) {
      try {
        const sumRes = await callApi('getStudentMoneySummary', {
          fy: fyVal,
          studentId: targetIdNum,
          searchVal: actualFyid
        }, 'GET');

        if (sumRes && sumRes.success && sumRes.data && sumRes.data.length > 0) {
          const studentSum = sumRes.data.find(r => Number(r.studentId) === targetIdNum);
          if (studentSum && liveBadge && liveAmountEl) {
            liveAmountEl.textContent = `${Number(studentSum.netBalance || 0).toLocaleString('en-US')} MMK`;
            liveBadge.classList.remove('hidden');
          }
        } else if (matched.balance === undefined && liveBadge && liveAmountEl) {
          liveAmountEl.textContent = "0 MMK";
          liveBadge.classList.remove('hidden');
        }
      } catch (err) { }
    }
  } else {
    // ၅။ ကျောင်းသား လုံးဝရှာမတွေ့ပါက Not Found အဖြစ် မူရင်းအတိုင်း ပြသခြင်း
    if (fyidShow) fyidShow.value = "Not Found";
    if (fyidNameShow) fyidNameShow.value = "ကျောင်းသား ရှာမတွေ့ပါ";
    if (classEl) classEl.value = "";
    if (liveBadge) liveBadge.classList.add('hidden');
  }
}

// 🎯 ZERO-FREEZE FORM SUBMISSION
async function saveStudentMoneyForm(e) {
  if (e && e.preventDefault) e.preventDefault();
  if (isSubmitting) return;

  const entryTypeSelect = document.getElementById('stm-entry-type');
  const entryType = (entryTypeSelect?.value || 'Deposit').trim();
  let credit = parseFloat(document.getElementById('stm-credit')?.value || 0);
  let debit = parseFloat(document.getElementById('stm-debit')?.value || 0);
  const studentId = parseInt(document.getElementById('stm-id-search')?.value, 10) || 0;

  const isTransfer = entryType.toLowerCase().includes('transfer') || entryType.toLowerCase().includes('အရင်းလွှဲ');

  if (isTransfer) {
    debit = 0;
    if (credit <= 0) return showToast("ERROR", "PM Cashier သို့ လွှဲမည့် Credit ငွေပမာဏ ထည့်သွင်းပါ။");

    // 🎯 Fix: HTML ကတ်ပျောက်သွားသော်လည်း Memory Cache ထဲမှ တိကျသော Vault Cash ကို ရယူစစ်ဆေးသည်
    const availableFinanceCash = Number(gStudentMoneyStats.financeVaultCash || 0);

    if (availableFinanceCash > 0 && credit > availableFinanceCash) {
      return showToast("ERROR", `Finance Vault တွင် လက်ကျန်ငွေသား (${availableFinanceCash.toLocaleString('en-US')} MMK) သာ ရှိသဖြင့် (${credit.toLocaleString('en-US')} MMK) ပိုမိုလွှဲပြောင်း၍ မရပါ!`);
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
      if (credit > liveBal) {
        return showToast("ERROR", `ကျောင်းသားတွင် လက်ရှိမုန့်ဖိုးလက်ကျန် (${liveBal.toLocaleString()} MMK) သာ ရှိသဖြင့် (${credit.toLocaleString()} MMK) ထုတ်ယူခွင့် မပြုပါ!`);
      }
    }
  }

  isSubmitting = true;
  closeStudentMoneyModal();
  if (typeof toggleLoading === 'function') toggleLoading(true);

  const existingUid = document.getElementById('stm-uniqueId')?.value || '';
  const payload = {
    uniqueId: existingUid,
    isUpdate: Boolean(existingUid),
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
      showToast('SUCCESS', isTransfer ? 'PM Cashier သို့ အရင်းငွေလွှဲပြောင်းပြီးပါပြီ။' : 'ကျောင်းသားငွေစာရင်း မှတ်တမ်းတင်ပြီးပါပြီ။');
      loadStudentMoneyData(false);
      loadPmCashierBookData(false);
    } else {
      showToast('ERROR', res?.message || 'သိမ်းဆည်းမှု မအောင်မြင်ပါ။');
    }
  } catch (err) {
    showToast('ERROR', err.message);
  } finally {
    isSubmitting = false;
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

async function deleteStudentMoneyEntry(uniqueId) {
  if (!confirm("ဤစာရင်းအား ဖျက်ပါက ဆက်စပ်နေသော Cashier / Canteen စာရင်းများပါ အလိုအလျောက် ပယ်ဖျက်သွားပါမည်။ သေချာပါသလား?")) return;
  if (typeof toggleLoading === 'function') toggleLoading(true);
  try {
    const res = await callApi('deleteStudentMoneyEntry', { uniqueId });
    if (res && res.success) {
      showToast('SUCCESS', 'စာရင်းအားလုံးမှ ချိတ်ဆက်ဖျက်သိမ်းပြီးပါပြီ။');
      loadStudentMoneyData(false);
      loadPmCashierBookData(false);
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

    // 🎯 စာရင်း ၅,၀၀၀ ထက်ကျော်နေလျှင်ပင် အကုန်ရသည်အထိ Page အလိုက် ဆက်တိုက်ဆွဲယူသည်
    while (true) {
      const res = await callApi('getStudentMoneyData', {
        page,
        limit: chunkSize,
        isExport: true,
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
      if (page === 1) {
        totalRows = res.totalRows || batch.length;
      }
      allRecords = allRecords.concat(batch);

      if (batch.length < chunkSize || allRecords.length >= totalRows) {
        break;
      }
      page++;
    }

    if (allRecords.length === 0) return showToast("ERROR", "ထုတ်ယူရန် စာရင်း မရှိပါ။");

    let csv = "NO,DATE,FY,ID,FYID,NAME,CLASS,METHOD,DEBIT,CREDIT,BALANCES,REMARK\n";
    const safeCell = window.safeCsvCell || (s => `"${String(s || '').replace(/"/g, '""')}"`);
    allRecords.forEach((r, idx) => {
      const cleanId = typeof window.sanitizeFyidStr === 'function' ? window.sanitizeFyidStr(r.fyid) : (r.fyid || '');
      const rowNo = r.no || (idx + 1); // Table ရှိ NO အတိုင်း ထုတ်ပေးမည်
      csv += `${rowNo},${safeCell(r.date || '')},${safeCell(r.fy || '')},${r.studentId || ''},${safeCell(cleanId)},${safeCell(r.fyidName || '')},${safeCell(r.class || '')},${safeCell(r.method || '')},${r.debit || 0},${r.credit || 0},${r.balances || 0},${safeCell(r.remark || '')}\n`;
    });

    const blob = new Blob(["\uFEFF" + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Student_Money_${getMMTDateString()}.csv`;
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

  let todaySales = 0;
  let todayWallet = 0;
  let todayCash = 0;
  const todayStr = getMMTDateString(); // 🕒 Strict MMT Today

  gCanteenBookFilteredData = gCanteenBookData.filter(row => {
    const isPosSale = (row.category === 'POS Sales');
    const d = Number(row.debit || 0);

    if (row.date === todayStr && isPosSale) {
      todaySales += d;
      if (row.method === 'Transfer') {
        todayWallet += d;
      } else {
        todayCash += d;
      }
    }

    if (typeof window.isDateInRange === 'function' && !window.isDateInRange(row.date, fDate, tDate)) return false;
    if (!query) return true;
    return String(row.description || '').toLowerCase().includes(query) || String(row.vrNo || '').toLowerCase().includes(query);
  });

  let filteredSales = 0;
  gCanteenBookFilteredData.forEach(r => {
    if (r.category === 'POS Sales') filteredSales += Number(r.debit || 0);
  });

  // 🎯 Update Aligned 4-KPIs Grid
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
  document.getElementById('canteen-date-from').value = t;
  document.getElementById('canteen-date-to').value = t;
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
    document.getElementById('canteen-pagination-info').textContent = "Showing 0 entries";
    return;
  }

  items.forEach((row, idx) => {
    const displayNo = Math.floor(parseFloat(row.no || (total - (start + idx)))) || 1;
    const balStr = Number(row.balances || 0).toLocaleString('en-US', { minimumFractionDigits: 2 });

    tbody.innerHTML += `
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
  document.getElementById('canteen-pagination-info').textContent = `Showing ${start + 1} to ${Math.min(start + gCanteenLimit, total)} of ${total} entries`;

  const prevBtn = document.getElementById('canteen-btn-prev');
  const nextBtn = document.getElementById('canteen-btn-next');
  if (prevBtn) prevBtn.disabled = (gCanteenPage <= 1);
  if (nextBtn) nextBtn.disabled = (start + gCanteenLimit >= total);
}

function onSearchInputCanteenBook() { clearTimeout(searchTimeout); searchTimeout = setTimeout(applyCanteenBookSearchAndRender, 150); }
function clearDateFilterCanteenBook() { document.getElementById('canteen-date-from').value = ''; document.getElementById('canteen-date-to').value = ''; applyCanteenBookSearchAndRender(); }
function changePageCanteenBook(delta) { gCanteenPage += delta; renderCanteenBookTable(); }

async function deleteCanteenBookEntry(uniqueId) {
  if (!confirm("ဖျက်မည်မှာ သေချာပါသလား?")) return;
  if (typeof toggleLoading === 'function') toggleLoading(true);
  try {
    const res = await callApi('deleteCanteenBookEntry', { uniqueId });
    if (res && res.success) loadCanteenBookData(false);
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
// 💡 4. CANTEEN EVENING SETTLEMENT (NEW TAB 3 - 20-ROW D1 QUOTA PAGINATED)
// ==============================================================================

// 🎯 ရွေးချယ်ထားသော ရက်စွဲအတွက် နေ့စဉ်အရောင်း အကျဉ်းချုပ် ရယူခြင်း[cite: 15]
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

      // 🎯 Fix: HTML ပေါ်ရှိ KPI 4 နှင့် Modal Preview ကတ်များဆီသို့ တန်ဖိုးများ အပြည့်အစုံ ထည့်သွင်းပေးခြင်း
      const elPayoutDisplay = document.getElementById('adm-set-payout-display');
      const elPocketPrev = document.getElementById('adm-set-pocket-preview');
      const elCashPrev = document.getElementById('adm-set-cash-preview');
      if (elPayoutDisplay) elPayoutDisplay.textContent = `${Number(dt.pocketMoneyShare || 0).toLocaleString('en-US')} MMK`;
      if (elPocketPrev) elPocketPrev.textContent = `${Number(dt.pocketMoneyShare || 0).toLocaleString('en-US')} MMK`;
      if (elCashPrev) elCashPrev.textContent = `${Number(dt.cashSalesShare || 0).toLocaleString('en-US')} MMK`;

      // 🌙 Unsettled Past Shift Radar Banner[cite: 15]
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

      // 🔒 CLOSURE & SETTLEMENT INTERLOCK (Border မပါဘဲ လှပစွာ ပြသသည်)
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

// 🎯 Smart Banner မှတစ်ဆင့် ရက်စွဲ ၁ ချက်နှိပ် ရွေးချယ်ခြင်း[cite: 15]
async function selectAdminSettlementDate(date) {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date.trim())) return;
  const target = date.trim();
  const targetDateEl = document.getElementById('adm-settle-date');
  if (targetDateEl) targetDateEl.value = target;
  await loadAdminSettlementDailyStats(target);
}

// 🎯 D1 Quota-Shield: ၂၀ စောင်စီ Paginated Settlement History ဆွဲယူခြင်း[cite: 12, 15]
async function loadAdminSettlementHistory(isSilent = false, forceRefresh = false) {
  try {
    if (!isSilent && typeof toggleLoading === 'function') toggleLoading(true);

    const searchVal = (document.getElementById('settle-history-search')?.value || '').trim();
    const dateFrom = document.getElementById('settle-history-date-from')?.value || '';
    const dateTo = document.getElementById('settle-history-date-to')?.value || '';

    // 🎯 forceRefresh ကို dynamic ပြောင်းထားသဖြင့် Cache ရှိပါက D1 သို့ မခေါ်ပါ
    const res = await callApi('getCanteenSettlements', {
      page: gSettlePage,
      limit: gSettleLimit,
      searchVal,
      dateFrom,
      dateTo,
      forceRefresh: forceRefresh
    }, 'GET');

    const tbody = document.getElementById('adm-settle-history-body');
    if (!tbody) return;
    tbody.innerHTML = '';

    if (res && res.success) {
      gSettleHistoryData = res.data || [];
      gSettleTotalRows = res.totalRows || 0;
      gCanteenSettlementsData = gSettleHistoryData;
      gLoadedTabs.settlement = true; // 🎯 Loaded အဖြစ် သတ်မှတ်သည်

      if (gSettleHistoryData.length === 0) {
        tbody.innerHTML = `<tr><td colspan="9" class="text-center py-6 text-slate-500 font-bold">ရှင်းလင်းပြီး မှတ်တမ်း မရှိသေးပါ။</td></tr>`;
        const info = document.getElementById('settle-pagination-info');
        if (info) info.textContent = "Showing 0 entries";
      } else {
        gSettleHistoryData.forEach((r, idx) => {
          const displayNo = gSettleTotalRows - ((gSettlePage - 1) * gSettleLimit + idx);
          tbody.innerHTML += `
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

        const start = (gSettlePage - 1) * gSettleLimit + 1;
        const end = Math.min(start + gSettleLimit - 1, gSettleTotalRows);
        const info = document.getElementById('settle-pagination-info');
        if (info) info.textContent = gSettleTotalRows === 0 ? "Showing 0 entries" : `Showing ${start} to ${end} of ${gSettleTotalRows} entries`;

        const prevBtn = document.getElementById('settle-btn-prev');
        const nextBtn = document.getElementById('settle-btn-next');
        if (prevBtn) prevBtn.disabled = (gSettlePage <= 1);
        if (nextBtn) nextBtn.disabled = (end >= gSettleTotalRows);
      }
    } else {
      tbody.innerHTML = `<tr><td colspan="9" class="text-center py-6 text-slate-500 font-bold">ရှင်းလင်းပြီး မှတ်တမ်း မရှိသေးပါ။</td></tr>`;
    }
  } catch (err) {
    console.error("Settlement History Load Error:", err);
  } finally {
    if (!isSilent && typeof toggleLoading === 'function') toggleLoading(false);
  }
}

/**
 * 💡 Render Admin Settlement Table from Memory Data (0 D1 Quota, 0ms)
 */
function renderAdminSettlementHistoryTable() {
  const tbody = document.getElementById('adm-settle-history-body');
  if (!tbody) return;
  tbody.innerHTML = '';

  if (!gSettleHistoryData || gSettleHistoryData.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="text-center py-6 text-slate-500 font-bold">ရှင်းလင်းပြီး မှတ်တမ်း မရှိသေးပါ။</td></tr>`;
    const info = document.getElementById('settle-pagination-info');
    if (info) info.textContent = "Showing 0 entries";
    return;
  }

  gSettleHistoryData.forEach((r, idx) => {
    const displayNo = gSettleTotalRows - ((gSettlePage - 1) * gSettleLimit + idx);
    tbody.innerHTML += `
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
    loadAdminSettlementHistory(true);
  }, 250);
}

function clearDateFilterSettlement() {
  const dFrom = document.getElementById('settle-history-date-from');
  const dTo = document.getElementById('settle-history-date-to');
  if (dFrom) dFrom.value = '';
  if (dTo) dTo.value = '';
  gSettlePage = 1;
  loadAdminSettlementHistory(false);
}

function changePageSettlement(delta) {
  gSettlePage += delta;
  loadAdminSettlementHistory(false);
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

/**
 * 💡 Open / Close Evening Settlement Execution Modal
 */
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

// 🎯 Finance မှ Canteen သို့ ငွေထုတ်ပေးရှင်းလင်းမှု အတည်ပြုခြင်း[cite: 12, 15]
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
      closeSettlementActionModal(); // 🎯 အတည်ပြုပြီးပါက Modal အား ချက်ချင်း အလိုအလျောက် ပိတ်ပေးသည်
      await loadAdminSettlementDailyStats(dateVal);
      gSettlePage = 1;
      await loadAdminSettlementHistory(false);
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

// 🖨️ A4 Dual-Copy Settlement Voucher Generator[cite: 12, 15]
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
// 💡 5. PM CASHIER BOOK[cite: 12]
// ==============================================================================
async function loadPmCashierBookData(isSilent = false, forceRefresh = false) {
  try {
    if (!isSilent && typeof toggleLoading === 'function') toggleLoading(true);

    // 🎯 forceRefresh: forceRefresh ဖြင့် ပြင်ဆင်သည်
    const res = await callApi('getPmCashierBookData', { forceRefresh: forceRefresh }, 'GET');
    if (res && res.success) {
      gPmCashierBookData = res.data || [];
      gLoadedTabs.cashier = true; // 🎯 Loaded အဖြစ် သတ်မှတ်သည်

      let totDeb = 0, totCred = 0;
      let c1Deb = 0, c1Cred = 0;
      let c2Deb = 0, c2Cred = 0;

      gPmCashierBookData.forEach(r => {
        const d = Number(r.debit || 0);
        const c = Number(r.credit || 0);
        totDeb += d;
        totCred += c;

        const resp = String(r.responsibility_person || '').trim().toLowerCase();
        if (resp.includes('1') || resp.includes('၁')) {
          c1Deb += d;
          c1Cred += c;
        } else if (resp.includes('2') || resp.includes('၂')) {
          c2Deb += d;
          c2Cred += c;
        }
      });

      const totBal = totDeb - totCred;
      const c1Bal = c1Deb - c1Cred;
      const c2Bal = c2Deb - c2Cred;

      const c1BalEl = document.getElementById('pm-c1-balance');
      const c1InEl = document.getElementById('pm-c1-in');
      const c1OutEl = document.getElementById('pm-c1-out');
      if (c1BalEl) c1BalEl.textContent = `${c1Bal.toLocaleString('en-US')} MMK`;
      if (c1InEl) c1InEl.textContent = c1Deb.toLocaleString('en-US');
      if (c1OutEl) c1OutEl.textContent = c1Cred.toLocaleString('en-US');

      const c2BalEl = document.getElementById('pm-c2-balance');
      const c2InEl = document.getElementById('pm-c2-in');
      const c2OutEl = document.getElementById('pm-c2-out');
      if (c2BalEl) c2BalEl.textContent = `${c2Bal.toLocaleString('en-US')} MMK`;
      if (c2InEl) c2InEl.textContent = c2Deb.toLocaleString('en-US');
      if (c2OutEl) c2OutEl.textContent = c2Cred.toLocaleString('en-US');

      const totHandCashEl = document.getElementById('pm-total-hand-cash');
      const totInEl = document.getElementById('pm-total-in');
      const totOutEl = document.getElementById('pm-total-out');
      if (totHandCashEl) totHandCashEl.textContent = `${totBal.toLocaleString('en-US')} MMK`;
      if (totInEl) totInEl.textContent = totDeb.toLocaleString('en-US');
      if (totOutEl) totOutEl.textContent = totCred.toLocaleString('en-US');

      const entriesEl = document.getElementById('pm-cashier-entries-count');
      if (entriesEl) entriesEl.textContent = Number(gPmCashierBookData.length).toLocaleString('en-US');

      applyPmCashierBookSearchAndRender();
    }
  } catch (err) {
    console.error("PM Cashier Load Error:", err);
  } finally {
    if (!isSilent && typeof toggleLoading === 'function') toggleLoading(false);
  }
}

function applyPmCashierBookSearchAndRender() {
  const query = (document.getElementById('pm-cashier-search')?.value || '').trim().toLowerCase();
  const fDate = document.getElementById('pm-cashier-date-from')?.value || '';
  const tDate = document.getElementById('pm-cashier-date-to')?.value || '';
  const respFilter = document.getElementById('pm-cashier-resp-filter')?.value || '';

  gPmCashierBookFilteredData = gPmCashierBookData.filter(row => {
    if (typeof window.isDateInRange === 'function' && !window.isDateInRange(row.date, fDate, tDate)) return false;
    if (respFilter && row.responsibility_person !== respFilter) return false;
    if (!query) return true;
    return String(row.description || '').toLowerCase().includes(query) ||
      String(row.vrNo || '').toLowerCase().includes(query) ||
      String(row.responsibility_person || '').toLowerCase().includes(query);
  });

  gPmCashierPage = 1;
  renderPmCashierBookTable();
}

function renderPmCashierBookTable() {
  const tbody = document.getElementById('pm-cashier-table-body');
  if (!tbody) return;
  tbody.innerHTML = '';

  const total = gPmCashierBookFilteredData.length;
  const start = (gPmCashierPage - 1) * gPmCashierLimit;
  const items = gPmCashierBookFilteredData.slice(start, start + gPmCashierLimit);

  if (items.length === 0) {
    tbody.innerHTML = `<tr><td colspan="12" class="text-center py-8 text-slate-500 font-bold">စာရင်း မရှိပါ။</td></tr>`;
    const info = document.getElementById('pm-cashier-pagination-info');
    if (info) info.textContent = "Showing 0 entries";
    return;
  }

  items.forEach((row, idx) => {
    const displayNo = Math.floor(parseFloat(row.no || (total - (start + idx)))) || 1;
    const balStr = Number(row.balances || 0).toLocaleString('en-US', { minimumFractionDigits: 2 });
    const isXfer = row.category === 'Float Receive' || row.category === 'Return to Finance';

    // 🎯 Role စစ်ဆေးချက်: PM Cashier ကိုယ်တိုင်မှလွဲ၍ ကျန်သူများ (Admin အပါအဝင်) အားလုံး မှိန်နေမည်
    const userRole = localStorage.getItem('golden_user_role') || '';
    const isOwnerCashier1 = (userRole === 'pm_cashier1' && row.responsibility_person === 'Cashier 1');
    const isOwnerCashier2 = (userRole === 'pm_cashier2' && row.responsibility_person === 'Cashier 2');
    const isOwnerCashier = isOwnerCashier1 || isOwnerCashier2;

    const activeEditStyle = "color: #818cf8; cursor: pointer;";
    const disabledEditStyle = "color: #475569; opacity: 0.2; cursor: not-allowed; pointer-events: none;";

    const activeDelStyle = "color: #fb7185; cursor: pointer;";
    const disabledDelStyle = "color: #475569; opacity: 0.2; cursor: not-allowed; pointer-events: none;";

    tbody.innerHTML += `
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
        <td class="font-mono text-slate-500 py-3 px-2">${esc(row.vrNo || '-')}</td>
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

  const info = document.getElementById('pm-cashier-pagination-info');
  if (info) info.textContent = `Showing ${start + 1} to ${Math.min(start + gPmCashierLimit, total)} of ${total} entries`;

  const prevBtn = document.getElementById('pm-cashier-btn-prev');
  const nextBtn = document.getElementById('pm-cashier-btn-next');
  if (prevBtn) prevBtn.disabled = (gPmCashierPage <= 1);
  if (nextBtn) nextBtn.disabled = (start + gPmCashierLimit >= total);
}

function onSearchInputPmCashierBook() { clearTimeout(searchTimeout); searchTimeout = setTimeout(applyPmCashierBookSearchAndRender, 150); }
function onPmCashierFilterChange() { applyPmCashierBookSearchAndRender(); }
function clearDateFilterPmCashierBook() { document.getElementById('pm-cashier-date-from').value = ''; document.getElementById('pm-cashier-date-to').value = ''; applyPmCashierBookSearchAndRender(); }
function changePagePmCashierBook(delta) { gPmCashierPage += delta; renderPmCashierBookTable(); }

function openAddModalPmCashierBook() {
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
    if (desc) desc.value = "PM Cashier မှ Finance သို့ လက်ကျန်ငွေ ပြန်လည်အပ်နှံခြင်း";
  } else {
    if (stuBox) stuBox.classList.remove('hidden');
    if (desc) desc.value = "";
  }
}

async function onPmStudentLookup() {
  const idVal = document.getElementById('pm-student-id-search')?.value.trim();
  const fyidShow = document.getElementById('pm-student-fyid');
  const nameShow = document.getElementById('pm-student-name');
  const classShow = document.getElementById('pm-student-class');
  const badge = document.getElementById('pm-student-wallet-badge');
  const balEl = document.getElementById('pm-student-wallet-bal');
  const desc = document.getElementById('pm-cashier-description');

  if (!idVal) {
    if (fyidShow) fyidShow.value = '';
    if (nameShow) nameShow.value = '';
    if (classShow) classShow.value = '';
    if (badge) badge.classList.add('hidden');
    return;
  }

  const targetId = parseInt(idVal, 10);
  const fyVal = typeof window.getCurrentAcademicYear === 'function' ? window.getCurrentAcademicYear() : '2026-2027';

  if (!gStudentCacheForMoney[fyVal]) {
    try {
      const res = await callApi('getStudentData', { fy: fyVal, limit: 5000 }, 'GET');
      if (res && res.success) gStudentCacheForMoney[fyVal] = res.data || [];
    } catch (e) { }
  }

  const list = gStudentCacheForMoney[fyVal] || [];
  let matched = list.find(s => parseInt(s.studentId || s.student_id || s.id, 10) === targetId);

  if (!matched) {
    try {
      const singleRes = await callApi('lookupStudentById', { studentId: targetId, fy: fyVal }, 'GET');
      if (singleRes && singleRes.success && singleRes.data) matched = singleRes.data;
    } catch (e) { }
  }

  if (matched) {
    const cleanFyid = typeof window.sanitizeFyidStr === 'function' ? window.sanitizeFyidStr(matched.fyid || '') : (matched.fyid || '');
    const actualName = matched.name || matched.fyidName || '';

    if (fyidShow) fyidShow.value = cleanFyid;
    if (nameShow) nameShow.value = actualName;
    if (classShow) classShow.value = matched.class || '';
    if (desc && !desc.value) desc.value = `[${cleanFyid}] ${actualName} - မုန့်ဖိုးထုတ်ပေးငွေ`;

    try {
      const sumRes = await callApi('getStudentMoneySummary', { fy: fyVal, searchVal: cleanFyid }, 'GET');
      if (sumRes && sumRes.success && sumRes.data && sumRes.data.length > 0) {
        const stu = sumRes.data.find(r => r.studentId === targetId);
        if (stu && balEl && badge) {
          balEl.textContent = `${Number(stu.netBalance || 0).toLocaleString('en-US')} MMK`;
          badge.classList.remove('hidden');
        }
      } else {
        if (balEl && badge) {
          balEl.textContent = "0 MMK";
          badge.classList.remove('hidden');
        }
      }
    } catch (e) { }
  } else {
    if (fyidShow) fyidShow.value = "Not Found";
    if (nameShow) nameShow.value = "ကျောင်းသား ရှာမတွေ့ပါ";
    if (classShow) classShow.value = "";
    if (badge) badge.classList.add('hidden');
  }
}

// 🎯 ZERO-FREEZE PM CASHIER FORM SUBMISSION
async function savePmCashierBookForm(e) {
  if (e && e.preventDefault) e.preventDefault();
  if (isSubmitting) return;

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
  const targetBal = (respPerson === 'Cashier 1') ? c1Bal : c2Bal;

  if (credit > targetBal) {
    return showToast("ERROR", `${respPerson} တွင် လက်ကျန်ငွေ (${targetBal.toLocaleString()} MMK) သာ ရှိသဖြင့် (${credit.toLocaleString()} MMK) ထုတ်ယူ/ပြန်လွှဲခွင့် မပြုပါ!`);
  }

  if (category === 'PM Withdraw') {
    const stuBalText = document.getElementById('pm-student-wallet-bal')?.textContent || '0';
    const stuBal = parseFloat(stuBalText.replace(/[^0-9.-]+/g, "")) || 0;
    if (credit > stuBal) {
      return showToast("ERROR", `ကျောင်းသားတွင် လက်ရှိမုန့်ဖိုးလက်ကျန် (${stuBal.toLocaleString()} MMK) သာ ရှိသဖြင့် (${credit.toLocaleString()} MMK) ထုတ်ပေးခွင့် မပြုပါ!`);
    }
  }

  isSubmitting = true;
  closePmCashierBookModal();
  if (typeof toggleLoading === 'function') toggleLoading(true);

  const payload = {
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
        : 'မုန့်ဖိုးထုတ်ပေးပြီးပါပြီ။');
      loadPmCashierBookData(false);
      loadStudentMoneyData(false);
    } else {
      showToast('ERROR', res?.message || 'သိမ်းဆည်းမှု မအောင်မြင်ပါ။');
    }
  } catch (err) {
    showToast('ERROR', err.message);
  } finally {
    isSubmitting = false;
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
      loadPmCashierBookData(false);
      loadStudentMoneyData(false);
    } else {
      showToast('ERROR', res?.message || 'ဖျက်သိမ်းမှု မအောင်မြင်ပါ။');
    }
  } catch (err) {
    showToast('ERROR', err.message);
  } finally {
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

function exportToCSVPmCashierBook() {
  if (!gPmCashierBookData || gPmCashierBookData.length === 0) return showToast("ERROR", "ထုတ်ယူရန် စာရင်း မရှိပါ။");
  let csv = "NO,DATE,RESPONSIBILITY_PERSON,CATEGORY,DESCRIPTION,METHOD,DEBIT,CREDIT,BALANCES,VR_NO,FY\n";
  const safeCell = window.safeCsvCell || (s => `"${String(s || '').replace(/"/g, '""')}"`);
  gPmCashierBookData.forEach((r, idx) => {
    csv += `${idx + 1},${safeCell(r.date || '')},${safeCell(r.responsibility_person || '')},${safeCell(r.category || '')},${safeCell(r.description || '')},${safeCell(r.method || '')},${r.debit || 0},${r.credit || 0},${r.balances || 0},${safeCell(r.vrNo || '')},${safeCell(r.fy || '')}\n`;
  });
  const blob = new Blob(["\uFEFF" + csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `PM_Cashier_Book_${getMMTDateString()}.csv`;
  a.click();
}

// ==============================================================================
// 💡 6. RECONCILIATION AUDIT CONTROLLER[cite: 12]
// ==============================================================================
async function loadSpmmsReconciliationData(isSilent = false, forceRefresh = false) {
  try {
    // 🎯 isSilent မဟုတ်မှသာ toggleLoading ပြုလုပ်မည်
    if (!isSilent && typeof toggleLoading === 'function') toggleLoading(true);

    const res = await callApi('getSpmmsReconciliation', { forceRefresh: forceRefresh }, 'GET');
    if (res && res.success) {
      const data = res.data;
      gLoadedTabs.reconcile = true; // 🎯 Loaded အဖြစ် သတ်မှတ်သည်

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
// 💡 7. STATEMENT TIMELINE MODAL (SERVER-SIDE PAGINATION)[cite: 12]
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

    // 🎯 studentId အား integer အဖြစ် သီးသန့် ပေးပို့ပြီး searchVal ကို empty string သတ်မှတ်သည်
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

      const periodIncome = Number(stats.totalIncome || 0);
      const periodExpense = Number(stats.totalExpense || 0);
      const allTimeBal = Number(stats.balance || 0);

      if (depEl) depEl.textContent = `${periodIncome.toLocaleString('en-US')} MMK`;
      if (withEl) withEl.textContent = `${periodExpense.toLocaleString('en-US')} MMK`;
      if (balEl) balEl.textContent = `${allTimeBal.toLocaleString('en-US')} MMK`;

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
          const safeEsc = window.escapeHtml || (s => s ? String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])) : '');

          records.forEach((r, idx) => {
            const displayNo = gStmtTotalRows - ((gStmtPage - 1) * gStmtLimit + idx);
            const balStr = Number(r.balances || 0).toLocaleString('en-US', { minimumFractionDigits: 2 });
            const deb = Number(r.debit || 0);
            const cred = Number(r.credit || 0);

            tbody.innerHTML += `
              <tr class="hover:bg-slate-800/30 text-xs border-b border-slate-800/30 transition-colors">
                <td class="text-center font-mono py-2.5 px-3 font-bold text-slate-400">${displayNo}</td>
                <td class="font-mono py-2.5 px-3 text-slate-300">${safeEsc(r.date)}</td>
                <td class="py-2.5 px-3 font-semibold text-slate-300">${safeEsc(r.method || 'Cash')}</td>
                <td class="text-right font-mono font-bold text-emerald-400 py-2.5 px-3">${deb > 0 ? deb.toLocaleString('en-US') : '-'}</td>
                <td class="text-right font-mono font-bold text-rose-400 py-2.5 px-3">${cred > 0 ? cred.toLocaleString('en-US') : '-'}</td>
                <td class="text-right font-mono font-bold text-indigo-400 py-2.5 px-3">${balStr}</td>
                <td class="py-2.5 px-3 text-slate-400 truncate max-w-xs" title="${safeEsc(r.remark)}">${safeEsc(r.remark || '-')}</td>
              </tr>
            `;
          });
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

function changeStmtPage(delta) { gStmtPage += delta; loadStudentStatementData(); }
function onStmtDateFilterChange() { gStmtPage = 1; loadStudentStatementData(); }
function clearStmtDateFilter() {
  document.getElementById('stm-stmt-date-from').value = '';
  document.getElementById('stm-stmt-date-to').value = '';
  gStmtPage = 1;
  loadStudentStatementData();
}
function closeStudentStatementModal() { document.getElementById('stm-statement-modal')?.classList.add('hidden'); }

// ==============================================================================
// 💡 8. PRINT VOUCHER ENGINE (A4 DUAL COPIES WITH CUT LINE)[cite: 12]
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
  const vrNo = row.vrNo || 'TRF-' + String(row.date || '').replace(/-/g, '') + '-' + (row.no || '01');
  const dateStr = row.date || getMMTDateString();
  const respPerson = row.responsibility_person || (row.remark?.includes('Cashier 2') ? 'Cashier 2' : 'Cashier 1');
  const method = row.method || 'Cash';
  const remark = row.remark || row.description || 'Internal Cash Transfer';
  const fyStr = row.fy || window.getCurrentAcademicYear();

  let topCopyTitle = isFromFinance ? "FINANCE COPY (ဗဟိုဘဏ္ဍာသိမ်းဆည်းရန်ပြေစာ)" : "FINANCE COPY (ဗဟိုဘဏ္ဍာလက်ခံပြေစာ)";
  let btmCopyTitle = isFromFinance ? "CASHIER COPY (ငွေကိုင်လက်ခံပြေစာ)" : "CASHIER COPY (ငွေကိုင်သိမ်းဆည်းရန်ပြေစာ)";
  let senderRole = isFromFinance ? "Finance Vault (ဗဟိုဘဏ္ဍာ)" : `${respPerson} (မုန့်ဖိုးငွေကိုင်)`;
  let receiverRole = isFromFinance ? `${respPerson} (မုန့်ဖိုးငွေကိုင်)` : "Finance Vault (ဗဟိုဘဏ္ဍာ)";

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
      <p class="text-xs font-bold text-slate-100 leading-snug break-words">${message}</p>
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

// 🎯 Backward-Compatible Helper: Modal အစား Tab 3 (Settlement) သို့ အလိုအလျောက် ပြောင်းပေးခြင်း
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

/**
 * 💡 EDIT ENTRY: Student Money
 */
function editStudentMoneyEntry(uniqueId) {
  const row = gStudentMoneyHistoryData.find(r => r.uniqueId === uniqueId);
  if (!row) return showToast("ERROR", "မူရင်း အချက်အလက် ရှာမတွေ့ပါ။");

  openAddModalStudentMoney(); // Modal ဖွင့်သည်

  document.getElementById('stm-uniqueId').value = row.uniqueId || '';
  document.getElementById('stm-date').value = row.date || getMMTDateString();

  if (row.studentId) {
    document.getElementById('stm-entry-type').value = (row.credit > 0) ? 'Withdraw' : 'Deposit';
    document.getElementById('stm-id-search').value = row.studentId;
    onStudentIdOrFYChangeMoney();
  } else {
    document.getElementById('stm-entry-type').value = 'Transfer to PM Cashier';
  }

  onStudentMoneyEntryTypeChange();
  document.getElementById('stm-method').value = row.method || 'Cash';
  document.getElementById('stm-debit').value = row.debit || 0;
  document.getElementById('stm-credit').value = row.credit || 0;
  document.getElementById('stm-remark').value = row.remark || '';
}

/**
 * 💡 EDIT ENTRY: PM Cashier
 */
function editPmCashierBookEntry(uniqueId) {
  const row = gPmCashierBookData.find(r => r.uniqueId === uniqueId);
  if (!row) return showToast("ERROR", "မူရင်း အချက်အလက် ရှာမတွေ့ပါ။");

  openAddModalPmCashierBook(); // Modal ဖွင့်သည်

  document.getElementById('pm-cashier-uniqueId').value = row.uniqueId || '';
  document.getElementById('pm-cashier-date').value = row.date || getMMTDateString();
  document.getElementById('pm-cashier-category').value = row.category || 'PM Withdraw';
  onPmCashierCategoryChange();

  if (row.category === 'PM Withdraw') {
    const match = String(row.description || '').match(/ID\s*[-:\s]*\d{2}-\d{2}\s*(\d+)/i);
    if (match) {
      document.getElementById('pm-student-id-search').value = parseInt(match[1], 10);
      onPmStudentLookup();
    }
  }

  document.getElementById('pm-cashier-method').value = row.method || 'Cash';
  document.getElementById('pm-cashier-credit').value = row.credit || row.debit || 0;
  document.getElementById('pm-cashier-description').value = row.description || '';
}

window.editStudentMoneyEntry = editStudentMoneyEntry;
window.editPmCashierBookEntry = editPmCashierBookEntry;

// ==============================================================================
// 💡 GLOBAL EXPORTS (CLEAN & NON-DUPLICATE)
// ==============================================================================
window.switchStudentMoneySubTab = switchStudentMoneySubTab;
window.loadStudentMoneyData = loadStudentMoneyData;
window.onSearchInputStudentMoney = onSearchInputStudentMoney;
window.clearDateFilterStudentMoney = clearDateFilterStudentMoney;
window.changePageStudentMoney = changePageStudentMoney;
window.openAddModalStudentMoney = openAddModalStudentMoney;
window.closeStudentMoneyModal = closeStudentMoneyModal;
window.onStudentMoneyEntryTypeChange = onStudentMoneyEntryTypeChange;
window.onStudentIdOrFYChangeMoney = onStudentIdOrFYChangeMoney;
window.saveStudentMoneyForm = saveStudentMoneyForm;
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
window.getMMTDateString = getMMTDateString;

window.openSettlementActionModal = openSettlementActionModal;
window.closeSettlementActionModal = closeSettlementActionModal;