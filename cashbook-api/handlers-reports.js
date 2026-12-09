/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - FINANCIAL & DEMOGRAPHIC REPORTS HANDLER (CLOUDFLARE D1 - PHASE 4.2)
 * File: handlers-reports.js (Location: cashbook-api/handlers-reports.js)
 * 💡 Features:
 *   - 🚀 PHASE 4.2 QUOTA-SHIELD:
 *     1. `getFinancialReportData`: 1-Wave `db.batch()` + `WHERE fy = ?` + Fixed `kitchenOthers` SQL bug
 *     2. `getIncomeDetailReportData`:
 *        - Normal/Search Pagination: SQL-Paginates 50 students FIRST, then fetches `income` ONLY for
 *          those 50 students via `idx_income_fy_student` (~96% row-read reduction per page!)
 *        - Unpaid Month Filter: SQL pre-filters Active & Non-Full-Scholar students + chunked index seek
 *        - Added missing `s.category` to SELECT for accurate Full Scholar exemption
 *     3. `getMonthlyIncomeReportData`: SQL `GROUP BY` pre-aggregation + Single-Pass JS builder
 *     4. `getStudentReportDetails`: 100% SQL `GROUP BY` (~14 rows returned vs ~1,500+ raw rows)
 *   - 💯 Preserves 100% of Original Features (12-Month Mar-Feb FY, Grade 12->Pre School sorting,
 *     Smart Leave Text-Scanning Engine, Full Scholar Exemption, OOB Guard, HR Liabilities)
 * ==============================================================================
 */

import { normalizeFyStr, getCurrentAcademicYear } from './utils.js';

function cleanIntegerId(val) {
  if (val === null || val === undefined) return '';
  return String(val).trim().replace(/\.0+$/, '');
}

const REPORT_MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const REPORT_MONTH_MAP = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
  january: 0, february: 1, march: 2, april: 3, june: 5,
  july: 6, august: 7, september: 8, october: 9, november: 10, december: 11,
  "ဇန်နဝါရီ": 0, "ဖေဖော်ဝါရီ": 1, "မတ်": 2, "ဧပြီ": 3, "မေ": 4, "ဇွန်": 5,
  "ဇူလိုင်": 6, "သြဂုတ်": 7, "ဩဂုတ်": 7, "စက်တင်ဘာ": 8, "အောက်တိုဘာ": 9, "နိုဝင်ဘာ": 10, "ဒီဇင်ဘာ": 11
};

const MYANMAR_MONTH_KEYWORDS = {
  'mar': ['mar', 'မတ်'], 'apr': ['apr', 'ဧပြီ'], 'may': ['may', 'မေ'],
  'jun': ['jun', 'ဇွန်'], 'jul': ['jul', 'ဇူလိုင်'], 'aug': ['aug', 'သြဂုတ်', 'ဩဂုတ်'],
  'sep': ['sep', 'စက်တင်ဘာ'], 'oct': ['oct', 'အောက်တိုဘာ'], 'nov': ['nov', 'နိုဝင်ဘာ'],
  'dec': ['dec', 'ဒီဇင်ဘာ'], 'jan': ['jan', 'ဇန်နဝါရီ'], 'feb': ['feb', 'ဖေဖော်ဝါရီ']
};

const CLASS_ORDER_SQL = `
  CASE s.class
    WHEN 'Grade 12' THEN 1
    WHEN 'Grade 11' THEN 2
    WHEN 'Grade 10' THEN 3
    WHEN 'Grade 9' THEN 4
    WHEN 'Grade 8' THEN 5
    WHEN 'Grade 7' THEN 6
    WHEN 'Grade 6' THEN 7
    WHEN 'Grade 5' THEN 8
    WHEN 'Grade 4' THEN 9
    WHEN 'Grade 3' THEN 10
    WHEN 'Grade 2' THEN 11
    WHEN 'Grade 1' THEN 12
    WHEN 'KG Student' THEN 13
    WHEN 'Pre School' THEN 14
    ELSE 99
  END
`;

/**
 * 💡 ပုံစံစုံ (YYYY-MM-DD, DD/MM/YYYY, Month-Year, Burmese Months) အား MMM-YY (e.g. Jun-26) သို့ အတိအကျ ပြောင်းပေးသည့် Parser
 */
