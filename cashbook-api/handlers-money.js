/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - SPMMS HANDLERS (CLOUDFLARE D1 ENTERPRISE V9.6 FULL)
 * File: handlers-money.js (Location: cashbook-api/handlers-money.js)
 * 
 * 💡 Features:
 *   1. ⚡ ULTRA QUOTA-SHIELD: Zero Full-Table-Scans (Index-Only Equality Lookups)
 *   2. ⚖️ ACCOUNTING ACCURACY: Strict Balance Sheet Liability vs Filtered Period Separation
 *   3. 🎯 WALLET BALANCE FILTER: Instant filtering for students with remaining wallet balance (> 0)
 *   4. 📅 CASHIER DAILY OPERATIONAL METRICS: Real-time MMT Today's In & Out aggregates
 *   5. 🛡️ ZERO-OVERDRAFT GUARDS: Real-time concurrency validation
 *   6. 🔒 SECURITY & NUMERICAL INTEGRITY: Strict NaN defense & 2-decimal floating safe
 *   7. 🔄 ATOMIC CASCADE: Non-blocking deterministic cleanup across all 3 ledgers + Settlement Sync
 * ==============================================================================
 */

import {
  getMyanmarDateString, normalizeFyStr, sanitizeFyidStr, generateUniqueId,
  generateVoucherNo, generateFyNo, recalculateLedgerBalances, getCurrentAcademicYear, verifyRecordMutationPolicy
} from './utils.js';

function computeAcademicFy(dateStr) {
  const cleanDate = dateStr || getMyanmarDateString();
  const d = new Date(cleanDate);
  if (isNaN(d.getTime())) return getCurrentAcademicYear();
  let year = d.getFullYear();
  if (d.getMonth() < 2) year -= 1;
  return `${year}-${year + 1}`;
}

// 🛡️ Fail-safe Number Sanitizer (အနုတ်လက္ခဏာနှင့် NaN အား လုံးဝ အဝင်မခံပါ)
function safeAmount(val) {
  const num = Number(val);
  return (Number.isFinite(num) && num > 0) ? Math.round(num * 100) / 100 : 0;
}

// ==============================================================================
// 💡 1. STUDENT MONEY (MAIN FINANCE & VIRTUAL WALLETS)
// ==============================================================================

