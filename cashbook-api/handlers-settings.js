/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - SYSTEM SETTINGS & CONTROLS HANDLER (D1 - WAVE 2 META-POWERED)
 * File: handlers-settings.js (Location: cashbook-api/handlers-settings.js)
 * 💡 Features:
 *   - 🚀 10-Book Balances Control from 1 `ledger_meta_stats` Query (~10 rows read vs 10 full scans!)
 *   - 🚀 D1 Usage Monitor reads 12 ledger row counts from `ledger_meta_stats` (~15 rows read!)
 *   - 🚀 Dynamic FY List reads from `ledger_meta_stats` + `student` (Zero 8-table DISTINCT scans!)
 *   - 🛡️ 100% Automatic Fail-Safe Fallback if Wave-2 SQL hasn't run yet
 *   - 💯 Preserves 100% of Original Features: 13-Tab Main & 5-Tab Cashier Export, Date Range, PII Redaction, Email Backup
 * ==============================================================================
 */

import { getCurrentAcademicYear, normalizeFyClean } from './utils.js';

async function safeSumBal(db, tableName, activeFyFilter = null) {
  try {
    let query = `SELECT COALESCE(SUM(debit - credit), 0) as bal FROM ${tableName}`;
    let params = [];
    if (activeFyFilter) {
      const fyClean = normalizeFyClean(activeFyFilter);
      query += ` WHERE fy = ?`;
      params.push(`FY ${fyClean}`);
    }
    const res = await db.prepare(query).bind(...params).first('bal');
    return parseFloat(res || 0);
  } catch (e) {
    return 0;
  }
}

async function safeCountTable(db, tbl) {
  try {
    const res = await db.prepare(`SELECT COUNT(id) as cnt FROM ${tbl}`).first();
    const val = res ? (res.cnt !== undefined ? res.cnt : Object.values(res)[0]) : 0;
    return parseInt(val || 0, 10);
  } catch (e) {
    try {
      const altRes = await db.prepare(`SELECT COUNT(*) as cnt FROM ${tbl}`).first();
      const altVal = altRes ? (altRes.cnt !== undefined ? altRes.cnt : Object.values(altRes)[0]) : 0;
      return parseInt(altVal || 0, 10);
    } catch (e2) {
      return 0;
    }
  }
}

/**
 * 🚀 Wave 2: Reads distinct FYs from `ledger_meta_stats` + `student` (~20 rows instead of 8 full-table scans!)
 */
async function getAvailableFysFromD1(db) {
  const now = new Date(Date.now() + (6.5 * 3600 * 1000));
  let y = now.getFullYear();
  if (now.getMonth() < 2) y -= 1;

  const fys = new Set([
    `${y - 2}-${y - 1}`,
    `${y - 1}-${y}`,
    `${y}-${y + 1}`,
    `${y + 1}-${y + 2}`
  ]);

  try {
    const [metaRes, stuRes] = await db.batch([
      db.prepare(`SELECT DISTINCT fy FROM ledger_meta_stats WHERE fy IS NOT NULL AND fy != ''`),
      db.prepare(`SELECT DISTINCT fy FROM student WHERE fy IS NOT NULL AND fy != ''`)
    ]);
    const addRows = (rows) => {
      (rows || []).forEach(r => {
        if (r.fy) {
          const cleanFy = String(r.fy).trim().replace(/^FY\s*/i, '');
          if (cleanFy) fys.add(cleanFy);
        }
      });
    };
    addRows(metaRes?.results);
    addRows(stuRes?.results);

    if ((metaRes?.results || []).length > 0) {
      return Array.from(fys).sort().reverse();
    }
  } catch (e) { }

  // Fallback if `ledger_meta_stats` isn't populated yet
  const tables = ['bank', 'cash', 'office', 'kitchen', 'payroll', 'income', 'student', 'student_money'];
  await Promise.all(tables.map(async (tbl) => {
    try {
      const res = await db.prepare(`SELECT DISTINCT fy FROM ${tbl} WHERE fy IS NOT NULL AND fy != ''`).all();
      (res?.results || []).forEach(r => {
        if (r.fy) {
          const cleanFy = String(r.fy).trim().replace(/^FY\s*/i, '');
          if (cleanFy) fys.add(cleanFy);
        }
      });
    } catch (e) { }
  }));
  return Array.from(fys).sort().reverse();
}

