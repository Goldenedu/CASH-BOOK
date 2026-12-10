/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - FINANCIAL & DEMOGRAPHIC REPORTS CONTROLLER
 * File: js/reports.js 
 * 💡 Features: Refactored with Global api.js for DRY Principle
 * ==============================================================================
 */

var gStudentReportRawData = null;
var gIncomeDetailRawData = null;
var gFinancialReportRawData = null;
var gMonthlyIncomeRawData = null;
var gStaffFundRawData = null;

function getDynamicReportFiscalYears() {
  if (window.gAvailableFys && Array.isArray(window.gAvailableFys) && window.gAvailableFys.length > 0) return window.gAvailableFys;
  const d = new Date();
  let y = d.getFullYear();
  if (d.getMonth() < 2) y -= 1
  return [`${y - 1}-${y}`, `${y}-${y + 1}`, `${y + 1}-${y + 2}`];
}

function populateReportFyDropdowns() {
  const options = getDynamicReportFiscalYears();
  const d = new Date();
  let currentStartYear = d.getFullYear();
  if (d.getMonth() < 2) currentStartYear -= 1;
  const currentFyStr = `${currentStartYear}-${currentStartYear + 1}`;

  const dropdownIds = ['report-fin-fy', 'report-income-fy', 'report-general-fy', 'report-student-fy', 'report-staff-fund-fy'];
  dropdownIds.forEach(id => {
    const select = document.getElementById(id);
    if (select) {
      const selectedVal = select.value || currentFyStr;
      select.innerHTML = options.map(fy => `<option value="${fy}" ${fy === selectedVal ? 'selected' : ''}>FY ${fy}</option>`).join('');
    }
  });
}

function safeShowLoading(show) {
  if (typeof window.toggleLoading === 'function') window.toggleLoading(show);
  else {
    const overlay = document.getElementById('loading-overlay');
    if (overlay) overlay.classList.toggle('hidden', !show);
  }
}

function safeShowToast(msg, type = 'info') {
  if (typeof window.showToast === 'function') window.showToast((type === 'error') ? 'ERROR' : 'SUCCESS', msg);
  else console.log(`[Toast ${type}]: ${msg}`);
}

function formatNumWithCommas(val) {
  if (val === null || val === undefined || val === '') return '0';
  let s = String(val).trim().replace(/,/g, '');
  if (s.startsWith('(') && s.endsWith(')')) s = '-' + s.slice(1, -1).trim();
  const num = parseFloat(s);
  if (isNaN(num)) return String(val);
  return num.toLocaleString('en-US');
}

function cleanIntegerStr(val) {
  if (val === null || val === undefined) return '-';
  return String(val).trim().replace(/\.0+$/, '');
}

function showReportPanel(panelId) {
  populateReportFyDropdowns();
  document.querySelectorAll('.report-panel').forEach(el => el.classList.add('hidden'));

  const tabBtns = [
    { panel: 'panel-report-financial', id: 'btn-rep-fin' },
    { panel: 'panel-report-income-detail', id: 'btn-rep-indetail' },
    { panel: 'panel-report-monthly-income', id: 'btn-rep-inrep' },
    { panel: 'panel-report-student', id: 'btn-rep-student' },
    { panel: 'panel-report-staff-fund', id: 'btn-rep-staff-fund' }
  ];

  // 🎯 Solid Background မပါဘဲ အပြာရောင် Border သီးသန့်ဖြင့်သာ Highlight ပြသမည်
  const activeClass = "rep-sub-tab-btn px-4 py-2 rounded-lg text-xs font-bold transition-all flex items-center gap-2 bg-sky-500/10 text-white shadow-sm";
  const inactiveClass = "rep-sub-tab-btn px-4 py-2 rounded-lg text-xs font-bold transition-all flex items-center gap-2 text-slate-400 hover:text-white hover:bg-slate-800/30";

  tabBtns.forEach(t => {
    const btn = document.getElementById(t.id);
    if (!btn) return;
    const isActive = (t.panel === panelId);
    btn.className = isActive ? activeClass : inactiveClass;
    btn.style.border = isActive ? "1.5px solid #38bdf8" : "1.5px solid transparent";
  });

  const targetPanel = document.getElementById(panelId);
  if (targetPanel) targetPanel.classList.remove('hidden');

  if (panelId === 'panel-report-financial') loadReportFinancialData();
  else if (panelId === 'panel-report-income-detail') loadReportIncomeData();
  else if (panelId === 'panel-report-monthly-income') loadReportGeneralData();
  else if (panelId === 'panel-report-student') loadReportStudentData();
  else if (panelId === 'panel-report-staff-fund') loadReportStaffFundData();
}

// ==========================================
// 💡 1. FINANCIAL STATEMENT HANDLERS
// ==========================================

async function loadReportFinancialData(forceRefresh = false) {
  try {
    const fyVal = document.getElementById('report-fin-fy')?.value || '2026-2027';
    safeShowLoading(true);
    const res = await callApi('getFinancialReportData', { fy: fyVal, forceRefresh }, 'GET');
    if (res && res.success && res.data) {
      gFinancialReportRawData = res.data;
      renderFinancialReportData(res.data);
    }
  } catch (err) {
    safeShowToast('ဘဏ္ဍာရေး အစီရင်ခံစာ ရယူ၍ မရပါ: ' + err.message, 'error');
  } finally {
    safeShowLoading(false);
  }
}