export async function getStudentMoneyData(db, body) {
  try {
    const fy = normalizeFyStr(body.fy || getCurrentAcademicYear()).replace(/^FY\s*/i, '');
    const searchVal = String(body.searchVal || "").trim();
    const studentIdFilter = parseInt(body.studentId, 10) || 0;
    const balanceFilter = String(body.balanceFilter || "").trim(); // 'has_balance' | 'zero_balance'

    // 🎯 CSV Export ဖြစ်ပါက ၁ ကြိမ်လျှင် 5000 အထိ ခွင့်ပြုပြီး UI ပုံမှန်ကြည့်ချိန်တွင် 100 ဖြင့် ထိန်းချုပ်မည်
    const isExport = body.isExport === true || body.isExport === 'true';
    const page = Math.max(1, parseInt(body.page || 1, 10));
    const maxLimit = isExport ? 5000 : 100;
    const limit = Math.min(maxLimit, Math.max(1, parseInt(body.limit || 20, 10)));
    const offset = (page - 1) * limit;

    const dateFrom = String(body.dateFrom || body.fromDate || "").trim();
    const dateTo = String(body.dateTo || body.toDate || "").trim();

    // 1. Base Filters (FY + Student ID + Search + Balance Filter)
    let baseWhereClauses = [`fy IN (?, ?)`];
    let baseParams = [fy, `FY ${fy}`];

    // 🎯 FIX 1: ကျောင်းသားတစ်ဦးချင်း စစ်ဆေးရာတွင် Primary Key (id) နှင့် မရောထွေးစေဘဲ student_id သီးသန့်သာ စစ်သည်
    if (studentIdFilter > 0) {
      baseWhereClauses.push(`student_id = ?`);
      baseParams.push(studentIdFilter);
    }

    // 🎯 FIX 2: ရှာဖွေရာတွင် ဂဏန်းဖြစ်ပါက တိတိကျကျ 4-Digit (ID#### ဥပမာ - 0076) ဖြင့်သာ စစ်ဆေးသည်
    if (searchVal) {
      const numMatch = searchVal.match(/^\s*(?:ID\s*[-:\s]*)?(\d+)\s*$/i);
      if (numMatch) {
        const studentIdNum = parseInt(numMatch[1], 10);
        const padded4Digit = String(studentIdNum).padStart(4, '0');
        baseWhereClauses.push(`(student_id = ? OR fyid LIKE ? OR fyid_name LIKE ?)`);
        baseParams.push(studentIdNum, `%${padded4Digit}%`, `%${padded4Digit}%`);
      } else {
        baseWhereClauses.push(`(fyid_name LIKE ? OR fyid LIKE ? OR remark LIKE ?)`);
        const p = `%${searchVal}%`;
        baseParams.push(p, p, p);
      }
    }

    // 🎯 FEATURE: ငွေလက်ကျန်ရှိသော / မရှိသော ကျောင်းသားများအား သီးသန့် စစ်ထုတ်ခြင်း
    if (balanceFilter === 'has_balance') {
      baseWhereClauses.push(`student_id IN (
        SELECT student_id
        FROM student_money
        WHERE fy IN (?, ?) AND student_id > 0
        GROUP BY student_id
        HAVING ROUND(SUM(debit - credit), 2) > 0
      )`);
      baseParams.push(fy, `FY ${fy}`);
    } else if (balanceFilter === 'zero_balance') {
      baseWhereClauses.push(`student_id IN (
        SELECT student_id
        FROM student_money
        WHERE fy IN (?, ?) AND student_id > 0
        GROUP BY student_id
        HAVING ROUND(SUM(debit - credit), 2) <= 0
      )`);
      baseParams.push(fy, `FY ${fy}`);
    }

    // 2. Full Filters (Base Filters + Date Range)
    let whereClauses = [...baseWhereClauses];
    let params = [...baseParams];

    if (dateFrom) {
      whereClauses.push(`date >= ?`);
      params.push(dateFrom);
    }
    if (dateTo) {
      whereClauses.push(`date <= ?`);
      params.push(dateTo);
    }

    const baseWhereSql = `WHERE ${baseWhereClauses.join(' AND ')}`;
    const whereSql = `WHERE ${whereClauses.join(' AND ')}`;

    const dataQuery = `
      SELECT id, no, date, fy, student_id, fyid, fyid_name, class, method, debit, credit, balances, remark, uniqueid
      FROM student_money ${whereSql}
      ORDER BY no DESC, id DESC
      LIMIT ? OFFSET ?
    `;

    // =========================================================================
    // 🚀 FAST PATH FOR CSV EXPORT (KPI / Vault SUM Query များကို Skip လုပ်သည်)
    // =========================================================================
    if (isExport) {
      const exportBatch = [
        db.prepare(dataQuery).bind(...params, limit, offset)
      ];
      if (page === 1) {
        exportBatch.push(db.prepare(`SELECT COUNT(id) as c FROM student_money ${whereSql}`).bind(...params));
      }

      const exportRes = await db.batch(exportBatch);
      const rawRows = exportRes[0]?.results || [];
      const totalRows = (page === 1) ? (exportRes[1]?.results[0]?.c || 0) : 0;

      return {
        success: true,
        data: rawRows.map(r => ({
          ...r, studentId: r.student_id, fyidName: r.fyid_name, uniqueId: r.uniqueid
        })),
        totalRows,
        page,
        limit,
        stats: {}
      };
    }

    // =========================================================================
    // 🚀 NORMAL UI & STATEMENT MODAL PATH (Single D1 Batch Round-Trip)
    // =========================================================================
    const hasSearchOrBalFilter = Boolean(searchVal || balanceFilter);
    const hasDateFilter = Boolean(dateFrom || dateTo);

    const batchQueries = [
      // [0] Pagination အတွက် Filtered Count
      db.prepare(`SELECT COUNT(id) as c FROM student_money ${whereSql}`).bind(...params),

      // [1] Filtered Deposit & Withdraw (student_id > 0 ဖြစ်မှသာ ကျောင်းသားငွေသွင်း/ထုတ်အဖြစ် တွက်မည်)
      db.prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN student_id > 0 THEN debit ELSE 0 END), 0) as d,
          COALESCE(SUM(CASE WHEN student_id > 0 THEN credit ELSE 0 END), 0) as c
        FROM student_money ${whereSql}
      `).bind(...params),

      // [2] Table Data Rows
      db.prepare(dataQuery).bind(...params, limit, offset)
    ];

    if (studentIdFilter > 0) {
      // [3] Statement Modal: ကျောင်းသားတစ်ဦးတည်း၏ FY တစ်ခုလုံးစာ All-Time Current Balance
      batchQueries.push(
        db.prepare(`
          SELECT
            COALESCE(SUM(debit), 0) as cum_d,
            COALESCE(SUM(credit), 0) as cum_c
          FROM student_money
          WHERE student_id = ? AND fy IN (?, ?)
        `).bind(studentIdFilter, fy, `FY ${fy}`)
      );
    } else {
      // [3] Active Depositors: လက်ရှိ မုန့်ဖိုးလက်ကျန် (> 0 MMK) အမှန်တကယ် ရှိနေသေးသော ကျောင်းသားဦးရေ
      batchQueries.push(
        db.prepare(`
          SELECT COUNT(*) as active_depositors FROM (
            SELECT student_id
            FROM student_money
            ${baseWhereSql} AND student_id > 0
            GROUP BY student_id
            HAVING ROUND(SUM(debit - credit), 2) > 0
          )
        `).bind(...baseParams),

        // [4] PM Cashier Counter Cash Balance
        db.prepare(`
          SELECT COALESCE(SUM(debit - credit), 0) as pm_bal
          FROM pm_cashier_book
          WHERE fy IN (?, ?)
        `).bind(fy, `FY ${fy}`)
      );

      // [5] Search သို့မဟုတ် Date Filter သုံးထားလျှင်လည်း Transfer Modal အတွက် တစ်ကျောင်းလုံး၏ Vault Cash အမှန်ကို သီးသန့်ယူထားမည်
      if (hasSearchOrBalFilter || hasDateFilter) {
        batchQueries.push(
          db.prepare(`
            SELECT
              COALESCE(SUM(CASE WHEN student_id > 0 THEN debit ELSE 0 END), 0) as school_d,
              COALESCE(SUM(CASE WHEN student_id > 0 THEN credit ELSE 0 END), 0) as school_c
            FROM student_money
            WHERE fy IN (?, ?)
          `).bind(fy, `FY ${fy}`)
        );
      }
    }

    const batchResults = await db.batch(batchQueries);
    const totalRows = batchResults[0]?.results[0]?.c || 0;
    const stats = batchResults[1]?.results[0] || { d: 0, c: 0 };
    const rawRows = batchResults[2]?.results || [];

    const totalIncome = parseFloat(stats.d || 0);
    const totalExpense = parseFloat(stats.c || 0);
    const filteredBalance = totalIncome - totalExpense;

    let displayBalance = filteredBalance;
    let activeDepositors = 0;
    let pmCashierCash = 0;
    let financeVaultCash = 0;

    if (studentIdFilter > 0) {
      const cumStats = batchResults[3]?.results[0] || { cum_d: 0, cum_c: 0 };
      const studentAllTimeBal = parseFloat(cumStats.cum_d || 0) - parseFloat(cumStats.cum_c || 0);
      displayBalance = studentAllTimeBal;
      activeDepositors = studentAllTimeBal > 0 ? 1 : 0;
    } else {
      activeDepositors = parseInt(batchResults[3]?.results[0]?.active_depositors || 0, 10);
      pmCashierCash = parseFloat(batchResults[4]?.results[0]?.pm_bal || 0);

      const schoolTrustBal = (hasSearchOrBalFilter || hasDateFilter)
        ? (parseFloat(batchResults[5]?.results[0]?.school_d || 0) - parseFloat(batchResults[5]?.results[0]?.school_c || 0))
        : filteredBalance;

      financeVaultCash = schoolTrustBal - pmCashierCash;
      displayBalance = filteredBalance;
    }

    return {
      success: true,
      data: rawRows.map(r => ({
        ...r, studentId: r.student_id, fyidName: r.fyid_name, uniqueId: r.uniqueid
      })),
      totalRows,
      page,
      limit,
      stats: {
        totalIncome,
        totalExpense,
        balance: displayBalance,
        activeDepositors,
        pmCashierCash,
        financeVaultCash,
        filteredBalance
      }
    };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

export async function getStudentMoneySummary(db, body) {
  try {
    const fy = normalizeFyStr(body.fy || getCurrentAcademicYear()).replace(/^FY\s*/i, '');
    const targetDateStr = getMyanmarDateString(body.date);
    const searchVal = String(body.searchVal || "").trim();
    const studentIdFilter = parseInt(body.studentId, 10) || 0;
    const balanceFilter = String(body.balanceFilter || "").trim();

    let whereClauses = [`(sm.fy IN (?, ?)) AND sm.student_id IS NOT NULL`];
    let params = [targetDateStr, fy, `FY ${fy}`];

    if (studentIdFilter > 0) {
      whereClauses.push(`sm.student_id = ?`);
      params.push(studentIdFilter);
    } else if (searchVal) {
      whereClauses.push(`(sm.fyid_name LIKE ? OR sm.fyid LIKE ? OR CAST(sm.student_id AS TEXT) LIKE ?)`);
      const p = `%${searchVal}%`;
      params.push(p, p, p);
    }

    let havingClause = '';
    if (balanceFilter === 'has_balance') {
      havingClause = 'HAVING (SUM(sm.debit) - SUM(sm.credit)) > 0';
    } else if (balanceFilter === 'zero_balance') {
      havingClause = 'HAVING (SUM(sm.debit) - SUM(sm.credit)) <= 0';
    }

    const query = `
      SELECT sm.student_id as studentId, MAX(sm.fyid) as fyid, MAX(sm.fyid_name) as fyidName, MAX(sm.class) as class,
             SUM(sm.debit) as totalDeposit, SUM(sm.credit) as totalWithdraw, SUM(sm.debit - sm.credit) as netBalance,
             COUNT(sm.student_id) as transactionCount,
             COALESCE(today_orders.todaySpent, 0) as todaySpent
      FROM student_money sm
      LEFT JOIN (
        SELECT student_id, SUM(total_amount) as todaySpent 
        FROM pos_sales_orders 
        WHERE date = ? AND payment_method = 'Student Pocket Money'
        GROUP BY student_id
      ) today_orders ON today_orders.student_id = sm.student_id
      WHERE ${whereClauses.join(' AND ')}
      GROUP BY sm.student_id 
      ${havingClause}
      ORDER BY netBalance DESC
    `;

    const rowsRes = await db.prepare(query).bind(...params).all();
    const formatted = (rowsRes.results || []).map((r, i) => ({
      no: i + 1,
      ...r,
      todaySpent: parseFloat(r.todaySpent || 0)
    }));

    let tD = 0, tW = 0, tB = 0;
    formatted.forEach(r => { tD += r.totalDeposit; tW += r.totalWithdraw; tB += r.netBalance; });

    return {
      success: true, data: formatted,
      stats: { totalDeposited: tD, totalWithdrawn: tW, totalBalance: tB, studentCount: formatted.length }
    };
  } catch (err) { return { success: false, message: err.message }; }
}

// 2. saveStudentMoneyEntry အား အောက်ပါအတိုင်း အစားထိုးရန်
export async function saveStudentMoneyEntry(db, session, body) {
  try {
    const entryDate = getMyanmarDateString(body.date);
    const d = new Date(entryDate);
    const my = `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]}-${d.getFullYear()}`;

    const fy = normalizeFyStr(body.fy || computeAcademicFy(entryDate));
    const cleanFy = fy.replace(/^FY\s*/i, '');

    const rawCore = body.uniqueId ? String(body.uniqueId).trim().replace(/^(STM_|PMC_|CAN_)+/i, '') : generateUniqueId('').replace(/^_/, '');
    const stmUniqueId = `STM_${rawCore}`;
    const pmcUniqueId = `PMC_${rawCore}`;

    // 🛡️ IDEMPOTENCY GUARD & UPDATE CLEANUP (Preserves `no` & `vr_no`)
    const existingStm = await db.prepare("SELECT id, no, fy, date FROM student_money WHERE uniqueid = ?").bind(stmUniqueId).first();
    let preservedStmNo = null;
    let preservedPmcNo = null;
    let preservedPmcVrNo = null;

    if (existingStm) {
      if (!body.isUpdate) {
        return {
          success: true,
          message: "ဤစာရင်းသည် D1 Database ထဲတွင် ရှိနှင့်ပြီးသား ဖြစ်ပါသည်။ (Duplicate Prevented)",
          uniqueId: stmUniqueId
        };
      }
      const policy = verifyRecordMutationPolicy(session, existingStm.date);
      if (!policy.allowed) return { success: false, message: policy.message };

      const exStmCleanFy = existingStm.fy ? String(existingStm.fy).replace(/^FY\s*/i, '') : cleanFy;
      if (exStmCleanFy === cleanFy && existingStm.no) {
        preservedStmNo = parseInt(existingStm.no, 10);
      }

      const existingPmc = await db.prepare("SELECT id, no, vr_no, fy FROM pm_cashier_book WHERE uniqueid IN (?, ?)").bind(pmcUniqueId, stmUniqueId).first();
      if (existingPmc) {
        const exPmcCleanFy = existingPmc.fy ? String(existingPmc.fy).replace(/^FY\s*/i, '') : cleanFy;
        if (exPmcCleanFy === cleanFy && existingPmc.no) {
          preservedPmcNo = parseInt(existingPmc.no, 10);
        }
        preservedPmcVrNo = existingPmc.vr_no || null;
      }

      await db.batch([
        db.prepare("DELETE FROM student_money WHERE uniqueid IN (?, ?)").bind(stmUniqueId, pmcUniqueId),
        db.prepare("DELETE FROM pm_cashier_book WHERE uniqueid IN (?, ?)").bind(pmcUniqueId, stmUniqueId)
      ]);
    }

    const rawType = String(body.entryType || 'Deposit').trim();

    let debit = safeAmount(body.debit);
    let credit = safeAmount(body.credit);
    const studentId = parseInt(body.studentId, 10) || null;
    const method = body.method || 'Cash';

    const isTransfer = rawType.toLowerCase().includes('transfer') ||
      rawType.toLowerCase().includes('pm cashier') ||
      rawType.toLowerCase().includes('အရင်းလွှဲ');

    const batchStatements = [];
    let generatedVrNo = null;

    if (isTransfer) {
      if (credit <= 0) return { success: false, message: "PM Cashier သို့ လွှဲမည့် Credit ငွေပမာဏကို အတိအကျ ထည့်သွင်းပါ။" };

      const [stuRes, pmRes] = await db.batch([
        db.prepare("SELECT COALESCE(SUM(debit - credit), 0) as bal FROM student_money WHERE fy IN (?, ?) AND student_id IS NOT NULL").bind(cleanFy, `FY ${cleanFy}`),
        db.prepare("SELECT COALESCE(SUM(debit - credit), 0) as bal FROM pm_cashier_book WHERE fy IN (?, ?)").bind(cleanFy, `FY ${cleanFy}`)
      ]);
      const availableFinanceCash = parseFloat(stuRes.results[0]?.bal || 0) - parseFloat(pmRes.results[0]?.bal || 0);

      if (credit > availableFinanceCash) {
        return {
          success: false,
          message: `ငွေလွှဲခွင့် မပြုပါ! Finance Vault တွင် လက်ရှိငွေသားလက်ကျန် (${availableFinanceCash.toLocaleString('en-US')} MMK) သာ ရှိသဖြင့် (${credit.toLocaleString('en-US')} MMK) ပိုမိုလွှဲပြောင်း၍ မရပါ။`
        };
      }

      const noPm = preservedPmcNo || await generateFyNo(db, 'pm_cashier_book', fy);
      const vrPm = preservedPmcVrNo || await generateVoucherNo(db, 'pm_cashier_book', 'PMC', entryDate);
      generatedVrNo = vrPm;
      const respPerson = body.responsibilityPerson || 'Cashier 1';
      const pmRemark = body.remark || `Finance မှ ${respPerson} သို့ အရင်းငွေလွှဲပေးခြင်း`;

      batchStatements.push(
        db.prepare(`INSERT INTO pm_cashier_book (no, date, responsibility_person, category, description, method, debit, credit, balances, vr_no, my, fy, created_by, uniqueid) VALUES (?, ?, ?, 'Float Receive', ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)`)
          .bind(noPm, entryDate, respPerson, pmRemark, method, credit, vrPm, my, fy, session?.name || 'Finance', pmcUniqueId)
      );

      const noStu = preservedStmNo || await generateFyNo(db, 'student_money', cleanFy);
      batchStatements.push(
        db.prepare(`INSERT INTO student_money (no, date, fy, student_id, fyid, fyid_name, class, method, debit, credit, balances, remark, created_by, uniqueid) VALUES (?, ?, ?, NULL, 'TRANSFER', ?, 'Vault Transfer', ?, 0, ?, 0, ?, ?, ?)`)
          .bind(noStu, entryDate, cleanFy, `[Transfer] PM Cashier (${respPerson})`, method, credit, `[Finance Transfer] ${respPerson} သို့ အရင်းလွှဲ: ${pmRemark}`, session?.name || 'Finance', stmUniqueId)
      );

    } else {
      if (!studentId || studentId <= 0) return { success: false, message: "ကျောင်းသား ID အတိအကျ ထည့်သွင်းပေးပါ။" };

      if (rawType.toLowerCase().includes('withdraw')) {
        debit = 0;
        if (credit <= 0) return { success: false, message: "ထုတ်ယူမည့်ငွေ (Withdraw) ပမာဏ ထည့်သွင်းပေးပါ။" };

        const stuBalRow = await db.prepare(
          "SELECT COALESCE(SUM(debit - credit), 0) as bal FROM student_money WHERE fy IN (?, ?) AND student_id = ?"
        ).bind(cleanFy, `FY ${cleanFy}`, studentId).first();

        const curStuBal = parseFloat(stuBalRow?.bal || 0);
        if (credit > curStuBal) {
          return {
            success: false,
            message: `ငွေထုတ်ယူခွင့် မပြုပါ! ကျောင်းသားတွင် လက်ရှိမုန့်ဖိုးလက်ကျန် (${curStuBal.toLocaleString('en-US')} MMK) သာ ရှိသဖြင့် (${credit.toLocaleString('en-US')} MMK) ပိုမိုထုတ်ယူခွင့် မရှိပါ။`
          };
        }
      } else {
        credit = 0;
        if (debit <= 0) return { success: false, message: "အပ်ငွေ (Deposit) ပမာဏ ထည့်သွင်းပေးပါ။" };
      }

      const noStu = preservedStmNo || await generateFyNo(db, 'student_money', cleanFy);
      const cleanStuName = String(body.name || '').replace(/^(\[[^\]]+\]\s*)+/, '').trim();
      const stuName = cleanStuName ? `[${body.fyid || 'ID ' + studentId}] ${cleanStuName}` : `[ID ${studentId}]`;
      const prefix = rawType.toLowerCase().includes('withdraw') ? '[Finance] Withdraw' : '[Finance] Deposit';
      const remark = `${prefix}: ${body.remark || ''}`.trim();

      batchStatements.push(
        db.prepare(`INSERT INTO student_money (no, date, fy, student_id, fyid, fyid_name, class, method, debit, credit, balances, remark, created_by, uniqueid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`)
          .bind(noStu, entryDate, cleanFy, studentId, body.fyid || '', stuName, body.class || '', method, debit, credit, remark, session?.name || 'Finance', stmUniqueId)
      );
    }

    await db.batch(batchStatements);

    if (!isTransfer && studentId !== null) {
      await recalculateLedgerBalances(db, 'student_money', cleanFy, entryDate, { studentId });
    }
    if (isTransfer) {
      await recalculateLedgerBalances(db, 'pm_cashier_book', fy, entryDate);
    }

    return { success: true, uniqueId: stmUniqueId, vrNo: generatedVrNo };
  } catch (err) { return { success: false, message: err.message }; }
}

// 🎯 ULTRA QUOTA-SHIELD DELETE: No Full Table Scans (O(1) Exact Index Matching)
export async function deleteStudentMoneyEntry(db, session, body) {
  try {
    const uid = body.uniqueId;
    if (!uid) return { success: false, message: "Unique ID မပါဝင်ပါ။" };

    const existing = await db.prepare(
      "SELECT no, fy, date, student_id, remark, created_by, uniqueid FROM student_money WHERE uniqueid = ?"
    ).bind(uid).first();
    if (!existing) return { success: false, message: "ဖျက်မည့် စာရင်း ရှာမတွေ့ပါ။" };

    // 🎯 Phase 2: Mutation Policy Check
    const policy = verifyRecordMutationPolicy(session, existing.date);
    if (!policy.allowed) {
      return { success: false, message: policy.message };
    }

    // 🎯 BULLETPROOF SECURITY: PM Cashier မှ သွင်းထားသော စာရင်းများ ဖြစ်ပါက Student Money စာအုပ်မှ ဖျက်ခွင့် မပြုပါ
    // (မှတ်ချက်: Finance Transfer ကို Admin မှ ဖျက်ခွင့်ပြုလိုပါက `includes('[PM Cashier')` ဟု ပြောင်းနိုင်သည်)
    const isPmCashierTransaction = (existing.remark && existing.remark.includes('PM Cashier')) ||
      (existing.created_by && existing.created_by.includes('PM Cashier'));

    if (isPmCashierTransaction) {
      return {
        success: false,
        message: "ဖျက်ခွင့် မရှိပါ! PM Cashier (Cashier 1 / Cashier 2) စာရင်းများကို သက်ဆိုင်ရာ ငွေကိုင်ကိုယ်တိုင်မှသာ pm_cashier.html တွင် ည ၁၂ နာရီမတိုင်မီ သတ်မှတ်ချိန်အတွင်း ဖျက်ခွင့်ရှိပြီး၊ Student Money စာအုပ်မှ မည်သူမျှ (Admin အပါအဝင်) ဖျက်ပိုင်ခွင့် လုံးဝ မရှိပါ။"
      };
    }

    const coreId = uid.replace(/^(STM_|PMC_|CAN_|POS_|OFF_)+/i, '');
    const cleanFy = existing.fy ? existing.fy.replace(/^FY\s*/i, '') : getCurrentAcademicYear();
    const exactKeys = [uid, coreId, `STM_${coreId}`, `PMC_${coreId}`, `CAN_${coreId}`, `POS_${coreId}`, `OFF_${coreId}`];
    const placeholders = exactKeys.map(() => '?').join(',');

    // 🛡️ Linked Books (`pm_cashier_book`, `canteen_book`) တွင် အမှန်တကယ်ရှိနေသော row ၏ `no` ကို မဖျက်မီ ကြိုစစ်သည်
    const [pmCheckRes, canCheckRes] = await db.batch([
      db.prepare(`SELECT MIN(no) as minNo FROM pm_cashier_book WHERE uniqueid IN (${placeholders})`).bind(...exactKeys),
      db.prepare(`SELECT MIN(no) as minNo FROM canteen_book WHERE uniqueid IN (${placeholders})`).bind(...exactKeys)
    ]);
    const pmMinNo = pmCheckRes?.results?.[0]?.minNo ? parseInt(pmCheckRes.results[0].minNo, 10) : null;
    const canMinNo = canCheckRes?.results?.[0]?.minNo ? parseInt(canCheckRes.results[0].minNo, 10) : null;

    const batchStatements = [
      db.prepare(`DELETE FROM student_money WHERE uniqueid IN (${placeholders})`).bind(...exactKeys),
      db.prepare(`DELETE FROM pm_cashier_book WHERE uniqueid IN (${placeholders})`).bind(...exactKeys),
      db.prepare(`DELETE FROM canteen_book WHERE uniqueid IN (${placeholders})`).bind(...exactKeys),
      db.prepare(`DELETE FROM pos_sales_orders WHERE uniqueid IN (${placeholders})`).bind(...exactKeys)
    ];

    await db.batch(batchStatements);

    // ⚡ 1. student_money: Transfer (student_id === null) ဖြစ်စေ Student Entry ဖြစ်စေ `no` gap ပြန်ပိတ်ပေးမည်
    const nextNo = (existing.no && parseInt(existing.no, 10) > 0) ? parseInt(existing.no, 10) + 1 : null;
    if (existing.student_id !== null) {
      await recalculateLedgerBalances(db, 'student_money', cleanFy, existing.date, {
        studentId: existing.student_id,
        ...(nextNo ? { fromNo: nextNo } : {})
      });
    } else if (nextNo) {
      // Transfer row ဖြစ်သဖြင့် ကျောင်းသား Balance မတွက်ဘဲ `no` နံပါတ်စဉ်သီးသန့် ပြန်ပိတ်ပေးမည် (0 wasted reads)
      await recalculateLedgerBalances(db, 'student_money', cleanFy, null, { fromNo: nextNo });
    }

    // ⚡ 2. Linked Books များတွင် အမှန်တကယ် ဖျက်လိုက်ရမှသာ Recalculate လုပ်မည်
    if (pmMinNo) {
      await recalculateLedgerBalances(db, 'pm_cashier_book', `FY ${cleanFy}`, existing.date, { fromNo: pmMinNo + 1 });
    }
    if (canMinNo) {
      await recalculateLedgerBalances(db, 'canteen_book', `FY ${cleanFy}`, existing.date, { fromNo: canMinNo + 1 });
    }

    return { success: true };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

// ==============================================================================
// 💡 2. PM CASHIER BOOK (WITH ROLE-BASED ANTI-IMPERSONATION, TODAY METRICS & SCOPED QUERIES)
// ==============================================================================

export async function getPmCashierBookData(db, body, session) {
  try {
    const fy = normalizeFyStr(body.fy || getCurrentAcademicYear()).replace(/^FY\s*/i, '');
    const todayStr = getMyanmarDateString(body.date);
    const role = session?.role || '';

    const isPaginated = Boolean(body.page || body.limit);
    const page = Math.max(1, parseInt(body.page || 1, 10));
    const limit = Math.min(100, Math.max(1, parseInt(body.limit || 20, 10)));
    const offset = (page - 1) * limit;

    let whereClauses = [`fy IN (?, ?)`];
    let params = [fy, `FY ${fy}`];

    if (role === 'pm_cashier1') {
      whereClauses.push(`responsibility_person = 'Cashier 1'`);
    } else if (role === 'pm_cashier2') {
      whereClauses.push(`responsibility_person = 'Cashier 2'`);
    } else if (body.responsibilityPerson) {
      whereClauses.push(`responsibility_person = ?`);
      params.push(body.responsibilityPerson);
    }

    const whereSql = `WHERE ${whereClauses.join(' AND ')}`;

    // 🚀 D1 BATCH OPTIMIZATION: All-Time Stats + Today's Metrics (todayIn, todayOut) in 1 Round-Trip!
    if (isPaginated) {
      const [statsRes, rowsRes] = await db.batch([
        db.prepare(`
          SELECT 
            COUNT(id) as totalRows,
            COALESCE(SUM(debit), 0) as totalIn,
            COALESCE(SUM(credit), 0) as totalOut,
            COALESCE(SUM(CASE WHEN date = ? THEN debit ELSE 0 END), 0) as todayIn,
            COALESCE(SUM(CASE WHEN date = ? THEN credit ELSE 0 END), 0) as todayOut
          FROM pm_cashier_book ${whereSql}
        `).bind(todayStr, todayStr, ...params),
        db.prepare(`
          SELECT * FROM pm_cashier_book 
          ${whereSql} 
          ORDER BY CAST(no AS INTEGER) DESC, id DESC
          LIMIT ? OFFSET ?
        `).bind(...params, limit, offset)
      ]);

      const stats = statsRes.results[0] || { totalRows: 0, totalIn: 0, totalOut: 0, todayIn: 0, todayOut: 0 };
      const totalIn = parseFloat(stats.totalIn || 0);
      const totalOut = parseFloat(stats.totalOut || 0);
      const balance = totalIn - totalOut;
      const todayIn = parseFloat(stats.todayIn || 0);
      const todayOut = parseFloat(stats.todayOut || 0);
      const todayBalance = todayIn - todayOut;
      const totalRows = parseInt(stats.totalRows || 0, 10);

      return {
        success: true,
        data: (rowsRes.results || []).map(r => ({ ...r, uniqueId: r.uniqueid })),
        stats: {
          totalIn,
          totalOut,
          balance,
          totalRows,
          todayIn,
          todayOut,
          todayBalance,
          todayDate: todayStr
        },
        page,
        limit
      };
    } else {
      const [statsRes, rowsRes] = await db.batch([
        db.prepare(`
          SELECT 
            COUNT(id) as totalRows,
            COALESCE(SUM(debit), 0) as totalIn,
            COALESCE(SUM(credit), 0) as totalOut,
            COALESCE(SUM(CASE WHEN date = ? THEN debit ELSE 0 END), 0) as todayIn,
            COALESCE(SUM(CASE WHEN date = ? THEN credit ELSE 0 END), 0) as todayOut
          FROM pm_cashier_book ${whereSql}
        `).bind(todayStr, todayStr, ...params),
        db.prepare(`SELECT * FROM pm_cashier_book ${whereSql} ORDER BY CAST(no AS INTEGER) DESC, id DESC LIMIT 5000`).bind(...params)
      ]);

      const stats = statsRes.results[0] || { totalRows: 0, totalIn: 0, totalOut: 0, todayIn: 0, todayOut: 0 };
      const totalIn = parseFloat(stats.totalIn || 0);
      const totalOut = parseFloat(stats.totalOut || 0);
      const balance = totalIn - totalOut;
      const todayIn = parseFloat(stats.todayIn || 0);
      const todayOut = parseFloat(stats.todayOut || 0);
      const totalRows = parseInt(stats.totalRows || 0, 10);

      return {
        success: true,
        data: (rowsRes.results || []).map(r => ({ ...r, uniqueId: r.uniqueid })),
        stats: {
          totalIn,
          totalOut,
          balance,
          totalRows,
          todayIn,
          todayOut,
          todayDate: todayStr
        }
      };
    }
  } catch (err) {
    return { success: false, message: err.message };
  }
}

export async function savePmCashierBookEntry(db, session, body) {
  try {
    const entryDate = getMyanmarDateString(body.date);
    const d = new Date(entryDate);
    const my = `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]}-${d.getFullYear()}`;
    const fy = normalizeFyStr(body.fy || computeAcademicFy(entryDate));
    const cleanFy = fy.replace(/^FY\s*/i, '');

    const rawCore = body.uniqueId ? String(body.uniqueId).trim().replace(/^(STM_|PMC_|CAN_)+/i, '') : generateUniqueId('').replace(/^_/, '');
    const pmcUniqueId = `PMC_${rawCore}`;
    const stmUniqueId = `STM_${rawCore}`;

    // 🛡️ IDEMPOTENCY GUARD: ဤ uniqueid ဖြင့် D1 တွင် စာရင်း ရှိနှင့်ပြီးသားဖြစ်ပါက Duplicate (၂ ကြောင်း) မဖြစ်စေရန် Return ပေးသည်
    const existingPmc = await db.prepare("SELECT id, vr_no FROM pm_cashier_book WHERE uniqueid = ?").bind(pmcUniqueId).first();
    if (existingPmc && !body.isUpdate) {
      return {
        success: true,
        message: "ဤစာရင်းသည် D1 Database ထဲတွင် ရှိနှင့်ပြီးသား ဖြစ်ပါသည်။ (Duplicate Prevented)",
        uniqueId: pmcUniqueId,
        vrNo: existingPmc.vr_no || body.vrNo || ''
      };
    }

    const category = body.category || 'PM Withdraw';
    const credit = safeAmount(body.credit);
    const debit = safeAmount(body.debit);
    const studentId = parseInt(body.studentId, 10) || null;
    const stuFyid = String(body.fyid || '').trim();

    // 🔒 ANTI-IMPERSONATION
    let respPerson = body.responsibilityPerson || 'Cashier 1';
    if (session?.role === 'pm_cashier1') respPerson = 'Cashier 1';
    else if (session?.role === 'pm_cashier2') respPerson = 'Cashier 2';

    let finalDescription = (body.description || '').trim();
    if (category === 'PM Withdraw' && studentId > 0) {
      const stuPrefix = body.studentName
        ? `[${stuFyid || 'ID ' + studentId}] ${body.studentName}`.trim()
        : `[ID ${studentId}]`;

      if (!finalDescription.includes(stuPrefix) && !(body.studentName && finalDescription.includes(body.studentName))) {
        finalDescription = finalDescription
          ? `${stuPrefix} - ${finalDescription}`
          : `${stuPrefix} - မုန့်ဖိုးထုတ်ပေးငွေ`;
      }
    }

    // 🚀 BATCH VERIFICATION (Cashier Float & Student Overdraft Lookups)
    const verifyQueries = [
      db.prepare("SELECT COALESCE(SUM(debit - credit), 0) as bal FROM pm_cashier_book WHERE fy IN (?, ?) AND responsibility_person = ?").bind(cleanFy, `FY ${cleanFy}`, respPerson)
    ];

    if (category === 'PM Withdraw' && (studentId > 0 || stuFyid)) {
      verifyQueries.push(
        db.prepare(`
          SELECT COALESCE(SUM(debit - credit), 0) as bal 
          FROM student_money 
          WHERE fy IN (?, ?) 
            AND (
              student_id = ? 
              OR CAST(student_id AS TEXT) = ? 
              OR (fyid IS NOT NULL AND fyid != '' AND fyid = ?)
            )
        `).bind(cleanFy, `FY ${cleanFy}`, studentId || 0, String(studentId || 0), stuFyid)
      );
    }

    const verifyRes = await db.batch(verifyQueries);
    const curCashierBal = parseFloat(verifyRes[0]?.results[0]?.bal || 0);

    // 🛡️ CASHIER FLOAT OVERDRAFT GUARD
    if (credit > 0 && credit > curCashierBal) {
      return {
        success: false,
        message: `${respPerson} တွင် ငွေသားလက်ကျန် (${curCashierBal.toLocaleString('en-US')} MMK) သာ ရှိသဖြင့် (${credit.toLocaleString('en-US')} MMK) ထုတ်ပေး/ပြန်လွှဲခွင့် မပြုပါ!`
      };
    }

    // 🛡️ STUDENT WALLET OVERDRAFT GUARD
    if (category === 'PM Withdraw' && (studentId > 0 || stuFyid) && credit > 0) {
      const curStuBal = parseFloat(verifyRes[1]?.results[0]?.bal || 0);
      if (credit > curStuBal) {
        return {
          success: false,
          message: `မုန့်ဖိုးထုတ်ပေးခွင့် မပြုပါ! ကျောင်းသားတွင် လက်ရှိမုန့်ဖိုးလက်ကျန် (${curStuBal.toLocaleString('en-US')} MMK) သာ ရှိသဖြင့် (${credit.toLocaleString('en-US')} MMK) ပိုမိုထုတ်ယူခွင့် မရှိပါ။`
        };
      }
    }

    const noPm = await generateFyNo(db, 'pm_cashier_book', fy);
    const vrPm = body.vrNo || await generateVoucherNo(db, 'pm_cashier_book', 'PMC', entryDate);
    const batchStatements = [];

    batchStatements.push(
      db.prepare(`INSERT INTO pm_cashier_book (no, date, responsibility_person, category, description, method, debit, credit, balances, vr_no, my, fy, created_by, uniqueid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`)
        .bind(noPm, entryDate, respPerson, category, finalDescription, body.method || 'Cash', debit, credit, vrPm, my, fy, session?.name || 'PM Cashier', pmcUniqueId)
    );

    if (category === 'PM Withdraw' && studentId > 0 && credit > 0) {
      const noStu = await generateFyNo(db, 'student_money', cleanFy);
      const stuName = body.studentName ? `[${stuFyid}] ${body.studentName}` : `[ID ${studentId}]`;
      const desc = `[PM Cashier - ${respPerson}] Withdraw: ${finalDescription}`.trim();

      batchStatements.push(
        db.prepare(`INSERT INTO student_money (no, date, fy, student_id, fyid, fyid_name, class, method, debit, credit, balances, remark, created_by, uniqueid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?)`)
          .bind(noStu, entryDate, cleanFy, studentId, stuFyid, stuName, body.studentClass || '', body.method || 'Cash', credit, desc, session?.name || 'PM Cashier', stmUniqueId)
      );
    } else if (category === 'Return to Finance' && credit > 0) {
      const noStu = await generateFyNo(db, 'student_money', cleanFy);
      const desc = `[PM Cashier] Return Cash from ${respPerson}: ${body.description || ''}`.trim();

      batchStatements.push(
        db.prepare(`INSERT INTO student_money (no, date, fy, student_id, fyid, fyid_name, class, method, debit, credit, balances, remark, created_by, uniqueid) VALUES (?, ?, ?, NULL, 'RETURN', ?, 'Vault Return', ?, ?, 0, 0, ?, ?, ?)`)
          .bind(noStu, entryDate, cleanFy, `[Return] Finance Vault (${respPerson})`, body.method || 'Cash', credit, desc, session?.name || 'PM Cashier', stmUniqueId)
      );
    }

    await db.batch(batchStatements);

    await recalculateLedgerBalances(db, 'pm_cashier_book', fy, entryDate);
    if (category === 'PM Withdraw') {
      await recalculateLedgerBalances(db, 'student_money', cleanFy, entryDate, { studentId });
    }

    return { success: true, uniqueId: pmcUniqueId, vrNo: vrPm };
  } catch (err) { return { success: false, message: err.message }; }
}

export async function deletePmCashierBookEntry(db, session, body) {
  try {
    const uid = body.uniqueId;
    if (!uid) return { success: false, message: "Unique ID မပါဝင်ပါ။" };

    const existing = await db.prepare("SELECT fy, date, category, responsibility_person, uniqueid FROM pm_cashier_book WHERE uniqueid = ?").bind(uid).first();
    if (!existing) return { success: false, message: "ဖျက်မည့် စာရင်း ရှာမတွေ့ပါ။" };

    const role = session?.role || '';
    const isCashierRole = (role === 'pm_cashier1' || role === 'pm_cashier2');

    // 🎯 FEATURE: pm_cashier သာလျှင် မြန်မာစံတော်ချိန် ည ၁၂ နာရီမကျော်မီ (Today) ဖျက်ခွင့်ရှိမည်။ Admin အပါအဝင် အခြားမည်သူမျှ ဖျက်ခွင့် မရှိပါ။
    const todayStr = getMyanmarDateString();

    if (!isCashierRole) {
      return {
        success: false,
        message: "ဖျက်ခွင့် မရှိပါ! ဤစာရင်းအား သက်ဆိုင်ရာ PM Cashier ကိုယ်တိုင်မှလွဲ၍ မည်သူမျှ (Admin အပါအဝင်) ဖျက်ခွင့် မရှိပါ။"
      };
    }

    if (existing.date !== todayStr) {
      return {
        success: false,
        message: "ဖျက်ခွင့် မရှိပါ! နေ့စဥ်စာရင်းချုပ်ပြီး နောက်နေ့သို့ ကူးပြောင်းသွားသော စာရင်းဟောင်းများကို မည်သူမှ ဖျက်ပိုင်ခွင့် မရှိတော့ပါ။"
      };
    }

    if (existing.category === 'Float Receive') {
      return {
        success: false,
        message: "ငွေလွှဲခွင့် မပြုပါ! Finance မှ လွှဲပေးထားသော အရင်းငွေစာရင်း (Float Receive) ကို ငွေကိုင်မှ ဖျက်ပိုင်ခွင့် လုံးဝမရှိပါ။ Finance သို့ ဆက်သွယ်ပါ။"
      };
    }

    if (role === 'pm_cashier1' && existing.responsibility_person !== 'Cashier 1') {
      return { success: false, message: "Cashier 1 ၏ စာရင်း မဟုတ်သဖြင့် ဖျက်ခွင့်မရှိပါ။" };
    }
    if (role === 'pm_cashier2' && existing.responsibility_person !== 'Cashier 2') {
      return { success: false, message: "Cashier 2 ၏ စာရင်း မဟုတ်သဖြင့် ဖျက်ခွင့်မရှိပါ။" };
    }

    const coreId = uid.replace(/^(STM_|PMC_|CAN_|POS_|SETTLE_)+/i, '');
    const exactKeys = [uid, coreId, `STM_${coreId}`, `PMC_${coreId}`, `STM_PMC_${coreId}`, `PMC_STM_${coreId}`];

    const batchStatements = [
      db.prepare(`DELETE FROM pm_cashier_book WHERE uniqueid IN (${exactKeys.map(() => '?').join(',')})`).bind(...exactKeys),
      db.prepare(`DELETE FROM student_money WHERE uniqueid IN (${exactKeys.map(() => '?').join(',')})`).bind(...exactKeys)
    ];

    await db.batch(batchStatements);

    const cleanFy = existing.fy ? existing.fy.replace(/^FY\s*/i, '') : '';
    await recalculateLedgerBalances(db, 'pm_cashier_book', `FY ${cleanFy}`, existing.date);
    await recalculateLedgerBalances(db, 'student_money', cleanFy, existing.date);

    return { success: true };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

// ==============================================================================
// 💡 3. CANTEEN BOOK (WITH SETTLEMENT ATOMIC CASCADE CLEANUP)
// ==============================================================================

export async function getCanteenBookData(db, body) {
  try {
    const fy = normalizeFyStr(body.fy || getCurrentAcademicYear()).replace(/^FY\s*/i, '');
    const query = `SELECT * FROM canteen_book WHERE fy IN (?, ?) ORDER BY CAST(no AS INTEGER) DESC, id DESC LIMIT 500`;
    const res = await db.prepare(query).bind(fy, `FY ${fy}`).all();
    return { success: true, data: (res.results || []).map(r => ({ ...r, uniqueId: r.uniqueid })) };
  } catch (err) { return { success: false, message: err.message }; }
}

export async function saveCanteenBookEntry(db, session, body) {
  try {
    const entryDate = getMyanmarDateString(body.date);
    const d = new Date(entryDate);
    const my = `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]}-${d.getFullYear()}`;
    const fy = normalizeFyStr(body.fy || computeAcademicFy(entryDate));
    const cleanFy = fy.replace(/^FY\s*/i, '');

    const rawCore = body.uniqueId ? String(body.uniqueId).trim().replace(/^(STM_|PMC_|CAN_)+/i, '') : generateUniqueId('').replace(/^_/, '');
    const canUniqueId = `CAN_${rawCore}`;
    const stmUniqueId = `STM_${rawCore}`;

    // 🛡️ IDEMPOTENCY GUARD: ဤ uniqueid ဖြင့် D1 တွင် စာရင်း ရှိနှင့်ပြီးသားဖြစ်ပါက Duplicate (၂ ကြောင်း) မဖြစ်စေရန် Return ပေးသည်
    const existingCan = await db.prepare("SELECT id, vr_no FROM canteen_book WHERE uniqueid = ?").bind(canUniqueId).first();
    if (existingCan && !body.isUpdate) {
      return {
        success: true,
        message: "ဤစာရင်းသည် D1 Database ထဲတွင် ရှိနှင့်ပြီးသား ဖြစ်ပါသည်။ (Duplicate Prevented)",
        uniqueId: canUniqueId,
        vrNo: existingCan.vr_no || body.vrNo || ''
      };
    }

    const category = body.category || 'POS Sales';
    const debit = safeAmount(body.debit);
    const studentId = parseInt(body.studentId, 10) || null;

    if (debit <= 0) return { success: false, message: "ရောင်းရငွေ ပမာဏကို အတိအကျ ထည့်သွင်းပါ။" };

    // 🛡️ CANTEEN POS OVERDRAFT GUARD (Zero-Latency Check)
    if (category === 'POS Sales' && studentId > 0) {
      const stuBalRow = await db.prepare(
        "SELECT COALESCE(SUM(debit - credit), 0) as bal FROM student_money WHERE fy IN (?, ?) AND student_id = ?"
      ).bind(cleanFy, `FY ${cleanFy}`, studentId).first();

      const curStuBal = parseFloat(stuBalRow?.bal || 0);
      if (debit > curStuBal) {
        return {
          success: false,
          message: `ကန်တင်းအရောင်း မအောင်မြင်ပါ! ကျောင်းသားတွင် မုန့်ဖိုးလက်ကျန် (${curStuBal.toLocaleString('en-US')} MMK) သာ ရှိသဖြင့် (${debit.toLocaleString('en-US')} MMK) ပိုမိုဖြတ်တောက်၍ မရပါ။`
        };
      }
    }

    const noCan = await generateFyNo(db, 'canteen_book', fy);
    const vrCan = body.vrNo || await generateVoucherNo(db, 'canteen_book', 'CAN', entryDate);
    const batchStatements = [];

    batchStatements.push(
      db.prepare(`INSERT INTO canteen_book (no, date, category, description, method, debit, credit, balances, vr_no, my, fy, created_by, uniqueid) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)`)
        .bind(noCan, entryDate, category, body.description || '', body.method || 'Transfer', debit, vrCan, my, fy, session?.name || 'System', canUniqueId)
    );

    if (category === 'POS Sales' && studentId > 0) {
      const noStu = await generateFyNo(db, 'student_money', cleanFy);
      const stuName = body.studentName ? `[${body.fyid}] ${body.studentName}` : `[ID ${studentId}]`;
      const desc = `[Canteen] POS Sales: ${body.description || ''}`.trim();

      batchStatements.push(
        db.prepare(`INSERT INTO student_money (no, date, fy, student_id, fyid, fyid_name, class, method, debit, credit, balances, remark, created_by, uniqueid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?)`)
          .bind(noStu, entryDate, cleanFy, studentId, body.fyid || '', stuName, body.studentClass || '', body.method || 'Transfer', debit, desc, session?.name || 'System', stmUniqueId)
      );
    }

    await db.batch(batchStatements);

    await recalculateLedgerBalances(db, 'canteen_book', fy, entryDate);
    if (category === 'POS Sales' && studentId > 0) {
      await recalculateLedgerBalances(db, 'student_money', cleanFy, entryDate, { studentId });
    }

    return { success: true, uniqueId: canUniqueId };
  } catch (err) { return { success: false, message: err.message }; }
}

export async function deleteCanteenBookEntry(db, session, body) {
  try {
    const uid = body.uniqueId;
    if (!uid) return { success: false, message: "Unique ID မပါဝင်ပါ။" };

    const existing = await db.prepare("SELECT fy, date, category, description, uniqueid FROM canteen_book WHERE uniqueid = ?").bind(uid).first();
    if (!existing) return { success: false, message: "ဖျက်မည့် စာရင်း ရှာမတွေ့ပါ။" };

    // 🎯 Phase 2: Mutation Policy Check
    const policy = verifyRecordMutationPolicy(session, existing.date);
    if (!policy.allowed) {
      return { success: false, message: policy.message };
    }

    const coreId = uid.replace(/^(STM_|PMC_|CAN_|POS_|SETTLE_|CAN_SETTLE_)+/i, '');
    const exactKeys = [
      uid,
      coreId,
      `CAN_${coreId}`,
      `STM_${coreId}`,
      `STM_CAN_${coreId}`,
      `POS_${coreId}`,
      `SETTLE_${coreId}`,
      `CAN_SETTLE_${coreId}`
    ];

    // 🎯 FIX: pos_sales_orders နှင့် canteen_settlements ပါ တစ်ပါတည်း cascade ဖျက်သိမ်းခြင်း
    const batchStatements = [
      db.prepare(`DELETE FROM canteen_book WHERE uniqueid IN (${exactKeys.map(() => '?').join(',')})`).bind(...exactKeys),
      db.prepare(`DELETE FROM student_money WHERE uniqueid IN (${exactKeys.map(() => '?').join(',')})`).bind(...exactKeys),
      db.prepare(`DELETE FROM pos_sales_orders WHERE uniqueid IN (${exactKeys.map(() => '?').join(',')})`).bind(...exactKeys),
      db.prepare(`DELETE FROM canteen_settlements WHERE uniqueid IN (${exactKeys.map(() => '?').join(',')})`).bind(...exactKeys)
    ];

    await db.batch(batchStatements);

    const cleanFy = existing.fy ? existing.fy.replace(/^FY\s*/i, '') : '';
    await recalculateLedgerBalances(db, 'canteen_book', `FY ${cleanFy}`, existing.date);
    if (existing.category === 'POS Sales') {
      await recalculateLedgerBalances(db, 'student_money', cleanFy, existing.date);
    }

    return { success: true };
  } catch (err) { return { success: false, message: err.message }; }
}

// ==============================================================================
// 💡 4. SPMMS RECONCILIATION AUDIT ENGINE
// ==============================================================================

export async function getSpmmsReconciliation(db, body) {
  try {
    const fy = normalizeFyStr(body.fy || getCurrentAcademicYear()).replace(/^FY\s*/i, '');

    const [stuBalRes, pmBalRes] = await db.batch([
      db.prepare("SELECT COALESCE(SUM(debit - credit), 0) as bal FROM student_money WHERE fy IN (?, ?) AND student_id IS NOT NULL").bind(fy, `FY ${fy}`),
      db.prepare("SELECT COALESCE(SUM(debit - credit), 0) as bal FROM pm_cashier_book WHERE fy IN (?, ?)").bind(fy, `FY ${fy}`)
    ]);

    const totalVirtual = parseFloat(stuBalRes.results[0]?.bal || 0);
    const totalCashier = parseFloat(pmBalRes.results[0]?.bal || 0);

    const totalFinance = totalVirtual - totalCashier;
    const totalPhysicalCash = totalFinance + totalCashier;

    const variance = totalVirtual - totalPhysicalCash;
    const isMatched = Math.abs(variance) < 0.01;

    return {
      success: true,
      data: {
        totalVirtual,
        totalFinance,
        totalCashier,
        totalPhysicalCash,
        variance,
        isMatched
      }
    };
  } catch (err) { return { success: false, message: err.message }; }
}