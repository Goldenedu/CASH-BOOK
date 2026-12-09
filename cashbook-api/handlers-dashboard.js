/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - DASHBOARD HANDLER (CLOUDFLARE D1 - PHASE 4.2 V2 FULL META)
 * File: handlers-dashboard.js (Location: cashbook-api/handlers-dashboard.js)
 * 💡 Features:
 *   - 🎯 100% FY-SCOPED BALANCES: Bank/Cash/Office/Kitchen/Payroll Balances match
 *     Bank Page, Cash Page, Expense Pages & Settings Balances Control to the exact Kyat!
 *   - 🛡️ STRICT SEPARATION: `Total Income` comes ONLY from `income` table (`student_money` NEVER added)
 *   - 🚀 POWERED BY `ledger_meta_stats`: Reads 11 ledger stats in 1 single query (with automatic fallback)
 *   - 🧮 SQL-Side Demographics Aggregation + 1-Wave `db.batch()`
 * ==============================================================================
 */

import { normalizeFyClean, getCurrentAcademicYear, autoDetectGender } from './utils.js';

function countUnknownGenderRows(rows = []) {
  let m = 0, f = 0;
  rows.forEach(r => {
    const rawName = String(r.name || r.fyid_name || r.staff_idname || '').trim();
    const cleanName = rawName.replace(/^\[.*?\]\s*/, '').trim();
    if (autoDetectGender(cleanName) === 'Female') f++;
    else m++;
  });
  return { m, f };
}

