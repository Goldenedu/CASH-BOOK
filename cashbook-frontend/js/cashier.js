/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - CASHIER CASH BOOK MODULE
 * File: js/cashier.js 
 * 💡 Features: Full Dataset Loader (2000 rows limit), Accurate Total Entries Card (705+ rows),
 *              6 Sub-Books Routing, 17/19-Column Dynamic Schema & Cross-Module Invoice Printer,
 *              Full-Width 6-Grid Tab Sync (w-full justify-center whitespace-nowrap),
 *              🛡️ Crash-Proof Pure Helpers (parseCleanNum, escapeHtml, safeCsvCell),
 *              🎯 Auto-scaling Font Size & Header Labels update (MMK) exactly like Dashboard,
 *              🎯 Cashier Categories 100% Match Main Books (Office, Kitchen, HR Payroll)
 * ==============================================================================
 */

// ==============================================================================
// 💡 SAFE PURE LOGIC HELPERS (Crash-Proof Fallbacks)
// ==============================================================================

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  if (typeof window.escapeHtml === 'function' && window.escapeHtml !== escapeHtml) {
    return window.escapeHtml(str);
  }
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function escapeJsAttr(str) {
  if (str === null || str === undefined) return '';
  if (typeof window.escapeJsAttr === 'function' && window.escapeJsAttr !== escapeJsAttr) {
    return window.escapeJsAttr(str);
  }
  const jsEscaped = String(str).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return escapeHtml(jsEscaped);
}

function parseCleanNum(val) {
  if (val === undefined || val === null || val === '') return 0;
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  const str = String(val).replace(/,/g, '').trim();
  const num = parseFloat(str);
  return isNaN(num) ? 0 : num;
}

function safeCsvCell(val) {
  if (typeof window.safeCsvCell === 'function') return window.safeCsvCell(val);
  if (val === null || val === undefined) return '""';
  if (typeof val === 'number') return isNaN(val) ? '0' : String(val);

  let str = String(val).trim();
  if (str === '') return '""';

  const cleanNumStr = str.replace(/,/g, '');
  if (!isNaN(Number(cleanNumStr)) && cleanNumStr !== '') {
    return `"${str.replace(/"/g, '""')}"`;
  }
  if (/^[=+\-@\t\r]/.test(str)) {
    str = "'" + str;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

// ==============================================================================
// 💡 GLOBAL VARIABLES & STATE
// ==============================================================================

var currentCashierSubBook = 'CABank'; // 'CABank' | 'CACash' | 'CAOffice' | 'CAKitchen' | 'CAPayroll' | 'todayIncome'
var allCashierData = [];
var filteredCashierData = [];
var currentCashierPage = 1;
var CASHIER_PAGE_SIZE = 20;
var searchTimeoutCashier = null;
var isCashierSubmitting = false;
var currentCashierTotalRows = 0;
var currentCashierFyFilter = ''; // 💡 Active FY Filter

/**
 * 💡 Update Labels to include (MMK) automatically
 */
function updateCaKpiLabels() {
  const labels = {
    'ca-total-income': 'TOTAL INCOME (MMK)',
    'ca-total-expense': 'TOTAL EXPENSE (MMK)',
    'ca-balance': 'TOTAL BALANCES (MMK)'
  };

  for (const [id, text] of Object.entries(labels)) {
    const valueEl = document.getElementById(id);
    if (valueEl) {
      const parent = valueEl.parentElement;
      if (parent) {
        const labelEl = parent.querySelector('p');
        if (labelEl) labelEl.textContent = text;
      }
    }
  }
}

/**
 * 💡 Auto-Scale Font Size to Prevent Truncation on Large Numbers
 */
function adjustCaKpiFontSizes() {
  const kpiIds = ['ca-total-income', 'ca-total-expense', 'ca-balance', 'ca-entries-count'];
  kpiIds.forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;

    el.style.fontSize = '24px';
    el.style.whiteSpace = 'nowrap';

    let currentSize = 24;
    while (el.scrollWidth > el.clientWidth && currentSize > 12) {
      currentSize--;
      el.style.fontSize = currentSize + 'px';
    }
  });
}

window.addEventListener('resize', adjustCaKpiFontSizes);

/**
 * 💡 Initialize View
 */
function initCashierView(bookName, useCache) {
  switchCashierSubTab(bookName || 'CABank', useCache !== undefined ? useCache : true);
}

/**
 * 💡 Switch Cashier Sub-Tabs (Borderless Inactive & Sky-Blue Border Active)
 */
function switchCashierSubTab(subTab, useCache) {
  currentCashierSubBook = subTab || 'CABank';
  currentCashierPage = 1;
  useCache = useCache !== undefined ? useCache : true;

  const activeClass = "bg-sky-500/10 text-white shadow-sm";
  const inactiveClass = "text-slate-400 hover:text-white hover:bg-slate-800/30";

  ['CABank', 'CACash', 'CAOffice', 'CAKitchen', 'CAPayroll', 'todayIncome'].forEach(key => {
    const btn = document.getElementById(`ca-tab-${key}`);
    if (btn) {
      const isActive = (subTab === key);
      btn.className = `ca-sub-tab-btn w-full justify-center whitespace-nowrap px-2.5 py-2 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${isActive ? activeClass : inactiveClass}`;
      // 🎯 Direct Inline Style Override: CSS ချို့ယွင်းချက်ကြောင့် အဖြူရောင် မဖြစ်စေဘဲ အပြာရောင် အတိအကျ ပေါ်စေသည်
      btn.style.border = isActive ? "1.5px solid #38bdf8" : "none";
    }
  });

  const btnAdd = document.getElementById('ca-btn-add');
  if (btnAdd) {
    if (subTab === 'todayIncome') {
      btnAdd.classList.add('hidden');
    } else {
      btnAdd.classList.remove('hidden');
    }
  }

  loadCashierData(useCache);
}