function parseSafeMonthYear(val, activeFy = '') {
  if (!val || typeof val !== 'string') return '';
  const str = val.trim();
  if (!str) return '';

  const lower = str.toLowerCase();

  // ၁။ စာသားဖြင့် လအမည် ပါဝင်နေမှု စစ်ဆေးခြင်း (e.g. "Jun-2026", "June 2026", "ဇွန်-26")
  for (const [mName, mIdx] of Object.entries(REPORT_MONTH_MAP)) {
    if (lower.includes(mName)) {
      const yrMatch = str.match(/(?:20)?(2[4-9]|[3-9]\d)/);
      let yStr = '';
      if (yrMatch) {
        yStr = yrMatch[1].slice(-2);
      } else {
        const cleanFy = String(activeFy || '').replace(/^FY\s*/i, '');
        const startY = parseInt(cleanFy.split(/[-/]/)[0], 10) || 2026;
        const actualY = (mIdx >= 2) ? startY : startY + 1;
        yStr = String(actualY).slice(-2);
      }
      return `${REPORT_MONTH_NAMES[mIdx]}-${yStr}`;
    }
  }

  // ၂။ ဂဏန်းရက်စွဲ ပုံစံများ စစ်ဆေးခြင်း (YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY, YYYY-MM စသည်)
  const cleanStr = str.split('T')[0].trim();
  const parts = cleanStr.split(/[-/.]/);

  if (parts.length >= 2) {
    let year = null;
    let month = null;

    if (parts[0].length === 4 && parseInt(parts[0], 10) >= 2020) {
      year = parts[0].slice(-2);
      month = parseInt(parts[1], 10);
    } else if (parts.length >= 3 && parts[2].length === 4 && parseInt(parts[2], 10) >= 2020) {
      year = parts[2].slice(-2);
      month = parseInt(parts[1], 10);
    } else if (parts[1].length === 4 && parseInt(parts[1], 10) >= 2020) {
      year = parts[1].slice(-2);
      month = parseInt(parts[0], 10);
    } else if (parts.length >= 3 && parts[2].length === 2) {
      year = parts[2];
      month = parseInt(parts[1], 10);
    }

    if (year && month >= 1 && month <= 12) {
      return `${REPORT_MONTH_NAMES[month - 1]}-${year}`;
    }
  }

  return '';
}

function monthLabelToYYYYMM(label) {
  const parts = String(label).trim().split('-');
  if (parts.length !== 2) return null;
  const mIdx = REPORT_MONTH_NAMES.indexOf(parts[0]);
  if (mIdx === -1) return null;
  const mm = String(mIdx + 1).padStart(2, '0');
  const yy = parts[1].length === 2 ? '20' + parts[1] : parts[1];
  return `${yy}-${mm}`;
}

/**
 * 💡 Generate 12 Fiscal Month Labels starting from March (e.g. Mar to Feb)
 */
function get12FiscalMonths(fyStr) {
  const dynamicFallback = getCurrentAcademicYear();
  let startYear = parseInt(dynamicFallback.split('-')[0], 10) || new Date().getFullYear();

  const parts = String(fyStr || '').replace(/^FY\s*/i, '').split(/[-/]/);
  if (parts.length >= 1 && !isNaN(parseInt(parts[0], 10))) {
    startYear = parseInt(parts[0], 10);
  }

  const monthsDef = [
    { m: "Mar", y: startYear }, { m: "Apr", y: startYear }, { m: "May", y: startYear },
    { m: "Jun", y: startYear }, { m: "Jul", y: startYear }, { m: "Aug", y: startYear },
    { m: "Sep", y: startYear }, { m: "Oct", y: startYear }, { m: "Nov", y: startYear },
    { m: "Dec", y: startYear }, { m: "Jan", y: startYear + 1 }, { m: "Feb", y: startYear + 1 }
  ];

  return monthsDef.map(item => `${item.m}-${String(item.y).slice(-2)}`);
}

/**
 * 💡 Shared Income-to-Student Matrix Hydrator (Exact Smart Leave + Month Allocation Logic)
 */
