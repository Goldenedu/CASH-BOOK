/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - MAIN INCOME BOOK MODULE
 * File: js/income.js (Location: cashbook-frontend/js/income.js)
 * 💡 Features: Refactored with Global api.js for DRY Principle
 *              🎯 Auto-scaling Font Size & Header Labels update (MMK) exactly like Dashboard
 *              🔍 Multi-FY Student Lookup (`lookupStudentById` Fallback + Live FY Change Binding)
 * ==============================================================================
 */

var incomePage = 1;
var incomeLimit = 20;
var incomeTotalRows = 0;
var incomeActiveData = [];
var studentsByFyCache = {};
var promoMatrixCache = null;
var searchTimeoutIncome = null;
var isIncomeSubmitting = false;
var incomeFyFilter = ''; // 💡 Active FY Filter
var gPromoMatrixLoadedThisSession = false;
var gIncStudentLookupTimer = null;
var gIncStudentLookupSeq = 0;

/**
 * 💡 Update Labels to include (MMK) automatically
 */
function updateIncKpiLabels() {
  const labels = {
    'inc-total-income': 'TOTAL INCOME (MMK)',
    'inc-total-expense': 'TOTAL EXPENSE (MMK)',
    'inc-balance': 'TOTAL BALANCES (MMK)'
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
function adjustIncKpiFontSizes() {
  const kpiIds = ['inc-total-income', 'inc-total-expense', 'inc-balance', 'inc-entries-count'];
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
window.addEventListener('resize', adjustIncKpiFontSizes);

/**
 * 💡 Strict Search Filter Function for Main Income Book
 */
function filterIncomeData(list, searchVal, fromDate, toDate) {
  var safeList = Array.isArray(list) ? list : [];
  return safeList.filter(function (row) {
    if (typeof window.isDateInRange === 'function') {
      if (!window.isDateInRange(row.date || row.effDate, fromDate, toDate)) return false;
    }

    if (!searchVal || !searchVal.trim()) return true;
    var q = searchVal.trim().toLowerCase();

    var nameMatch = String(row.fyidName || row.name || '').toLowerCase().includes(q);
    var fyidMatch = String(row.fyid || '').toLowerCase().includes(q);
    var idMatch = String(row.id || '').toLowerCase().includes(q);
    var accMatch = String(row.accountName || '').toLowerCase().includes(q);

    return nameMatch || fyidMatch || idMatch || accMatch;
  });
}

function updateQuickDateButtonsIncome(activeMode) {
  ['all', 'today', 'month'].forEach(function (m) {
    var btn = document.getElementById('inc-qdate-' + m);
    if (btn) btn.className = (m === activeMode) ? 'g-qdate-btn is-active' : 'g-qdate-btn';
  });
  var calBtn = document.getElementById('inc-qdate-custom-btn');
  if (calBtn) calBtn.className = (activeMode === 'custom') ? 'g-qdate-btn is-active' : 'g-qdate-btn';
}

function setQuickDateIncome(mode) {
  var fromEl = document.getElementById('income-date-from');
  var toEl = document.getElementById('income-date-to');
  var pop = document.getElementById('inc-custom-date-popover');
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

  updateQuickDateButtonsIncome(mode);
  renderTableIncome();
}

function toggleCustomDatePopoverIncome(e) {
  if (e && e.stopPropagation) e.stopPropagation();
  var pop = document.getElementById('inc-custom-date-popover');
  if (!pop) return;
  pop.style.display = (pop.style.display === 'flex') ? 'none' : 'flex';
}

function onCustomDateChangeIncome() {
  var fromEl = document.getElementById('income-date-from');
  var toEl = document.getElementById('income-date-to');
  var hasCustom = Boolean((fromEl && fromEl.value) || (toEl && toEl.value));
  updateQuickDateButtonsIncome(hasCustom ? 'custom' : 'all');
  renderTableIncome();
}

function clearDateFilterIncome() {
  setQuickDateIncome('all');
}

document.addEventListener('click', function () {
  ['inc-custom-date-popover', 'bck-custom-date-popover', 'ca-custom-date-popover'].forEach(function (id) {
    var pop = document.getElementById(id);
    if (pop) pop.style.display = 'none';
  });
});

function onSearchInputIncome() {
  if (searchTimeoutIncome) clearTimeout(searchTimeoutIncome);
  searchTimeoutIncome = setTimeout(function () {
    incomePage = 1;
    loadIncomeData(true, true);
  }, 300);
}

/**
 * 💡 Load Main Income Book Data (Scoped by Selected FY Filter + Accurate KPIs)
 */
async function loadIncomeData(isSilent, forceRefresh) {
  var token = localStorage.getItem('golden_auth_token');
  if (!token) return;

  try {
    var searchInput = document.getElementById('income-search');
    var searchVal = searchInput ? searchInput.value.trim() : '';
    var selectedFy = ensureIncomeFyFilterDropdown();

    var cacheKey = `getIncomeData_${JSON.stringify({ page: incomePage, limit: incomeLimit, searchVal: searchVal, fy: selectedFy })}`;
    var hasCache = !forceRefresh && !!window.getApiCache(cacheKey);

    if (!isSilent && !hasCache && typeof toggleLoading === 'function') {
      toggleLoading(true);
    }

    var res = await callApi('getIncomeData', {
      page: incomePage,
      limit: incomeLimit,
      searchVal: searchVal,
      fy: selectedFy,
      forceRefresh: forceRefresh
    });

    if (!res || !res.success) {
      throw new Error(res?.message || "ဝင်ငွေစာရင်း အချက်အလက်များ ခေါ်ယူခြင်း မအောင်မြင်ပါ။");
    }

    incomeActiveData = res.data || [];
    incomeTotalRows = res.totalRows || incomeActiveData.length || 0;

    renderStatsIncome(res.stats || { totalIncome: 0, totalExpense: 0, balance: 0 });
    renderTableIncome();
    updatePaginationUIIncome();

    preloadPromotionMatrix();

  } catch (err) {
    console.error("Income Data Load Error:", err);
    if (!isSilent && typeof showToast === 'function') {
      showToast("ERROR", "ဝင်ငွေစာရင်း အချက်အလက်များ ရယူ၍ မရပါ: " + err.message);
    }
  } finally {
    if (!isSilent && typeof toggleLoading === 'function') toggleLoading(false);
  }
}

/**
 * 💡 1. Session-Fresh Promotion Matrix Preloader (1x per session with `matrixOnly: true` -> ~30 rows, 0 income reads!)
 */
async function preloadPromotionMatrix(forceRefresh = false) {
  try {
    if (forceRefresh) {
      promoMatrixCache = null;
      window.promoMatrixCache = null;
      gPromoMatrixLoadedThisSession = false;
      try { localStorage.removeItem('golden_master_promo_matrix'); } catch (e) { }
    } else if (gPromoMatrixLoadedThisSession && Array.isArray(promoMatrixCache) && promoMatrixCache.length > 0) {
      // ⚡ ယခု Session အတွင်း D1 မှ အသစ်ဆွဲပြီးသားဖြစ်ပါက 0 D1 Reads ဖြင့် တန်းသုံးမည်
      return;
    }

    // Offline ဖြစ်နေပါက localStorage cache ကို အသုံးပြုမည်
    if (!navigator.onLine) {
      try {
        var offlineSaved = localStorage.getItem('golden_master_promo_matrix');
        if (offlineSaved) {
          promoMatrixCache = JSON.parse(offlineSaved);
          window.promoMatrixCache = promoMatrixCache;
        }
      } catch (e) { }
      return;
    }

    // ⚡ Online ဖြစ်ပါက Session တစ်ခုလျှင် ၁ ကြိမ်တည်း `matrixOnly: true` ဖြင့် FY အားလုံး၏ နှုန်းထားအသစ် ဆွဲယူသည်
    var res = await callApi('getPromotionData', { matrixOnly: true, forceRefresh: Boolean(forceRefresh) }, 'GET');
    if (res && res.success) {
      promoMatrixCache = res.data || [];
      window.promoMatrixCache = promoMatrixCache;
      gPromoMatrixLoadedThisSession = true;
      try { localStorage.setItem('golden_master_promo_matrix', JSON.stringify(promoMatrixCache)); } catch (e) { }
    }
  } catch (e) {
    console.warn("Promotion Matrix Preload Warning:", e);
  }
}

/**
 * 🎯 Student List သို့မဟုတ် Promotion Matrix ပြင်ဆင်တိုင်း Income Entry ၏ Cache အားလုံးကို အသစ်ပြန်ဆွဲယူပေးသည့် Function
 */
window.invalidateIncomeMasterCache = async function (refreshPromo = true, refreshStudents = true) {
  if (refreshStudents) {
    studentsByFyCache = {};
    window.studentsByFyCache = {};
    try {
      Object.keys(localStorage).forEach(function (k) {
        if (k.startsWith('golden_master_students_') || k.includes('getStudentData')) {
          localStorage.removeItem(k);
        }
      });
    } catch (e) { }
  }

  if (refreshPromo) {
    promoMatrixCache = null;
    window.promoMatrixCache = null;
    try {
      localStorage.removeItem('golden_master_promo_matrix');
      Object.keys(localStorage).forEach(function (k) {
        if (k.includes('getPromotionData')) {
          localStorage.removeItem(k);
        }
      });
    } catch (e) { }
  }

  if (navigator.onLine) {
    if (refreshPromo) {
      await preloadPromotionMatrix(true);
    }
    if (typeof window.prefetchOfflineMasterData === 'function') {
      window.prefetchOfflineMasterData(true);
    }
  }
};

function renderStatsIncome(stats) {
  updateIncKpiLabels();

  var incTotal = document.getElementById('inc-total-income');
  var expTotal = document.getElementById('inc-total-expense');
  var balTotal = document.getElementById('inc-balance');
  var countTotal = document.getElementById('inc-entries-count');

  if (incTotal) incTotal.textContent = Number(stats.totalIncome || 0).toLocaleString('en-US');
  if (expTotal) expTotal.textContent = Number(stats.totalExpense || 0).toLocaleString('en-US');
  if (balTotal) balTotal.textContent = Number(stats.balance || 0).toLocaleString('en-US');
  if (countTotal) countTotal.textContent = Number(incomeTotalRows || 0).toLocaleString('en-US');

  setTimeout(adjustIncKpiFontSizes, 50);
}

function renderTableIncome() {
  var tbody = document.getElementById('income-table-body');
  if (!tbody) return;

  var searchInput = document.getElementById('income-search');
  var searchVal = searchInput ? searchInput.value.trim() : '';

  var fromEl = document.getElementById('income-date-from');
  var toEl = document.getElementById('income-date-to');
  var fromDate = fromEl ? fromEl.value : '';
  var toDate = toEl ? toEl.value : '';

  var filteredRows = filterIncomeData(incomeActiveData, searchVal, fromDate, toDate);

  if (!filteredRows || filteredRows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="19" class="text-center py-8 text-slate-500 font-bold">ရှာဖွေမှုနှင့် ကိုက်ညီသော ဝင်ငွေစာရင်း မရှိပါ။</td></tr>';
    return;
  }

  var isViewer = (localStorage.getItem('golden_user_role') === "Viewer");

  tbody.innerHTML = filteredRows.map(function (row) {
    var isPending = Boolean(row.isOfflinePending);
    var mutation = typeof window.canUserMutateRecord === 'function'
      ? window.canUserMutateRecord(row.date || row.effDate)
      : { allowed: true };

    var isPolicyLocked = !mutation.allowed && !isPending;
    var isLocked = Boolean(row.isLocked || isViewer || isPending || isPolicyLocked);
    var lockClass = isLocked ? "opacity-30 cursor-not-allowed pointer-events-none" : "hover:text-white";
    var lockTitle = isPending ? "Pending Offline Sync" : (isPolicyLocked ? mutation.reason : (row.isLocked ? "Locked" : ""));
    var disabledAttr = isLocked ? 'disabled' : '';

    var catBadge = isPending
      ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-500/20 text-amber-300 border border-amber-500/30 animate-pulse">⏳ PENDING</span>'
      : (typeof window.formatCategoryBadgeHtml === 'function' ? window.formatCategoryBadgeHtml(row.category) : window.escapeHtml(row.category));

    var debitStr = row.debit > 0 ? Number(row.debit).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-';
    var creditStr = row.credit > 0 ? Number(row.credit).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-';
    var autStr = row.autAmount > 0 ? Number(row.autAmount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-';

    var displayNo = Math.floor(window.parseCleanNum(row.no || row.id)) || 1;

    return '<tr class="hover:bg-slate-800/30 text-slate-300 ' + (isPending ? 'bg-amber-500/5' : '') + '">' +
      '<td class="text-center font-mono font-semibold text-slate-500 py-3 px-2">' + (isPending ? '<i class="fa-solid fa-clock text-amber-400"></i>' : displayNo) + '</td>' +
      '<td class="font-mono text-xs py-3 px-2">' + (window.escapeHtml(row.effDate) || '-') + '</td>' +
      '<td class="font-mono text-xs py-3 px-2">' + (window.escapeHtml(row.date) || '-') + '</td>' +
      '<td class="font-mono font-bold text-indigo-300 py-3 px-2">' + (window.escapeHtml(row.fy) || '-') + '</td>' +
      '<td class="font-mono font-bold py-3 px-2">' + (window.escapeHtml(row.id) || '-') + '</td>' +
      '<td class="font-mono font-bold text-indigo-400 py-3 px-2">' + (window.escapeHtml(row.fyid) || '-') + '</td>' +
      '<td class="font-bold text-slate-100 py-3 px-2">' + (window.escapeHtml(row.fyidName) || '-') + '</td>' +
      '<td class="py-3 px-2">' + (window.escapeHtml(row.class) || '-') + '</td>' +
      '<td class="py-3 px-2">' + catBadge + '</td>' +
      '<td class="font-semibold text-slate-200 py-3 px-2">' + (window.escapeHtml(row.accountName) || '-') + '</td>' +
      '<td class="font-bold text-slate-400 py-3 px-2">' + (window.escapeHtml(row.method) || '-') + '</td>' +
      '<td class="text-right text-rose-400 font-mono font-bold py-3 px-2">' + debitStr + '</td>' +
      '<td class="text-right text-emerald-400 font-mono font-bold py-3 px-2">' + creditStr + '</td>' +
      '<td class="text-right text-indigo-400 font-mono font-bold py-3 px-2">' + autStr + '</td>' +
      '<td class="text-xs py-3 px-2">' + (window.escapeHtml(row.promo) || '-') + '</td>' +
      '<td class="font-mono text-xs py-3 px-2">' + (window.escapeHtml(row.my) || '-') + '</td>' +
      '<td class="font-mono text-xs text-slate-400 py-3 px-2">' + (window.escapeHtml(row.vrNo) || '-') + '</td>' +
      '<td class="max-w-xs truncate text-xs text-slate-400 py-3 px-2" title="' + window.escapeHtml(row.remark) + '">' + (window.escapeHtml(row.remark) || '-') + '</td>' +
      '<td class="right-0 sticky bg-[#0c1322] border-l border-slate-800 shadow-lg text-center py-3 px-2">' +
      '<div class="flex items-center justify-center gap-2">' +
      '<button onclick="printInvoice(\'' + window.escapeJsAttr(row.uniqueId) + '\')" class="p-1 text-emerald-400 hover:text-emerald-300 transition" title="Print Receipt"><i class="fa-solid fa-print"></i></button>' +
      (isPending
        ? '<span class="text-[10px] text-amber-400 font-bold italic">Waiting</span>'
        : '<button onclick="editIncomeEntry(\'' + window.escapeJsAttr(row.uniqueId) + '\')" class="p-1 text-indigo-400 hover:text-indigo-300 transition ' + lockClass + '" title="Edit ' + lockTitle + '" ' + disabledAttr + '><i class="fa-solid fa-pen-to-square"></i></button>' +
        '<button onclick="deleteIncomeEntry(\'' + window.escapeJsAttr(row.uniqueId) + '\')" class="p-1 text-rose-400 hover:text-rose-300 transition ' + lockClass + '" title="Delete ' + lockTitle + '" ' + disabledAttr + '><i class="fa-solid fa-trash"></i></button>') +
      '</div>' +
      '</td>' +
      '</tr>';
  }).join('');
}

/**
 * 💡 2. Debounced, Race-Proof & 1-Row FY-Aware Student Lookup (1,230 rows -> 1 row!)
 */
async function onStudentIdOrFYChangeIncome() {
  var mySeq = ++gIncStudentLookupSeq; // 🛡️ Prevents out-of-order response overwriting newer Student ID!
  var fyRawVal = document.getElementById('inc-fy')?.value || window.getCurrentAcademicYear();
  var fyVal = String(fyRawVal).trim().replace(/^FY\s*/i, '');
  var idVal = document.getElementById('inc-id-search')?.value.trim();

  var fyidShow = document.getElementById('inc-fyid-show');
  var fyidNameShow = document.getElementById('inc-fyidname-show');

  if (!idVal) {
    if (fyidShow) fyidShow.value = "";
    if (fyidNameShow) fyidNameShow.value = "";
    if (document.getElementById('inc-class')) document.getElementById('inc-class').value = "";
    if (document.getElementById('inc-promo')) document.getElementById('inc-promo').value = "";
    resetIncomeAmounts(0);
    return;
  }

  var idValNum = window.parseCleanIntId(idVal);
  if (!idValNum || isNaN(idValNum) || idValNum <= 0) return;

  var fyShort = window.getFyShortCode(fyVal);
  var paddedId = String(idValNum).padStart(4, '0');
  var targetFyid = `${fyShort}-STU-${paddedId}`;

  // 📶 1. Offline-First: Check Memory Cache or LocalStorage Master Cache for selected FY (0 D1 Reads)
  if (!studentsByFyCache[fyVal]) {
    try {
      var localCached = localStorage.getItem(`golden_master_students_${fyVal}`);
      if (localCached) {
        studentsByFyCache[fyVal] = JSON.parse(localCached);
      }
    } catch (e) { }
  }

  var list = studentsByFyCache[fyVal] || [];
  var student = list.find(function (s) {
    var sFy = String(s.fy || '').trim().replace(/^FY\s*/i, '');
    var sFyid = window.sanitizeFyidStr(s.fyid || '').toLowerCase();
    var sStudentIdNum = window.parseCleanIntId(s.student_id ?? s.studentId ?? s.id);
    return (!sFy || sFy === fyVal) && (sFyid === targetFyid.toLowerCase() || sStudentIdNum === idValNum);
  });

  // 🚀 2. 1-Row Server Seek (`lookupStudentById`) — Reads 1 row instead of 1,230 rows!
  if (!student && navigator.onLine) {
    if (fyidNameShow) fyidNameShow.value = "ကျောင်းသား စာရင်း ရှာဖွေနေပါသည်...";
    try {
      var singleRes = await callApi('lookupStudentById', { studentId: idValNum, fy: fyVal }, 'GET');
      if (mySeq !== gIncStudentLookupSeq) return; // 🛡️ Stale response discarded!

      if (singleRes && singleRes.success && singleRes.data) {
        student = { ...singleRes.data, fy: fyVal };
        if (!Array.isArray(studentsByFyCache[fyVal])) studentsByFyCache[fyVal] = [];
        var alreadyCached = studentsByFyCache[fyVal].some(function (s) {
          return window.parseCleanIntId(s.student_id ?? s.studentId ?? s.id) === idValNum;
        });
        if (!alreadyCached) studentsByFyCache[fyVal].push(student);
      }
    } catch (e) {
      console.warn("Multi-FY lookupStudentById warning:", e);
    }
  }

  if (mySeq !== gIncStudentLookupSeq) return; // 🛡️ Double-check before mutating DOM

  if (student) {
    var stuFyClean = String(student.fy || fyVal).trim().replace(/^FY\s*/i, '');
    var actualFyid = (stuFyClean === fyVal && student.fyid)
      ? window.sanitizeFyidStr(student.fyid)
      : targetFyid;
    var actualName = String(student.name || student.fyidName || student.fyid_name || '').replace(/^(\[[^\]]+\]\s*)+/, '').trim();

    if (fyidShow) fyidShow.value = actualFyid;
    if (fyidNameShow) fyidNameShow.value = actualName;

    var classEl = document.getElementById('inc-class');
    var catEl = document.getElementById('inc-category');
    var promoEl = document.getElementById('inc-promo');

    if (classEl) classEl.value = student.class || '';
    if (catEl) catEl.value = student.category || 'Boarder';
    if (promoEl) promoEl.value = student.promo || 'Original price';

    await onAccountNameOrCategoryChangeIncome();
  } else {
    if (fyidShow) fyidShow.value = targetFyid;
    if (fyidNameShow) fyidNameShow.value = "ကျောင်းသား စာရင်း ရှာမတွေ့ပါ။";

    if (document.getElementById('inc-class')) document.getElementById('inc-class').value = "";
    if (document.getElementById('inc-promo')) document.getElementById('inc-promo').value = "";

    resetIncomeAmounts(0);
  }
}

function resetIncomeAmounts(amount = 0) {
  var autAmtEl = document.getElementById('inc-autamount') || document.getElementById('inc-aut-amount');
  var creditEl = document.getElementById('inc-credit') || document.getElementById('income-credit');
  var debitEl = document.getElementById('inc-debit') || document.getElementById('income-debit');

  if (autAmtEl) autAmtEl.value = amount;
  if (creditEl) creditEl.value = amount;
  if (debitEl) debitEl.value = 0;
}

/**
 * 💡 3. Strict FY-First Promotion Matrix Rate Auto-Calculation
 */
async function onAccountNameOrCategoryChangeIncome() {
  var fyVal = document.getElementById('inc-fy')?.value || window.getCurrentAcademicYear();
  var cleanFy = String(fyVal).trim().replace(/^FY\s*/i, '');

  var accEl = document.getElementById('inc-account-name') || document.getElementById('inc-account');
  var accountName = accEl ? accEl.value : 'Registration';

  var classVal = String(document.getElementById('inc-class')?.value || '').trim();
  var categoryVal = String(document.getElementById('inc-category')?.value || 'Boarder').trim();
  var promoVal = String(document.getElementById('inc-promo')?.value || 'Original price').trim();

  var autAmtEl = document.getElementById('inc-autamount') || document.getElementById('inc-aut-amount');
  var creditEl = document.getElementById('inc-credit') || document.getElementById('income-credit');
  var debitEl = document.getElementById('inc-debit') || document.getElementById('income-debit');

  if (accountName !== "Registration" && accountName !== "Services") {
    if (autAmtEl) autAmtEl.value = 0;
    if (creditEl) creditEl.value = 0;
    if (debitEl) debitEl.value = 0;
    if (typeof updateSplitAmountsIncome === 'function') updateSplitAmountsIncome();
    return;
  }

  // Ensure session-fresh Promotion Matrix (and auto-refresh once if selected FY is missing from cache)
  var hasSelectedFyInCache = Array.isArray(promoMatrixCache) && promoMatrixCache.some(function (r) {
    return String(r.fy || '').trim().replace(/^FY\s*/i, '') === cleanFy;
  });

  if ((!Array.isArray(promoMatrixCache) || promoMatrixCache.length === 0 || (!hasSelectedFyInCache && !gPromoMatrixLoadedThisSession)) && navigator.onLine) {
    await preloadPromotionMatrix(!gPromoMatrixLoadedThisSession);
  } else if (!Array.isArray(promoMatrixCache) || promoMatrixCache.length === 0) {
    try {
      var cachedPromo = localStorage.getItem('golden_master_promo_matrix');
      if (cachedPromo) promoMatrixCache = JSON.parse(cachedPromo);
    } catch (e) { }
  }

  var calculatedFee = 0;

  if (promoMatrixCache && Array.isArray(promoMatrixCache) && classVal) {
    var cleanClass = classVal.toLowerCase().replace(/\s+/g, '');
    var cleanCat = categoryVal.toLowerCase().replace(/\s+/g, '');

    // 🎯 Priority 1: Exact Selected FY + Exact Class + Exact Category
    var match = promoMatrixCache.find(function (r) {
      var rFy = String(r.fy || '').trim().replace(/^FY\s*/i, '');
      var rClass = String(r.class || '').trim().toLowerCase().replace(/\s+/g, '');
      var rCat = String(r.category || '').trim().toLowerCase().replace(/\s+/g, '');
      return (rFy === cleanFy) && (rClass === cleanClass) && (rCat === cleanCat);
    });

    // 🎯 Priority 2: Exact Selected FY + Exact Class (Category fallback within same FY)
    if (!match) {
      match = promoMatrixCache.find(function (r) {
        var rFy = String(r.fy || '').trim().replace(/^FY\s*/i, '');
        var rClass = String(r.class || '').trim().toLowerCase().replace(/\s+/g, '');
        return (rFy === cleanFy) && (rClass === cleanClass);
      });
    }

    // 🎯 Priority 3: Cross-FY Fallback (Only if selected FY has no rate configured yet)
    if (!match) {
      match = promoMatrixCache.find(function (r) {
        var rClass = String(r.class || '').trim().toLowerCase().replace(/\s+/g, '');
        var rCat = String(r.category || '').trim().toLowerCase().replace(/\s+/g, '');
        return (rClass === cleanClass) && (rCat === cleanCat);
      });
    }

    if (!match) {
      match = promoMatrixCache.find(function (r) {
        return r.class && r.class.toLowerCase().replace(/\s+/g, '') === cleanClass;
      });
    }

    if (match) {
      if (accountName === "Registration") {
        calculatedFee = Number(match.registration ?? match.Registration ?? 0);
      } else if (accountName === "Services") {
        var pClean = promoVal.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (pClean.includes('proa')) calculatedFee = Number(match.proA ?? match.pro_a ?? 0);
        else if (pClean.includes('prob')) calculatedFee = Number(match.proB ?? match.pro_b ?? 0);
        else if (pClean.includes('proc')) calculatedFee = Number(match.proC ?? match.pro_c ?? 0);
        else if (pClean.includes('prod')) calculatedFee = Number(match.proD ?? match.pro_d ?? 0);
        else if (pClean.includes('proe')) calculatedFee = Number(match.proE ?? match.pro_e ?? 0);
        else if (pClean.includes('half')) calculatedFee = Number(match.halfScholar ?? match.half_scholar ?? 0);
        else if (pClean.includes('full')) calculatedFee = Number(match.fullScholar ?? match.full_scholar ?? 0);
        else calculatedFee = Number(match.originalPrice ?? match.original_price ?? 0);
      }
    }
  }

  if (autAmtEl) autAmtEl.value = calculatedFee;
  if (creditEl) creditEl.value = calculatedFee;
  if (debitEl) debitEl.value = 0;

  if (typeof updateSplitAmountsIncome === 'function') {
    updateSplitAmountsIncome();
  }
}

/**
 * 💡 Toggle Split Payment UI & Auto Sync Split Amounts
 */
function toggleSplitPaymentIncome() {
  var isSplit = document.getElementById('inc-is-split')?.checked;
  var normalDiv = document.getElementById('inc-normal-payment-div');
  var splitDiv = document.getElementById('inc-split-payment-div');

  if (isSplit) {
    if (normalDiv) normalDiv.classList.add('hidden');
    if (splitDiv) splitDiv.classList.remove('hidden');
    updateSplitAmountsIncome();
  } else {
    if (normalDiv) normalDiv.classList.remove('hidden');
    if (splitDiv) splitDiv.classList.add('hidden');
  }
}

function updateSplitAmountsIncome() {
  var isSplit = document.getElementById('inc-is-split')?.checked;
  if (!isSplit) return;

  var creditEl = document.getElementById('inc-credit') || document.getElementById('income-credit');
  var totalAmt = parseFloat(creditEl?.value || 0);

  var cashInput = document.getElementById('inc-cash-amount');
  var bankInput = document.getElementById('inc-bank-amount');

  if (cashInput && bankInput) {
    var cashVal = parseFloat(cashInput.value || 0);
    if (cashVal === 0 && totalAmt > 0) {
      cashInput.value = totalAmt;
      bankInput.value = 0;
    }
  }
}

/**
 * 💡 4. Event Binder (250ms Debounce on ID typing, Immediate on FY/Account/Class/Promo change!)
 */
function bindIncomeModalLiveEvents() {
  var fyEl = document.getElementById('inc-fy');
  if (fyEl) {
    fyEl.onchange = function () {
      clearTimeout(gIncStudentLookupTimer);
      onStudentIdOrFYChangeIncome();
    };
  }

  var idSearchEl = document.getElementById('inc-id-search');
  if (idSearchEl) {
    idSearchEl.oninput = function () {
      clearTimeout(gIncStudentLookupTimer);
      gIncStudentLookupTimer = setTimeout(onStudentIdOrFYChangeIncome, 250);
    };
  }

  var accEl = document.getElementById('inc-account-name') || document.getElementById('inc-account');
  if (accEl) accEl.onchange = onAccountNameOrCategoryChangeIncome;

  var catEl = document.getElementById('inc-category');
  if (catEl) catEl.onchange = onAccountNameOrCategoryChangeIncome;

  var classEl = document.getElementById('inc-class');
  if (classEl) classEl.onchange = onAccountNameOrCategoryChangeIncome;

  var promoEl = document.getElementById('inc-promo');
  if (promoEl) {
    promoEl.onchange = onAccountNameOrCategoryChangeIncome;
    promoEl.oninput = onAccountNameOrCategoryChangeIncome;
  }
}

/**
 * 💡 Modal Form Controls
 */
async function openAddModalIncome() {
  var form = document.getElementById('income-form');
  if (form) form.reset();

  var uidEl = document.getElementById('inc-uniqueId');
  if (uidEl) uidEl.value = "";

  var today = new Date().toISOString().slice(0, 10);
  var dateEl = document.getElementById('inc-date');
  if (dateEl) dateEl.value = today;

  var effDateEl = document.getElementById('inc-effdate');
  if (effDateEl) effDateEl.value = today;

  resetIncomeAmounts(0);
  populateFYDropdownIncome();
  toggleSplitPaymentIncome();
  bindIncomeModalLiveEvents();

  var titleEl = document.getElementById('inc-form-title');
  if (titleEl) titleEl.innerText = "Add Income Entry";

  var modalEl = document.getElementById('income-modal');
  if (modalEl) modalEl.classList.remove('hidden');

  await preloadPromotionMatrix();
}

function closeIncomeModal() {
  var modal = document.getElementById('income-modal');
  if (modal) modal.classList.add('hidden');
}

function populateFYDropdownIncome() {
  var fySelect = document.getElementById('inc-fy');
  if (!fySelect) return;

  var currentFy = window.getCurrentAcademicYear();
  var startYear = parseInt(String(currentFy).split('-')[0], 10) || new Date().getFullYear();
  var options = [
    `${startYear - 1}-${startYear}`,
    `${startYear}-${startYear + 1}`,
    `${startYear + 1}-${startYear + 2}`
  ];

  var defaultModalFy = incomeFyFilter && options.indexOf(incomeFyFilter) !== -1 ? incomeFyFilter : currentFy;
  fySelect.innerHTML = options.map(function (fy) { return '<option value="' + fy + '">' + fy + '</option>'; }).join('');
  fySelect.value = defaultModalFy;
}

/**
 * 💡 Save / Submit Income Entry with Double Submit Lock & Offline Interceptor Support
 */
async function saveIncomeForm(e) {
  if (e && e.preventDefault) e.preventDefault();

  if (isIncomeSubmitting) return;
  isIncomeSubmitting = true;

  var isSplit = document.getElementById('inc-is-split')?.checked;
  var fyidShowVal = document.getElementById('inc-fyid-show')?.value;
  var fyidNameVal = document.getElementById('inc-fyidname-show')?.value || "";

  if (
    fyidShowVal === "Not Found" ||
    !fyidShowVal ||
    fyidShowVal.includes("ကျောင်းသား ရှာမတွေ့ပါ") ||
    fyidNameVal.includes("ကျောင်းသား စာရင်း ရှာမတွေ့ပါ")
  ) {
    isIncomeSubmitting = false;
    if (typeof showToast === 'function') showToast("ERROR", "ကျောင်းသား စာရင်း ရှာမတွေ့သဖြင့် သွင်းယူ၍ မရပါ။");
    return;
  }

  var autAmtEl = document.getElementById('inc-autamount') || document.getElementById('inc-aut-amount');
  var accEl = document.getElementById('inc-account-name') || document.getElementById('inc-account');
  var creditEl = document.getElementById('inc-credit') || document.getElementById('income-credit');
  var debitEl = document.getElementById('inc-debit') || document.getElementById('income-debit');

  var payload = {
    uniqueId: document.getElementById('inc-uniqueId')?.value || "",
    id: parseInt(document.getElementById('inc-id-search')?.value, 10) || 0,
    date: document.getElementById('inc-date')?.value || "",
    effDate: document.getElementById('inc-effdate')?.value || "",
    fy: document.getElementById('inc-fy')?.value || window.getCurrentAcademicYear(),
    fyid: fyidShowVal,
    fyidName: fyidNameVal,
    class: document.getElementById('inc-class')?.value || "",
    category: document.getElementById('inc-category')?.value || "Boarder",
    promo: document.getElementById('inc-promo')?.value || "Original price",
    accountName: accEl ? accEl.value : "Registration",
    autAmount: parseFloat(autAmtEl?.value) || 0,
    remark: document.getElementById('inc-remark')?.value || "",
    isSplit: isSplit,

    method: document.getElementById('inc-method')?.value || "Cash",
    debit: parseFloat(debitEl?.value) || 0,
    credit: parseFloat(creditEl?.value) || 0,

    cashAmount: parseFloat(document.getElementById('inc-cash-amount')?.value) || 0,
    bankAmount: parseFloat(document.getElementById('inc-bank-amount')?.value) || 0
  };

  try {
    closeIncomeModal();
    if (typeof toggleLoading === 'function') toggleLoading(true);

    var actionName = payload.uniqueId ? 'updateIncomeEntry' : 'saveIncomeEntry';
    var res = await callApi(actionName, payload);

    if (res && res.success) {
      if (typeof showToast === 'function') showToast("SUCCESS", "ဝင်ငွေစာရင်း သိမ်းဆည်းမှု အောင်မြင်ပါသည်။");
      // 🎯 သွင်းလိုက်သော FY (ဥပမာ 2027-2028) သို့ Table FY Filter ကို အလိုအလျောက် ပြောင်း၍ ချက်ချင်းပြသပေးမည်
      if (payload.fy) {
        incomeFyFilter = String(payload.fy).replace(/^FY\s*/i, '').trim();
        incomePage = 1;
      }
      await loadIncomeData(true, true);
    } else {
      throw new Error(res?.message || "သိမ်းဆည်းမှု မအောင်မြင်ပါ။");
    }
  } catch (err) {
    if (typeof showToast === 'function') {
      showToast("ERROR", "မအောင်မြင်ပါ: " + err.message);
    }
  } finally {
    isIncomeSubmitting = false;
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

/**
 * 💡 Edit Entry (Preserves Clean FY Dropdown Selection & Original Amounts)
 */
async function editIncomeEntry(uniqueId) {
  var row = incomeActiveData.find(function (item) { return item.uniqueId === uniqueId; });
  if (!row) {
    if (typeof showToast === 'function') showToast("ERROR", "မူရင်း အချက်အလက် ရှာမတွေ့ပါ။");
    return;
  }

  await openAddModalIncome();

  var uidEl = document.getElementById('inc-uniqueId');
  if (uidEl) uidEl.value = row.uniqueId || "";

  var dateEl = document.getElementById('inc-date');
  if (dateEl) dateEl.value = row.date || "";

  var effDateEl = document.getElementById('inc-effdate');
  if (effDateEl) effDateEl.value = row.effDate || "";

  var fyEl = document.getElementById('inc-fy');
  if (fyEl && row.fy) {
    var cleanRowFy = String(row.fy).replace(/^FY\s*/i, '').trim();
    if (!Array.from(fyEl.options).some(function (opt) { return opt.value === cleanRowFy; })) {
      var opt = document.createElement('option');
      opt.value = cleanRowFy;
      opt.textContent = cleanRowFy;
      fyEl.appendChild(opt);
    }
    fyEl.value = cleanRowFy;
  }

  var idSearchEl = document.getElementById('inc-id-search');
  if (idSearchEl) idSearchEl.value = row.id || "";

  await onStudentIdOrFYChangeIncome();

  var classEl = document.getElementById('inc-class');
  if (classEl && row.class) classEl.value = row.class;

  var catEl = document.getElementById('inc-category');
  if (catEl) catEl.value = row.category || "Boarder";

  var promoEl = document.getElementById('inc-promo');
  if (promoEl && row.promo) promoEl.value = row.promo;

  var accEl = document.getElementById('inc-account-name') || document.getElementById('inc-account');
  if (accEl) accEl.value = row.accountName || "Registration";

  var methodEl = document.getElementById('inc-method');
  if (methodEl) methodEl.value = row.method || "Cash";

  var debitEl = document.getElementById('inc-debit') || document.getElementById('income-debit');
  if (debitEl) debitEl.value = row.debit || 0;

  var creditEl = document.getElementById('inc-credit') || document.getElementById('income-credit');
  if (creditEl) creditEl.value = row.credit || 0;

  var autAmtEl = document.getElementById('inc-autamount') || document.getElementById('inc-aut-amount');
  if (autAmtEl) autAmtEl.value = row.autAmount || 0;

  var remarkEl = document.getElementById('inc-remark');
  if (remarkEl) remarkEl.value = row.remark || "";

  var titleEl = document.getElementById('inc-form-title');
  if (titleEl) titleEl.innerText = "Edit Income Entry";
}

/**
 * 💡 Delete Entry
 */
async function deleteIncomeEntry(uniqueId) {
  if (!confirm("ဤ ဝင်ငွေမှတ်တမ်းအား အပြီးတိုင် ဖျက်သိမ်းလိုပါသလား။\n(ခွဲပေးချေမှုဖြစ်ပါက သက်ဆိုင်သော စာရင်းများပါ အတူတကွ ဖျက်သိမ်းသွားမည် ဖြစ်ပါသည်။)")) {
    return;
  }

  try {
    if (typeof toggleLoading === 'function') toggleLoading(true);
    var res = await callApi('deleteIncomeEntry', { uniqueId: uniqueId });

    if (res && res.success) {
      if (typeof showToast === 'function') showToast("SUCCESS", "ဝင်ငွေစာရင်း ဖျက်သိမ်းခြင်း အောင်မြင်ပါသည်။");
      await loadIncomeData(true, true);
    } else {
      throw new Error(res?.message || "ဖျက်သိမ်းမှု မအောင်မြင်ပါ။");
    }
  } catch (err) {
    if (typeof showToast === 'function') showToast("ERROR", "ဖျက်သိမ်းမှု အမှား: " + err.message);
  } finally {
    if (typeof toggleLoading === 'function') toggleLoading(false);
  }
}

function changePageIncome(dir) {
  if (dir === -1 && incomePage > 1) {
    incomePage--;
    loadIncomeData(false);
  } else if (dir === 1 && (incomePage * incomeLimit) < incomeTotalRows) {
    incomePage++;
    loadIncomeData(false);
  }
}

function updatePaginationUIIncome() {
  var info = document.getElementById('inc-pagination-info');
  if (info) {
    var start = incomeTotalRows === 0 ? 0 : (incomePage - 1) * incomeLimit + 1;
    var end = Math.min(incomePage * incomeLimit, incomeTotalRows);
    info.innerHTML = 'Showing <span class="text-indigo-400 font-extrabold">' + start + '</span> to <span class="text-indigo-400 font-extrabold">' + end + '</span> of <span class="text-indigo-400 font-extrabold">' + incomeTotalRows + '</span> entries';
  }

  var prevBtn = document.getElementById('inc-btn-prev');
  if (prevBtn) prevBtn.disabled = (incomePage === 1);

  var nextBtn = document.getElementById('inc-btn-next');
  if (nextBtn) nextBtn.disabled = (incomePage * incomeLimit >= incomeTotalRows);
}

function exportToCSVIncome() {
  if (!incomeActiveData || incomeActiveData.length === 0) {
    if (typeof showToast === 'function') showToast("ERROR", "ထုတ်ယူရန် မည်သည့် စာရင်းမျှ မရှိပါ။");
    return;
  }

  var csv = "NO,EFFECT DATE,DATE,FY,ID,FYID,FYID NAME,CLASS,CATEGORY,ACCOUNT NAME,METHOD,DEBIT,CREDIT,AUT AMOUNT,PROMO,MY,VR NO,REMARK,UNIQUEID\n";
  incomeActiveData.forEach(function (r) {
    csv += (r.no || '') + ',' +
      window.safeCsvCell(r.effDate || '') + ',' +
      window.safeCsvCell(r.date || '') + ',' +
      window.safeCsvCell(r.fy || '') + ',' +
      window.safeCsvCell(r.id || '') + ',' +
      window.safeCsvCell(r.fyid || '') + ',' +
      window.safeCsvCell(r.fyidName || '') + ',' +
      window.safeCsvCell(r.class || '') + ',' +
      window.safeCsvCell(r.category || '') + ',' +
      window.safeCsvCell(r.accountName || '') + ',' +
      window.safeCsvCell(r.method || '') + ',' +
      (r.debit || 0) + ',' +
      (r.credit || 0) + ',' +
      (r.autAmount || 0) + ',' +
      window.safeCsvCell(r.promo || '') + ',' +
      window.safeCsvCell(r.my || '') + ',' +
      window.safeCsvCell(r.vrNo || '') + ',' +
      window.safeCsvCell(r.remark || '') + ',' +
      window.safeCsvCell(r.uniqueId || '') + '\n';
  });

  var blob = new Blob(["\uFEFF" + csv], { type: 'text/csv;charset=utf-8;' });
  var link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `income_book_${new Date().toISOString().slice(0, 10)}.csv`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/**
 * 💡 Universal Invoice Printer (A4 Landscape -> Dual A5 Portrait Side-by-Side)
 */
function printInvoice(uniqueId) {
  var row = incomeActiveData.find(function (item) { return (item.uniqueId === uniqueId || item.uniqueid === uniqueId); });

  if (!row && window.OfflineSync) {
    const queue = window.OfflineSync.getQueue();
    const qItem = queue.find(item => item.id === uniqueId || item.payload?.uniqueId === uniqueId);
    if (qItem) {
      row = { ...qItem.payload, uniqueId: qItem.id };
    }
  }

  if (!row && window.allCashierData && Array.isArray(window.allCashierData)) {
    row = window.allCashierData.find(function (item) { return (item.uniqueId === uniqueId || item.uniqueid === uniqueId); });
  }

  if (!row) {
    if (typeof showToast === 'function') showToast("ERROR", "ပြေစာ ထုတ်ယူရန် အချက်အလက် ရှာမတွေ့ပါ။");
    return;
  }

  var rawFullName = String(row.fyidName || row.name || '').trim();
  var studentName = rawFullName.replace(/^\[.*?\]\s*/, '').trim() || rawFullName || '-';

  var displayAmount = Number(row.credit || 0);
  var displayDesc = row.accountName || row.category || "Services";
  var officialVrNo = row.vrNo || '-';

  if (Number(row.debit || 0) > 0) {
    displayAmount = -Number(row.debit);
    displayDesc = (row.accountName || row.category || 'Fee') + " (Refund)";
  }

  var displayMonth = String(row.my || '-').trim();
  if (/^[A-Za-z]{3}-\d{2}$/.test(displayMonth)) {
    var mParts = displayMonth.split('-');
    displayMonth = mParts[0] + '-20' + mParts[1];
  }

  var formattedAmount = Number(displayAmount).toLocaleString('en-US') + " MMK";

  var copies = ['received', 'customer'];
  copies.forEach(function (copy) {
    var nameEl = document.getElementById(`print-${copy}-name`);
    if (nameEl) nameEl.textContent = studentName;

    var dateEl = document.getElementById(`print-${copy}-date`);
    if (dateEl) {
      var rawDate = row.date || row.effDate || '';
      if (rawDate && rawDate.includes('-')) {
        var p = rawDate.split('-');
        if (p.length === 3 && p[0].length === 4) rawDate = `${p[2]}-${p[1]}-${p[0]}`;
      }
      dateEl.textContent = rawDate || '-';
    }

    var classVal = row.class || '-';
    var catVal = row.category || '';
    var displayClassCat = catVal ? `${classVal} | ${catVal}` : classVal;

    var classEl = document.getElementById(`print-${copy}-class`);
    if (classEl) classEl.textContent = displayClassCat;

    var catEl = document.getElementById(`print-${copy}-category`);
    if (catEl) catEl.textContent = row.category || '-';

    var idEl = document.getElementById(`print-${copy}-id`);
    if (idEl) idEl.textContent = row.fyid || row.id || '-';

    var vrEl = document.getElementById(`print-${copy}-vrno`);
    if (vrEl) vrEl.textContent = officialVrNo;

    var bodyEl = document.getElementById(`print-${copy}-table-body`);
    if (bodyEl) {
      bodyEl.innerHTML =
        '<tr style="border: none !important; background: transparent !important;">' +
        '<td style="padding: 8px 6px !important; text-align: left !important; color: #000000 !important; border: none !important; font-weight: 500 !important;">' + window.escapeHtml(displayDesc) + '</td>' +
        '<td style="padding: 8px 6px !important; text-align: center !important; color: #000000 !important; border: none !important; font-weight: 500 !important;">' + window.escapeHtml(displayMonth) + '</td>' +
        '<td style="padding: 8px 6px !important; text-align: center !important; color: #000000 !important; border: none !important; font-weight: 500 !important;">' + window.escapeHtml(row.method || '-') + '</td>' +
        '<td style="padding: 8px 6px !important; text-align: right !important; color: #000000 !important; border: none !important; font-weight: 500 !important; white-space: nowrap !important;">' + formattedAmount + '</td>' +
        '</tr>';
    }

    var totEl = document.getElementById(`print-${copy}-total`);
    if (totEl) totEl.textContent = formattedAmount;
  });

  var pageStyle = document.getElementById('dynamic-invoice-landscape-style');
  if (!pageStyle) {
    pageStyle = document.createElement('style');
    pageStyle.id = 'dynamic-invoice-landscape-style';
    document.head.appendChild(pageStyle);
  }
  pageStyle.innerHTML = '@media print { @page { size: A4 landscape !important; margin: 0 !important; } }';

  document.body.classList.remove('print-mode-payslip');
  document.body.classList.add('print-mode-invoice');

  setTimeout(function () {
    window.print();
    setTimeout(function () {
      document.body.classList.remove('print-mode-invoice');
      if (pageStyle) pageStyle.innerHTML = '';
    }, 500);
  }, 100);
}

/**
 * 💡 Ensure & Populate Income FY Filter Dropdown (Auto-injects into DOM if missing in income.html)
 */
function ensureIncomeFyFilterDropdown() {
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

  // Ensure Scoped Styles exist even if income.html was cached
  if (!document.getElementById('g-toolbar-shared-style')) {
    var st = document.createElement('style');
    st.id = 'g-toolbar-shared-style';
    st.textContent =
      '.g-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;width:100%;box-sizing:border-box;background:#0c1322;border:1px solid #1e293b;border-radius:12px;padding:8px 12px;}' +
      '.g-toolbar-left{display:flex;flex-wrap:wrap;align-items:center;gap:8px;flex:1 1 auto;min-width:0;}' +
      '.g-search-wrap{position:relative;flex:1 1 200px;max-width:265px;min-width:165px;}' +
      '.g-search-icon{position:absolute;left:11px;top:50%;transform:translateY(-50%);color:#64748b;font-size:11px;pointer-events:none;}' +
      '.g-search-input{width:100%;height:34px;box-sizing:border-box;padding:0 10px 0 32px;font-size:12px;color:#f8fafc;background:#0f172a;border:1px solid #1e293b;border-radius:8px;outline:none;}' +
      '.g-search-input:focus{border-color:#6366f1;}' +
      '.g-fy-pill{position:relative;display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 10px;background:#0f172a;border:1px solid #1e293b;border-radius:8px;flex-shrink:0;box-sizing:border-box;}' +
      '.g-fy-select{background:transparent;color:#f1f5f9;font-size:12px;font-weight:700;border:none;outline:none;cursor:pointer;appearance:none;-webkit-appearance:none;padding-right:14px;}' +
      '.g-fy-select option{background:#0f172a;color:#f1f5f9;}' +
      '.g-fy-caret{position:absolute;right:9px;top:50%;transform:translateY(-50%);color:#94a3b8;font-size:9px;pointer-events:none;}' +
      '.g-qdate-group{position:relative;display:inline-flex;align-items:center;gap:2px;height:34px;padding:2px;background:#0f172a;border:1px solid #1e293b;border-radius:8px;flex-shrink:0;box-sizing:border-box;}' +
      '.g-qdate-btn{height:28px;padding:0 10px;border-radius:6px;border:1px solid transparent;background:transparent;color:#94a3b8;font-size:11px;font-weight:700;cursor:pointer;white-space:nowrap;outline:none;display:inline-flex;align-items:center;justify-content:center;}' +
      '.g-qdate-btn:hover{color:#f8fafc;background:rgba(30,41,59,0.5);}' +
      '.g-qdate-btn.is-active{background:rgba(79,70,229,0.25);color:#a5b4fc;border:1px solid rgba(99,102,241,0.45);}' +
      '.g-date-popover{display:none;position:absolute;left:0;top:calc(100% + 8px);z-index:60;background:#0e172a;border:1px solid #334155;border-radius:12px;padding:10px 12px;box-shadow:0 20px 40px rgba(0,0,0,0.65);align-items:center;gap:8px;flex-wrap:wrap;width:max-content;max-width:92vw;}' +
      '.g-date-field{display:inline-flex;align-items:center;gap:6px;background:#090d16;border:1px solid #1e293b;border-radius:8px;padding:4px 8px;}' +
      '.g-date-field span{font-size:10px;font-weight:700;color:#94a3b8;text-transform:uppercase;}' +
      '.g-date-field input{background:transparent;border:none;color:#f8fafc;font-size:11px;outline:none;cursor:pointer;}' +
      '.g-popover-reset{background:transparent;border:none;color:#fb7185;font-size:11px;font-weight:700;padding:4px 8px;cursor:pointer;outline:none;}' +
      '.g-toolbar-right{display:flex;align-items:center;gap:6px;flex-shrink:0;margin-left:auto;}' +
      '.g-act-btn{height:34px;padding:0 10px;border-radius:8px;border:none;background:transparent;color:#cbd5e1;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:6px;outline:none;}' +
      '.g-act-btn:hover{color:#ffffff;background:rgba(30,41,59,0.65);}' +
      '.g-add-btn{height:34px;padding:0 14px;border-radius:8px;border:none;background:#4f46e5;color:#ffffff;font-size:12px;font-weight:800;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:6px;outline:none;box-shadow:0 4px 12px rgba(79,70,229,0.3);}' +
      '@media(max-width:640px){.g-search-wrap{flex:1 1 100%;max-width:100%;}.g-toolbar-right{width:100%;justify-content:flex-end;}}';
    document.head.appendChild(st);
  }

  var searchEl = document.getElementById('income-search');
  if (searchEl && !document.getElementById('inc-qdate-all')) {
    var searchWrap = searchEl.parentElement;
    var leftGroup = searchWrap ? searchWrap.parentElement : null;
    var outerBar = leftGroup ? leftGroup.parentElement : null;

    if (outerBar) outerBar.className = 'g-toolbar';
    if (leftGroup) leftGroup.className = 'g-toolbar-left';
    if (searchWrap) {
      searchWrap.className = 'g-search-wrap';
      searchWrap.innerHTML =
        '<i class="fa-solid fa-magnifying-glass g-search-icon"></i>' +
        '<input type="text" id="income-search" oninput="onSearchInputIncome()" placeholder="Search student name, FYID, ID..." class="g-search-input">';
      searchWrap.querySelector('#income-search').value = searchEl.value || '';
    }

    var oldFrom = document.getElementById('income-date-from');
    var oldDateBox = oldFrom ? oldFrom.parentElement : null;
    var oldFySelect = document.getElementById('income-filter-fy');
    var oldFyBox = oldFySelect ? oldFySelect.parentElement : null;
    if (oldFyBox && oldFyBox !== leftGroup) oldFyBox.remove();
    if (oldDateBox && oldDateBox !== leftGroup) oldDateBox.remove();

    if (searchWrap) {
      searchWrap.insertAdjacentHTML('afterend',
        '<div class="g-fy-pill">' +
          '<i class="fa-regular fa-calendar-days" style="color:#818cf8;font-size:12px;"></i>' +
          '<select id="income-filter-fy" onchange="onFyFilterChangeIncome()" class="g-fy-select"></select>' +
          '<i class="fa-solid fa-chevron-down g-fy-caret"></i>' +
        '</div>' +
        '<div class="g-qdate-group">' +
          '<button type="button" id="inc-qdate-all" onclick="setQuickDateIncome(\'all\')" class="g-qdate-btn is-active">All</button>' +
          '<button type="button" id="inc-qdate-today" onclick="setQuickDateIncome(\'today\')" class="g-qdate-btn">Today</button>' +
          '<button type="button" id="inc-qdate-month" onclick="setQuickDateIncome(\'month\')" class="g-qdate-btn">This Month</button>' +
          '<button type="button" id="inc-qdate-custom-btn" onclick="toggleCustomDatePopoverIncome(event)" class="g-qdate-btn" style="padding:0 8px;" title="Custom Date Range"><i class="fa-regular fa-calendar"></i></button>' +
          '<div id="inc-custom-date-popover" class="g-date-popover" onclick="event.stopPropagation()">' +
            '<div class="g-date-field"><span>From:</span><input type="date" id="income-date-from" onchange="onCustomDateChangeIncome()"></div>' +
            '<div class="g-date-field"><span>To:</span><input type="date" id="income-date-to" onchange="onCustomDateChangeIncome()"></div>' +
            '<button type="button" onclick="clearDateFilterIncome()" class="g-popover-reset">Reset</button>' +
          '</div>' +
        '</div>'
      );
    }

    if (outerBar && outerBar.children[1]) {
      outerBar.children[1].className = 'g-toolbar-right';
      Array.from(outerBar.children[1].querySelectorAll('button')).forEach(function (btn, idx, arr) {
        btn.className = (idx === arr.length - 1) ? 'g-add-btn' : 'g-act-btn';
      });
    }
  }

  var select = document.getElementById('income-filter-fy');
  var activeFy = incomeFyFilter || (select && select.value) || cleanCur;
  if (options.indexOf(activeFy) === -1) activeFy = cleanCur;
  incomeFyFilter = activeFy;

  if (select) {
    select.innerHTML = options.map(function (fy) {
      return '<option value="' + fy + '"' + (fy === activeFy ? ' selected' : '') + '>' + fy + '</option>';
    }).join('');
    select.value = activeFy;
  }
  return activeFy;
}

function onFyFilterChangeIncome() {
  var select = document.getElementById('income-filter-fy');
  if (select && select.value) {
    incomeFyFilter = select.value;
    incomePage = 1;
    loadIncomeData(false, false);
  }
}

// 💡 EXPOSE GLOBALLY
window.loadIncomeData = loadIncomeData;
window.onSearchInputIncome = onSearchInputIncome;
window.clearDateFilterIncome = clearDateFilterIncome;
window.onStudentIdOrFYChangeIncome = onStudentIdOrFYChangeIncome;
window.onAccountNameOrCategoryChangeIncome = onAccountNameOrCategoryChangeIncome;
window.onAccountNameChangeIncome = onAccountNameOrCategoryChangeIncome;
window.bindIncomeModalLiveEvents = bindIncomeModalLiveEvents;
window.toggleSplitPaymentIncome = toggleSplitPaymentIncome;
window.openAddModalIncome = openAddModalIncome;
window.closeIncomeModal = closeIncomeModal;
window.saveIncomeForm = saveIncomeForm;
window.editIncomeEntry = editIncomeEntry;
window.deleteIncomeEntry = deleteIncomeEntry;
window.changePageIncome = changePageIncome;
window.exportToCSVIncome = exportToCSVIncome;
window.printInvoice = printInvoice;
window.updateIncKpiLabels = updateIncKpiLabels;
window.adjustIncKpiFontSizes = adjustIncKpiFontSizes;
window.preloadPromotionMatrix = preloadPromotionMatrix;
window.onFyFilterChangeIncome = onFyFilterChangeIncome;
window.setQuickDateIncome = setQuickDateIncome;
window.toggleCustomDatePopoverIncome = toggleCustomDatePopoverIncome;
window.onCustomDateChangeIncome = onCustomDateChangeIncome;