function renderFinancialReportData(data) {
  const catBody = document.getElementById('report-fin-inc-cat-body');
  if (catBody && data.categories) {
    catBody.innerHTML = `
      <tr><td class="text-center font-bold text-slate-400 py-2">1</td><td class="font-semibold text-slate-300 py-2">Boarder</td><td class="text-right font-extrabold text-emerald-400 font-mono pr-2 py-2">${formatNumWithCommas(data.categories.boarder)} MMK</td></tr>
      <tr><td class="text-center font-bold text-slate-400 py-2">2</td><td class="font-semibold text-slate-300 py-2">Semi Boarder</td><td class="text-right font-extrabold text-emerald-400 font-mono pr-2 py-2">${formatNumWithCommas(data.categories.semiBoarder)} MMK</td></tr>
      <tr><td class="text-center font-bold text-slate-400 py-2">3</td><td class="font-semibold text-slate-300 py-2">Day Student</td><td class="text-right font-extrabold text-emerald-400 font-mono pr-2 py-2">${formatNumWithCommas(data.categories.dayStudent)} MMK</td></tr>
      <tr class="bg-emerald-500/10 font-black text-emerald-300 border-t border-emerald-500/30"><td colspan="2" class="py-2.5 uppercase tracking-wider pl-2 text-xs">Total Category Income</td><td class="text-right font-mono pr-2 text-sm">${formatNumWithCommas(data.categories.total)} MMK</td></tr>
    `;
  }

  const accBody = document.getElementById('report-fin-inc-acc-body');
  if (accBody && data.accounts) {
    accBody.innerHTML = `
      <tr><td class="text-center font-bold text-slate-400 py-2">1</td><td class="font-semibold text-slate-300 py-2">Registration</td><td class="text-right font-extrabold text-indigo-400 font-mono pr-2 py-2">${formatNumWithCommas(data.accounts.registration)} MMK</td></tr>
      <tr><td class="text-center font-bold text-slate-400 py-2">2</td><td class="font-semibold text-slate-300 py-2">Services</td><td class="text-right font-extrabold text-indigo-400 font-mono pr-2 py-2">${formatNumWithCommas(data.accounts.services)} MMK</td></tr>
      <tr><td class="text-center font-bold text-slate-400 py-2">3</td><td class="font-semibold text-slate-300 py-2">Ferry</td><td class="text-right font-extrabold text-indigo-400 font-mono pr-2 py-2">${formatNumWithCommas(data.accounts.ferry)} MMK</td></tr>
      <tr><td class="text-center font-bold text-slate-400 py-2">4</td><td class="font-semibold text-slate-300 py-2">Night Study Fees</td><td class="text-right font-extrabold text-indigo-400 font-mono pr-2 py-2">${formatNumWithCommas(data.accounts.nightStudy)} MMK</td></tr>
      <tr><td class="text-center font-bold text-slate-400 py-2">5</td><td class="font-semibold text-slate-300 py-2">Others</td><td class="text-right font-extrabold text-indigo-400 font-mono pr-2 py-2">${formatNumWithCommas(data.accounts.others)} MMK</td></tr>
      <tr class="bg-indigo-500/10 font-black text-indigo-300 border-t border-indigo-500/30"><td colspan="2" class="py-2.5 uppercase tracking-wider pl-2 text-xs">Total Account Income</td><td class="text-right font-mono pr-2 text-sm">${formatNumWithCommas(data.accounts.total)} MMK</td></tr>
    `;
  }

  const hrBody = document.getElementById('report-fin-hr-payroll-body');
  if (hrBody && data.hrPayroll) {
    const hr = data.hrPayroll;
    hrBody.innerHTML = `
      <tr>
        <td class="text-center font-bold text-slate-400 py-2">1</td>
        <td class="font-semibold text-slate-300 py-2">Full Time Bonus</td>
        <td class="text-right font-extrabold text-rose-400 font-mono pr-2 py-2">${formatNumWithCommas(hr.fullTimeBonus)} MMK</td>
      </tr>
      <tr>
        <td class="text-center font-bold text-slate-400 py-2">2</td>
        <td class="font-semibold text-slate-300 py-2">Full Time Fund</td>
        <td class="text-right font-extrabold text-rose-400 font-mono pr-2 py-2">${formatNumWithCommas(hr.fullTimeFund)} MMK</td>
      </tr>
      <tr>
        <td class="text-center font-bold text-slate-400 py-2">3</td>
        <td class="font-semibold text-slate-300 py-2">Bank Interest</td>
        <td class="text-right font-extrabold text-rose-400 font-mono pr-2 py-2">${formatNumWithCommas(hr.bankInterest)} MMK</td>
      </tr>
      <tr>
        <td class="text-center font-bold text-slate-400 py-2">4</td>
        <td class="font-semibold text-slate-300 py-2">Other</td>
        <td class="text-right font-extrabold text-rose-400 font-mono pr-2 py-2">${formatNumWithCommas(hr.other)} MMK</td>
      </tr>
      <tr class="bg-rose-500/10 font-black text-rose-300 border-t border-rose-500/30">
        <td colspan="2" class="py-2.5 uppercase tracking-wider pl-2 text-xs">Total HR Liabilities</td>
        <td class="text-right font-mono pr-2 text-sm text-rose-400">${formatNumWithCommas(hr.total)} MMK</td>
      </tr>
    `;
  }

  const expBody = document.getElementById('report-fin-exp-body');
  if (expBody) {
    const o = data.office || {};
    const k = data.kitchen || {};
    const p = data.payroll || {};

    const items = [
      { no: 1, head: 'Admin Expenses (ရုံးအုပ်ချုပ်ရေး စရိတ်)', amt: o.adminExp || 0 },
      { no: 2, head: 'Vehicle Expenses (ယာဉ်မောင်း/စက်သုံးဆီ)', amt: o.vehicleExp || 0 },
      { no: 3, head: 'Donation & Social (လှူဒါန်း/လူမှုရေး)', amt: o.donationSocial || 0 },
      { no: 4, head: 'Assets & Materials (ပစ္စည်း/ကိရိယာ)', amt: o.assetsMaterials || 0 },
      { no: 5, head: 'Construction (ဆောက်လုပ်ရေး)', amt: o.construction || 0 },
      { no: 6, head: 'HR & Staff Benefits (ဝန်ထမ်း ခံစားခွင့်)', amt: o.hrStaffBenefit || 0 },
      { no: 7, head: 'Student Refund (ကျောင်းသား ပြန်အမ်းငွေ)', amt: o.studentRefund || 0 },
      { no: 8, head: 'Ferry Payment (ဖယ်ရီကြေး ပေးချေမှု)', amt: o.ferryPayment || 0 },
      { no: 9, head: 'Drawing Acc 1 (အမှန်ထုတ်ယူငွေ ၁)', amt: o.drawingAcc1 || 0 },
      { no: 10, head: 'Drawing Acc 2 (အမှန်ထုတ်ယူငွေ ၂)', amt: o.drawingAcc2 || 0 },
      { no: 11, head: 'Kitchen - Rice & Oil (ဆန်နှင့် ဆီ)', amt: k.riceOil || 0 },
      { no: 12, head: 'Kitchen - Fish, Meat & Eggs (သားငါး ကြက်ဥ)', amt: k.fishMeatEggs || 0 },
      { no: 13, head: 'Kitchen - Beans & Vegetables (ပဲနှင့် ဟင်းသီးဟင်းရွက်)', amt: k.beansVegetables || 0 },
      { no: 14, head: 'Kitchen - Others (အထွေထွေ မီးဖိုချောင်)', amt: k.others || 0 },
      { no: 15, head: 'Kitchen - Home 1 Exp (အိမ် ၁ စရိတ်)', amt: k.home1Exp || 0 },
      { no: 16, head: 'Kitchen - Home 2 Exp (အိမ် ၂ စရိတ်)', amt: k.home2Exp || 0 },
      { no: 17, head: 'Full Time Salary (အမြဲတမ်း ဝန်ထမ်းလစာ)', amt: p.fullTimeSalary || 0 },
      { no: 18, head: 'Part Time Salary (အချိန်ပိုင်း ဝန်ထမ်းလစာ)', amt: p.partTimeSalary || 0 },
      { no: 19, head: 'Full Time Bonus (အမြဲတမ်း အပိုဆုကြေး)', amt: p.fullTimeBonus || 0 },
      { no: 20, head: 'Full Time Fund (အမြဲတမ်း ရန်ပုံငွေ)', amt: p.fullTimeFund || 0 }
    ];

    const grandTotalExp = (o.total || 0) + (k.total || 0) + (p.total || 0);

    expBody.innerHTML = items.map(item => `
      <tr class="hover:bg-slate-800/30 transition border-b border-slate-800/40">
        <td class="text-center font-bold text-slate-400 py-2.5 px-2">${item.no}</td>
        <td class="font-semibold text-slate-300 py-2.5 px-2">${window.escapeHtml(item.head)}</td>
        <td class="text-right font-bold text-rose-400 font-mono pr-2 py-2.5 px-2">${formatNumWithCommas(item.amt)} MMK</td>
      </tr>
    `).join('') + `
      <tr class="bg-rose-500/10 font-black text-rose-300 border-t-2 border-rose-500/30">
        <td colspan="2" class="py-3 uppercase tracking-wider pl-2 text-xs">Grand Total Expenses (စုစုပေါင်း ထွက်ငွေ)</td>
        <td class="text-right font-mono pr-2 py-3 text-sm font-black text-rose-400">${formatNumWithCommas(grandTotalExp)} MMK</td>
      </tr>
    `;
  }
}