function hydrateStudentsWithIncome(students, incomeRows, activeFy, monthKeys) {
  const studentGroupMap = new Map();

  students.forEach(s => {
    const cleanStuId = parseInt(s.student_id || s.id, 10);
    if (!cleanStuId || studentGroupMap.has(cleanStuId)) return;
    studentGroupMap.set(cleanStuId, {
      fy: s.fy || activeFy,
      id: cleanStuId,
      fyid: s.fyid || '',
      name: s.name || s.fyid_name || '',
      promo: s.promo || 'Original price',
      joinDate: '',
      registrationDate: s.date || '',
      transferMonth: s.transfer_date || '-',
      status: s.status || 'Active',
      class: s.class || '',
      category: s.category || '',
      registration: 0,
      ferry: 0,
      nightStudy: 0,
      others: 0,
      monthlyServices: new Array(12).fill(0),
      leaveMonths: new Set(),
      remarksList: []
    });
  });

  incomeRows.forEach(row => {
    const cleanStuId = parseInt(row.student_id, 10);
    const stGroup = studentGroupMap.get(cleanStuId);
    if (!stGroup) return;

    const acc = String(row.account_name || '').toLowerCase().trim();
    const credit = parseFloat(row.credit || 0) - parseFloat(row.debit || 0);
    const effDate = row.effect_date || row.date || '';

    // 🚀 Fail-Safe Month-Year Resolver: effect_date -> my -> date -> remark
    let mStr = parseSafeMonthYear(row.effect_date, activeFy);
    if (!mStr || !monthKeys.includes(mStr)) mStr = parseSafeMonthYear(row.my, activeFy);
    if (!mStr || !monthKeys.includes(mStr)) mStr = parseSafeMonthYear(row.date, activeFy);
    if (!mStr || !monthKeys.includes(mStr)) mStr = parseSafeMonthYear(row.remark, activeFy);

    const mIdx = mStr ? monthKeys.indexOf(mStr) : -1;

    if (row.remark) {
      stGroup.remarksList.push(row.remark);
    }

    // Smart Leave Filter
    const rText = String(row.remark || '').toLowerCase();
    if (rText.includes('leave') || rText.includes('inactive') || rText.includes('နား') || rText.includes('ခွင့်')) {
      let foundExplicitMonth = false;

      monthKeys.forEach((mKey, idx) => {
        const shortMonth = mKey.split('-')[0].toLowerCase();
        const keywords = MYANMAR_MONTH_KEYWORDS[shortMonth] || [shortMonth];
        if (keywords.some(kw => rText.includes(kw))) {
          stGroup.leaveMonths.add(idx);
          foundExplicitMonth = true;
        }
      });

      if (!foundExplicitMonth && mIdx >= 0) {
        stGroup.leaveMonths.add(mIdx);
      }
    }

    const isReg = acc.includes('registration');
    const isFerry = acc.includes('ferry');
    const isNight = acc.includes('night');
    const isService = acc.includes('service') || acc.includes('tuition') || acc.includes('monthly') || acc.includes('school') || acc.includes('လခ') || acc.includes('လစဥ်');

    if (isReg) {
      stGroup.registration += credit;
    } else if (isFerry) {
      stGroup.ferry += credit;
    } else if (isNight) {
      stGroup.nightStudy += credit;
    } else if (isService) {
      if (!stGroup.joinDate || (effDate && effDate < stGroup.joinDate)) {
        stGroup.joinDate = effDate;
      }
      if (mIdx >= 0) {
        stGroup.monthlyServices[mIdx] += credit;
      } else {
        stGroup.others += credit;
      }
    } else {
      stGroup.others += credit;
    }
  });

  return Array.from(studentGroupMap.values());
}

/**
 * 💡 Chunked Index-Seek Income Fetcher (Uses `idx_income_fy_student` -> reads ONLY requested students!)
 */
async function fetchIncomeForStudentIds(db, activeFy, studentIds) {
  if (!studentIds || studentIds.length === 0) return [];

  const CHUNK_SIZE = 80;
  const stmts = [];
  for (let i = 0; i < studentIds.length; i += CHUNK_SIZE) {
    const chunk = studentIds.slice(i, i + CHUNK_SIZE);
    const ph = chunk.map(() => '?').join(', ');
    stmts.push(
      db.prepare(`
        SELECT student_id, account_name, credit, debit, effect_date, date, my, remark
        FROM income
        WHERE fy = ? AND student_id IN (${ph})
      `).bind(activeFy, ...chunk)
    );
  }

  const results = await db.batch(stmts);
  const allRows = [];
  results.forEach(res => {
    if (res && Array.isArray(res.results)) {
      allRows.push(...res.results);
    }
  });
  return allRows;
}