export async function getDashboardData(db, body) {
  try {
    const activeFy = normalizeFyClean(body.fy || getCurrentAcademicYear());
    const fyPrefixed = `FY ${activeFy}`;

    // =========================================================================
    // 🚀 WAVE 1: 11 QUERIES IN ONE SINGLE `db.batch()` ROUND-TRIP
    // =========================================================================
    const batchResults = await db.batch([
      // [0] Materialized Stats for ALL Main + Cashier Ledgers + Student Money count (<= 12 rows!)
      db.prepare(`
        SELECT table_name, total_rows, total_debit, total_credit
        FROM ledger_meta_stats
        WHERE (table_name IN ('income', 'bank', 'cash', 'office', 'kitchen', 'payroll', 'ca_bank', 'ca_cash', 'ca_office', 'ca_kitchen', 'ca_payroll') AND fy = ?)
           OR (table_name = 'student_money' AND fy = ?)
      `).bind(fyPrefixed, activeFy),

      // [1] Check if Wave-2 (10-table) Meta Migration has been backfilled (1 row seek)
      db.prepare(`
        SELECT 1 as ok FROM ledger_meta_stats
        WHERE table_name IN ('bank', 'cash', 'office', 'kitchen', 'payroll')
        LIMIT 1
      `),

      // [2] BANK (Active FY Balance + Bank Loan)
      db.prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN fy = ? THEN 1 ELSE 0 END), 0) as fyCnt,
          COALESCE(SUM(CASE WHEN fy = ? THEN (debit - credit) ELSE 0 END), 0) as fyBal,
          COALESCE(SUM(CASE WHEN LOWER(COALESCE(category, '')) LIKE '%loan%' THEN (debit - credit) ELSE 0 END), 0) as loanBal
        FROM bank
      `).bind(fyPrefixed, fyPrefixed),

      // [3] CASH (Active FY Balance + Cash Loan)
      db.prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN fy = ? THEN 1 ELSE 0 END), 0) as fyCnt,
          COALESCE(SUM(CASE WHEN fy = ? THEN (debit - credit) ELSE 0 END), 0) as fyBal,
          COALESCE(SUM(CASE WHEN LOWER(COALESCE(category, '')) LIKE '%loan%' THEN (debit - credit) ELSE 0 END), 0) as loanBal
        FROM cash
      `).bind(fyPrefixed, fyPrefixed),

      // [4] OFFICE (Active FY Balance/Exp + Liabilities + 3 Receivables)
      db.prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN fy = ? THEN 1 ELSE 0 END), 0) as fyCnt,
          COALESCE(SUM(CASE WHEN fy = ? THEN credit ELSE 0 END), 0) as fyExp,
          COALESCE(SUM(CASE WHEN fy = ? THEN (debit - credit) ELSE 0 END), 0) as fyBal,
          COALESCE(SUM(COALESCE(liabilities, 0)), 0) as allLiab,
          COALESCE(SUM(CASE WHEN LOWER(COALESCE(category, '')) LIKE '%snack%' THEN (credit - debit) ELSE 0 END), 0) as advSnack,
          COALESCE(SUM(CASE WHEN LOWER(COALESCE(category, '')) LIKE '%unif%' THEN (credit - debit) ELSE 0 END), 0) as advUniform,
          COALESCE(SUM(CASE
            WHEN (LOWER(COALESCE(category, '')) LIKE '%adv%' OR category LIKE '%ကြိုတင်%')
             AND LOWER(COALESCE(category, '')) NOT LIKE '%snack%'
             AND LOWER(COALESCE(category, '')) NOT LIKE '%unif%'
            THEN (credit - debit) ELSE 0 END), 0) as othersAdv
        FROM office
      `).bind(fyPrefixed, fyPrefixed, fyPrefixed),

      // [5] PAYROLL (Active FY Balance/Exp + HR Unpaid Bonus/Fund + Bank Interest/Other)
      db.prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN fy = ? THEN 1 ELSE 0 END), 0) as fyCnt,
          COALESCE(SUM(CASE WHEN fy = ? THEN credit ELSE 0 END), 0) as fyExp,
          COALESCE(SUM(CASE WHEN fy = ? THEN (debit - credit) ELSE 0 END), 0) as fyBal,
          COALESCE(SUM(COALESCE(unpaid_bonus, 0) + COALESCE(unpaid_fund, 0)), 0) as hrUnpaidTotal,
          COALESCE(SUM(CASE
            WHEN category = 'Bank Interest' THEN debit
            WHEN category = 'Other' THEN (debit - credit)
            ELSE 0 END), 0) as hrBankInterestAndOther
        FROM payroll
      `).bind(fyPrefixed, fyPrefixed, fyPrefixed),

      // [6] PROMOTION & [7] UNIFORM MASTER COUNTS
      db.prepare(`SELECT COUNT(id) as cnt FROM promotion WHERE fy = ?`).bind(activeFy),
      db.prepare(`SELECT COUNT(product_id) as cnt FROM uniform_ledger`),

      // [8] STUDENT (Single Pass: Total FY Count + Active Gender Counts in SQL)
      db.prepare(`
        SELECT
          COUNT(id) as totalCnt,
          COALESCE(SUM(CASE WHEN status = 'Active' AND COALESCE(transfer_date, '') = '' THEN 1 ELSE 0 END), 0) as activeCnt,
          COALESCE(SUM(CASE
            WHEN status = 'Active' AND COALESCE(transfer_date, '') = ''
             AND (LOWER(TRIM(COALESCE(gender, ''))) IN ('male', 'm', 'ကျား') OR LOWER(TRIM(COALESCE(gender, ''))) LIKE 'mal%')
            THEN 1 ELSE 0 END), 0) as maleCnt,
          COALESCE(SUM(CASE
            WHEN status = 'Active' AND COALESCE(transfer_date, '') = ''
             AND (LOWER(TRIM(COALESCE(gender, ''))) IN ('female', 'f', 'မ') OR LOWER(TRIM(COALESCE(gender, ''))) LIKE 'fem%')
            THEN 1 ELSE 0 END), 0) as femaleCnt
        FROM student
        WHERE fy = ?
      `).bind(activeFy),

      // [9] STAFF FULL-TIME (Single Pass: Active Count + Gender Counts)
      db.prepare(`
        SELECT
          COUNT(id) as activeCnt,
          COALESCE(SUM(CASE
            WHEN LOWER(TRIM(COALESCE(gender, ''))) IN ('male', 'm', 'ကျား') OR LOWER(TRIM(COALESCE(gender, ''))) LIKE 'mal%'
            THEN 1 ELSE 0 END), 0) as maleCnt,
          COALESCE(SUM(CASE
            WHEN LOWER(TRIM(COALESCE(gender, ''))) IN ('female', 'f', 'မ') OR LOWER(TRIM(COALESCE(gender, ''))) LIKE 'fem%'
            THEN 1 ELSE 0 END), 0) as femaleCnt
        FROM staff_fulltime
        WHERE status = 'Active' AND COALESCE(resigned_date, '') = ''
      `),

      // [10] STAFF PART-TIME (Single Pass: Active Count + Gender Counts)
      db.prepare(`
        SELECT
          COUNT(id) as activeCnt,
          COALESCE(SUM(CASE
            WHEN LOWER(TRIM(COALESCE(gender, ''))) IN ('male', 'm', 'ကျား') OR LOWER(TRIM(COALESCE(gender, ''))) LIKE 'mal%'
            THEN 1 ELSE 0 END), 0) as maleCnt,
          COALESCE(SUM(CASE
            WHEN LOWER(TRIM(COALESCE(gender, ''))) IN ('female', 'f', 'မ') OR LOWER(TRIM(COALESCE(gender, ''))) LIKE 'fem%'
            THEN 1 ELSE 0 END), 0) as femaleCnt
        FROM staff_parttime
        WHERE status = 'Active' AND COALESCE(resigned_date, '') = ''
      `)
    ]);

    const firstRow = (idx) => (batchResults[idx]?.results?.[0] || {});

    // 1. Parse Materialized Meta Map
    const metaRows = batchResults[0]?.results || [];
    const metaMap = new Map(metaRows.map(r => [r.table_name, r]));
    const hasWave2Meta = Boolean(firstRow(1).ok);

    const incMeta = metaMap.get('income');
    const stmMeta = metaMap.get('student_money');
    const kitMeta = metaMap.get('kitchen');

    // 🛡️ STRICT SEPARATION: Total Income = `income` table ONLY (NEVER includes `student_money`)
    let totalIncome = 0;
    let incCnt = 0;
    let stmCnt = 0;

    let kitCnt = 0, kitExp = 0, kitchenBal = 0;
    let caBankCnt = 0, caCashCnt = 0, caOffCnt = 0, caKitCnt = 0, caPayCnt = 0;

    const fallbackTasks = [];
    const fallbackTags = [];

    if (incMeta) {
      totalIncome = parseFloat(incMeta.total_credit || 0) - parseFloat(incMeta.total_debit || 0);
      incCnt = parseInt(incMeta.total_rows || 0, 10);
    } else {
      fallbackTags.push('income');
      fallbackTasks.push(
        db.prepare(`SELECT COUNT(id) as cnt, COALESCE(SUM(credit - debit), 0) as total FROM income WHERE fy = ?`).bind(fyPrefixed)
      );
    }

    if (stmMeta) {
      stmCnt = parseInt(stmMeta.total_rows || 0, 10);
    } else {
      fallbackTags.push('student_money');
      fallbackTasks.push(
        db.prepare(`SELECT COUNT(id) as cnt FROM student_money WHERE fy = ?`).bind(activeFy)
      );
    }

    // Kitchen & 5 Cashier Books: Read 0 rows from source tables once Wave-2 Meta SQL is applied!
    if (hasWave2Meta) {
      kitCnt = parseInt(kitMeta?.total_rows || 0, 10);
      kitExp = parseFloat(kitMeta?.total_credit || 0);
      kitchenBal = parseFloat(kitMeta?.total_debit || 0) - parseFloat(kitMeta?.total_credit || 0);

      caBankCnt = parseInt(metaMap.get('ca_bank')?.total_rows || 0, 10);
      caCashCnt = parseInt(metaMap.get('ca_cash')?.total_rows || 0, 10);
      caOffCnt = parseInt(metaMap.get('ca_office')?.total_rows || 0, 10);
      caKitCnt = parseInt(metaMap.get('ca_kitchen')?.total_rows || 0, 10);
      caPayCnt = parseInt(metaMap.get('ca_payroll')?.total_rows || 0, 10);
    } else {
      fallbackTags.push('kitchen', 'ca_bank', 'ca_cash', 'ca_office', 'ca_kitchen', 'ca_payroll');
      fallbackTasks.push(
        db.prepare(`SELECT COUNT(id) as fyCnt, COALESCE(SUM(credit), 0) as fyExp, COALESCE(SUM(debit - credit), 0) as fyBal FROM kitchen WHERE fy = ?`).bind(fyPrefixed),
        db.prepare(`SELECT COUNT(id) as cnt FROM ca_bank WHERE fy = ?`).bind(fyPrefixed),
        db.prepare(`SELECT COUNT(id) as cnt FROM ca_cash WHERE fy = ?`).bind(fyPrefixed),
        db.prepare(`SELECT COUNT(id) as cnt FROM ca_office WHERE fy = ?`).bind(fyPrefixed),
        db.prepare(`SELECT COUNT(id) as cnt FROM ca_kitchen WHERE fy = ?`).bind(fyPrefixed),
        db.prepare(`SELECT COUNT(id) as cnt FROM ca_payroll WHERE fy = ?`).bind(fyPrefixed)
      );
    }

    // 2. Parse Demographics & Check for Unknown Gender Rows
    const stuRow = firstRow(8);
    const ftRow = firstRow(9);
    const ptRow = firstRow(10);

    const stuCnt = parseInt(stuRow.totalCnt || 0, 10);
    let stuTotal = parseInt(stuRow.activeCnt || 0, 10);
    let stuMale = parseInt(stuRow.maleCnt || 0, 10);
    let stuFemale = parseInt(stuRow.femaleCnt || 0, 10);
    const stuUnknown = Math.max(0, stuTotal - stuMale - stuFemale);

    let ftTotal = parseInt(ftRow.activeCnt || 0, 10);
    let ftMale = parseInt(ftRow.maleCnt || 0, 10);
    let ftFemale = parseInt(ftRow.femaleCnt || 0, 10);
    const ftUnknown = Math.max(0, ftTotal - ftMale - ftFemale);

    let ptTotal = parseInt(ptRow.activeCnt || 0, 10);
    let ptMale = parseInt(ptRow.maleCnt || 0, 10);
    let ptFemale = parseInt(ptRow.femaleCnt || 0, 10);
    const ptUnknown = Math.max(0, ptTotal - ptMale - ptFemale);

    if (stuUnknown > 0) {
      fallbackTags.push('stuUnknown');
      fallbackTasks.push(
        db.prepare(`
          SELECT name, fyid_name FROM student
          WHERE fy = ? AND status = 'Active' AND COALESCE(transfer_date, '') = ''
            AND NOT (LOWER(TRIM(COALESCE(gender, ''))) IN ('male', 'm', 'ကျား', 'female', 'f', 'မ')
                     OR LOWER(TRIM(COALESCE(gender, ''))) LIKE 'mal%'
                     OR LOWER(TRIM(COALESCE(gender, ''))) LIKE 'fem%')
        `).bind(activeFy)
      );
    }
    if (ftUnknown > 0) {
      fallbackTags.push('ftUnknown');
      fallbackTasks.push(
        db.prepare(`
          SELECT name, staff_idname FROM staff_fulltime
          WHERE status = 'Active' AND COALESCE(resigned_date, '') = ''
            AND NOT (LOWER(TRIM(COALESCE(gender, ''))) IN ('male', 'm', 'ကျား', 'female', 'f', 'မ')
                     OR LOWER(TRIM(COALESCE(gender, ''))) LIKE 'mal%'
                     OR LOWER(TRIM(COALESCE(gender, ''))) LIKE 'fem%')
        `)
      );
    }
    if (ptUnknown > 0) {
      fallbackTags.push('ptUnknown');
      fallbackTasks.push(
        db.prepare(`
          SELECT name, staff_idname FROM staff_parttime
          WHERE status = 'Active' AND COALESCE(resigned_date, '') = ''
            AND NOT (LOWER(TRIM(COALESCE(gender, ''))) IN ('male', 'm', 'ကျား', 'female', 'f', 'မ')
                     OR LOWER(TRIM(COALESCE(gender, ''))) LIKE 'mal%'
                     OR LOWER(TRIM(COALESCE(gender, ''))) LIKE 'fem%')
        `)
      );
    }

    if (fallbackTasks.length > 0) {
      const fbResults = await db.batch(fallbackTasks);
      fallbackTags.forEach((tag, i) => {
        const resRows = fbResults[i]?.results || [];
        const r0 = resRows[0] || {};
        if (tag === 'income') {
          incCnt = parseInt(r0.cnt || 0, 10);
          totalIncome = parseFloat(r0.total || 0);
        } else if (tag === 'student_money') {
          stmCnt = parseInt(r0.cnt || 0, 10);
        } else if (tag === 'kitchen') {
          kitCnt = parseInt(r0.fyCnt || 0, 10);
          kitExp = parseFloat(r0.fyExp || 0);
          kitchenBal = parseFloat(r0.fyBal || 0);
        } else if (tag === 'ca_bank') caBankCnt = parseInt(r0.cnt || 0, 10);
        else if (tag === 'ca_cash') caCashCnt = parseInt(r0.cnt || 0, 10);
        else if (tag === 'ca_office') caOffCnt = parseInt(r0.cnt || 0, 10);
        else if (tag === 'ca_kitchen') caKitCnt = parseInt(r0.cnt || 0, 10);
        else if (tag === 'ca_payroll') caPayCnt = parseInt(r0.cnt || 0, 10);
        else if (tag === 'stuUnknown') {
          const c = countUnknownGenderRows(resRows);
          stuMale += c.m; stuFemale += c.f;
        } else if (tag === 'ftUnknown') {
          const c = countUnknownGenderRows(resRows);
          ftMale += c.m; ftFemale += c.f;
        } else if (tag === 'ptUnknown') {
          const c = countUnknownGenderRows(resRows);
          ptMale += c.m; ptFemale += c.f;
        }
      });
    }

    // 3. Extract Active-FY Balances & Financials (100% Matched with Bank/Cash/Office/Kitchen/Payroll Pages & Settings!)
    const bankRow = firstRow(2);
    const cashRow = firstRow(3);
    const officeRow = firstRow(4);
    const payrollRow = firstRow(5);

    const bankCnt = parseInt(bankRow.fyCnt || 0, 10);
    const cashCnt = parseInt(cashRow.fyCnt || 0, 10);
    const offCnt = parseInt(officeRow.fyCnt || 0, 10);
    const payCnt = parseInt(payrollRow.fyCnt || 0, 10);

    const promoCnt = parseInt(firstRow(6).cnt || 0, 10);
    const uniCnt = parseInt(firstRow(7).cnt || 0, 10);

    const offExp = parseFloat(officeRow.fyExp || 0);
    const payExp = parseFloat(payrollRow.fyExp || 0);
    const totalExpense = offExp + kitExp + payExp;
    const netProfit = totalIncome - totalExpense;

    const totalEntries = incCnt + cashCnt + bankCnt + offCnt + kitCnt + payCnt + stmCnt +
      caBankCnt + caCashCnt + caOffCnt + caKitCnt + caPayCnt +
      stuCnt + promoCnt + uniCnt + ftTotal + ptTotal;

    // 🎯 FIX: Active-FY Scoped Balances (Matches Bank Page, Cash Page, Expense Pages & Settings 100%)
    const bankBal = parseFloat(bankRow.fyBal || 0);
    const cashBal = parseFloat(cashRow.fyBal || 0);
    const officeBal = parseFloat(officeRow.fyBal || 0);
    const payrollBal = parseFloat(payrollRow.fyBal || 0);

    const bankLoan = parseFloat(bankRow.loanBal || 0);
    const cashLoan = parseFloat(cashRow.loanBal || 0);
    const officeLiabilities = parseFloat(officeRow.allLiab || 0);
    const hrUnpaidTotal = parseFloat(payrollRow.hrUnpaidTotal || 0);
    const hrBankInterestAndOther = parseFloat(payrollRow.hrBankInterestAndOther || 0);

    const advSnack = parseFloat(officeRow.advSnack || 0);
    const advUniform = parseFloat(officeRow.advUniform || 0);
    const othersAdv = parseFloat(officeRow.othersAdv || 0);

    return {
      success: true,
      fy: activeFy,
      data: {
        financials: {
          totalIncome,
          totalExpense,
          netProfit,
          totalEntries
        },
        balances: {
          bank: bankBal,
          cash: cashBal,
          office: officeBal,
          kitchen: kitchenBal,
          payroll: payrollBal,
          total: bankBal + cashBal + officeBal + kitchenBal + payrollBal
        },
        liabilities: {
          bankLoan,
          cashLoan,
          officeLiabilities,
          hrUnpaidTotal,
          hrBankInterestAndOther,
          total: bankLoan + cashLoan + officeLiabilities + hrUnpaidTotal + hrBankInterestAndOther
        },
        receivables: {
          advanceSnack: advSnack,
          advanceUniform: advUniform,
          otherAdvance: othersAdv,
          total: advSnack + advUniform + othersAdv
        },
        demographics: {
          students: { male: stuMale, female: stuFemale, total: stuTotal },
          fullTimeStaff: { male: ftMale, female: ftFemale, total: ftTotal },
          partTimeStaff: { male: ptMale, female: ptFemale, total: ptTotal },
          totalActive: stuTotal + ftTotal + ptTotal,
          totalMale: stuMale + ftMale + ptMale,
          totalFemale: stuFemale + ftFemale + ptFemale
        }
      }
    };
  } catch (err) {
    console.error("Error in getDashboardData:", err);
    return { success: false, message: err.message };
  }
}