function onSearchInputReportFinancial() {
  const searchVal = (document.getElementById('report-financial-search')?.value || '').toLowerCase().trim();
  const rows = document.querySelectorAll('#report-fin-inc-cat-body tr, #report-fin-inc-acc-body tr, #report-fin-exp-body tr, #report-fin-hr-payroll-body tr');

  rows.forEach(row => {
    if (row.classList.contains('font-black') || row.innerText.includes('Total')) return;
    const text = row.innerText.toLowerCase();
    row.style.display = (!searchVal || text.includes(searchVal)) ? '' : 'none';
  });
}

function exportToCSVReportFinancial() {
  if (!gFinancialReportRawData) {
    safeShowToast('ထုတ်ယူရန် ဘဏ္ဍာရေး အစီရင်ခံစာ အချက်အလက် မရှိပါ။', 'warning');
    return;
  }

  const d = gFinancialReportRawData;
  let csv = "SECTION,HEAD / CATEGORY,AMOUNT (MMK)\n";

  if (d.categories) {
    csv += `${window.safeCsvCell("Income by Category")},${window.safeCsvCell("Boarder")},${d.categories.boarder || 0}\n`;
    csv += `${window.safeCsvCell("Income by Category")},${window.safeCsvCell("Semi Boarder")},${d.categories.semiBoarder || 0}\n`;
    csv += `${window.safeCsvCell("Income by Category")},${window.safeCsvCell("Day Student")},${d.categories.dayStudent || 0}\n`;
    csv += `${window.safeCsvCell("Income by Category")},${window.safeCsvCell("Total Category Income")},${d.categories.total || 0}\n\n`;
  }

  if (d.accounts) {
    csv += `${window.safeCsvCell("Income by Account")},${window.safeCsvCell("Registration")},${d.accounts.registration || 0}\n`;
    csv += `${window.safeCsvCell("Income by Account")},${window.safeCsvCell("Services")},${d.accounts.services || 0}\n`;
    csv += `${window.safeCsvCell("Income by Account")},${window.safeCsvCell("Ferry")},${d.accounts.ferry || 0}\n`;
    csv += `${window.safeCsvCell("Income by Account")},${window.safeCsvCell("Night Study Fees")},${d.accounts.nightStudy || 0}\n`;
    csv += `${window.safeCsvCell("Income by Account")},${window.safeCsvCell("Others")},${d.accounts.others || 0}\n`;
    csv += `${window.safeCsvCell("Income by Account")},${window.safeCsvCell("Total Account Income")},${d.accounts.total || 0}\n\n`;
  }

  if (d.hrPayroll) {
    csv += `${window.safeCsvCell("HR Payroll Bank Book")},${window.safeCsvCell("Full Time Bonus")},${d.hrPayroll.fullTimeBonus || 0}\n`;
    csv += `${window.safeCsvCell("HR Payroll Bank Book")},${window.safeCsvCell("Full Time Fund")},${d.hrPayroll.fullTimeFund || 0}\n`;
    csv += `${window.safeCsvCell("HR Payroll Bank Book")},${window.safeCsvCell("Bank Interest")},${d.hrPayroll.bankInterest || 0}\n`;
    csv += `${window.safeCsvCell("HR Payroll Bank Book")},${window.safeCsvCell("Other")},${d.hrPayroll.other || 0}\n`;
    csv += `${window.safeCsvCell("HR Payroll Bank Book")},${window.safeCsvCell("Total HR Liabilities")},${d.hrPayroll.total || 0}\n\n`;
  }

  const blob = new Blob(["\uFEFF" + csv], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `financial_statement_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

// ==========================================
// 💡 2. INCOME DETAIL HANDLERS (InDetail Matrix)
// ==========================================

var gIncomeDetailPage = 1;
var gIncomeDetailLimit = 50;
var searchTimeoutReportIncome = null;

async function loadReportIncomeData(forceRefresh = false, isPageChange = false) {
  try {
    const fyVal = document.getElementById('report-income-fy')?.value || '2026-2027';
    const searchVal = document.getElementById('report-income-search')?.value || '';
    const unpaidFilterEl = document.getElementById('report-income-unpaid-filter');

    let unpaidMonthLabel = '';
    // Unpaid Filter ရွေးထားပါက၊ လအမည်အတိအကျ (e.g., "Sep-26") ကို Backend သို့ လှမ်းပို့ပေးပါမည်
    if (unpaidFilterEl && unpaidFilterEl.value) {
      unpaidMonthLabel = unpaidFilterEl.value;
    }

    if (!isPageChange) {
      gIncomeDetailPage = 1;
    }

    safeShowLoading(true);

    const res = await callApi('getIncomeDetailReportData', {
      fy: fyVal,
      page: gIncomeDetailPage,
      limit: gIncomeDetailLimit,
      searchVal: searchVal,
      unpaidMonthLabel: unpaidMonthLabel,
      forceRefresh: forceRefresh
    }, 'GET');

    if (res && res.success) {
      const currentUnpaidVal = unpaidFilterEl ? unpaidFilterEl.value : "";
      gIncomeDetailRawData = res;

      if (!currentUnpaidVal) {
        populateIncomeUnpaidFilter();
      }
      renderIncomeDetailMatrixTable();
    }
  } catch (err) {
    safeShowToast('ဝင်ငွေ အသေးစိတ် အစီရင်ခံစာ ရယူ၍ မရပါ: ' + err.message, 'error');
  } finally {
    safeShowLoading(false);
  }
}

/**
 * 💡 Populate the Unpaid Month Filter Dropdown dynamically based on Matrix Headers
 */
function populateIncomeUnpaidFilter() {
  const filterEl = document.getElementById('report-income-unpaid-filter');
  if (!filterEl || !gIncomeDetailRawData || !gIncomeDetailRawData.headers) return;

  const headers = gIncomeDetailRawData.headers;
  const currentVal = filterEl.value;

  let html = '<option value="">-- Show All Students --</option>';

  // Headers index 14 မှစ၍ (လများ) ကို ရွေးချယ်နိုင်ရန် ပြသခြင်း
  for (let i = 14; i < headers.length - 1; i++) {
    html += `<option value="${headers[i]}" ${headers[i] === currentVal ? 'selected' : ''}>Unpaid up to ${headers[i]}</option>`;
  }

  filterEl.innerHTML = html;
}

function onSearchInputReportIncome() {
  clearTimeout(searchTimeoutReportIncome);
  searchTimeoutReportIncome = setTimeout(() => {
    loadReportIncomeData(true, false);
  }, 500);
}

function onFilterChangeReportIncome() {
  loadReportIncomeData(true, false);
}

function changePageReportIncome(delta) {
  if (!gIncomeDetailRawData) return;
  const totalRows = gIncomeDetailRawData.totalRows || 0;
  const totalPages = Math.ceil(totalRows / gIncomeDetailLimit) || 1;

  const newPage = gIncomeDetailPage + delta;
  if (newPage >= 1 && newPage <= totalPages) {
    gIncomeDetailPage = newPage;
    loadReportIncomeData(false , true);
  }
}

function renderIncomeDetailMatrixTable() {
  const table = document.getElementById('report-income-main-table');
  if (!table || !gIncomeDetailRawData) return;

  const headers = gIncomeDetailRawData.headers || [];
  const rawData = gIncomeDetailRawData.data || [];
  const grandTotalRow = gIncomeDetailRawData.grandTotalRow || [];

  const totalRows = gIncomeDetailRawData.totalRows || 0;

  const startIndex = (gIncomeDetailPage - 1) * gIncomeDetailLimit;
  const endIndex = Math.min(startIndex + rawData.length, totalRows);

  const infoEl = document.getElementById('report-income-pagination-info');
  if (infoEl) {
    infoEl.innerHTML = `Showing <span class="text-sky-400 font-extrabold">${totalRows === 0 ? 0 : startIndex + 1}</span> to <span class="text-sky-400 font-extrabold">${endIndex}</span> of <span class="text-sky-400 font-extrabold">${totalRows.toLocaleString()}</span> entries`;
  }

  const btnPrev = document.getElementById('report-income-btn-prev');
  if (btnPrev) btnPrev.disabled = (gIncomeDetailPage <= 1);
  const btnNext = document.getElementById('report-income-btn-next');
  if (btnNext) btnNext.disabled = (endIndex >= totalRows);

  let headHtml = '<thead><tr class="bg-[#0e172a] text-slate-300 text-xs uppercase font-extrabold border-b border-slate-800">';
  headers.forEach((h, i) => {
    const alignClass = (i >= 10) ? 'text-right' : 'text-left';
    headHtml += `<th class="px-3 py-3 border border-slate-800 ${alignClass}">${window.escapeHtml(h || '')}</th>`;
  });
  headHtml += '</tr></thead>';

  let bodyHtml = '<tbody class="divide-y divide-slate-800/40 text-xs text-slate-300">';
  if (rawData.length === 0) {
    bodyHtml += `<tr><td colspan="${headers.length}" class="text-center py-8 text-slate-500 font-bold">ရှာဖွေမှုနှင့် ကိုက်ညီသော ဝင်ငွေ အသေးစိတ် မရှိပါ။</td></tr>`;
  } else {
    rawData.forEach(row => {
      bodyHtml += '<tr class="hover:bg-slate-800/30 transition">';
      row.forEach((cell, i) => {
        if (i === 0) {
          bodyHtml += `<td class="px-3 py-2 border border-slate-800/60 font-bold text-center text-slate-400">${cell}</td>`;
        } else if (i === 2) {
          bodyHtml += `<td class="px-3 py-2 border border-slate-800/60 font-mono font-bold text-slate-200">${window.escapeHtml(cleanIntegerStr(cell))}</td>`;
        } else if (i === 5) {
          let promoBadge = 'bg-slate-800 text-slate-400 border-slate-700';
          const pStr = String(cell || '').toLowerCase();
          if (pStr.includes('pro')) promoBadge = 'bg-teal-500/10 text-teal-300 border-teal-500/20 font-bold';
          else if (pStr.includes('scholar')) promoBadge = 'bg-amber-500/10 text-amber-300 border-amber-500/20 font-bold';
          bodyHtml += `<td class="px-3 py-2 border border-slate-800/60"><span class="px-2 py-0.5 rounded text-[10px] border ${promoBadge}">${window.escapeHtml(cell || '-')}</span></td>`;
        } else if (i === 8) {
          const isAct = String(cell || '').toLowerCase() === 'active';
          const statBadge = isAct ? 'bg-emerald-500/10 text-emerald-400 font-bold' : 'bg-rose-500/10 text-rose-400 font-bold';
          bodyHtml += `<td class="px-3 py-2 border border-slate-800/60"><span class="px-2 py-0.5 rounded text-[10px] ${statBadge}">${window.escapeHtml(cell || 'Active')}</span></td>`;
        } else if (i >= 10) {
          const numVal = parseFloat(cell) || 0;
          bodyHtml += `<td class="px-3 py-2 border border-slate-800/60 text-right font-mono font-bold ${i === row.length - 1 ? 'text-emerald-300 bg-emerald-500/5' : 'text-slate-300'}">${numVal !== 0 ? formatNumWithCommas(numVal) : '-'}</td>`;
        } else {
          bodyHtml += `<td class="px-3 py-2 border border-slate-800/60 ${i === 4 ? 'font-bold text-slate-100' : ''}">${window.escapeHtml(cell || '-')}</td>`;
        }
      });
      bodyHtml += '</tr>';
    });
  }
  bodyHtml += '</tbody>';

  let footHtml = '';
  if (grandTotalRow && grandTotalRow.length > 0 && rawData.length > 0) {
    footHtml += '<tfoot><tr class="bg-indigo-500/10 font-black text-indigo-300 border-t-2 border-indigo-500/40 text-xs">';
    grandTotalRow.forEach((cell, i) => {
      if (i === 0) {
        footHtml += `<td colspan="10" class="px-3 py-3 uppercase tracking-wider text-xs border border-indigo-500/20">Page Total</td>`;
      } else if (i >= 10) {
        const numVal = parseFloat(cell) || 0;
        footHtml += `<td class="px-3 py-3 text-right font-mono border border-indigo-500/20 text-indigo-200">${formatNumWithCommas(numVal)}</td>`;
      }
    });
    footHtml += '</tr></tfoot>';
  }

  table.innerHTML = headHtml + bodyHtml + footHtml;
}

function exportToCSVReportIncome() {
  if (!gIncomeDetailRawData || !gIncomeDetailRawData.data || gIncomeDetailRawData.data.length === 0) {
    return safeShowToast('ထုတ်ယူရန် ဝင်ငွေ အသေးစိတ် အချက်အလက် မရှိပါ။', 'warning');
  }

  let csvRows = [];
  if (gIncomeDetailRawData.headers) {
    csvRows.push(gIncomeDetailRawData.headers.map(h => window.safeCsvCell(h || '')));
  }
  gIncomeDetailRawData.data.forEach(r => {
    csvRows.push(r.map(c => window.safeCsvCell(c || '')));
  });
  if (gIncomeDetailRawData.grandTotalRow) {
    csvRows.push(gIncomeDetailRawData.grandTotalRow.map(c => window.safeCsvCell(c || '')));
  }

  const csvContent = "\uFEFF" + csvRows.map(e => e.join(",")).join("\n");
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `Income_Detail_Page_${gIncomeDetailPage}_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

// ==========================================
// 💡 3. MONTHLY INCOME HANDLERS (InRep)
// ==========================================

async function loadReportGeneralData(forceRefresh = false) {
  try {
    const fyVal = document.getElementById('report-general-fy')?.value || '2026-2027';
    safeShowLoading(true);
    const res = await callApi('getMonthlyIncomeReportData', { fy: fyVal, forceRefresh }, 'GET');
    if (res && res.success) {
      gMonthlyIncomeRawData = res;
      if (res.table1) renderInRepTable('report-general-table-1', res.table1.headers || [], res.table1.data || [], res.table1.totalRow, 'emerald');
      if (res.table2) renderInRepTable('report-general-table-2', res.table2.headers || [], res.table2.data || [], res.table2.totalRow, 'indigo');
    }
  } catch (err) {
    safeShowToast('လအလိုက် ဝင်ငွေ အစီရင်ခံစာ ရယူ၍ မရပါ: ' + err.message, 'error');
  } finally {
    safeShowLoading(false);
  }
}

function renderInRepTable(tableId, headers, rows, totalRow, themeColor) {
  const table = document.getElementById(tableId);
  if (!table) return;

  const headerColorClass = themeColor === 'emerald' ? 'text-emerald-300' : 'text-indigo-300';
  const totalBgClass = themeColor === 'emerald' ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/40' : 'bg-indigo-500/10 text-indigo-300 border-indigo-500/40';
  const totalCellBorder = themeColor === 'emerald' ? 'border-emerald-500/20' : 'border-indigo-500/20';

  let headHtml = `<thead><tr class="bg-[#0e172a] ${headerColorClass} text-xs uppercase font-extrabold border-b border-slate-800">`;
  headers.forEach((h, i) => {
    headHtml += `<th class="px-3 py-3 border border-slate-800 ${i > 0 ? 'text-right' : 'text-left'}">${window.escapeHtml(h || '')}</th>`;
  });
  headHtml += '</tr></thead>';

  let bodyHtml = '<tbody class="divide-y divide-slate-800/40 text-xs text-slate-300">';
  rows.forEach(r => {
    bodyHtml += '<tr class="hover:bg-slate-800/30 transition">';
    r.forEach((cell, i) => {
      if (i === 0) {
        bodyHtml += `<td class="px-3 py-2.5 font-bold text-slate-200 border border-slate-800/60">${window.escapeHtml(cell || '')}</td>`;
      } else {
        const numVal = parseFloat(cell) || 0;
        bodyHtml += `<td class="px-3 py-2.5 text-right font-mono font-bold border border-slate-800/60 ${i === r.length - 1 ? `${headerColorClass} bg-slate-800/40` : 'text-slate-300'}">${numVal !== 0 ? formatNumWithCommas(numVal) : '-'}</td>`;
      }
    });
    bodyHtml += '</tr>';
  });
  bodyHtml += '</tbody>';

  let footHtml = '';
  if (totalRow && totalRow.length > 0) {
    footHtml += `<tfoot class="${totalBgClass} font-black border-t-2 text-xs"><tr>`;
    totalRow.forEach((cell, i) => {
      if (i === 0) {
        footHtml += `<td class="px-3 py-3 uppercase tracking-wider border ${totalCellBorder}">${window.escapeHtml(cell || 'Total')}</td>`;
      } else {
        const numVal = parseFloat(cell) || 0;
        footHtml += `<td class="px-3 py-3 text-right font-mono border ${totalCellBorder}">${formatNumWithCommas(numVal)}</td>`;
      }
    });
    footHtml += '</tr></tfoot>';
  }

  table.innerHTML = headHtml + bodyHtml + footHtml;
}

function exportToCSVReportGeneral() {
  if (!gMonthlyIncomeRawData) {
    return safeShowToast('ထုတ်ယူရန် လအလိုက် ဝင်ငွေ အချက်အလက် မရှိပါ။', 'warning');
  }

  let csvRows = [];
  const { table1, table2 } = gMonthlyIncomeRawData;

  if (table1) {
    csvRows.push([window.safeCsvCell("Primary Revenue Breakdown (EFFECT DATE BASIS)")]);
    if (table1.headers) csvRows.push(table1.headers.map(h => window.safeCsvCell(h || '')));
    if (table1.data) table1.data.forEach(r => csvRows.push(r.map(c => window.safeCsvCell(c || ''))));
    if (table1.totalRow) csvRows.push(table1.totalRow.map(c => window.safeCsvCell(c || '')));
    csvRows.push([]);
  }

  if (table2) {
    csvRows.push([window.safeCsvCell("Secondary Category Summary (CASH FLOW DATE BASIS)")]);
    if (table2.headers) csvRows.push(table2.headers.map(h => window.safeCsvCell(h || '')));
    if (table2.data) table2.data.forEach(r => csvRows.push(r.map(c => window.safeCsvCell(c || ''))));
    if (table2.totalRow) csvRows.push(table2.totalRow.map(c => window.safeCsvCell(c || '')));
  }

  const csvContent = "\uFEFF" + csvRows.map(e => e.join(",")).join("\n");
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `Monthly_Income_Report_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

// ==========================================
// 💡 4. STUDENT DEMOGRAPHICS HANDLERS
// ==========================================

async function loadReportStudentData(forceRefresh = false) {
  try {
    const fyVal = document.getElementById('report-student-fy')?.value || '2026-2027';
    safeShowLoading(true);
    const res = await callApi('getStudentReportDetails', { fy: fyVal, forceRefresh }, 'GET');
    if (res && res.success) {
      gStudentReportRawData = res;
      renderStudentReportTables();
    }
  } catch (err) {
    safeShowToast('ကျောင်းသား လူဦးရေစာရင်း အစီရင်ခံစာ ရယူ၍ မရပါ: ' + err.message, 'error');
  } finally {
    safeShowLoading(false);
  }
}

function renderStudentReportTables() {
  const container = document.getElementById('report-student-tables-container');
  if (!container || !gStudentReportRawData) return;

  const searchVal = (document.getElementById('report-student-search')?.value || '').toLowerCase().trim();
  const { table1 } = gStudentReportRawData;

  const filterRows = (dataRows) => {
    if (!searchVal || !Array.isArray(dataRows)) return dataRows || [];
    return dataRows.filter(row =>
      Array.isArray(row) && row.some(cell => String(cell || '').toLowerCase().includes(searchVal))
    );
  };

  const rows1 = filterRows(table1?.data);

  let html = `
    <div class="bg-[#0c1322] border border-emerald-500/30 rounded-2xl p-5 shadow-2xl space-y-4">
      <div class="flex justify-between items-center border-b border-emerald-500/20 pb-3">
        <h3 class="text-xs font-black text-emerald-400 uppercase tracking-wider flex items-center gap-2">
          <i class="fa-solid fa-graduation-cap text-base"></i> ${window.escapeHtml(table1?.title || 'Student Demographics Report')}
        </h3>
        <span class="text-[10px] font-bold text-emerald-300 bg-emerald-500/10 px-3 py-1 rounded-full border border-emerald-500/20">
          Showing ${rows1.length} Classes
        </span>
      </div>

      <div class="overflow-x-auto table-container">
        <table class="w-full text-left border-collapse text-xs min-w-[1100px]">
          <thead>
            <tr class="bg-emerald-950/40 text-emerald-300 font-extrabold uppercase border-b border-emerald-500/30">
              ${(table1?.headers || []).map((h, i) => `<th class="py-3 px-3 ${i >= 3 ? 'text-right' : 'text-left'}">${window.escapeHtml(h || '')}</th>`).join('')}
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-800/40 text-slate-200">
            ${rows1.map(r => `
              <tr class="hover:bg-emerald-500/5 transition">
                <td class="py-2.5 px-3 text-center font-bold text-slate-400">${r[0] || ''}</td>
                <td class="py-2.5 px-3 font-semibold text-slate-300">${window.escapeHtml(r[1] || '')}</td>
                <td class="py-2.5 px-3 font-extrabold text-white">${window.escapeHtml(r[2] || '')}</td>
                <td class="py-2.5 px-3 text-right font-mono font-bold text-emerald-400">${formatNumWithCommas(r[3])}</td>
                <td class="py-2.5 px-3 text-right font-mono font-bold text-teal-300">${formatNumWithCommas(r[4])}</td>
                <td class="py-2.5 px-3 text-right font-mono font-bold text-teal-300">${formatNumWithCommas(r[5])}</td>
                <td class="py-2.5 px-3 text-right font-mono font-black text-emerald-300">${formatNumWithCommas(r[6])}</td>
                <td class="py-2.5 px-3 text-right font-mono font-bold text-rose-400"><span class="px-2 py-0.5 rounded text-[10px] bg-rose-500/10">${formatNumWithCommas(r[7])}</span></td>
                <td class="py-2.5 px-3 text-right font-mono text-slate-300">${formatNumWithCommas(r[8])}</td>
                <td class="py-2.5 px-3 text-right font-mono text-slate-300">${formatNumWithCommas(r[9])}</td>
              </tr>
            `).join('')}
          </tbody>
          ${table1?.total && table1.total.length > 0 ? `
            <tfoot>
              <tr class="bg-emerald-500/10 font-black text-emerald-300 border-t-2 border-emerald-500/40">
                <td colspan="3" class="py-3 px-3 uppercase text-xs tracking-wider">${window.escapeHtml(table1.total[0] || 'Total')}</td>
                <td class="py-3 px-3 text-right font-mono text-emerald-300">${formatNumWithCommas(table1.total[3])}</td>
                <td class="py-3 px-3 text-right font-mono">${formatNumWithCommas(table1.total[4])}</td>
                <td class="py-3 px-3 text-right font-mono">${formatNumWithCommas(table1.total[5])}</td>
                <td class="py-3 px-3 text-right font-mono text-sm">${formatNumWithCommas(table1.total[6])}</td>
                <td class="py-3 px-3 text-right font-mono text-rose-400">${formatNumWithCommas(table1.total[7])}</td>
                <td class="py-3 px-3 text-right font-mono text-slate-300">${formatNumWithCommas(table1.total[8])}</td>
                <td class="py-3 px-3 text-right font-mono text-slate-300">${formatNumWithCommas(table1.total[9])}</td>
              </tr>
            </tfoot>
          ` : ''}
        </table>
      </div>
    </div>
  `;

  container.innerHTML = html;
}

function onSearchInputReportStudent() {
  renderStudentReportTables();
}

function exportToCSVReportStudent() {
  if (!gStudentReportRawData) return safeShowToast('ထုတ်ယူရန် ကျောင်းသား လူဦးရေ အချက်အလက် မရှိပါ။', 'warning');

  const { table1 } = gStudentReportRawData;
  let csvRows = [];

  csvRows.push([window.safeCsvCell(table1?.title || 'Student Demographics Report')]);
  if (table1?.headers) {
    csvRows.push(table1.headers.map(h => window.safeCsvCell(h || '')));
  }
  if (table1?.data) {
    table1.data.forEach(r => csvRows.push(r.map(c => window.safeCsvCell(c || ''))));
  }
  if (table1?.total) {
    csvRows.push(table1.total.map(c => window.safeCsvCell(c || '')));
  }

  const csvContent = "\uFEFF" + csvRows.map(e => e.join(",")).join("\n");
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `Student_Demographics_Report_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

// ==========================================
// 💡 5. STAFF FUND REPORT HANDLERS
// ==========================================

async function loadReportStaffFundData(forceRefresh = false) {
  try {
    const fyVal = document.getElementById('report-staff-fund-fy')?.value || '2026-2027';
    safeShowLoading(true);

    const res = await callApi('getFundReportData', { fy: fyVal, forceRefresh }, 'GET');
    if (res && res.success && Array.isArray(res.data)) {
      gStaffFundRawData = res.data;
      renderStaffFundReportData(res.data);
    }
  } catch (err) {
    safeShowToast('ဝန်ထမ်း ရန်ပုံငွေ အစီရင်ခံစာ ရယူ၍ မရပါ: ' + err.message, 'error');
  } finally {
    safeShowLoading(false);
  }
}

function renderStaffFundReportData(list) {
  const tbody = document.getElementById('report-staff-fund-table-body');
  if (!tbody) return;

  const searchVal = (document.getElementById('report-staff-fund-search')?.value || '').toLowerCase().trim();
  const statusFilter = (document.getElementById('report-staff-fund-status-filter')?.value || 'all').toLowerCase().trim();

  let filtered = list || [];

  // 🎯 ၁။ Status Filter စစ်ဆေးခြင်း (0 D1 Quota)
  if (statusFilter === 'active') {
    filtered = filtered.filter(r => String(r.status || 'Active').toLowerCase() === 'active');
  } else if (statusFilter === 'inactive') {
    filtered = filtered.filter(r => String(r.status || '').toLowerCase() !== 'active');
  }

  // 🎯 ၂။ Search Query စစ်ဆေးခြင်း
  if (searchVal) {
    filtered = filtered.filter(r =>
      (r.name || '').toLowerCase().includes(searchVal) ||
      cleanIntegerStr(r.staffId).toLowerCase().includes(searchVal)
    );
  }

  // 🎯 ၃။ ရွေးချယ်ထားသော Status အလိုက် ထိပ်ဆုံး KPI Cards များကိုပါ တစ်ပါတည်း ချိန်ညှိတွက်ချက်ပေးခြင်း
  let totBonus = 0, totFund = 0, totAll = 0;
  filtered.forEach(r => {
    totBonus += r.bonusBalance || 0;
    totFund += r.fundBalance || 0;
    totAll += r.totalBalances || 0;
  });

  const elBonus = document.getElementById('report-fund-total-bonus');
  const elFund = document.getElementById('report-fund-total-fund');
  const elAll = document.getElementById('report-fund-total-all');
  const elCount = document.getElementById('report-fund-total-count');

  if (elBonus) elBonus.innerText = formatNumWithCommas(totBonus);
  if (elFund) elFund.innerText = formatNumWithCommas(totFund);
  if (elAll) elAll.innerText = formatNumWithCommas(totAll);
  if (elCount) elCount.innerText = filtered.length;

  if (!filtered || filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="text-center py-8 text-slate-500 font-bold">ရှာဖွေမှုနှင့် ကိုက်ညီသော ရန်ပုံငွေ စာရင်း မရှိပါ။</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map((r, i) => `
    <tr class="hover:bg-slate-800/30 transition">
      <td class="py-2.5 px-2 text-center font-bold text-slate-400">${r.no || (i + 1)}</td>
      <td class="py-2.5 px-2 text-center font-mono">${window.escapeHtml(r.fundDate || '-')}</td>
      <td class="py-2.5 px-2 font-mono font-bold text-indigo-400">${window.escapeHtml(cleanIntegerStr(r.staffId))}</td>
      <td class="py-2.5 px-2 font-extrabold text-white">${window.escapeHtml(r.name || '-')}</td>
      <td class="py-2.5 px-2 text-right font-mono font-bold text-emerald-400">${formatNumWithCommas(r.bonusBalance)}</td>
      <td class="py-2.5 px-2 text-right font-mono font-bold text-teal-400">${formatNumWithCommas(r.fundBalance)}</td>
      <td class="py-2.5 px-2 text-right font-mono font-black text-indigo-300 bg-indigo-500/5 pr-4">${formatNumWithCommas(r.totalBalances)}</td>
      <td class="py-2.5 px-2 text-center font-bold text-xs"><span class="px-2 py-0.5 rounded ${r.status === 'Active' ? 'bg-emerald-500/10 text-emerald-400' : 'bg-rose-500/10 text-rose-400'}">${window.escapeHtml(r.status || 'Active')}</span></td>
    </tr>
  `).join('');
}

function onSearchInputReportStaffFund() {
  if (gStaffFundRawData) {
    renderStaffFundReportData(gStaffFundRawData);
  } else {
    loadReportStaffFundData();
  }
}

function onFilterChangeReportStaffFund() {
  if (gStaffFundRawData) {
    renderStaffFundReportData(gStaffFundRawData);
  } else {
    loadReportStaffFundData();
  }
}

// 🎯 CSV Export လုပ်ရာတွင်လည်း ရွေးထားသော Status Filter အတိုင်း ထုတ်ပေးသည်
function exportToCSVReportStaffFund() {
  const list = gStaffFundRawData || [];
  if (!list || list.length === 0) {
    return safeShowToast('ထုတ်ယူရန် ဝန်ထမ်း ရန်ပုံငွေ အချက်အလက် မရှိပါ။', 'warning');
  }

  const searchVal = (document.getElementById('report-staff-fund-search')?.value || '').toLowerCase().trim();
  const statusFilter = (document.getElementById('report-staff-fund-status-filter')?.value || 'all').toLowerCase().trim();

  let filtered = list;
  if (statusFilter === 'active') {
    filtered = filtered.filter(r => String(r.status || 'Active').toLowerCase() === 'active');
  } else if (statusFilter === 'inactive') {
    filtered = filtered.filter(r => String(r.status || '').toLowerCase() !== 'active');
  }

  if (searchVal) {
    filtered = filtered.filter(r =>
      (r.name || '').toLowerCase().includes(searchVal) ||
      cleanIntegerStr(r.staffId).toLowerCase().includes(searchVal)
    );
  }

  let csv = "NO,FUND DATE,STAFF ID,STAFF NAME,BONUS BALANCE,FUND BALANCE,TOTAL BALANCES,STATUS\n";
  filtered.forEach((r, i) => {
    csv += `${r.no || i + 1},` +
      `${window.safeCsvCell(r.fundDate || '')},` +
      `${window.safeCsvCell(cleanIntegerStr(r.staffId))},` +
      `${window.safeCsvCell(r.name || '')},` +
      `${r.bonusBalance || 0},` +
      `${r.fundBalance || 0},` +
      `${r.totalBalances || 0},` +
      `${window.safeCsvCell(r.status || 'Active')}\n`;
  });

  const blob = new Blob(["\uFEFF" + csv], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `staff_fund_report_${statusFilter}_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

// 💡 EXPOSE GLOBALLY FOR APP.JS ROUTER & HTML BUTTONS
window.showReportPanel = showReportPanel;
window.populateReportFyDropdowns = populateReportFyDropdowns;
window.loadReportFinancialData = loadReportFinancialData;
window.loadReportIncomeData = loadReportIncomeData;
window.loadReportGeneralData = loadReportGeneralData;
window.loadReportStudentData = loadReportStudentData;
window.loadReportStaffFundData = loadReportStaffFundData;

window.onSearchInputReportFinancial = onSearchInputReportFinancial;
window.onSearchInputReportIncome = onSearchInputReportIncome;
window.onFilterChangeReportIncome = onFilterChangeReportIncome;
window.changePageReportIncome = changePageReportIncome;
window.onSearchInputReportStudent = onSearchInputReportStudent;
window.onSearchInputReportStaffFund = onSearchInputReportStaffFund;

window.exportToCSVReportFinancial = exportToCSVReportFinancial;
window.exportToCSVReportIncome = exportToCSVReportIncome;
window.exportToCSVReportGeneral = exportToCSVReportGeneral;
window.exportToCSVReportStudent = exportToCSVReportStudent;
window.exportToCSVReportStaffFund = exportToCSVReportStaffFund;
window.onFilterChangeReportStaffFund = onFilterChangeReportStaffFund;