// ==============================================================================
// 💡 1. FINANCIAL STATEMENT (1-Wave `db.batch()`, `WHERE fy = ?`, Fixed kitchenOthers)
// ==============================================================================
export async function getFinancialReportData(db, body) {
  try {
    const fallbackFy = `FY ${getCurrentAcademicYear()}`;
    const activeFy = normalizeFyStr(body.fy || fallbackFy);

    const [incRes, offRes, kitRes, payRes] = await db.batch([
      db.prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%boarder%' AND LOWER(category) NOT LIKE '%semi%' THEN (credit - debit) ELSE 0 END), 0) as boarder,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%semi%' THEN (credit - debit) ELSE 0 END), 0) as semiBoarder,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%day%' THEN (credit - debit) ELSE 0 END), 0) as dayStudent,
          COALESCE(SUM(CASE WHEN LOWER(account_name) LIKE '%registration%' THEN (credit - debit) ELSE 0 END), 0) as registration,
          COALESCE(SUM(CASE WHEN LOWER(account_name) LIKE '%services%' THEN (credit - debit) ELSE 0 END), 0) as services,
          COALESCE(SUM(CASE WHEN LOWER(account_name) LIKE '%ferry%' THEN (credit - debit) ELSE 0 END), 0) as ferry,
          COALESCE(SUM(CASE WHEN LOWER(account_name) LIKE '%night%' THEN (credit - debit) ELSE 0 END), 0) as nightStudy,
          COALESCE(SUM(CASE WHEN LOWER(account_name) NOT LIKE '%registration%' AND LOWER(account_name) NOT LIKE '%services%' AND LOWER(account_name) NOT LIKE '%ferry%' AND LOWER(account_name) NOT LIKE '%night%' THEN (credit - debit) ELSE 0 END), 0) as others
        FROM income
        WHERE fy = ?
      `).bind(activeFy),

      db.prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%admin%' THEN credit ELSE 0 END), 0) as adminExp,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%vehicle%' THEN credit ELSE 0 END), 0) as vehicleExp,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%donation%' THEN credit ELSE 0 END), 0) as donationSocial,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%assets%' THEN credit ELSE 0 END), 0) as assetsMaterials,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%construction%' THEN credit ELSE 0 END), 0) as construction,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%benefit%' THEN credit ELSE 0 END), 0) as hrStaffBenefit,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%refund%' THEN credit ELSE 0 END), 0) as studentRefund,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%ferry%' THEN credit ELSE 0 END), 0) as ferryPayment,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%drawing%1%' THEN credit ELSE 0 END), 0) as drawingAcc1,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%drawing%2%' THEN credit ELSE 0 END), 0) as drawingAcc2,
          COALESCE(SUM(credit), 0) as totalOffice
        FROM office
        WHERE fy = ?
      `).bind(activeFy),

      // 🛠️ FIX: kitchenOthers now accurately excludes rice/meat/beans/home1/home2 instead of duplicating totalKitchen
      db.prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%rice%' THEN credit ELSE 0 END), 0) as riceOil,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%meat%' THEN credit ELSE 0 END), 0) as fishMeatEggs,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%beans%' THEN credit ELSE 0 END), 0) as beansVegetables,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%home%1%' THEN credit ELSE 0 END), 0) as home1Exp,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%home%2%' THEN credit ELSE 0 END), 0) as home2Exp,
          COALESCE(SUM(CASE
            WHEN LOWER(COALESCE(category, '')) NOT LIKE '%rice%'
             AND LOWER(COALESCE(category, '')) NOT LIKE '%meat%'
             AND LOWER(COALESCE(category, '')) NOT LIKE '%beans%'
             AND LOWER(COALESCE(category, '')) NOT LIKE '%home%1%'
             AND LOWER(COALESCE(category, '')) NOT LIKE '%home%2%'
            THEN credit ELSE 0 END), 0) as kitchenOthers,
          COALESCE(SUM(credit), 0) as totalKitchen
        FROM kitchen
        WHERE fy = ?
      `).bind(activeFy),

      db.prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%full%time%salary%' THEN credit ELSE 0 END), 0) as fullTimeSalary,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%part%time%salary%' THEN credit ELSE 0 END), 0) as partTimeSalary,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%full%time%bonus%' THEN credit ELSE 0 END), 0) as fullTimeBonus,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%full%time%fund%' THEN credit ELSE 0 END), 0) as fullTimeFund,
          COALESCE(SUM(credit), 0) as totalPayroll,
          COALESCE(SUM(CASE WHEN COALESCE(unpaid_bonus, 0) != 0 THEN unpaid_bonus WHEN LOWER(category) LIKE '%full%time%bonus%' THEN (debit - credit) ELSE 0 END), 0) as hrBonus,
          COALESCE(SUM(CASE WHEN COALESCE(unpaid_fund, 0) != 0 THEN unpaid_fund WHEN LOWER(category) LIKE '%full%time%fund%' THEN (debit - credit) ELSE 0 END), 0) as hrFund,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%bank%interest%' THEN debit ELSE 0 END), 0) as hrBankInterest,
          COALESCE(SUM(CASE WHEN LOWER(category) LIKE '%other%' THEN (debit - credit) ELSE 0 END), 0) as hrOther
        FROM payroll
        WHERE fy = ?
      `).bind(activeFy)
    ]);

    const incAgg = incRes?.results?.[0] || {};
    const offAgg = offRes?.results?.[0] || {};
    const kitAgg = kitRes?.results?.[0] || {};
    const payAgg = payRes?.results?.[0] || {};

    const boarder = parseFloat(incAgg.boarder || 0);
    const semiBoarder = parseFloat(incAgg.semiBoarder || 0);
    const dayStudent = parseFloat(incAgg.dayStudent || 0);
    const registration = parseFloat(incAgg.registration || 0);
    const services = parseFloat(incAgg.services || 0);
    const ferry = parseFloat(incAgg.ferry || 0);
    const nightStudy = parseFloat(incAgg.nightStudy || 0);
    const others = parseFloat(incAgg.others || 0);

    const hrBonus = parseFloat(payAgg.hrBonus || 0);
    const hrFund = parseFloat(payAgg.hrFund || 0);
    const hrBankInterest = parseFloat(payAgg.hrBankInterest || 0);
    const hrOther = parseFloat(payAgg.hrOther || 0);
    const totalHrLiabilities = hrBonus + hrFund + hrBankInterest + hrOther;

    return {
      success: true,
      data: {
        fy: activeFy,
        categories: { boarder, semiBoarder, dayStudent, total: boarder + semiBoarder + dayStudent },
        accounts: { registration, services, ferry, nightStudy, others, total: registration + services + ferry + nightStudy + others },
        office: {
          adminExp: parseFloat(offAgg.adminExp || 0), vehicleExp: parseFloat(offAgg.vehicleExp || 0),
          donationSocial: parseFloat(offAgg.donationSocial || 0), assetsMaterials: parseFloat(offAgg.assetsMaterials || 0),
          construction: parseFloat(offAgg.construction || 0), hrStaffBenefit: parseFloat(offAgg.hrStaffBenefit || 0),
          studentRefund: parseFloat(offAgg.studentRefund || 0), ferryPayment: parseFloat(offAgg.ferryPayment || 0),
          drawingAcc1: parseFloat(offAgg.drawingAcc1 || 0), drawingAcc2: parseFloat(offAgg.drawingAcc2 || 0),
          total: parseFloat(offAgg.totalOffice || 0)
        },
        kitchen: {
          riceOil: parseFloat(kitAgg.riceOil || 0), fishMeatEggs: parseFloat(kitAgg.fishMeatEggs || 0),
          beansVegetables: parseFloat(kitAgg.beansVegetables || 0), home1Exp: parseFloat(kitAgg.home1Exp || 0),
          home2Exp: parseFloat(kitAgg.home2Exp || 0), others: parseFloat(kitAgg.kitchenOthers || 0),
          total: parseFloat(kitAgg.totalKitchen || 0)
        },
        payroll: {
          fullTimeSalary: parseFloat(payAgg.fullTimeSalary || 0), partTimeSalary: parseFloat(payAgg.partTimeSalary || 0),
          fullTimeBonus: parseFloat(payAgg.fullTimeBonus || 0), fullTimeFund: parseFloat(payAgg.fullTimeFund || 0),
          total: parseFloat(payAgg.totalPayroll || 0)
        },
        hrPayroll: {
          fullTimeBonus: hrBonus,
          fullTimeFund: hrFund,
          bankInterest: hrBankInterest,
          other: hrOther,
          total: totalHrLiabilities
        }
      }
    };
  } catch (err) {
    console.error("Error in getFinancialReportData handler:", err);
    return { success: false, message: "ဘဏ္ဍာရေး အစီရင်ခံစာ ရယူရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}

// ==============================================================================
// 💡 2. INCOME DETAIL REPORT (InDetail Matrix - SQL-First Pagination = 96% Fewer Reads!)
// ==============================================================================
export async function getIncomeDetailReportData(db, body) {
  try {
    const fallbackFy = `FY ${getCurrentAcademicYear()}`;
    const activeFy = normalizeFyStr(body.fy || fallbackFy);
    const fyClean = activeFy.replace(/^FY\s*/i, '');

    const page = Math.max(1, parseInt(body.page || 1, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(body.limit || 50, 10) || 50));
    const offset = (page - 1) * limit;

    const searchVal = String(body.searchVal || "").trim().toLowerCase();
    const unpaidMonthLabel = String(body.unpaidMonthLabel || "").trim();

    const monthKeys = get12FiscalMonths(activeFy);
    const monthKeysYYYYMM = monthKeys.map(mk => monthLabelToYYYYMM(mk));

    const headers = [
      "NO", "FY", "ID", "FYID", "STUDENT NAME", "PROMO", "JOIN DATE", "TRANSFER MONTH", "STATUS", "CLASS",
      "Registration", "Ferry", "Night Study Fees", "Others",
      ...monthKeys,
      "TOTAL"
    ];

    let whereClauses = [`s.fy = ?`];
    let params = [fyClean];

    if (searchVal) {
      whereClauses.push(`(LOWER(s.name) LIKE ? OR LOWER(s.fyid) LIKE ? OR LOWER(s.class) LIKE ?)`);
      const p = `%${searchVal}%`;
      params.push(p, p, p);
    }

    let paginatedList = [];
    let totalRows = 0;

    // =========================================================================
    // 🚀 PATH A: NORMAL BROWSING / PAGINATION / SEARCH (No Unpaid Filter)
    // Paginates 50 students in SQL first, then seeks `income` ONLY for those 50 students!
    // =========================================================================
    if (!unpaidMonthLabel) {
      const whereSql = `WHERE ${whereClauses.join(' AND ')}`;

      const [cntRes, pageStuRes] = await db.batch([
        db.prepare(`SELECT COUNT(s.id) as cnt FROM student s ${whereSql}`).bind(...params),
        db.prepare(`
          SELECT s.student_id, s.id, s.fy, s.fyid, s.name, s.fyid_name, s.promo, s.date, s.transfer_date, s.status, s.class, s.category
          FROM student s
          ${whereSql}
          ORDER BY ${CLASS_ORDER_SQL} ASC, s.name COLLATE NOCASE ASC, s.id ASC
          LIMIT ? OFFSET ?
        `).bind(...params, limit, offset)
      ]);

      totalRows = parseInt(cntRes?.results?.[0]?.cnt || 0, 10);
      const pageStudents = pageStuRes?.results || [];

      if (pageStudents.length > 0) {
        const pageStudentIds = Array.from(
          new Set(pageStudents.map(s => parseInt(s.student_id || s.id, 10)).filter(id => id > 0))
        );
        const pageIncomeRows = await fetchIncomeForStudentIds(db, activeFy, pageStudentIds);
        paginatedList = hydrateStudentsWithIncome(pageStudents, pageIncomeRows, activeFy, monthKeys);
      }
    } else {
      // =======================================================================
      // 🎯 PATH B: UNPAID MONTH FILTER ACTIVE
      // Pre-filters Active & Non-Full-Scholar students directly in SQL!
      // =======================================================================
      const targetIdx = monthKeys.indexOf(unpaidMonthLabel);
      const unpaidWhere = [
        ...whereClauses,
        `LOWER(COALESCE(NULLIF(TRIM(s.status), ''), 'active')) = 'active'`,
        `NOT (LOWER(COALESCE(s.promo, '')) LIKE '%full%' AND LOWER(COALESCE(s.promo, '')) LIKE '%scholar%')`,
        `NOT (LOWER(COALESCE(s.category, '')) LIKE '%full%' AND LOWER(COALESCE(s.category, '')) LIKE '%scholar%')`
      ];
      const unpaidWhereSql = `WHERE ${unpaidWhere.join(' AND ')}`;

      let activeStudents = [];
      let allIncome = [];

      if (searchVal) {
        // When searchVal is active, fetch matching students first -> only fetch income for those students
        activeStudents = (await db.prepare(`
          SELECT s.student_id, s.id, s.fy, s.fyid, s.name, s.fyid_name, s.promo, s.date, s.transfer_date, s.status, s.class, s.category
          FROM student s
          ${unpaidWhereSql}
          ORDER BY ${CLASS_ORDER_SQL} ASC, s.name COLLATE NOCASE ASC, s.id ASC
        `).bind(...params).all()).results || [];

        const matchedIds = Array.from(
          new Set(activeStudents.map(s => parseInt(s.student_id || s.id, 10)).filter(id => id > 0))
        );
        allIncome = (matchedIds.length <= 240)
          ? await fetchIncomeForStudentIds(db, activeFy, matchedIds)
          : ((await db.prepare(`
              SELECT student_id, account_name, credit, debit, effect_date, date, my, remark
              FROM income WHERE fy = ?
            `).bind(activeFy).all()).results || []);
      } else {
        // Parallel batch fetch for full-FY unpaid scan
        const [stuRes, incRes] = await db.batch([
          db.prepare(`
            SELECT s.student_id, s.id, s.fy, s.fyid, s.name, s.fyid_name, s.promo, s.date, s.transfer_date, s.status, s.class, s.category
            FROM student s
            ${unpaidWhereSql}
            ORDER BY ${CLASS_ORDER_SQL} ASC, s.name COLLATE NOCASE ASC, s.id ASC
          `).bind(...params),
          db.prepare(`
            SELECT student_id, account_name, credit, debit, effect_date, date, my, remark
            FROM income
            WHERE fy = ?
          `).bind(activeFy)
        ]);
        activeStudents = stuRes?.results || [];
        allIncome = incRes?.results || [];
      }

      let processedList = hydrateStudentsWithIncome(activeStudents, allIncome, activeFy, monthKeys);

      if (targetIdx >= 0) {
        processedList = processedList.filter(st => {
          let joinDateStr = st.joinDate || st.registrationDate;
          let joinYYYYMM = joinDateStr ? joinDateStr.substring(0, 7) : '';

          let joinIdx = monthKeysYYYYMM.indexOf(joinYYYYMM);
          if (joinIdx === -1) {
            if (joinYYYYMM && joinYYYYMM < monthKeysYYYYMM[0]) joinIdx = 0;
            else joinIdx = 999;
          }

          if (joinIdx > targetIdx) return false;

          for (let i = joinIdx; i <= targetIdx; i++) {
            if (st.monthlyServices[i] <= 0 && !st.leaveMonths.has(i)) {
              return true;
            }
          }
          return false;
        });
      }

      totalRows = processedList.length;
      paginatedList = processedList.slice(offset, Math.min(offset + limit, totalRows));
    }

    const dataMatrix = [];
    const pageTotals = new Array(headers.length).fill(0);
    pageTotals[0] = "Page Total";
    for (let k = 1; k <= 9; k++) pageTotals[k] = "";

    let seqNo = offset + 1;
    paginatedList.forEach(st => {
      const servicesSum = st.monthlyServices.reduce((a, b) => a + b, 0);
      const rowTotal = st.registration + st.ferry + st.nightStudy + st.others + servicesSum;

      const finalMonthlyServices = st.monthlyServices.map((amt, idx) => {
        if (amt <= 0 && st.leaveMonths.has(idx)) return "Leave";
        return amt;
      });

      const rowArr = [
        seqNo++, st.fy, st.id, st.fyid, st.name, st.promo,
        st.joinDate || '-', st.transferMonth || '-', st.status, st.class,
        st.registration, st.ferry, st.nightStudy, st.others,
        ...finalMonthlyServices, rowTotal
      ];

      for (let c = 10; c < rowArr.length; c++) {
        if (typeof rowArr[c] === 'number') {
          pageTotals[c] += parseFloat(rowArr[c] || 0);
        }
      }
      dataMatrix.push(rowArr);
    });

    return {
      success: true,
      headers,
      data: dataMatrix,
      grandTotalRow: pageTotals,
      fy: activeFy,
      totalRows,
      page,
      limit
    };
  } catch (err) {
    console.error("Error in getIncomeDetailReportData handler:", err);
    return { success: false, message: "ဝင်ငွေ အသေးစိတ် အစီရင်ခံစာ ရယူရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}

// ==============================================================================
// 💡 3. MONTHLY INCOME REPORT (InRep - SQL GROUP BY Pre-Aggregation + Single-Pass JS)
// ==============================================================================
export async function getMonthlyIncomeReportData(db, body) {
  try {
    const fallbackFy = `FY ${getCurrentAcademicYear()}`;
    const activeFy = normalizeFyStr(body.fy || fallbackFy);

    // 🚀 Collapses ~9,110 individual rows into ~400-800 grouped rows right inside SQLite!
    const rowsRes = await db.prepare(`
      SELECT
        COALESCE(account_name, '') as account_name,
        COALESCE(category, '') as category,
        COALESCE(effect_date, '') as effect_date,
        COALESCE(date, '') as date,
        COALESCE(my, '') as my,
        COALESCE(SUM(credit - debit), 0) as netAmt
      FROM income
      WHERE fy = ?
      GROUP BY COALESCE(account_name, ''), COALESCE(category, ''), COALESCE(effect_date, ''), COALESCE(date, ''), COALESCE(my, '')
    `).bind(activeFy).all();

    const list = rowsRes.results || [];
    const monthKeys = get12FiscalMonths(activeFy);
    const headers = ["ACCOUNT / CATEGORY", ...monthKeys, "TOTAL"];

    const accounts = ["Registration", "Services", "Ferry", "Night Study Fees", "Others"];
    const categories = ["Boarder", "Semi Boarder", "Day Student", "Other Category"];

    const t1Map = accounts.map(() => new Array(12).fill(0));
    const t2Map = categories.map(() => new Array(12).fill(0));

    // Single-Pass JS Accumulation (1x instead of 9x loops!)
    list.forEach(r => {
      const netAmt = parseFloat(r.netAmt || 0);
      if (netAmt === 0) return;

      // Table 1: Account Name (Effect Date Basis)
      const rawAcc = String(r.account_name || '').toLowerCase().trim();
      let accIdx = 4; // Others (Catch-All)
      if (rawAcc.includes('registration')) accIdx = 0;
      else if (rawAcc.includes('service')) accIdx = 1;
      else if (rawAcc.includes('ferry')) accIdx = 2;
      else if (rawAcc.includes('night')) accIdx = 3;

      let mStr1 = parseSafeMonthYear(r.effect_date, activeFy) || parseSafeMonthYear(r.my, activeFy) || parseSafeMonthYear(r.date, activeFy);
      let mIdx1 = mStr1 ? monthKeys.indexOf(mStr1) : -1;
      if (mIdx1 === -1) mIdx1 = 0; // OOB Guard
      t1Map[accIdx][mIdx1] += netAmt;

      // Table 2: Category (Cash Flow Date Basis)
      const rawCat = String(r.category || '').toLowerCase().trim();
      let catIdx = 3; // Other Category (Catch-All)
      if (rawCat.includes('semi')) catIdx = 1;
      else if (rawCat.includes('boarder')) catIdx = 0;
      else if (rawCat.includes('day')) catIdx = 2;

      let mStr2 = parseSafeMonthYear(r.date, activeFy) || parseSafeMonthYear(r.effect_date, activeFy) || parseSafeMonthYear(r.my, activeFy);
      let mIdx2 = mStr2 ? monthKeys.indexOf(mStr2) : -1;
      if (mIdx2 === -1) mIdx2 = 0; // OOB Guard
      t2Map[catIdx][mIdx2] += netAmt;
    });

    const t1Totals = new Array(14).fill(0);
    const t1Data = accounts.map((acc, rowIdx) => {
      const monthAmts = t1Map[rowIdx];
      const rowSum = monthAmts.reduce((a, b) => a + b, 0);
      monthAmts.forEach((amt, i) => t1Totals[i + 1] += amt);
      t1Totals[13] += rowSum;
      return [acc, ...monthAmts, rowSum];
    });
    const t1TotalRow = ["Total", ...t1Totals.slice(1)];

    const t2Totals = new Array(14).fill(0);
    const t2Data = categories.map((cat, rowIdx) => {
      const monthAmts = t2Map[rowIdx];
      const rowSum = monthAmts.reduce((a, b) => a + b, 0);
      monthAmts.forEach((amt, i) => t2Totals[i + 1] += amt);
      t2Totals[13] += rowSum;
      return [cat, ...monthAmts, rowSum];
    });
    const t2TotalRow = ["Total", ...t2Totals.slice(1)];

    return {
      success: true,
      fy: activeFy,
      table1: { headers, data: t1Data, totalRow: t1TotalRow },
      table2: { headers, data: t2Data, totalRow: t2TotalRow }
    };
  } catch (err) {
    console.error("Error in getMonthlyIncomeReportData handler:", err);
    return { success: false, message: "လအလိုက် ဝင်ငွေ အစီရင်ခံစာ ရယူရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}

// ==============================================================================
// 💡 4. STUDENT DEMOGRAPHICS DETAILS (100% SQL GROUP BY -> ~14 Rows Returned!)
// ==============================================================================
export async function getStudentReportDetails(db, body) {
  try {
    const fallbackFy = getCurrentAcademicYear();
    const activeFy = body.fy ? body.fy.replace(/^FY\s*/i, '') : fallbackFy;

    const rowsRes = await db.prepare(`
      SELECT
        TRIM(COALESCE(class, '')) as cls,
        COALESCE(SUM(CASE WHEN LOWER(COALESCE(category, '')) LIKE '%semi%' THEN 1 ELSE 0 END), 0) as sb,
        COALESCE(SUM(CASE WHEN LOWER(COALESCE(category, '')) LIKE '%boarder%' AND LOWER(COALESCE(category, '')) NOT LIKE '%semi%' THEN 1 ELSE 0 END), 0) as b,
        COALESCE(SUM(CASE WHEN LOWER(COALESCE(category, '')) NOT LIKE '%semi%' AND LOWER(COALESCE(category, '')) NOT LIKE '%boarder%' THEN 1 ELSE 0 END), 0) as ds,
        COALESCE(SUM(CASE WHEN LOWER(COALESCE(NULLIF(TRIM(status), ''), 'active')) = 'active' THEN 1 ELSE 0 END), 0) as act,
        COALESCE(SUM(CASE WHEN LOWER(COALESCE(NULLIF(TRIM(status), ''), 'active')) != 'active' THEN 1 ELSE 0 END), 0) as inact,
        COALESCE(SUM(CASE WHEN LOWER(COALESCE(NULLIF(TRIM(gender), ''), 'male')) LIKE '%f%' OR COALESCE(gender, '') LIKE '%မ%' THEN 1 ELSE 0 END), 0) as f,
        COALESCE(SUM(CASE WHEN NOT (LOWER(COALESCE(NULLIF(TRIM(gender), ''), 'male')) LIKE '%f%' OR COALESCE(gender, '') LIKE '%မ%') THEN 1 ELSE 0 END), 0) as m
      FROM student
      WHERE fy = ?
      GROUP BY TRIM(COALESCE(class, ''))
    `).bind(activeFy).all();

    const byClass = new Map((rowsRes.results || []).map(r => [r.cls, r]));

    const headers = ["NO", "FY", "CLASS", "BOARDER", "SEMI BOARDER", "DAY STUDENT", "TOTAL ACTIVE", "INACTIVE", "MALE", "FEMALE"];
    const classes = ["Pre School", "KG Student", "Grade 1", "Grade 2", "Grade 3", "Grade 4", "Grade 5", "Grade 6", "Grade 7", "Grade 8", "Grade 9", "Grade 10", "Grade 11", "Grade 12"];

    let totB = 0, totSB = 0, totDS = 0, totAct = 0, totInact = 0, totM = 0, totF = 0;

    const t1Data = classes.map((cls, i) => {
      const r = byClass.get(cls) || {};
      const b = parseInt(r.b || 0, 10);
      const sb = parseInt(r.sb || 0, 10);
      const ds = parseInt(r.ds || 0, 10);
      const act = parseInt(r.act || 0, 10);
      const inact = parseInt(r.inact || 0, 10);
      const m = parseInt(r.m || 0, 10);
      const f = parseInt(r.f || 0, 10);

      totB += b; totSB += sb; totDS += ds; totAct += act; totInact += inact; totM += m; totF += f;
      return [i + 1, activeFy, cls, b, sb, ds, act, inact, m, f];
    });

    const totalRow = ["Total", "", "", totB, totSB, totDS, totAct, totInact, totM, totF];
    return {
      success: true,
      table1: {
        title: `Current FY (${activeFy}) Student Demographics Report`,
        headers,
        data: t1Data,
        total: totalRow
      }
    };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

// ==============================================================================
// 💡 5. STAFF BONUS & FUND REPORT DATA
// ==============================================================================
export async function getFundReportData(db, body) {
  try {
    const list = (await db.prepare(`
      SELECT id, staff_id, fund_date, name, staff_idname, unpaid_bonus, unpaid_fund, status
      FROM staff_fulltime
      ORDER BY id ASC
      LIMIT 1000
    `).all()).results || [];

    const data = list.map((r, i) => {
      const bonus = parseFloat(r.unpaid_bonus || 0);
      const fund = parseFloat(r.unpaid_fund || 0);
      return {
        no: i + 1,
        fundDate: r.fund_date || '-',
        staffId: cleanIntegerId(r.staff_id || r.id),
        name: r.name || r.staff_idname || '',
        bonusBalance: bonus,
        fundBalance: fund,
        totalBalances: bonus + fund,
        status: r.status || 'Active'
      };
    });
    return { success: true, data };
  } catch (err) {
    return { success: false, message: err.message };
  }
}