/**
 * 💡 1. Load Cashier Data (True Server-Side 20-Row Pagination -> 2,000 rows -> 21 rows!)
 */
async function loadCashierData(useCache) {
  useCache = useCache !== undefined ? useCache : true;
  try {
    const selectedFy = ensureCashierFyFilterDropdown();

    if (currentCashierSubBook === 'todayIncome') {
      await loadTodayIncomeForCashier(useCache);
      return;
    }

    const searchVal = (document.getElementById('cashier-search')?.value || '').trim();
    const dateFrom = document.getElementById('ca-date-from')?.value || '';
    const dateTo = document.getElementById('ca-date-to')?.value || '';

    const reqPayload = {
      bookName: currentCashierSubBook,
      fy: selectedFy,
      page: currentCashierPage,
      limit: CASHIER_PAGE_SIZE, // 🚀 20 rows only (was 2000!)
      searchVal,
      dateFrom,
      dateTo,
      forceRefresh: !useCache
    };

    const cacheKey = `getCashierData_${JSON.stringify(reqPayload)}`;
    const hasCache = useCache && !!window.getApiCache(cacheKey);

    if (!hasCache && typeof toggleLoading === 'function') {
      toggleLoading(true);
    }

    const response = await callApi('getCashierData', reqPayload, 'GET');

    if (response && response.success) {
      allCashierData = response.data || [];
      window.allCashierData = allCashierData;
      filteredCashierData = allCashierData;
      currentCashierTotalRows = Number(response.totalRows ?? allCashierData.length ?? 0);

      renderStatsCashier(response.stats || { totalIncome: 0, totalExpense: 0, balance: 0 }, currentCashierTotalRows);
      renderCashierTable();
    }
  } catch (error) {
    console.error('Failed to load Cashier data:', error);
    if (typeof showToast === 'function') showToast("ERROR", "Cashier စာရင်းများ ဖတ်ယူ၍ မရပါ: " + error.message);
  } finally {
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

/**
 * 💡 Load Today's Student Income Entries Live Feed (Filtered by Selected FY for KPIs & Table)
 */
async function loadTodayIncomeForCashier(useCache) {
  useCache = useCache !== undefined ? useCache : true;
  try {
    const selectedFy = ensureCashierFyFilterDropdown();
    if (typeof toggleLoading === 'function') toggleLoading(true);

    const response = await callApi('getTodayIncomeForCashier', {
      page: 1,
      limit: 2000,
      forceRefresh: !useCache
    },'GET');

    if (response && response.success) {
      const rawTodayRows = response.data || [];
      allCashierData = rawTodayRows.filter(r => {
        const rowCleanFy = String(r.fy || '').replace(/^FY\s*/i, '').trim();
        return !selectedFy || rowCleanFy === selectedFy;
      });
      window.allCashierData = allCashierData;
      currentCashierTotalRows = allCashierData.length;

      let totalInc = 0, totalExp = 0;
      allCashierData.forEach(r => {
        totalInc += Number(r.credit || 0);
        totalExp += Number(r.debit || 0);
      });

      renderStatsCashier({ totalIncome: totalInc, totalExpense: totalExp, balance: totalInc - totalExp }, currentCashierTotalRows);
      applyCashierSearchAndRender();
    }
  } catch (error) {
    console.error("Failed to load Today Income for Cashier:", error);
    if (typeof showToast === 'function') showToast("ERROR", "ယနေ့ ဝင်ငွေစာရင်းများ ဖတ်ယူ၍ မရပါ: " + error.message);
  } finally {
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

/**
 * 💡 Render KPI Header Stats Cards
 */
function renderStatsCashier(stats, totalRowsCount) {
  updateCaKpiLabels();

  const elInc = document.getElementById('ca-total-income');
  const elExp = document.getElementById('ca-total-expense');
  const elBal = document.getElementById('ca-balance');
  const elCount = document.getElementById('ca-entries-count');

  if (elInc) elInc.textContent = `${Number(stats.totalIncome || 0).toLocaleString('en-US')}`;
  if (elExp) elExp.textContent = `${Number(stats.totalExpense || 0).toLocaleString('en-US')}`;
  if (elBal) elBal.textContent = `${Number(stats.balance || 0).toLocaleString('en-US')}`;

  if (elCount) elCount.textContent = (totalRowsCount || currentCashierTotalRows || allCashierData.length).toLocaleString('en-US');

  setTimeout(adjustCaKpiFontSizes, 50);
}

/**
 * 💡 Strict Search Criteria Filter
 */
function filterCashierData(list, searchVal, fromDate, toDate) {
  var safeList = Array.isArray(list) ? list : [];
  return safeList.filter(function (row) {
    if (typeof window.isDateInRange === 'function') {
      if (!window.isDateInRange(row.date || row.effDate, fromDate, toDate)) return false;
    }

    if (!searchVal || !searchVal.trim()) return true;
    var q = searchVal.trim().toLowerCase();

    if (currentCashierSubBook === 'todayIncome') {
      var nameMatch = String(row.fyidName || row.name || '').toLowerCase().includes(q);
      var fyidMatch = String(row.fyid || '').toLowerCase().includes(q);
      var idMatch = String(row.id || '').toLowerCase().includes(q);
      var accMatch = String(row.accountName || '').toLowerCase().includes(q);
      return nameMatch || fyidMatch || idMatch || accMatch;
    }

    var descMatch = String(row.description || '').toLowerCase().includes(q);
    var catMatch = String(row.category || '').toLowerCase().includes(q);
    var respMatch = String(row.respPerson || '').toLowerCase().includes(q);
    var debitMatch = String(row.debit || '').includes(q);
    var creditMatch = String(row.credit || '').includes(q);
    var vrMatch = String(row.vrNo || row.vr_no || '').toLowerCase().includes(q);

    return descMatch || catMatch || respMatch || debitMatch || creditMatch || vrMatch;
  });
}

function updateQuickDateButtonsCashier(activeMode) {
  ['all', 'today', 'month'].forEach(m => {
    const btn = document.getElementById(`ca-qdate-${m}`);
    if (btn) btn.className = (m === activeMode) ? 'g-qdate-btn is-active' : 'g-qdate-btn';
  });
  const calBtn = document.getElementById('ca-qdate-custom-btn');
  if (calBtn) calBtn.className = (activeMode === 'custom') ? 'g-qdate-btn is-active' : 'g-qdate-btn';
}

function setQuickDateCashier(mode) {
  const fromEl = document.getElementById('ca-date-from');
  const toEl = document.getElementById('ca-date-to');
  const pop = document.getElementById('ca-custom-date-popover');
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

  updateQuickDateButtonsCashier(mode);
  applyCashierSearchAndRender();
}

function toggleCustomDatePopoverCashier(e) {
  if (e && e.stopPropagation) e.stopPropagation();
  const pop = document.getElementById('ca-custom-date-popover');
  if (!pop) return;
  pop.style.display = (pop.style.display === 'flex') ? 'none' : 'flex';
}

function onCustomDateChangeCashier() {
  const fromEl = document.getElementById('ca-date-from');
  const toEl = document.getElementById('ca-date-to');
  const hasCustom = Boolean((fromEl && fromEl.value) || (toEl && toEl.value));
  updateQuickDateButtonsCashier(hasCustom ? 'custom' : 'all');
  applyCashierSearchAndRender();
}

function clearDateFilterCashier() {
  setQuickDateCashier('all');
}

/**
 * 💡 2. Search & Date Filter Handlers (Server-Side for 5 Books, Instant Client-Side for todayIncome)
 */
function applyCashierSearchAndRender() {
  if (currentCashierSubBook === 'todayIncome') {
    const query = (document.getElementById('cashier-search')?.value || '').trim();
    const fromDate = document.getElementById('ca-date-from')?.value || '';
    const toDate = document.getElementById('ca-date-to')?.value || '';
    filteredCashierData = filterCashierData(allCashierData, query, fromDate, toDate);
    currentCashierPage = 1;
    renderCashierTable();
    return;
  }

  currentCashierPage = 1;
  loadCashierData(true);
}

function onSearchInputCashier() {
  if (searchTimeoutCashier) clearTimeout(searchTimeoutCashier);
  const delay = (currentCashierSubBook === 'todayIncome') ? 150 : 400;
  searchTimeoutCashier = setTimeout(() => {
    applyCashierSearchAndRender();
  }, delay);
}

/**
 * 💡 Dynamic Table Header Renderer
 */
function renderCashierTableHead() {
  const thead = document.getElementById('cashier-table-head');
  if (!thead) return;

  const isTodayIncomeTab = (currentCashierSubBook === 'todayIncome');

  if (isTodayIncomeTab) {
    thead.innerHTML = `
      <tr class="bg-[#0e172a]">
        <th scope="col" class="w-12 text-center text-slate-400 text-xs py-3">NO</th>
        <th scope="col" class="w-28 text-slate-400 text-xs py-3">EFFECT DATE</th>
        <th scope="col" class="w-28 text-slate-400 text-xs py-3">DATE</th>
        <th scope="col" class="w-24 text-slate-400 text-xs py-3">FY</th>
        <th scope="col" class="w-24 text-slate-400 text-xs py-3">ID</th>
        <th scope="col" class="w-32 text-slate-400 text-xs py-3">FYID</th>
        <th scope="col" class="min-w-[200px] text-slate-400 text-xs py-3">FYID NAME</th>
        <th scope="col" class="w-32 text-slate-400 text-xs py-3">CLASS</th>
        <th scope="col" class="w-32 text-slate-400 text-xs py-3">CATEGORY</th>
        <th scope="col" class="w-36 text-slate-400 text-xs py-3">ACCOUNT NAME</th>
        <th scope="col" class="w-24 text-slate-400 text-xs py-3">METHOD</th>
        <th scope="col" class="w-32 text-right text-rose-400 text-xs py-3">DEBIT (ပြန်အမ်း)</th>
        <th scope="col" class="w-32 text-right text-emerald-400 text-xs py-3">CREDIT (ဝင်ငွေ)</th>
        <th scope="col" class="w-32 text-right text-indigo-400 text-xs py-3">AUT AMOUNT</th>
        <th scope="col" class="w-24 text-slate-400 text-xs py-3">PROMO</th>
        <th scope="col" class="w-24 text-slate-400 text-xs py-3">MY</th>
        <th scope="col" class="w-36 text-slate-400 text-xs py-3">VR NO</th>
        <th scope="col" class="min-w-[150px] text-slate-400 text-xs py-3">REMARK</th>
        <th scope="col" class="w-28 text-center text-slate-400 text-xs py-3 right-0 sticky bg-[#0c1322] border-l border-slate-800 shadow-lg">ACTION</th>
      </tr>
    `;
  } else {
    thead.innerHTML = `
      <tr class="bg-[#0e172a]">
        <th scope="col" class="w-12 text-center text-slate-400 text-xs py-3">NO</th>
        <th scope="col" class="w-28 text-slate-400 text-xs py-3">DATE</th>
        <th scope="col" class="w-36 text-amber-300 text-xs py-3">RESPONSIBILITY PERSON</th>
        <th scope="col" class="w-36 text-slate-400 text-xs py-3">CATEGORY</th>
        <th scope="col" class="min-w-[280px] text-slate-400 text-xs py-3">DESCRIPTION</th>
        <th scope="col" class="w-24 text-slate-400 text-xs py-3">METHOD</th>
        <th scope="col" class="w-32 text-right text-emerald-400 text-xs py-3">DEBIT</th>
        <th scope="col" class="w-32 text-right text-rose-400 text-xs py-3">CREDIT</th>
        <th scope="col" class="w-36 text-right text-slate-400 text-xs py-3">BALANCES</th>
        <th scope="col" class="w-32 text-slate-400 text-xs py-3">TRANSFER</th>
        <th scope="col" class="w-32 text-slate-400 text-xs py-3">VR NO</th>
        <th scope="col" class="w-24 text-slate-400 text-xs py-3">MY</th>
        <th scope="col" class="w-28 text-slate-400 text-xs py-3">FY</th>
        <th scope="col" class="w-32 text-slate-400 text-xs py-3">BOOK NAME</th>
        <th scope="col" class="w-28 text-slate-400 text-xs py-3">CREATED BY</th>
        <th scope="col" class="w-32 text-slate-400 text-xs py-3">CREATED AT</th>
        <th scope="col" class="w-28 text-center text-slate-400 text-xs py-3 right-0 sticky bg-[#0c1322] border-l border-slate-800 shadow-lg">ACTION</th>
      </tr>
    `;
  }
}

/**
 * 💡 3. Render Table Grid Rows (Handles Server-Side 20-Row Slice & Client-Side todayIncome)
 */
function renderCashierTable() {
  renderCashierTableHead();

  const tbody = document.getElementById('cashier-table-body');
  if (!tbody) return;

  tbody.innerHTML = '';

  const isTodayIncomeTab = (currentCashierSubBook === 'todayIncome');
  const isViewer = (window.AppState ? window.AppState.currentUserRole : '') === "Viewer";

  let totalEntries, startIndex, endIndex, pageItems;
  if (isTodayIncomeTab) {
    totalEntries = filteredCashierData.length;
    const totalPages = Math.ceil(totalEntries / CASHIER_PAGE_SIZE) || 1;
    if (currentCashierPage > totalPages) currentCashierPage = totalPages;
    startIndex = (currentCashierPage - 1) * CASHIER_PAGE_SIZE;
    endIndex = Math.min(startIndex + CASHIER_PAGE_SIZE, totalEntries);
    pageItems = filteredCashierData.slice(startIndex, endIndex);
  } else {
    totalEntries = currentCashierTotalRows || 0;
    startIndex = (currentCashierPage - 1) * CASHIER_PAGE_SIZE;
    pageItems = allCashierData || [];
    endIndex = Math.min(startIndex + pageItems.length, totalEntries);
  }

  if (pageItems.length === 0) {
    tbody.innerHTML = `<tr><td colspan="${isTodayIncomeTab ? '19' : '17'}" class="text-center py-8 text-slate-500 font-bold">ရှာဖွေမှုနှင့် ကိုက်ညီသော စာရင်း မရှိပါ။</td></tr>`;
    updateCashierPaginationInfo(0, 0, 0);
    return;
  }

  pageItems.forEach((item, index) => {
    const tr = document.createElement('tr');
    tr.className = 'hover:bg-slate-800/30 transition-all border-b border-slate-800/40 text-xs';

    const displayNo = Math.floor(parseCleanNum(item.no || (startIndex + index + 1))) || 1;

    if (isTodayIncomeTab) {
      tr.innerHTML = `
        <td class="text-center font-mono font-semibold text-slate-400 py-3 px-2">${displayNo}</td>
        <td class="font-mono py-3 px-2">${escapeHtml(item.effDate) || '-'}</td>
        <td class="font-mono py-3 px-2">${escapeHtml(item.date) || '-'}</td>
        <td class="font-mono font-bold text-indigo-400 py-3 px-2">${escapeHtml(item.fy) || '-'}</td>
        <td class="font-mono font-bold py-3 px-2">${escapeHtml(item.id) || '-'}</td>
        <td class="font-mono font-bold text-indigo-300 py-3 px-2">${escapeHtml(item.fyid) || '-'}</td>
        <td class="font-bold text-slate-100 py-3 px-2">${escapeHtml(item.fyidName) || '-'}</td>
        <td class="py-3 px-2">${escapeHtml(item.class) || '-'}</td>
        <td class="py-3 px-2">${typeof window.formatCategoryBadgeHtml === 'function' ? window.formatCategoryBadgeHtml(item.category) : escapeHtml(item.category)}</td>
        <td class="font-semibold text-slate-200 py-3 px-2">${escapeHtml(item.accountName) || '-'}</td>
        <td class="font-bold text-slate-400 py-3 px-2">${escapeHtml(item.method) || '-'}</td>
        <td class="text-right font-mono font-bold text-rose-400 py-3 px-2">${item.debit > 0 ? Number(item.debit).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-'}</td>
        <td class="text-right font-mono font-bold text-emerald-400 py-3 px-2">${item.credit > 0 ? Number(item.credit).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-'}</td>
        <td class="text-right font-mono font-bold text-indigo-400 py-3 px-2">${item.autAmount > 0 ? Number(item.autAmount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-'}</td>
        <td class="text-xs py-3 px-2">${escapeHtml(item.promo) || '-'}</td>
        <td class="font-mono text-xs py-3 px-2">${escapeHtml(item.my) || '-'}</td>
        <td class="font-mono text-xs text-slate-400 py-3 px-2">${escapeHtml(item.vrNo) || '-'}</td>
        <td class="max-w-xs truncate text-xs text-slate-400 py-3 px-2" title="${escapeHtml(item.remark || '')}">${escapeHtml(item.remark) || '-'}</td>
        <td class="text-center right-0 sticky bg-[#0c1322] border-l border-slate-800 shadow-lg py-3 px-2">
          <button onclick="printInvoice('${escapeJsAttr(item.uniqueId)}')" class="p-1.5 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 rounded-lg transition font-bold" title="Print Receipt">
            <i class="fa-solid fa-print mr-1"></i> Print
          </button>
        </td>
      `;
    } else {
      const isLocked = Boolean(item.isLocked || isViewer);
      const lockClass = isLocked ? "opacity-30 cursor-not-allowed pointer-events-none" : "hover:text-white";
      const lockTitle = item.isLocked ? "Locked - Must be edited from original source book" : "";
      const disabledAttr = isLocked ? 'disabled' : '';

      tr.innerHTML = `
        <td class="text-center font-mono font-semibold text-slate-400 py-3 px-2">${displayNo}</td>
        <td class="font-mono py-3 px-2">${escapeHtml(item.date) || '-'}</td>
        <td class="font-bold text-amber-300 py-3 px-2">${escapeHtml(item.respPerson) || '-'}</td>
        <td class="py-3 px-2">${typeof window.formatCategoryBadgeHtml === 'function' ? window.formatCategoryBadgeHtml(item.category) : escapeHtml(item.category)}</td>
        <td class="font-bold text-slate-100 max-w-xs truncate py-3 px-2" title="${escapeHtml(item.description)}">${escapeHtml(item.description) || '-'}</td>
        <td class="font-semibold py-3 px-2">${escapeHtml(item.method) || '-'}</td>
        <td class="text-right font-mono font-bold text-emerald-400 py-3 px-2">${item.debit > 0 ? Number(item.debit).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-'}</td>
        <td class="text-right font-mono font-bold text-rose-400 py-3 px-2">${item.credit > 0 ? Number(item.credit).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-'}</td>
        <td class="text-right font-mono font-bold text-indigo-400 py-3 px-2">${Number(item.balances || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
        <td class="py-3 px-2 text-indigo-400 text-xs">${escapeHtml(item.transfer) || '-'}</td>
        <td class="font-mono text-slate-400 py-3 px-2">${escapeHtml(item.vrNo) || '-'}</td>
        <td class="font-mono py-3 px-2">${escapeHtml(item.my) || '-'}</td>
        <td class="font-mono font-bold text-indigo-300 py-3 px-2">${escapeHtml(item.fy) || '-'}</td>
        <td class="py-3 px-2">${escapeHtml(item.bookName) || '-'}</td>
        <td class="py-3 px-2">${escapeHtml(item.createdBy) || 'System'}</td>
        <td class="font-mono text-slate-500 py-3 px-2">${item.createdAt ? item.createdAt.slice(0, 10) : '-'}</td>
        <td class="text-center right-0 sticky bg-[#0c1322] border-l border-slate-800 shadow-lg py-3 px-2">
          <div class="flex items-center justify-center gap-2">
            <button onclick="editCashierEntry('${escapeJsAttr(item.uniqueId)}')" class="p-1.5 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-400 rounded-lg transition ${lockClass}" title="Edit ${lockTitle}" ${disabledAttr}><i class="fa-solid fa-pen-to-square"></i></button>
            <button onclick="deleteCashierEntry('${escapeJsAttr(item.uniqueId)}')" class="p-1.5 bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 rounded-lg transition btn-delete ${lockClass}" title="Delete ${lockTitle}" ${disabledAttr}><i class="fa-solid fa-trash"></i></button>
          </div>
        </td>
      `;
    }

    tbody.appendChild(tr);
  });

  updateCashierPaginationInfo(startIndex + 1, endIndex, totalEntries);
}

function updateCashierPaginationInfo(start, end, total) {
  const info = document.getElementById('ca-pagination-info');
  if (info) info.textContent = `Showing ${start} to ${end} of ${total} entries`;

  const btnPrev = document.getElementById('ca-btn-prev');
  const btnNext = document.getElementById('ca-btn-next');

  if (btnPrev) btnPrev.disabled = (currentCashierPage <= 1);
  if (btnNext) btnNext.disabled = (end >= total);
}

/**
 * 💡 4. Pagination Handler
 */
function changePageCashier(delta) {
  const newPage = Math.max(1, currentCashierPage + delta);
  if (newPage === currentCashierPage) return;
  currentCashierPage = newPage;

  if (currentCashierSubBook === 'todayIncome') {
    renderCashierTable();
  } else {
    loadCashierData(true);
  }
}

/**
 * 💡 Populate Dropdowns from config (🎯 100% Mapped to EXACTLY match Main Books)
 */
function populateDropdownsCashier() {
  const mainBookMap = {
    'CABank': 'bankBook',
    'CACash': 'cashBook',
    'CAOffice': 'officeExpBook',
    'CAKitchen': 'kitchenExpBook',
    'CAPayroll': 'payrollBook'
  };

  const targetDefKey = mainBookMap[currentCashierSubBook] || 'cashBook';
  const def = (window.DROPDOWNS && window.DROPDOWNS[targetDefKey]) || {};

  const catSelect = document.getElementById('ca-category');
  if (catSelect) {
    if (def.category && def.category.length > 0) {
      catSelect.innerHTML = def.category.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    } else {
      let fallbacks = [];
      if (currentCashierSubBook === 'CAOffice') {
        fallbacks = ["Admin Exp", "Vehicle Related Exp", "Assets Materials", "Donation & Social", "HR Staff Benefit", "Construction", "Student Refund", "Drawing Account 1", "Drawing Account 2", "Advance Capital Snack Shop", "Ferry Payment", "Advance Uniform", "Liabilities", "Opening", "Closing", "Transfer"];
      } else if (currentCashierSubBook === 'CAKitchen') {
        fallbacks = ["Rice & Oil", "Fish, Meat & Eggs", "Beans & Vegetables", "Others", "Home 1 Exp", "Home 2 Exp", "Liabilities", "Opening", "Closing", "Transfer"];
      } else if (currentCashierSubBook === 'CAPayroll') {
        fallbacks = ["Full Time Salary", "Part Time Salary", "Full Time Bonus", "Full Time Fund", "Opening", "Closing", "Bank Interest", "Other", "Transfer"];
      } else {
        fallbacks = ["Opening", "Income", "Expense", "Transfer", "Closing"];
      }
      catSelect.innerHTML = fallbacks.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    }
  }

  const methodSelect = document.getElementById('ca-method');
  if (methodSelect) {
    const isBank = currentCashierSubBook === 'CABank';
    methodSelect.innerHTML = `
      <option value="Cash" ${!isBank ? 'selected' : ''}>Cash</option>
      <option value="Bank" ${isBank ? 'selected' : ''}>Bank</option>
    `;
  }

  const transSelect = document.getElementById('ca-transfer');
  if (transSelect) {
    const options = ["CABank", "CACash", "CAOffice", "CAKitchen", "CAPayroll"].filter(b => b !== currentCashierSubBook);
    transSelect.innerHTML = `<option value="">-- No Transfer --</option>` +
      options.map(t => `<option value="${t}">${t}</option>`).join('');
  }
}

function onCategoryChangeCashier() {
  autoFillTransferDescriptionCashier();
}

function onTransferTargetChangeCashier() {
  autoFillTransferDescriptionCashier();
}

function autoFillTransferDescriptionCashier() {
  const cat = document.getElementById('ca-category')?.value;
  const transferTo = document.getElementById('ca-transfer')?.value;
  const descEl = document.getElementById('ca-description');

  if (cat === "Transfer" && transferTo && descEl) {
    descEl.value = `[${currentCashierSubBook} Transfer to ${transferTo}] `;
  }
}

function openAddModalCashier() {
  const form = document.getElementById('cashier-form');
  if (form) form.reset();

  const uidEl = document.getElementById('ca-uniqueId');
  if (uidEl) uidEl.value = '';

  const dateEl = document.getElementById('ca-date');
  if (dateEl) dateEl.value = new Date().toISOString().slice(0, 10);

  const debitEl = document.getElementById('ca-debit');
  if (debitEl) debitEl.value = 0;

  const creditEl = document.getElementById('ca-credit');
  if (creditEl) creditEl.value = 0;

  populateDropdownsCashier();

  const titleEl = document.getElementById('ca-form-title');
  if (titleEl) titleEl.textContent = `Add Entry (${currentCashierSubBook})`;

  const modalEl = document.getElementById('cashier-modal');
  if (modalEl) modalEl.classList.remove('hidden');
}

function closeCashierModal() {
  const modal = document.getElementById('cashier-modal');
  if (modal) modal.classList.add('hidden');
}

async function saveCashierForm(e) {
  if (e && e.preventDefault) e.preventDefault();

  if (isCashierSubmitting) return;
  isCashierSubmitting = true;

  const uniqueId = document.getElementById('ca-uniqueId')?.value || '';
  const payload = {
    uniqueId,
    bookName: currentCashierSubBook,
    date: document.getElementById('ca-date')?.value || '',
    respPerson: document.getElementById('ca-resp-person')?.value || '',
    category: document.getElementById('ca-category')?.value || 'Income',
    method: document.getElementById('ca-method')?.value || 'Cash',
    transfer: document.getElementById('ca-transfer')?.value || '',
    debit: parseCleanNum(document.getElementById('ca-debit')?.value || 0),
    credit: parseCleanNum(document.getElementById('ca-credit')?.value || 0),
    description: document.getElementById('ca-description')?.value || '',
    createdBy: (window.AppState ? window.AppState.currentUser : '') || "System"
  };

  try {
    closeCashierModal();
    if (typeof toggleLoading === 'function') toggleLoading(true);

    const actionName = uniqueId ? 'updateCashierEntry' : 'saveCashierEntry';
    const response = await callApi(actionName, payload);

    if (response && response.success) {
      if (typeof showToast === 'function') showToast('SUCCESS', 'Cashier စာရင်း အချက်အလက်များ အောင်မြင်စွာ သိမ်းဆည်းပြီးပါပြီ။');
      if (typeof window.clearAllApiCache === 'function') window.clearAllApiCache();
      loadCashierData(false);
    } else {
      if (typeof showToast === 'function') showToast('ERROR', response?.message || 'သိမ်းဆည်းမှု မအောင်မြင်ပါ။');
    }
  } catch (error) {
    if (typeof showToast === 'function') showToast('ERROR', `အမှားအယွင်း ဖြစ်ပေါ်ခဲ့သည်: ${error.message}`);
  } finally {
    isCashierSubmitting = false;
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

function editCashierEntry(uniqueId) {
  const row = allCashierData.find(item => item.uniqueId === uniqueId);
  if (!row) {
    if (typeof showToast === 'function') showToast("ERROR", "မူရင်း အချက်အလက် ရှာမတွေ့ပါ။");
    return;
  }

  openAddModalCashier();
  populateDropdownsCashier();

  const uidEl = document.getElementById('ca-uniqueId');
  if (uidEl) uidEl.value = row.uniqueId || '';

  const dateEl = document.getElementById('ca-date');
  if (dateEl) dateEl.value = row.date || '';

  const respEl = document.getElementById('ca-resp-person');
  if (respEl) respEl.value = row.respPerson || '';

  const catEl = document.getElementById('ca-category');
  if (catEl) catEl.value = row.category || 'Income';

  const methodEl = document.getElementById('ca-method');
  if (methodEl) methodEl.value = row.method || 'Cash';

  const transferEl = document.getElementById('ca-transfer');
  if (transferEl) transferEl.value = row.transfer || '';

  const debitEl = document.getElementById('ca-debit');
  if (debitEl) debitEl.value = row.debit || 0;

  const creditEl = document.getElementById('ca-credit');
  if (creditEl) creditEl.value = row.credit || 0;

  const descEl = document.getElementById('ca-description');
  if (descEl) descEl.value = row.description || '';

  const titleEl = document.getElementById('ca-form-title');
  if (titleEl) titleEl.textContent = `Edit Entry (${currentCashierSubBook})`;
}

async function deleteCashierEntry(uniqueId) {
  if (!confirm("ဤ စာရင်းအား အပြီးတိုင် ဖျက်သိမ်းလိုပါသလား။")) return;

  try {
    if (typeof toggleLoading === 'function') toggleLoading(true);
    const response = await callApi('deleteCashierEntry', { uniqueId, bookName: currentCashierSubBook });

    if (response && response.success) {
      if (typeof showToast === 'function') showToast('SUCCESS', 'Cashier စာရင်းအား အောင်မြင်စွာ ဖျက်သိမ်းပြီးပါပြီ။');
      if (typeof window.clearAllApiCache === 'function') window.clearAllApiCache();
      loadCashierData(false);
    } else {
      if (typeof showToast === 'function') showToast('ERROR', response?.message || 'ဖျက်သိမ်းမှု မအောင်မြင်ပါ။');
    }
  } catch (error) {
    if (typeof showToast === 'function') showToast('ERROR', `ဖျက်သိမ်းမှု အမှား: ${error.message}`);
  } finally {
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

/**
 * 💡 Populate Cashier FY Filter Dropdown (Previous, Current, Next Year)
 */
function ensureCashierFyFilterDropdown() {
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

  const select = document.getElementById('ca-filter-fy');
  let activeFy = currentCashierFyFilter || (select && select.value) || cleanCur;
  if (!options.includes(activeFy)) activeFy = cleanCur;
  currentCashierFyFilter = activeFy;

  if (select) {
    select.innerHTML = options.map(fy => `<option value="${fy}" ${fy === activeFy ? 'selected' : ''}>${fy}</option>`).join('');
    select.value = activeFy;
  }
  return activeFy;
}

function onFyFilterChangeCashier() {
  const select = document.getElementById('ca-filter-fy');
  if (select && select.value) {
    currentCashierFyFilter = select.value;
    currentCashierPage = 1;
    loadCashierData(true);
  }
}

/**
 * 💡 5. On-Demand Full CSV Exporter (Downloads ALL filtered rows only when user clicks Export)
 */
async function exportToCSVCashier() {
  try {
    let exportRows = [];

    if (currentCashierSubBook === 'todayIncome') {
      exportRows = filteredCashierData.length > 0 ? filteredCashierData : allCashierData;
    } else {
      if (typeof toggleLoading === 'function') toggleLoading(true);
      const selectedFy = ensureCashierFyFilterDropdown();
      const searchVal = (document.getElementById('cashier-search')?.value || '').trim();
      const dateFrom = document.getElementById('ca-date-from')?.value || '';
      const dateTo = document.getElementById('ca-date-to')?.value || '';

      const chunkSize = 5000;
      let page = 1;
      let totalRows = 0;

      while (true) {
        const res = await callApi('getCashierData', {
          bookName: currentCashierSubBook,
          fy: selectedFy,
          page,
          limit: chunkSize,
          isExport: true,
          searchVal,
          dateFrom,
          dateTo,
          forceRefresh: true
        });
        if (!res || !res.success) {
          throw new Error(res?.message || "CSV Export ဒေတာ ရယူ၍ မရပါ။");
        }
        const batch = res.data || [];
        if (page === 1) totalRows = res.totalRows || batch.length;
        exportRows = exportRows.concat(batch);
        if (batch.length < chunkSize || exportRows.length >= totalRows) break;
        page++;
      }
    }

    if (!exportRows || exportRows.length === 0) {
      if (typeof showToast === 'function') showToast("ERROR", "ထုတ်ယူရန် မည်သည့် စာရင်းမျှ မရှိပါ။");
      return;
    }

    let csv = "";
    if (currentCashierSubBook === 'todayIncome') {
      csv = "NO,EFFECT DATE,DATE,FY,ID,FYID,FYID NAME,CLASS,CATEGORY,ACCOUNT NAME,METHOD,DEBIT,CREDIT,AUT AMOUNT,PROMO,MY,VR NO,REMARK\n";
      exportRows.forEach((r, idx) => {
        csv += `${r.no || (idx + 1)},` +
          `${safeCsvCell(r.effDate || r.date || '')},` +
          `${safeCsvCell(r.date || '')},` +
          `${safeCsvCell(r.fy || '')},` +
          `${safeCsvCell(r.id || '')},` +
          `${safeCsvCell(r.fyid || '')},` +
          `${safeCsvCell(r.fyidName || '')},` +
          `${safeCsvCell(r.class || '')},` +
          `${safeCsvCell(r.category || '')},` +
          `${safeCsvCell(r.accountName || '')},` +
          `${safeCsvCell(r.method || '')},` +
          `${r.debit || 0},` +
          `${r.credit || 0},` +
          `${r.autAmount || 0},` +
          `${safeCsvCell(r.promo || '')},` +
          `${safeCsvCell(r.my || '')},` +
          `${safeCsvCell(r.vrNo || '')},` +
          `${safeCsvCell(r.remark || '')}\n`;
      });
    } else {
      csv = "NO,DATE,RESPONSIBILITY PERSON,CATEGORY,DESCRIPTION,METHOD,DEBIT,CREDIT,BALANCES,TRANSFER,VR NO,MY,FY,BOOK NAME,CREATED BY,CREATED AT,UNIQUEID\n";
      exportRows.forEach((r, idx) => {
        csv += `${r.no || (idx + 1)},` +
          `${safeCsvCell(r.date || '')},` +
          `${safeCsvCell(r.respPerson || '')},` +
          `${safeCsvCell(r.category || '')},` +
          `${safeCsvCell(r.description || '')},` +
          `${safeCsvCell(r.method || '')},` +
          `${r.debit || 0},` +
          `${r.credit || 0},` +
          `${r.balances || 0},` +
          `${safeCsvCell(r.transfer || '')},` +
          `${safeCsvCell(r.vrNo || '')},` +
          `${safeCsvCell(r.my || '')},` +
          `${safeCsvCell(r.fy || '')},` +
          `${safeCsvCell(r.bookName || '')},` +
          `${safeCsvCell(r.createdBy || '')},` +
          `${safeCsvCell(r.createdAt || '')},` +
          `${safeCsvCell(r.uniqueId || '')}\n`;
      });
    }

    const blob = new Blob(["\uFEFF" + csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${currentCashierSubBook}_export_${new Date().toISOString().slice(0, 10)}.csv`;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } catch (err) {
    if (typeof showToast === 'function') showToast("ERROR", "CSV Export အမှား: " + err.message);
  } finally {
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

// 💡 EXPOSE GLOBALLY
window.updateCaKpiLabels = updateCaKpiLabels;
window.adjustCaKpiFontSizes = adjustCaKpiFontSizes;
window.initCashierView = initCashierView;
window.switchCashierSubTab = switchCashierSubTab;
window.loadCashierData = loadCashierData;
window.loadTodayIncomeForCashier = loadTodayIncomeForCashier;
window.openAddModalCashier = openAddModalCashier;
window.closeCashierModal = closeCashierModal;
window.saveCashierForm = saveCashierForm;
window.editCashierEntry = editCashierEntry;
window.deleteCashierEntry = deleteCashierEntry;
window.exportToCSVCashier = exportToCSVCashier;
window.onSearchInputCashier = onSearchInputCashier;
window.clearDateFilterCashier = clearDateFilterCashier;
window.changePageCashier = changePageCashier;
window.onCategoryChangeCashier = onCategoryChangeCashier;
window.onTransferTargetChangeCashier = onTransferTargetChangeCashier;
window.onFyFilterChangeCashier = onFyFilterChangeCashier;
window.setQuickDateCashier = setQuickDateCashier;
window.toggleCustomDatePopoverCashier = toggleCustomDatePopoverCashier;
window.onCustomDateChangeCashier = onCustomDateChangeCashier;