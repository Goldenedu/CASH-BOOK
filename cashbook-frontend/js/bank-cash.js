/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - BANK & CASH BOOK CONTROLLER
 * File: js/bank-cash.js (Location: cashbook-frontend/js/bank-cash.js)
 * 💡 Features: Refactored with Global api.js for DRY Principle,
 *              🎯 Auto-scaling Font Size & Header Labels update (MMK) exactly like Dashboard
 * ==============================================================================
 */

var bckPage = 1;
var bckLimit = 20;
var bckTotalRows = 0;
var bckActiveData = [];
var currentSubBook = 'bank'; // 'bank' or 'cash'
var bckFyFilter = ''; // 💡 Active FY Filter
var searchTimeoutBck = null;
var isBankCashSubmitting = false; // 💡 Double Submit Protection Flag

/**
 * 💡 Update Labels to include (MMK) automatically
 */
function updateBckKpiLabels() {
  const labels = {
    'bck-total-income': 'TOTAL INCOME (MMK)',
    'bck-total-expense': 'TOTAL EXPENSE (MMK)',
    'bck-balance': 'TOTAL BALANCES (MMK)'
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
function adjustBckKpiFontSizes() {
  const kpiIds = ['bck-total-income', 'bck-total-expense', 'bck-balance', 'bck-entries-count'];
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

// Ensure resizing works on window resize
window.addEventListener('resize', adjustBckKpiFontSizes);

/**
 * 💡 Strict Search Filter Function for Main Bank & Cash Books
 */
function filterBankCashKitData(list, searchVal, fromDate, toDate) {
  var safeList = Array.isArray(list) ? list : [];
  return safeList.filter(function(row) {
    if (typeof window.isDateInRange === 'function') {
      if (!window.isDateInRange(row.date, fromDate, toDate)) return false;
    }

    if (!searchVal || !searchVal.trim()) return true;
    var q = searchVal.trim().toLowerCase();
    var descMatch = String(row.description || '').toLowerCase().includes(q);
    var catMatch = String(row.category || '').toLowerCase().includes(q);
    var debitMatch = String(row.debit || '').includes(q);
    var creditMatch = String(row.credit || '').includes(q);
    var vrMatch = String(row.vrNo || row.vr_no || '').toLowerCase().includes(q);

    return descMatch || catMatch || debitMatch || creditMatch || vrMatch;
  });
}

function updateQuickDateButtonsBCK(activeMode) {
  ['all', 'today', 'month'].forEach(function (m) {
    var btn = document.getElementById('bck-qdate-' + m);
    if (btn) btn.className = (m === activeMode) ? 'g-qdate-btn is-active' : 'g-qdate-btn';
  });
  var calBtn = document.getElementById('bck-qdate-custom-btn');
  if (calBtn) calBtn.className = (activeMode === 'custom') ? 'g-qdate-btn is-active' : 'g-qdate-btn';
}

function setQuickDateBCK(mode) {
  var fromEl = document.getElementById('bck-date-from');
  var toEl = document.getElementById('bck-date-to');
  var pop = document.getElementById('bck-custom-date-popover');
  if (pop) pop.style.display = 'none';

  var now = new Date(Date.now() + (6.5 * 3600 * 1000));
  var todayStr = now.toISOString().slice(0, 10);

  if (mode === 'today') {
    if (fromEl) fromEl.value = todayStr;
    if (toEl) toEl.value = todayStr;
  } else if (mode === 'month') {
    var y = now.getUTCFullYear();
    var m = String(now.getUTCMonth() + 1).padStart(2, '0');
    var lastDay = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
    if (fromEl) fromEl.value = y + '-' + m + '-01';
    if (toEl) toEl.value = y + '-' + m + '-' + String(lastDay).padStart(2, '0');
  } else {
    if (fromEl) fromEl.value = '';
    if (toEl) toEl.value = '';
    mode = 'all';
  }

  updateQuickDateButtonsBCK(mode);
  bckPage = 1;
  loadBankCashKitData(false, false);
}

function toggleCustomDatePopoverBCK(e) {
  if (e && e.stopPropagation) e.stopPropagation();
  var pop = document.getElementById('bck-custom-date-popover');
  if (!pop) return;
  pop.style.display = (pop.style.display === 'flex') ? 'none' : 'flex';
}

function onCustomDateChangeBCK() {
  var fromEl = document.getElementById('bck-date-from');
  var toEl = document.getElementById('bck-date-to');
  var hasCustom = Boolean((fromEl && fromEl.value) || (toEl && toEl.value));
  updateQuickDateButtonsBCK(hasCustom ? 'custom' : 'all');
  bckPage = 1;
  loadBankCashKitData(false, false);
}

function clearDateFilterBCK() {
  setQuickDateBCK('all');
}

/**
 * 🔍 Debounced Search Input Handler
 */
function onSearchInputBankCashKit() {
  if (searchTimeoutBck) clearTimeout(searchTimeoutBck);
  searchTimeoutBck = setTimeout(function () {
    bckPage = 1;
    loadBankCashKitData(true, false);
  }, 450);
}


/**
 * 💡 Switch between Bank Book and Cash Book
 */
function switchSubBook(bookType) {
  currentSubBook = bookType ? String(bookType).toLowerCase() : 'bank';
  bckPage = 1;

  var titleEl = document.getElementById('page-title');
  if (titleEl) {
    titleEl.textContent = currentSubBook === 'bank' ? 'Main Bank Book' : 'Main Cash Book';
  }

  if (typeof updateSidebarHighlight === 'function') {
    updateSidebarHighlight(currentSubBook);
  }
  loadBankCashKitData(false, false);
}

async function loadBankCashKitData(isSilent, forceRefresh) {
  var token = localStorage.getItem('golden_auth_token');
  if (!token) return;

  try {
    var bookName = currentSubBook === 'bank' ? 'Main Bank Book' : 'Main Cash Book';
    var selectedFy = ensureBckFyFilterDropdown();
    var searchVal = (document.getElementById('bck-search')?.value || '').trim();
    var dateFrom = document.getElementById('bck-date-from')?.value || '';
    var dateTo = document.getElementById('bck-date-to')?.value || '';

    var reqPayload = {
      bookName: bookName,
      fy: selectedFy,
      page: bckPage,
      limit: bckLimit, // 🚀 20 rows only (was 2000!)
      searchVal: searchVal,
      dateFrom: dateFrom,
      dateTo: dateTo,
      forceRefresh: Boolean(forceRefresh)
    };

    var cacheKey = `getBankCashData_${JSON.stringify(reqPayload)}`;
    var hasCache = !forceRefresh && !!window.getApiCache(cacheKey);
    if (!isSilent && !hasCache && typeof toggleLoading === 'function') toggleLoading(true);

    var res = await callApi('getBankCashData', reqPayload, 'GET');

    if (!res || !res.success) {
      throw new Error(res?.message || "စာရင်း အချက်အလက်များ ခေါ်ယူခြင်း မအောင်မြင်ပါ။");
    }

    bckActiveData = res.data || [];
    window.bckActiveData = bckActiveData;
    bckTotalRows = Number(res.totalRows ?? bckActiveData.length ?? 0);

    renderStatsBankCashKit(res.stats || { totalIncome: 0, totalExpense: 0, balance: 0 });
    renderTableBankCashKit();
  } catch (err) {
    console.error("Bank/Cash Load Error:", err);
    if (!isSilent && typeof showToast === 'function') {
      showToast("ERROR", "စာရင်း အချက်အလက်များ ရယူ၍ မရပါ: " + err.message);
    }
  } finally {
    if (!isSilent && typeof toggleLoading === 'function') toggleLoading(false);
  }
}

function renderStatsBankCashKit(stats) {
  updateBckKpiLabels(); // Add (MMK) to titles

  var incTotal = document.getElementById('bck-total-income');
  var expTotal = document.getElementById('bck-total-expense');
  var balTotal = document.getElementById('bck-balance');
  var countTotal = document.getElementById('bck-entries-count');

  // Removed trailing MMK from values
  if (incTotal) incTotal.textContent = Number(stats.totalIncome || 0).toLocaleString('en-US');
  if (expTotal) expTotal.textContent = Number(stats.totalExpense || 0).toLocaleString('en-US');
  if (balTotal) balTotal.textContent = Number(stats.balance || 0).toLocaleString('en-US');
  if (countTotal) countTotal.textContent = Number(bckTotalRows || bckActiveData.length || 0).toLocaleString('en-US');
  
  // Trigger Auto Scale
  setTimeout(adjustBckKpiFontSizes, 50);
}

/**
 * 💡 Render Bank/Cash Table Grid Rows (Server-Paginated 20-Row Slice)
 */
function renderTableBankCashKit() {
  var tbody = document.getElementById('bck-table-body');
  if (!tbody) return;

  var pageItems = bckActiveData || [];
  var totalEntries = bckTotalRows || 0;

  if (!pageItems || pageItems.length === 0) {
    tbody.innerHTML = '<tr><td colspan="13" class="text-center py-8 text-slate-500 font-bold">ရှာဖွေမှုနှင့် ကိုက်ညီသော စာရင်း မရှိပါ။</td></tr>';
    updatePaginationUIBankCashKit(0);
    return;
  }

  var isViewer = (window.AppState ? window.AppState.currentUserRole : '') === "Viewer";

  tbody.innerHTML = pageItems.map(function (row) {
    var mutation = typeof window.canUserMutateRecord === 'function'
      ? window.canUserMutateRecord(row.date)
      : { allowed: true };

    var isPolicyLocked = !mutation.allowed;
    var isLocked = Boolean(row.isLocked || isViewer || isPolicyLocked);
    var lockClass = isLocked ? "opacity-30 cursor-not-allowed pointer-events-none" : "hover:text-white";
    var lockTitle = isPolicyLocked ? mutation.reason : (row.isLocked ? "Locked (Must be edited from Source Book)" : "");
    var disabledAttr = isLocked ? 'disabled' : '';

    var catBadge = typeof window.formatCategoryBadgeHtml === 'function' ? window.formatCategoryBadgeHtml(row.category) : window.escapeHtml(row.category);
    var debitStr = row.debit > 0 ? Number(row.debit).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-';
    var creditStr = row.credit > 0 ? Number(row.credit).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-';
    var balStr = Number(row.balances || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    var displayNo = Math.floor(window.parseCleanNum(row.no || row.id)) || 1;

    return '<tr class="hover:bg-slate-800/30 text-slate-300">' +
      '<td class="text-center font-semibold text-slate-500 py-3 px-2">' + displayNo + '</td>' +
      '<td class="font-mono text-xs py-3 px-2">' + (window.escapeHtml(row.date) || '-') + '</td>' +
      '<td class="py-3 px-2">' + catBadge + '</td>' +
      '<td class="font-bold text-slate-100 max-w-sm truncate py-3 px-2" title="' + window.escapeHtml(row.description) + '">' + (window.escapeHtml(row.description) || '-') + '</td>' +
      '<td class="font-bold text-slate-400 py-3 px-2">' + (window.escapeHtml(row.method) || '-') + '</td>' +
      '<td class="text-right text-emerald-400 font-mono font-bold py-3 px-2">' + debitStr + '</td>' +
      '<td class="text-right text-rose-400 font-mono font-bold py-3 px-2">' + creditStr + '</td>' +
      '<td class="text-right text-slate-200 font-mono font-bold py-3 px-2">' + balStr + '</td>' +
      '<td class="text-xs text-indigo-400 py-3 px-2">' + (window.escapeHtml(row.transfer) || '-') + '</td>' +
      '<td class="font-mono text-xs text-slate-400 py-3 px-2">' + (window.escapeHtml(row.vrNo) || '-') + '</td>' +
      '<td class="font-mono text-xs py-3 px-2">' + (window.escapeHtml(row.my) || '-') + '</td>' +
      '<td class="font-mono text-xs font-bold text-indigo-300 py-3 px-2">' + (window.escapeHtml(row.fy) || '-') + '</td>' +
      '<td class="right-0 sticky bg-[#0c1322] border-l border-slate-800 shadow-lg text-center py-3 px-2">' +
      '<div class="flex items-center justify-center gap-3">' +
      '<button onclick="editBankCashKitEntry(\'' + window.escapeJsAttr(row.uniqueId) + '\')" class="text-indigo-400 hover:text-indigo-300 transition ' + lockClass + '" title="' + lockTitle + '" ' + disabledAttr + '>' +
      '<i class="fa-solid fa-pen-to-square"></i>' +
      '</button>' +
      '<button onclick="deleteBankCashKitEntry(\'' + window.escapeJsAttr(row.uniqueId) + '\')" class="text-rose-400 hover:text-rose-300 transition btn-delete ' + lockClass + '" title="' + lockTitle + '" ' + disabledAttr + '>' +
      '<i class="fa-solid fa-trash"></i>' +
      '</button>' +
      '</div>' +
      '</td>' +
      '</tr>';
  }).join('');

  updatePaginationUIBankCashKit(totalEntries);
}

/**
 * 💡 Open Modal for New Entry
 */
function openAddModalBankCashKit() {
  var form = document.getElementById('bck-form');
  if (form) form.reset();

  var uniqueIdEl = document.getElementById('bck-uniqueId');
  if (uniqueIdEl) uniqueIdEl.value = "";

  var dateEl = document.getElementById('bck-date');
  if (dateEl) {
    var now = new Date(Date.now() + (6.5 * 3600 * 1000));
    dateEl.value = now.toISOString().slice(0, 10);
  }

  var debitEl = document.getElementById('bck-debit');
  if (debitEl) debitEl.value = 0;

  var creditEl = document.getElementById('bck-credit');
  if (creditEl) creditEl.value = 0;

  populateDropdownsBCK();

  var titleEl = document.getElementById('bck-form-title');
  if (titleEl) {
    titleEl.innerText = currentSubBook === 'bank' ? "Add Bank Entry" : "Add Cash Entry";
  }

  var modalEl = document.getElementById('bck-modal');
  if (modalEl) modalEl.classList.remove('hidden');
}

function closeBankCashKitModal() {
  var modal = document.getElementById('bck-modal');
  if (modal) modal.classList.add('hidden');
}

/**
 * 💡 Dropdown Options Population
 */
function populateDropdownsBCK() {
  var catSelect = document.getElementById('bck-category');
  var methodSelect = document.getElementById('bck-method');
  var transferSelect = document.getElementById('bck-transfer');

  var key = currentSubBook === 'bank' ? 'bankBook' : 'cashBook';
  var def = (window.DROPDOWNS && window.DROPDOWNS[key]) || {};

  if (catSelect) {
    if (def.category) {
      catSelect.innerHTML = def.category.map(function(c) { return '<option value="' + window.escapeHtml(c) + '">' + window.escapeHtml(c) + '</option>'; }).join('');
    } else {
      catSelect.innerHTML = 
        '<option value="Opening">Opening</option>' +
        '<option value="Income">Income</option>' +
        '<option value="Expense">Expense</option>' +
        '<option value="Transfer">Transfer</option>';
    }
  }

  if (methodSelect) {
    methodSelect.innerHTML = 
      '<option value="Bank" ' + (currentSubBook === 'bank' ? 'selected' : '') + '>Bank</option>' +
      '<option value="Cash" ' + (currentSubBook === 'cash' ? 'selected' : '') + '>Cash</option>';
  }

  if (transferSelect) {
    var allBooks = [
      { name: "Main Bank Book", key: "bank" },
      { name: "Main Cash Book", key: "cash" },
      { name: "Office Exp Book", key: "office" },
      { name: "Kitchen Exp Book", key: "kitchen" },
      { name: "HR Payroll Exp Book", key: "payroll" }
    ];

    var availableBooks = allBooks.filter(function(b) { return b.key !== currentSubBook; });

    transferSelect.innerHTML = '<option value="">-- No Transfer --</option>' +
      availableBooks.map(function(b) { return '<option value="' + window.escapeHtml(b.name) + '">' + window.escapeHtml(b.name) + '</option>'; }).join('');
  }
}

function onCategoryChangeBCK() {
  autoFillTransferDescriptionBCK();
}

function onTransferTargetChangeBCK() {
  autoFillTransferDescriptionBCK();
}

function autoFillTransferDescriptionBCK() {
  var cat = document.getElementById('bck-category')?.value;
  var transferTo = document.getElementById('bck-transfer')?.value;
  var descEl = document.getElementById('bck-description');
  var currentBook = currentSubBook === 'bank' ? 'Main Bank Book' : 'Main Cash Book';

  if (cat === "Transfer" && transferTo && descEl) {
    descEl.value = currentBook + ' Transfer to ' + transferTo;
  }
}

/**
 * 💡 Save / Submit Entry with Double Submit Lock & Cache Purge
 */
async function saveBankCashKitForm(e) {
  if (e && e.preventDefault) e.preventDefault();

  if (isBankCashSubmitting) return;
  isBankCashSubmitting = true;

  var bookName = currentSubBook === 'bank' ? 'Main Bank Book' : 'Main Cash Book';
  var uniqueId = document.getElementById('bck-uniqueId')?.value || "";

  var payload = {
    bookName: bookName,
    date: document.getElementById('bck-date')?.value || "",
    category: document.getElementById('bck-category')?.value || "Income",
    method: document.getElementById('bck-method')?.value || (currentSubBook === 'bank' ? 'Bank' : 'Cash'),
    transfer: document.getElementById('bck-transfer')?.value || "",
    debit: window.parseCleanNum(document.getElementById('bck-debit')?.value),
    credit: window.parseCleanNum(document.getElementById('bck-credit')?.value),
    description: document.getElementById('bck-description')?.value || "",
    uniqueId: uniqueId
  };

  try {
    closeBankCashKitModal();
    if (typeof toggleLoading === 'function') toggleLoading(true);

    var actionName = uniqueId ? 'updateBankCashEntry' : 'saveBankCashEntry';
    var res = await callApi(actionName, payload);

    if (res && res.success) {
      if (typeof showToast === 'function') showToast("SUCCESS", "စာရင်း သိမ်းဆည်းမှု အောင်မြင်ပါသည်။");
      if (typeof window.clearAllApiCache === 'function') window.clearAllApiCache();
      await loadBankCashKitData(true, true);
    } else {
      throw new Error(res?.message || "သိမ်းဆည်းမှု မအောင်မြင်ပါ။");
    }
  } catch (err) {
    if (typeof showToast === 'function') showToast("ERROR", "မအောင်မြင်ပါ: " + err.message);
  } finally {
    isBankCashSubmitting = false;
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

function editBankCashKitEntry(uniqueId) {
  var uidStr = String(uniqueId || '');
  if (row?.isLocked || uidStr.startsWith('TRANS_') || uidStr.startsWith('UNIPROFIT_') || uidStr.startsWith('UNICASHIER_') || uidStr.startsWith('INCMAIN_') || uidStr.startsWith('DAILY_INC_')) {
    if (typeof showToast === 'function') showToast("ERROR", "အခြားစာအုပ်မှ လွှဲပြောင်း/ချိတ်ဆက်ထားသော စာရင်းဖြစ်သဖြင့် မူရင်းစာအုပ်မှသာ ပြင်ဆင်/ဖျက်သိမ်းနိုင်ပါသည်။");
    return;
  }

  var row = bckActiveData.find(function(item) { return item.uniqueId === uniqueId; });
  if (!row) {
    if (typeof showToast === 'function') showToast("ERROR", "မူရင်း အချက်အလက် ရှာမတွေ့ပါ။");
    return;
  }

  openAddModalBankCashKit();
  populateDropdownsBCK();

  var uidEl = document.getElementById('bck-uniqueId');
  if (uidEl) uidEl.value = row.uniqueId || "";

  var dateEl = document.getElementById('bck-date');
  if (dateEl) dateEl.value = row.date || "";

  var catEl = document.getElementById('bck-category');
  if (catEl) catEl.value = row.category || "Income";

  var methodEl = document.getElementById('bck-method');
  if (methodEl) methodEl.value = row.method || (currentSubBook === 'bank' ? 'Bank' : 'Cash');
  
  var transferEl = document.getElementById('bck-transfer');
  if (transferEl) transferEl.value = row.transfer || "";
  
  var debitEl = document.getElementById('bck-debit');
  if (debitEl) debitEl.value = row.debit || 0;

  var creditEl = document.getElementById('bck-credit');
  if (creditEl) creditEl.value = row.credit || 0;

  var descEl = document.getElementById('bck-description');
  if (descEl) descEl.value = row.description || "";

  var titleEl = document.getElementById('bck-form-title');
  if (titleEl) titleEl.innerText = "Edit Entry";
}

async function deleteBankCashKitEntry(uniqueId) {
  var uidStr = String(uniqueId || '');
  if (row?.isLocked || uidStr.startsWith('TRANS_') || uidStr.startsWith('UNIPROFIT_') || uidStr.startsWith('UNICASHIER_') || uidStr.startsWith('INCMAIN_') || uidStr.startsWith('DAILY_INC_')) {
    if (typeof showToast === 'function') showToast("ERROR", "အခြားစာအုပ်မှ လွှဲပြောင်း/ချိတ်ဆက်ထားသော စာရင်းဖြစ်သဖြင့် မူရင်းစာအုပ်မှသာ ပြင်ဆင်/ဖျက်သိမ်းနိုင်ပါသည်။");
    return;
  }
  if (!confirm("ဤ စာရင်းအား အပြီးတိုင် ဖျက်သိမ်းလိုပါသလား။")) {
    return;
  }

  try {
    if (typeof toggleLoading === 'function') toggleLoading(true);
    var res = await callApi('deleteBankCashEntry', { uniqueId: uniqueId, bookName: currentSubBook === 'bank' ? 'Main Bank Book' : 'Main Cash Book' });

    if (res && res.success) {
      if (typeof showToast === 'function') showToast("SUCCESS", "စာရင်း ဖျက်သိမ်းခြင်း အောင်မြင်ပါသည်။");
      if (typeof window.clearAllApiCache === 'function') window.clearAllApiCache();
      await loadBankCashKitData(true, true);
    } else {
      throw new Error(res?.message || "ဖျက်သိမ်းမှု မအောင်မြင်ပါ။");
    }
  } catch (err) {
    if (typeof showToast === 'function') showToast("ERROR", "ဖျက်သိမ်းမှု အမှား: " + err.message);
  } finally {
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

function changePageBankCashKit(dir) {
  var totalPages = Math.ceil(bckTotalRows / bckLimit) || 1;
  if (dir === -1 && bckPage > 1) {
    bckPage--;
    loadBankCashKitData(false, false);
  } else if (dir === 1 && bckPage < totalPages) {
    bckPage++;
    loadBankCashKitData(false, false);
  }
}

function updatePaginationUIBankCashKit(currentCount) {
  var info = document.getElementById('bck-pagination-info');
  var totalToDisplay = (currentCount !== undefined) ? currentCount : bckTotalRows;

  if (info) {
    var start = totalToDisplay === 0 ? 0 : (bckPage - 1) * bckLimit + 1;
    var end = Math.min(bckPage * bckLimit, totalToDisplay);
    info.innerHTML = 'Showing <span class="text-indigo-400 font-extrabold">' + start + '</span> to <span class="text-indigo-400 font-extrabold">' + end + '</span> of <span class="text-indigo-400 font-extrabold">' + totalToDisplay + '</span> entries';
  }

  var prevBtn = document.getElementById('bck-btn-prev');
  if (prevBtn) prevBtn.disabled = (bckPage === 1);

  var nextBtn = document.getElementById('bck-btn-next');
  if (nextBtn) nextBtn.disabled = (bckPage * bckLimit >= totalToDisplay);
}

/**
 * 💡 Populate FY Filter Dropdown (Previous, Current, Next Year)
 */
function ensureBckFyFilterDropdown() {
  var currentFy = (typeof window.getCurrentAcademicYear === 'function')
    ? window.getCurrentAcademicYear()
    : '2026-2027';
  var cleanCur = String(currentFy).replace(/^FY\s*/i, '').trim();
  var startYear = parseInt(cleanCur.split('-')[0], 10) || 2026;

  var options = [
    (startYear - 1) + '-' + startYear,
    startYear + '-' + (startYear + 1),
    (startYear + 1) + '-' + (startYear + 2)
  ];

  var select = document.getElementById('bck-filter-fy');
  var activeFy = bckFyFilter || (select && select.value) || cleanCur;
  if (options.indexOf(activeFy) === -1) activeFy = cleanCur;
  bckFyFilter = activeFy;

  if (select) {
    select.innerHTML = options.map(function (fy) {
      return '<option value="' + fy + '"' + (fy === activeFy ? ' selected' : '') + '>' + fy + '</option>';
    }).join('');
    select.value = activeFy;
  }
  return activeFy;
}

function onFyFilterChangeBCK() {
  var select = document.getElementById('bck-filter-fy');
  if (select && select.value) {
    bckFyFilter = select.value;
    bckPage = 1;
    loadBankCashKitData(false, false);
  }
}

async function exportToCSVBankCashKit() {
  try {
    if (typeof toggleLoading === 'function') toggleLoading(true);
    var bookName = currentSubBook === 'bank' ? 'Main Bank Book' : 'Main Cash Book';
    var selectedFy = ensureBckFyFilterDropdown();
    var searchVal = (document.getElementById('bck-search')?.value || '').trim();
    var dateFrom = document.getElementById('bck-date-from')?.value || '';
    var dateTo = document.getElementById('bck-date-to')?.value || '';

    var allRows = [], page = 1, chunkSize = 5000, total = 0;
    while (true) {
      var res = await callApi('getBankCashData', {
        bookName, fy: selectedFy, page, limit: chunkSize, isExport: true,
        searchVal, dateFrom, dateTo, forceRefresh: true
      }, 'GET');
      if (!res || !res.success) throw new Error(res?.message || "CSV Export အမှား");
      var batch = res.data || [];
      if (page === 1) total = res.totalRows || batch.length;
      allRows = allRows.concat(batch);
      if (batch.length < chunkSize || allRows.length >= total) break;
      page++;
    }
    if (allRows.length === 0) return showToast("ERROR", "ထုတ်ယူရန် မည်သည့် စာရင်းမျှ မရှိပါ။");

    var csv = "NO,DATE,CATEGORY,DESCRIPTION,METHOD,DEBIT,CREDIT,BALANCES,TRANSFER,VR NO,MY,FY,UNIQUEID\n";
    allRows.forEach(function (r) {
      csv += (r.no || '') + ',' + window.safeCsvCell(r.date || '') + ',' + window.safeCsvCell(r.category || '') + ',' +
        window.safeCsvCell(r.description || '') + ',' + window.safeCsvCell(r.method || '') + ',' +
        (r.debit || 0) + ',' + (r.credit || 0) + ',' + (r.balances || 0) + ',' +
        window.safeCsvCell(r.transfer || '') + ',' + window.safeCsvCell(r.vrNo || '') + ',' +
        window.safeCsvCell(r.my || '') + ',' + window.safeCsvCell(r.fy || '') + ',' + window.safeCsvCell(r.uniqueId || '') + '\n';
    });
    var blob = new Blob(["\uFEFF" + csv], { type: 'text/csv;charset=utf-8;' });
    var link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${currentSubBook}_ledger_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } catch (err) {
    if (typeof showToast === 'function') showToast("ERROR", err.message);
  } finally {
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

// 💡 Export functions to global window object
window.switchSubBook = switchSubBook;
window.loadBankCashKitData = loadBankCashKitData;
window.openAddModalBankCashKit = openAddModalBankCashKit;
window.closeBankCashKitModal = closeBankCashKitModal;
window.saveBankCashKitForm = saveBankCashKitForm;
window.editBankCashKitEntry = editBankCashKitEntry;
window.deleteBankCashKitEntry = deleteBankCashKitEntry;
window.onSearchInputBankCashKit = onSearchInputBankCashKit;
window.clearDateFilterBCK = clearDateFilterBCK;
window.changePageBankCashKit = changePageBankCashKit;
window.exportToCSVBankCashKit = exportToCSVBankCashKit;
window.onCategoryChangeBCK = onCategoryChangeBCK;
window.onTransferTargetChangeBCK = onTransferTargetChangeBCK;
window.updateBckKpiLabels = updateBckKpiLabels;
window.adjustBckKpiFontSizes = adjustBckKpiFontSizes;
window.onFyFilterChangeBCK = onFyFilterChangeBCK;
window.setQuickDateBCK = setQuickDateBCK;
window.toggleCustomDatePopoverBCK = toggleCustomDatePopoverBCK;
window.onCustomDateChangeBCK = onCustomDateChangeBCK;