function safeBase64Encode(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * 📊 CLOUDFLARE D1 DATABASE USAGE & QUOTA MONITOR ENGINE (Wave 2: Meta-Accelerated!)
 */
export async function getD1DatabaseUsage(db) {
  try {
    let pageCount = 0;
    let pageSize = 4096;

    try {
      const pragmaRes = await db.prepare("SELECT page_count, page_size FROM pragma_page_count(), pragma_page_size()").first();
      if (pragmaRes) {
        pageCount = Number(pragmaRes.page_count || 0);
        pageSize = Number(pragmaRes.page_size || 4096);
      }
    } catch (e1) {
      try {
        const pcRes = await db.prepare("PRAGMA page_count").first();
        const psRes = await db.prepare("PRAGMA page_size").first();
        pageCount = pcRes ? Number(Object.values(pcRes)[0] || 0) : 0;
        pageSize = psRes ? Number(Object.values(psRes)[0] || 4096) : 4096;
      } catch (e2) { }
    }

    let exactBytes = pageCount * pageSize;

    const tablesTracked = [
      { name: "Income Book", key: "income" },
      { name: "Cashier Cash Book", key: "ca_cash" },
      { name: "Main Cash Book", key: "cash" },
      { name: "Office Expense", key: "office" },
      { name: "Student Directory", key: "student" },
      { name: "Cashier Bank Book", key: "ca_bank" },
      { name: "Cashier Office Book", key: "ca_office" },
      { name: "Kitchen Expense", key: "kitchen" },
      { name: "Main Bank Book", key: "bank" },
      { name: "HR Payroll Book", key: "payroll" },
      { name: "Cashier Kitchen Book", key: "ca_kitchen" },
      { name: "Promotion List", key: "promotion" },
      { name: "Full-Time Staff", key: "staff_fulltime" },
      { name: "Part-Time Staff", key: "staff_parttime" },
      { name: "Uniform Ledger", key: "uniform_ledger" },
      { name: "Cashier Payroll Book", key: "ca_payroll" },
      { name: "Student Money Ledger", key: "student_money" },
      { name: "Salary Grade Matrix", key: "salary_grade_matrix" },
      { name: "User Accounts", key: "users" },
      { name: "Login Security Logs", key: "login_attempts" }
    ];

    // 🚀 1. Pull all available Ledger row counts from `ledger_meta_stats` in 1 single lightweight query!
    const metaCountsMap = new Map();
    try {
      const metaRes = await db.prepare(`
        SELECT table_name, COALESCE(SUM(total_rows), 0) as cnt
        FROM ledger_meta_stats
        WHERE table_name NOT LIKE '%:%'
        GROUP BY table_name
      `).all();
      (metaRes?.results || []).forEach(r => {
        if (r.table_name) metaCountsMap.set(r.table_name, parseInt(r.cnt || 0, 10));
      });
    } catch (e) { }

    // 🚀 2. Only count tables NOT already covered by `ledger_meta_stats`
    const countPromises = tablesTracked.map(t => {
      if (metaCountsMap.has(t.key)) {
        return Promise.resolve(metaCountsMap.get(t.key));
      }
      return safeCountTable(db, t.key);
    });
    const counts = await Promise.all(countPromises);

    let totalRows = 0;
    const tableBreakdown = tablesTracked.map((t, idx) => {
      const rowCount = counts[idx] || 0;
      totalRows += rowCount;
      return { tableName: t.name, tableKey: t.key, rowCount };
    });

    tableBreakdown.sort((a, b) => b.rowCount - a.rowCount);

    if (exactBytes <= 0 && totalRows > 0) {
      exactBytes = (totalRows * 338) + (tablesTracked.length * 4096);
    }

    const sizeKB = Number((exactBytes / 1024).toFixed(2));
    const sizeMB = Number((exactBytes / (1024 * 1024)).toFixed(2));

    const MAX_STORAGE_MB = 5000;
    const MAX_STORAGE_GB = 5.0;
    const DAILY_READS_LIMIT = 5000000;
    const DAILY_WRITES_LIMIT = 100000;

    const usagePercent = Number(((sizeMB / MAX_STORAGE_MB) * 100).toFixed(2));

    let healthStatus = "HEALTHY";
    let statusMessage = "Free Plan သတ်မှတ်ချက်အတွင်း လုံလောက်စွာ သုံးစွဲနိုင်သော အခြေအနေ ဖြစ်ပါသည်။";

    if (usagePercent >= 90) {
      healthStatus = "CRITICAL";
      statusMessage = "⚠️ သတိပေးချက်: ဒေတာသိုလှောင်မှု ၉၀% ကျော်လွန်နေပါပြီ။ စာရင်းများ ရပ်တန့်မသွားစေရန် Cloudflare Paid Plan ($5/mo) သို့ ချက်ချင်း Upgrade ပြုလုပ်ပါ။";
    } else if (usagePercent >= 75) {
      healthStatus = "WARNING";
      statusMessage = "သတိပေးချက်: ဒေတာသိုလှောင်မှု ၇၅% ကျော်လွန်လာပါပြီ။ မကြာမီ Upgrade ပြုလုပ်ရန် စဉ်းစားပါ။";
    }

    return {
      storage: { usedBytes: exactBytes, usedKB: sizeKB, usedMB: sizeMB, maxMB: MAX_STORAGE_MB, maxGB: MAX_STORAGE_GB, usagePercentage: usagePercent },
      records: { totalRows, totalTables: tablesTracked.length, breakdown: tableBreakdown },
      limits: { dailyReadsLimit: DAILY_READS_LIMIT, dailyWritesLimit: DAILY_WRITES_LIMIT, maxStorageGB: MAX_STORAGE_GB },
      health: { status: healthStatus, message: statusMessage, isFreePlan: true }
    };
  } catch (err) {
    console.error("Error in getD1DatabaseUsage:", err);
    return {
      storage: { usedMB: 0, maxMB: 5000, usagePercentage: 0 },
      records: { totalRows: 0, totalTables: 20, breakdown: [] },
      health: { status: "UNKNOWN", message: "Usage data unavailable" }
    };
  }
}

/**
 * 💡 1. Fetch Live Balances Control (10 Books in 1 Meta Query!), Dynamic FY List & D1 Usage
 */
export async function getSettingsData(db, body) {
  try {
    const activeFy = normalizeFyClean(body.fy || getCurrentAcademicYear());
    const fyPrefixed = `FY ${activeFy}`;

    let bAcc = 0, cAcc = 0, oAcc = 0, kAcc = 0, pAcc = 0;
    let bCas = 0, cCas = 0, oCas = 0, kCas = 0, pCas = 0;
    let usedMeta = false;

    // 🚀 1-Query Balances Control via `ledger_meta_stats` (<= 10 rows read!)
    try {
      const [metaCheckRes, metaBalRes] = await db.batch([
        db.prepare(`SELECT 1 as ok FROM ledger_meta_stats WHERE table_name IN ('bank', 'cash', 'office', 'kitchen', 'payroll') LIMIT 1`),
        db.prepare(`
          SELECT table_name, total_debit, total_credit
          FROM ledger_meta_stats
          WHERE fy = ? AND table_name IN (
            'bank', 'cash', 'office', 'kitchen', 'payroll',
            'ca_bank', 'ca_cash', 'ca_office', 'ca_kitchen', 'ca_payroll'
          )
        `).bind(fyPrefixed)
      ]);

      if (metaCheckRes?.results?.[0]?.ok) {
        usedMeta = true;
        const map = new Map((metaBalRes?.results || []).map(r => [
          r.table_name,
          Math.round((parseFloat(r.total_debit || 0) - parseFloat(r.total_credit || 0)) * 100) / 100
        ]));
        bAcc = map.get('bank') || 0;
        cAcc = map.get('cash') || 0;
        oAcc = map.get('office') || 0;
        kAcc = map.get('kitchen') || 0;
        pAcc = map.get('payroll') || 0;
        bCas = map.get('ca_bank') || 0;
        cCas = map.get('ca_cash') || 0;
        oCas = map.get('ca_office') || 0;
        kCas = map.get('ca_kitchen') || 0;
        pCas = map.get('ca_payroll') || 0;
      }
    } catch (e) { }

    if (!usedMeta) {
      [bAcc, cAcc, oAcc, kAcc, pAcc, bCas, cCas, oCas, kCas, pCas] = await Promise.all([
        safeSumBal(db, 'bank', activeFy),
        safeSumBal(db, 'cash', activeFy),
        safeSumBal(db, 'office', activeFy),
        safeSumBal(db, 'kitchen', activeFy),
        safeSumBal(db, 'payroll', activeFy),
        safeSumBal(db, 'ca_bank', activeFy),
        safeSumBal(db, 'ca_cash', activeFy),
        safeSumBal(db, 'ca_office', activeFy),
        safeSumBal(db, 'ca_kitchen', activeFy),
        safeSumBal(db, 'ca_payroll', activeFy)
      ]);
    }

    const dataRows = [
      ["Bank Book", bAcc, bCas, bAcc - bCas],
      ["Cash Book", cAcc, cCas, cAcc - cCas],
      ["Office Book", oAcc, oCas, oAcc - oCas],
      ["Kitchen Book", kAcc, kCas, kAcc - kCas],
      ["HR Payroll Book", pAcc, pCas, pAcc - pCas]
    ];

    const totAcc = bAcc + cAcc + oAcc + kAcc + pAcc;
    const totCas = bCas + cCas + oCas + kCas + pCas;
    const totalRow = ["Total", totAcc, totCas, totAcc - totCas];

    const [availableFys, d1Usage] = await Promise.all([
      getAvailableFysFromD1(db),
      getD1DatabaseUsage(db)
    ]);

    return {
      success: true,
      balancesControl: { data: dataRows, total: totalRow },
      availableFys,
      d1Usage
    };
  } catch (err) {
    console.error("Error in getSettingsData handler:", err);
    return { success: false, message: "Settings Data ရယူရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}

/**
 * 💡 2. Grouped Multi-Tab Data Export Handler (100% Original Features Preserved)
 */
export async function exportGroupDataByFy(db, body, userSession = null) {
  try {
    const groupKey = String(body.groupKey || body.bookKey || 'main').toLowerCase().trim();

    const rawFy = String(body.fy || '').trim();
    const fyFilter = (rawFy && rawFy.toLowerCase() !== 'all' && rawFy.toLowerCase() !== 'all fy')
      ? normalizeFyClean(rawFy)
      : '';
      
    const fromDate = String(body.fromDate || '').trim();
    const toDate = String(body.toDate || '').trim();

    const role = userSession?.role || 'Viewer';
    const canSeeSensitive = ['Owner', 'Admin', 'Finance', 'HR', 'HR Staff'].includes(role);

    let groupTitle = "Main Cash Book";
    let tableDefs = [];

    const getDateColumnName = (tblKey) => {
      if (['staff_fulltime', 'staff_parttime'].includes(tblKey)) return 'join_date';
      return 'date';
    };

    if (groupKey === 'cashier' || groupKey.startsWith('ca_') || groupKey.startsWith('ca')) {
      groupTitle = "Cashier Cash Book";
      tableDefs = [
        { key: 'ca_bank', columns: 'no, date, responsibility_person, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid', altKey: 'cabank', tabName: 'ca_bank', title: 'CASHIER BANK BOOK', hasFy: true, headers: ["NO", "DATE", "RESPONSIBILITY PERSON", "CATEGORY", "DESCRIPTION", "METHOD", "DEBIT", "CREDIT", "BALANCES", "TRANSFER", "VR NO", "MY", "FY", "BOOK NAME", "CREATED BY", "CREATED AT", "UNIQUEID"] },
        { key: 'ca_cash', columns: 'no, date, responsibility_person, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid', altKey: 'cacash', tabName: 'ca_cash', title: 'CASHIER CASH BOOK', hasFy: true, headers: ["NO", "DATE", "RESPONSIBILITY PERSON", "CATEGORY", "DESCRIPTION", "METHOD", "DEBIT", "CREDIT", "BALANCES", "TRANSFER", "VR NO", "MY", "FY", "BOOK NAME", "CREATED BY", "CREATED AT", "UNIQUEID"] },
        { key: 'ca_office', columns: 'no, date, responsibility_person, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid', altKey: 'caoffice', tabName: 'ca_office', title: 'CASHIER OFFICE BOOK', hasFy: true, headers: ["NO", "DATE", "RESPONSIBILITY PERSON", "CATEGORY", "DESCRIPTION", "METHOD", "DEBIT", "CREDIT", "BALANCES", "TRANSFER", "VR NO", "MY", "FY", "BOOK NAME", "CREATED BY", "CREATED AT", "UNIQUEID"] },
        { key: 'ca_kitchen', columns: 'no, date, responsibility_person, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid', altKey: 'cakitchen', tabName: 'ca_kitchen', title: 'CASHIER KITCHEN BOOK', hasFy: true, headers: ["NO", "DATE", "RESPONSIBILITY PERSON", "CATEGORY", "DESCRIPTION", "METHOD", "DEBIT", "CREDIT", "BALANCES", "TRANSFER", "VR NO", "MY", "FY", "BOOK NAME", "CREATED BY", "CREATED AT", "UNIQUEID"] },
        { key: 'ca_payroll', columns: 'no, date, responsibility_person, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid', altKey: 'capayroll', tabName: 'ca_payroll', title: 'CASHIER PAYROLL BOOK', hasFy: true, headers: ["NO", "DATE", "RESPONSIBILITY PERSON", "CATEGORY", "DESCRIPTION", "METHOD", "DEBIT", "CREDIT", "BALANCES", "TRANSFER", "VR NO", "MY", "FY", "BOOK NAME", "CREATED BY", "CREATED AT", "UNIQUEID"] }
      ];
    } else {
      groupTitle = "Main Cash Book";
      tableDefs = [
        { key: 'bank', columns: 'no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid', altKey: 'bank', tabName: 'bank', title: 'MAIN BANK BOOK', hasFy: true, headers: ["NO", "DATE", "CATEGORY", "DESCRIPTION", "METHOD", "DEBIT", "CREDIT", "BALANCES", "TRANSFER", "VR NO", "MY", "FY", "BOOK NAME", "CREATED BY", "CREATED AT", "UNIQUEID"] },
        { key: 'cash', columns: 'no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid', altKey: 'cash', tabName: 'cash', title: 'MAIN CASH BOOK', hasFy: true, headers: ["NO", "DATE", "CATEGORY", "DESCRIPTION", "METHOD", "DEBIT", "CREDIT", "BALANCES", "TRANSFER", "VR NO", "MY", "FY", "BOOK NAME", "CREATED BY", "CREATED AT", "UNIQUEID"] },
        { key: 'office', columns: 'no, date, category, description, unit, unit_price, method, debit, credit, balances, liabilities, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid', altKey: 'office', tabName: 'office', title: 'OFFICE EXP BOOK', hasFy: true, headers: ["NO", "DATE", "CATEGORY", "DESCRIPTION", "UNIT", "UNIT PRICE", "METHOD", "DEBIT", "CREDIT", "BALANCES", "LIABILITIES", "TRANSFER", "VR NO", "MY", "FY", "BOOK NAME", "CREATED BY", "CREATED AT", "UNIQUEID"] },
        { key: 'kitchen', columns: 'no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid', altKey: 'kitchen', tabName: 'kitchen', title: 'KITCHEN EXP BOOK', hasFy: true, headers: ["NO", "DATE", "CATEGORY", "DESCRIPTION", "METHOD", "DEBIT", "CREDIT", "BALANCES", "TRANSFER", "VR NO", "MY", "FY", "BOOK NAME", "CREATED BY", "CREATED AT", "UNIQUEID"] },
        { key: 'payroll', columns: 'no, date, category, staff_id, description, method, debit, credit, balances, unpaid_bonus, unpaid_fund, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid', altKey: 'payroll', tabName: 'payroll', title: 'HR PAYROLL EXP BOOK', hasFy: true, headers: ["NO", "DATE", "CATEGORY", "STAFF ID", "DESCRIPTION", "METHOD", "DEBIT", "CREDIT", "BALANCES", "UNPAID BONUS", "UNPAID FUND", "TRANSFER", "VR NO", "MY", "FY", "BOOK NAME", "CREATED BY", "CREATED AT", "UNIQUEID"] },
        { key: 'income', columns: 'no, effect_date, date, fy, student_id as id, fyid, fyid_name, class, category, account_name, method, debit, credit, aut_amount, promo, my, vr_no, remark, created_by, created_at, uniqueid', altKey: 'income', tabName: 'income', title: 'MAIN INCOME BOOK', hasFy: true, headers: ["NO", "EFFECT DATE", "DATE", "FY", "ID", "FYID", "FYID NAME", "CLASS", "CATEGORY", "ACCOUNT NAME", "METHOD", "DEBIT", "CREDIT", "AUT AMOUNT", "PROMO", "MY", "VR NO", "REMARK", "CREATED BY", "CREATED AT", "UNIQUEID"] },
        { key: 'student', columns: 'no, stu_status, date, fy, student_id as id, fyid, name, gender, class, category, promo, status, transfer_date, parents_name, phone_no, address, created_by, created_at, uniqueid', altKey: 'student', tabName: 'student', title: 'STUDENT LIST', hasFy: true, headers: ["NO", "STU STATUS", "DATE", "FY", "ID", "FYID", "NAME", "GENDER", "CLASS", "CATEGORY", "PROMO", "STATUS", "TRANSFER DATE", "PARENTS NAME", "PHONE NO", "ADDRESS", "CREATED BY", "CREATED AT", "UNIQUEID"] },
        { key: 'student_money', columns: 'no, date, fy, student_id as id, fyid, fyid_name, class, method, debit, credit, balances, remark, created_by, created_at, uniqueid', altKey: 'studentmoney', tabName: 'student_money', title: 'STUDENT MONEY LEDGER', hasFy: true, headers: ["NO", "DATE", "FY", "ID", "FYID", "FYID NAME", "CLASS", "METHOD", "DEBIT", "CREDIT", "BALANCES", "REMARK", "CREATED BY", "CREATED AT", "UNIQUEID"] },
        { key: 'uniform_ledger', columns: 'no, product_id, product_name, type, size, opening_stock, unit_price, total_amount, selling_price, profit_amount, selling_unit, current_qty, total_stock_value, created_by, created_at, uniqueid', altKey: 'uniform', tabName: 'uniform', title: 'UNIFORM LEDGER', hasFy: false, headers: ["NO", "PRODUCT ID", "PRODUCT NAME", "TYPE", "SIZE", "OPENING STOCK", "UNIT PRICE", "TOTAL AMOUNT", "SELLING PRICE", "PROFIT AMOUNT", "SELLING UNIT", "CURRENT QTY", "TOTAL STOCK VALUE", "CREATED BY", "CREATED AT", "UNIQUEID"] },
        { key: 'promotion', columns: 'no, fy, class, category, registration, original_price, pro_a, pro_b, pro_c, pro_d, pro_e, half_scholar, full_scholar, remark, created_by, created_at, uniqueid', altKey: 'promo', tabName: 'promotion', title: 'PROMOTION LIST', hasFy: true, headers: ["NO", "FY", "CLASS", "CATEGORY", "Registration", "Original price", "Pro A", "Pro B", "Pro C", "Pro D", "Pro E", "Half scholar", "Full scholar", "Remark", "CREATED BY", "CREATED AT", "UNIQUEID"] },
        { key: 'staff_fulltime', columns: 'no, join_date, category, staff_id, name, staff_idname, education, position, salary_grade, working_days, basic_amt, extra_amt, total_salary, bonus, fund, total_net_amt, resigned_date, status, gender, nrc_no, bank_account, phone_no, email, fund_date, unpaid_bonus, unpaid_fund, created_by, created_at, uniqueid', altKey: 'fulltime', tabName: 'staff_fulltime', title: 'FULL TIME STAFF LIST', hasFy: false, headers: ["NO", "JOIN DATE", "CATEGORY", "STAFF ID", "NAME", "STAFF IDNAME", "EDUCATION", "POSITION", "SALARY GRADE", "WORKING DAYS", "BASIC AMT", "EXTRA AMT", "TOTAL SALARY", "BONUS", "FUND", "TOTAL NET AMT", "RESIGNED DATE", "STATUS", "GENDER", "NRC NO", "BANK ACCOUNT", "PHONE NO", "EMAIL", "FUND DATE", "UNPAID BONUS", "UNPAID FUND", "CREATED BY", "CREATED AT", "UNIQUEID"] },
        { key: 'staff_parttime', columns: 'no, join_date, category, staff_id, name, staff_idname, education, position, total_salary, total_net_amt, resigned_date, status, gender, nrc_no, bank_account, phone_no, email, created_by, created_at, uniqueid', altKey: 'parttime', tabName: 'staff_parttime', title: 'PART TIME STAFF LIST', hasFy: false, headers: ["NO", "JOIN DATE", "CATEGORY", "STAFF ID", "NAME", "STAFF IDNAME", "EDUCATION", "POSITION", "TOTAL SALARY", "TOTAL NET AMT", "RESIGNED DATE", "STATUS", "GENDER", "NRC NO", "BANK ACCOUNT", "PHONE NO", "EMAIL", "CREATED BY", "CREATED AT", "UNIQUEID"] },
        { key: 'salary_grade_matrix', columns: 'id, grade_a, grade_b, grade_c, grade_d, grade_e, grade_f, grade_g, grade_h, grade_i, grade_j, grade_k, grade_l, bonus_rate, fund_rate, updated_at', altKey: 'payroll_settings', tabName: 'salary_grade_matrix', title: 'SALARY GRADE MATRIX', hasFy: false, headers: ["ID", "GRADE A", "GRADE B", "GRADE C", "GRADE D", "GRADE E", "GRADE F", "GRADE G", "GRADE H", "GRADE I", "GRADE J", "GRADE K", "GRADE L", "BONUS RATE", "FUND RATE", "UPDATED AT"] }
      ];
    }

    let csvContent = "";
    let grandTotalRecords = 0;
    let tablesDict = {};

    let dateRangeTitleText = `All FY`;
    if (fyFilter && !fromDate && !toDate) {
      dateRangeTitleText = `FY: ${fyFilter}`;
    } else if (fromDate && toDate) {
      dateRangeTitleText = `Date: ${fromDate} to ${toDate}`;
    } else if (fromDate) {
      dateRangeTitleText = `Date: From ${fromDate}`;
    } else if (toDate) {
      dateRangeTitleText = `Date: Up to ${toDate}`;
    }

    for (const tDef of tableDefs) {
      let rows = [];
      const dateCol = getDateColumnName(tDef.key);

      const fetchTableRows = async (tableName) => {
        let conditions = [];
        let params = [];

        if (fyFilter && tDef.hasFy) {
          const cleanOnly = ['student', 'student_money', 'promotion'].includes(tDef.key);
          conditions.push(`fy = ?`);
          params.push(cleanOnly ? fyFilter : `FY ${fyFilter}`);
        }

        if (tDef.key !== 'uniform_ledger' && tDef.key !== 'promotion' && tDef.key !== 'salary_grade_matrix') {
          if (fromDate) {
            conditions.push(`(${dateCol} >= ?)`);
            params.push(fromDate);
          }
          if (toDate) {
            conditions.push(`(${dateCol} <= ?)`);
            params.push(toDate);
          }
        }

        let q = `SELECT ${tDef.columns} FROM ${tableName}`;
        if (conditions.length > 0) {
          q += ` WHERE ` + conditions.join(' AND ');
        }
        q += ` ORDER BY id ASC`;

        const res = await db.prepare(q).bind(...params).all();
        return (res && res.results) ? res.results : [];
      };

      try {
        rows = await fetchTableRows(tDef.key);
      } catch (e) {
        try {
          const alt = tDef.altKey || tDef.key.replace('_', '');
          rows = await fetchTableRows(alt);
        } catch (e2) { }
      }

      grandTotalRecords += rows.length;

      const isStaffTable = (tDef.key === 'staff_fulltime' || tDef.key === 'staff_parttime');
      const sanitizedRows = rows.map(r => {
        if (!isStaffTable || canSeeSensitive) return r;
        return {
          ...r,
          basic_amt: 0, basicAmt: 0,
          extra_amt: 0, extraAmt: 0,
          total_salary: 0, totalSalary: 0,
          bonus: 0, fund: 0,
          total_net_amt: 0, totalNetAmt: 0,
          unpaid_bonus: 0, unpaidBonus: 0,
          unpaid_fund: 0, unpaidFund: 0,
          nrc_no: '***', nrcNo: '***',
          bank_account: '***', bankAccount: '***',
          phone_no: '***', phoneNo: '***', email: '***'
        };
      });

      tablesDict[tDef.tabName] = {
        title: tDef.title,
        headers: tDef.headers,
        rows: sanitizedRows
      };

      csvContent += `\n==================================================\n`;
      csvContent += `=== TABLE: ${tDef.title} (${dateRangeTitleText}) ===\n`;
      csvContent += `==================================================\n`;
      csvContent += tDef.headers.join(',') + '\n';

      if (sanitizedRows.length > 0) {
        sanitizedRows.forEach((r, idx) => {
          const rowLine = tDef.headers.map(h => {
            const hKey = h.toLowerCase().replace(/\s+/g, '_');
            let val = r[hKey] !== undefined ? r[hKey] : (r[h] !== undefined ? r[h] : (h === 'NO' ? idx + 1 : ''));
            val = String(val !== null && val !== undefined ? val : '').replace(/"/g, '""');
            return `"${val}"`;
          }).join(',');
          csvContent += rowLine + '\n';
        });
      } else {
        csvContent += `"# NO RECORDS FOUND #"\n`;
      }

      csvContent += `\n`;
    }

    return {
      success: true,
      groupTitle,
      groupKey,
      fy: fyFilter || 'All FY',
      dateRangeTitle: dateRangeTitleText,
      totalRecords: grandTotalRecords,
      tables: tablesDict,
      csvText: csvContent
    };
  } catch (err) {
    console.error("Error in exportGroupDataByFy handler:", err);
    return { success: false, message: "Export ဒေတာ ထုတ်ယူရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}

export async function exportBookDataByFy(db, body, userSession = null) {
  return await exportGroupDataByFy(db, body, userSession);
}

/**
 * 💡 3. Real Email Backup Dispatcher (100% Original Features Preserved)
 */
export async function sendGroupEmailBackupByFy(db, userSession, body, env) {
  try {
    const groupKey = String(body.groupKey || body.bookKey || 'main').toLowerCase().trim();
    const fyFilter = String(body.fy || 'All FY').trim();
    const fromDate = String(body.fromDate || '').trim();
    const toDate = String(body.toDate || '').trim();
    const targetEmail = env?.BACKUP_EMAIL || "goldeneduprivateschool@gmail.com";
    const senderName = userSession?.name || userSession?.username || 'Admin';

    const now = new Date();
    const timestampStr = now.toLocaleDateString('en-GB') + ' ' + now.toLocaleTimeString('en-US');

    if (!env || !env.RESEND_API_KEY) {
      return {
        success: false,
        message: `⚠️ Cloudflare Worker တွင် RESEND_API_KEY မသတ်မှတ်ရသေးပါသဖြင့် ${targetEmail} သို့ အီးမေးလ် မရောက်နိုင်ပါ။`
      };
    }

    let attachmentPayload = null;
    let groupTitle = groupKey === 'cashier' ? "Cashier Cash Book" : "Main Cash Book";
    let fileFormatName = "Excel (.xlsx)";

    let dateSuffix = `FY${fyFilter || 'ALL'}`;
    if (fromDate && toDate) dateSuffix = `D_${fromDate}_to_${toDate}`;
    else if (fromDate) dateSuffix = `D_From_${fromDate}`;
    else if (toDate) dateSuffix = `D_UpTo_${toDate}`;

    if (body.excelBase64 && String(body.excelBase64).trim().length > 0) {
      const fileName = body.fileName || `${groupTitle.replace(/\s+/g, '_')}_${dateSuffix}_${now.toISOString().slice(0, 10)}.xlsx`;
      attachmentPayload = {
        filename: fileName,
        content: body.excelBase64
      };
      fileFormatName = "Multi-Tab Excel (.xlsx)";
    } else {
      const exportRes = await exportGroupDataByFy(db, { groupKey, fy: fyFilter, fromDate, toDate }, userSession);
      const rawCsvText = exportRes.csvText || "NO DATA";
      groupTitle = exportRes.groupTitle || groupTitle;
      const fileName = `${groupTitle.replace(/\s+/g, '_')}_${dateSuffix}_${now.toISOString().slice(0, 10)}.csv`;

      attachmentPayload = {
        filename: fileName,
        content: safeBase64Encode("\uFEFF" + rawCsvText)
      };
      fileFormatName = "Multi-Section CSV (.csv)";
    }

    let reportPeriodTxt = `Fiscal Year: ${fyFilter}`;
    if (fromDate || toDate) {
      reportPeriodTxt = `Date Filter: ${fromDate || 'Start'} to ${toDate || 'End'}`;
    }

    const emailPayload = {
      from: "Golden ERP Backup <onboarding@resend.dev>",
      to: [targetEmail],
      subject: `[GOLDEN ERP BACKUP] ${groupTitle} Data (${timestampStr})`,
      html: `
        <div style="font-family: sans-serif; padding: 20px; background-color: #0c1322; color: #e2e8f0; border-radius: 12px; border: 1px solid #1e293b;">
          <h2 style="color: #38bdf8; border-bottom: 1px solid #334155; padding-bottom: 8px;">GOLDEN ERP SYSTEM - REAL BACKUP REPORT</h2>
          <p><strong>Group Name:</strong> ${groupTitle}</p>
          <p><strong>${reportPeriodTxt}</strong></p>
          <p><strong>Backup Format:</strong> ${fileFormatName}</p>
          <p><strong>Sent Date & Time:</strong> ${timestampStr}</p>
          <p><strong>Dispatched By:</strong> ${senderName}</p>
          <hr style="border-color: #334155;" />
          <p style="font-size: 11px; color: #94a3b8;">* Real Master Backup data is attached to this email.</p>
        </div>
      `,
      attachments: [attachmentPayload]
    };

    const resendRes = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(emailPayload)
    });

    if (!resendRes.ok) {
      const errTxt = await resendRes.text();
      throw new Error(`Resend Email API Error: ${resendRes.status} - ${errTxt}`);
    }

    return {
      success: true,
      message: `'${groupTitle}' ၏ ${fileFormatName} Backup Data အား ${targetEmail} သို့ အောင်မြင်စွာ ပို့ဆောင်ပြီးပါပြီ။\n\n(Sent Date: ${timestampStr})`
    };
  } catch (err) {
    console.error("Error in sendGroupEmailBackupByFy handler:", err);
    return { success: false, message: "အီးမေးလ် ပေးပို့ရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}

export async function sendEmailBackupByFy(db, userSession, body, env) {
  return await sendGroupEmailBackupByFy(db, userSession, body, env);
}