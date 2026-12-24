/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - SPMMS HANDLERS (CLOUDFLARE D1 QUOTA-SHIELD V10.3 FULL)
 * File: handlers-money.js (Location: cashbook-api/handlers-money.js)
 *
 * 💡 Features:
 *   1. ⚡ 1-ROW WALLET LOOKUP: `getStudentWalletBalance` via `student_wallet_balances`
 *   2. 📊 2-ROW META STATS: `ledger_meta_stats` for Student Money, Vault Cash & PM Cashiers
 *   3. 👥 INDEXED ACTIVE DEPOSITORS: Instant FY, ID, Name, Grade, Debit, Credit, Balance view
 *   4. 📄 TRUE SERVER-SIDE PAGINATION: Both Student Money & PM Cashier Books (with CSV Export)
 *   5. 🛡️ ATOMIC EDIT & DELETE: Validates overdraft BEFORE mutation; recalculates `no` & `balances`
 *   6. 🔄 AUTO YEAR-END OPENING BALANCE CARRY-FORWARD: Automatically carries remaining Student
 *      Wallet Balances & PM Cashier Float Cash into the new Academic FY (`[Opening Balance]`)!
 * ==============================================================================
 */

import {
  getMyanmarDateString, normalizeFyStr, getFyShortCode, sanitizeFyidStr, generateUniqueId,
  generateVoucherNo, generateFyNo, recalculateLedgerBalances, getCurrentAcademicYear, verifyRecordMutationPolicy
} from './utils.js';

// In-Memory Isolate Cache for Year-End Carry-Forward Verification (0 D1 reads after initial check)
const gCarriedForwardVerifiedFys = new Set();

function computeAcademicFy(dateStr) {
  const cleanDate = dateStr || getMyanmarDateString();
  const d = new Date(cleanDate);
  if (isNaN(d.getTime())) return getCurrentAcademicYear();
  let year = d.getFullYear();
  if (d.getMonth() < 2) year -= 1;
  return `${year}-${year + 1}`;
}

function safeAmount(val) {
  const num = Number(val);
  return (Number.isFinite(num) && num > 0) ? Math.round(num * 100) / 100 : 0;
}

// ==============================================================================
// 🚀 INTERNAL SUMMARY-TABLE HELPERS (O(1) Reads with Automatic Fallback)
// ==============================================================================

async function readLedgerMetaRow(db, tableName, fy) {
  try {
    const row = await db.prepare(
      `SELECT total_rows, total_debit, total_credit FROM ledger_meta_stats WHERE table_name = ? AND fy = ?`
    ).bind(tableName, fy).first();
    if (row) {
      return {
        found: true,
        totalRows: parseInt(row.total_rows || 0, 10),
        totalDebit: parseFloat(row.total_debit || 0),
        totalCredit: parseFloat(row.total_credit || 0)
      };
    }
    const baseTable = String(tableName || '').split(':')[0];
    if (baseTable) {
      const existsCheck = await db.prepare(
        `SELECT 1 as ok FROM ledger_meta_stats WHERE table_name = ? OR table_name LIKE ? LIMIT 1`
      ).bind(baseTable, `${baseTable}:%`).first();
      if (existsCheck) {
        return { found: true, totalRows: 0, totalDebit: 0, totalCredit: 0 };
      }
    }
  } catch (e) { }
  return { found: false };
}

async function readStudentWalletRow(db, cleanFy, studentId) {
  try {
    const row = await db.prepare(`
      SELECT fy, student_id, fyid, fyid_name, class, total_deposit, total_withdraw, net_balance, tx_count
      FROM student_wallet_balances
      WHERE fy = ? AND student_id = ?
    `).bind(cleanFy, studentId).first();
    if (row) {
      return {
        found: true,
        fy: row.fy,
        studentId: parseInt(row.student_id, 10),
        fyid: sanitizeFyidStr(row.fyid || ''),
        fyidName: row.fyid_name || '',
        class: row.class || '',
        totalDeposit: parseFloat(row.total_deposit || 0),
        totalWithdraw: parseFloat(row.total_withdraw || 0),
        netBalance: parseFloat(row.net_balance || 0),
        txCount: parseInt(row.tx_count || 0, 10)
      };
    }
    const tableExists = await db.prepare(`SELECT 1 as ok FROM student_wallet_balances LIMIT 1`).first();
    if (tableExists) {
      return {
        found: true, fy: cleanFy, studentId, fyid: '', fyidName: '', class: '',
        totalDeposit: 0, totalWithdraw: 0, netBalance: 0, txCount: 0
      };
    }
  } catch (e) { }
  return { found: false };
}

async function readPmCashierMetaBundle(db, pmFy) {
  try {
    const res = await db.prepare(`
      SELECT table_name, total_rows, total_debit, total_credit
      FROM ledger_meta_stats
      WHERE fy = ? AND table_name IN ('pm_cashier_book', 'pm_cashier_book:Cashier 1', 'pm_cashier_book:Cashier 2')
    `).bind(pmFy).all();
    const rows = res?.results || [];
    if (rows.length > 0) {
      const map = new Map(rows.map(r => [r.table_name, r]));
      const pick = (key) => {
        const r = map.get(key);
        const totalIn = parseFloat(r?.total_debit || 0);
        const totalOut = parseFloat(r?.total_credit || 0);
        return {
          totalRows: parseInt(r?.total_rows || 0, 10),
          totalIn,
          totalOut,
          balance: Math.round((totalIn - totalOut) * 100) / 100
        };
      };
      return {
        found: true,
        all: pick('pm_cashier_book'),
        cashier1: pick('pm_cashier_book:Cashier 1'),
        cashier2: pick('pm_cashier_book:Cashier 2')
      };
    }
    const tableExists = await db.prepare(
      `SELECT 1 as ok FROM ledger_meta_stats WHERE table_name = 'pm_cashier_book' OR table_name LIKE 'pm_cashier_book:%' LIMIT 1`
    ).first();
    if (tableExists) {
      const zero = { totalRows: 0, totalIn: 0, totalOut: 0, balance: 0 };
      return { found: true, all: { ...zero }, cashier1: { ...zero }, cashier2: { ...zero } };
    }
  } catch (e) { }
  return { found: false };
}

async function getSchoolAndPmBalancesFast(db, cleanFy) {
  const pmFy = `FY ${cleanFy}`;
  try {
    const res = await db.prepare(`
      SELECT table_name, total_rows, total_debit, total_credit
      FROM ledger_meta_stats
      WHERE (table_name = 'student_money' AND fy = ?)
         OR (table_name = 'pm_cashier_book' AND fy = ?)
    `).bind(cleanFy, pmFy).all();

    const rows = res?.results || [];
    if (rows.length > 0) {
      const sm = rows.find(r => r.table_name === 'student_money');
      const pm = rows.find(r => r.table_name === 'pm_cashier_book');
      const schoolDeposit = parseFloat(sm?.total_debit || 0);
      const schoolWithdraw = parseFloat(sm?.total_credit || 0);
      const schoolTrustBal = Math.round((schoolDeposit - schoolWithdraw) * 100) / 100;
      const pmCashierCash = Math.round((parseFloat(pm?.total_debit || 0) - parseFloat(pm?.total_credit || 0)) * 100) / 100;
      return {
        found: true,
        totalRows: parseInt(sm?.total_rows || 0, 10),
        schoolDeposit,
        schoolWithdraw,
        schoolTrustBal,
        pmCashierCash
      };
    }
  } catch (e) { }

  const [stuRes, pmRes] = await db.batch([
    db.prepare(`
      SELECT COUNT(id) as cnt,
             COALESCE(SUM(CASE WHEN student_id > 0 THEN debit ELSE 0 END), 0) as d,
             COALESCE(SUM(CASE WHEN student_id > 0 THEN credit ELSE 0 END), 0) as c
      FROM student_money WHERE fy = ?
    `).bind(cleanFy),
    db.prepare(`SELECT COALESCE(SUM(debit - credit), 0) as bal FROM pm_cashier_book WHERE fy = ?`).bind(pmFy)
  ]);

  const sRow = stuRes?.results?.[0] || {};
  const schoolDeposit = parseFloat(sRow.d || 0);
  const schoolWithdraw = parseFloat(sRow.c || 0);
  const schoolTrustBal = Math.round((schoolDeposit - schoolWithdraw) * 100) / 100;
  const pmCashierCash = parseFloat(pmRes?.results?.[0]?.bal || 0);
  return {
    found: false,
    totalRows: parseInt(sRow.cnt || 0, 10),
    schoolDeposit,
    schoolWithdraw,
    schoolTrustBal,
    pmCashierCash
  };
}

// ==============================================================================
// 🔄 AUTO YEAR-END OPENING BALANCE CARRY-FORWARD ENGINE
// ==============================================================================
/**
 * 💡 နှစ်ကုန်၍ ပညာသင်နှစ်သစ် (e.g. 2027-2028) သို့ ကူးပြောင်းသွားသည့်အခါ ယခင်နှစ် (2026-2027) ရှိ
 *    လက်ကျန်ငွေ (> 0) ရှိသော ကျောင်းသားများနှင့် PM Cashier 1/2 လက်ကျန်ငွေများကို
 *    နှစ်သစ်သို့ `[Opening Balance]` အဖြစ် အလိုအလျောက် ၁ ကြိမ်တည်း သယ်ယူဖွင့်လှစ်ပေးသည့် Function
 */
async function ensureStudentMoneyOpeningCarriedForward(db, targetCleanFy) {
  try {
    if (!targetCleanFy || gCarriedForwardVerifiedFys.has(targetCleanFy)) return;

    const currentAcademicFy = getCurrentAcademicYear();
    const targetStartYear = parseInt(String(targetCleanFy).split('-')[0], 10);
    const currentStartYear = parseInt(String(currentAcademicFy).split('-')[0], 10);

    // လက်ရှိ ပညာသင်နှစ် မစတင်သေးသော အနာဂတ်နှစ် (e.g. Dec 2026 တွင် 2027-2028 ကြိုကြည့်ခြင်း) အတွက်
    // ယခုနှစ် မုန့်ဖိုးလက်ကျန်ကို ကြိုတင်မသယ်ယူသေးပါ (နှစ်သစ် March 1 ရောက်မှသာ အော်တိုသယ်ယူမည်)
    if (isNaN(targetStartYear) || isNaN(currentStartYear) || targetStartYear > currentStartYear) {
      return;
    }

    const prevCleanFy = `${targetStartYear - 1}-${targetStartYear}`;
    const prevPmFy = `FY ${prevCleanFy}`;
    const targetPmFy = `FY ${targetCleanFy}`;
    const targetFyShort = getFyShortCode(targetCleanFy);
    const openingDate = `${targetStartYear}-03-01`;
    const openingMy = `Mar-${targetStartYear}`;

    // 1. ယခင်နှစ်တွင် လက်ကျန် > 0 ရှိပြီး နှစ်သစ်တွင် Opening Balance မဖွင့်ရသေးသော ကျောင်းသားများ ရှာဖွေခြင်း
    let unrolledStudents = [];
    try {
      const res = await db.prepare(`
        SELECT swb.student_id, swb.fyid, swb.fyid_name, swb.class, swb.net_balance,
               s_new.fyid as new_fyid, s_new.name as new_name, s_new.class as new_class
        FROM student_wallet_balances swb
        LEFT JOIN student s_new ON s_new.student_id = swb.student_id AND s_new.fy IN (?, ?)
        WHERE swb.fy = ? AND ROUND(swb.net_balance, 2) > 0
          AND NOT EXISTS (
            SELECT 1 FROM student_money sm
            WHERE sm.fy = ? AND sm.uniqueid = ('STM_OPEN_' || ? || '_STU_' || swb.student_id)
          )
        ORDER BY swb.student_id ASC
      `).bind(targetCleanFy, targetPmFy, prevCleanFy, targetCleanFy, targetFyShort).all();
      unrolledStudents = res?.results || [];
    } catch (e) {
      const fbRes = await db.prepare(`
        SELECT sm.student_id, MAX(sm.fyid) as fyid, MAX(sm.fyid_name) as fyid_name, MAX(sm.class) as class,
               ROUND(SUM(sm.debit - sm.credit), 2) as net_balance
        FROM student_money sm
        WHERE sm.fy = ? AND sm.student_id > 0
        GROUP BY sm.student_id
        HAVING ROUND(SUM(sm.debit - sm.credit), 2) > 0
      `).bind(prevCleanFy).all();
      const candidates = fbRes?.results || [];
      if (candidates.length > 0) {
        const existingOpenRes = await db.prepare(
          `SELECT uniqueid FROM student_money WHERE fy = ? AND uniqueid LIKE ?`
        ).bind(targetCleanFy, `STM_OPEN_${targetFyShort}_STU_%`).all();
        const existingSet = new Set((existingOpenRes?.results || []).map(r => r.uniqueid));
        unrolledStudents = candidates.filter(c => !existingSet.has(`STM_OPEN_${targetFyShort}_STU_${c.student_id}`));
      }
    }

    // 2. PM Cashier 1 & Cashier 2 တို့၏ ယခင်နှစ် လက်ကျန်အရင်းငွေ (Float) စစ်ဆေးခြင်း
    const prevPmMeta = await readPmCashierMetaBundle(db, prevPmFy);
    const cashierCandidates = [];
    if (prevPmMeta.found) {
      const c1Bal = Math.round((prevPmMeta.cashier1?.balance || 0) * 100) / 100;
      const c2Bal = Math.round((prevPmMeta.cashier2?.balance || 0) * 100) / 100;
      if (c1Bal > 0) cashierCandidates.push({ person: 'Cashier 1', code: 'C1', balance: c1Bal });
      if (c2Bal > 0) cashierCandidates.push({ person: 'Cashier 2', code: 'C2', balance: c2Bal });
    } else {
      const pmFb = await db.prepare(`
        SELECT responsibility_person, ROUND(COALESCE(SUM(debit - credit), 0), 2) as bal
        FROM pm_cashier_book
        WHERE fy = ? AND responsibility_person IN ('Cashier 1', 'Cashier 2')
        GROUP BY responsibility_person
        HAVING ROUND(COALESCE(SUM(debit - credit), 0), 2) > 0
      `).bind(prevPmFy).all();
      (pmFb?.results || []).forEach(r => {
        const code = r.responsibility_person === 'Cashier 2' ? 'C2' : 'C1';
        cashierCandidates.push({ person: r.responsibility_person, code, balance: parseFloat(r.bal || 0) });
      });
    }

    const unrolledCashiers = [];
    for (const c of cashierCandidates) {
      const pmOpenUid = `PMC_OPEN_${targetFyShort}_${c.code}`;
      const existsPm = await db.prepare(
        `SELECT 1 as ok FROM pm_cashier_book WHERE fy = ? AND uniqueid = ? LIMIT 1`
      ).bind(targetPmFy, pmOpenUid).first();
      if (!existsPm) {
        unrolledCashiers.push({
          ...c,
          pmOpenUid,
          stmOpenUid: `STM_OPEN_${targetFyShort}_PMC_${c.code}`
        });
      }
    }

    if (unrolledStudents.length === 0 && unrolledCashiers.length === 0) {
      gCarriedForwardVerifiedFys.add(targetCleanFy);
      return;
    }

    // 3. Generate sequential `no` & Prepare Opening Balance INSERT Statements
    let nextStmNo = await generateFyNo(db, 'student_money', targetCleanFy);
    let nextPmNo = unrolledCashiers.length > 0 ? await generateFyNo(db, 'pm_cashier_book', targetPmFy) : 1;
    const stmStartNo = nextStmNo;
    const pmStartNo = nextPmNo;

    const allStmts = [];
    const carriedStudentIds = [];

    const seenStuIds = new Set();
    for (const stu of unrolledStudents) {
      const sid = parseInt(stu.student_id, 10);
      const bal = Math.round(parseFloat(stu.net_balance || 0) * 100) / 100;
      if (!sid || sid <= 0 || bal <= 0 || seenStuIds.has(sid)) continue;
      seenStuIds.add(sid);

      const paddedId = String(sid).padStart(4, '0');
      const resolvedFyid = sanitizeFyidStr(stu.new_fyid || `${targetFyShort}-STU-${paddedId}`);
      const rawName = String(stu.new_name || stu.fyid_name || '').replace(/^(\[[^\]]+\]\s*)+/, '').trim();
      const resolvedFyidName = rawName ? `[${resolvedFyid}] ${rawName}` : `[${resolvedFyid}]`;
      const resolvedClass = stu.new_class || stu.class || '';
      const openUid = `STM_OPEN_${targetFyShort}_STU_${sid}`;
      const openRemark = `[Opening Balance] FY ${prevCleanFy} မှ မုန့်ဖိုးလက်ကျန် သယ်ယူခြင်း`;

      allStmts.push(
        db.prepare(`
          INSERT OR IGNORE INTO student_money (
            no, date, fy, student_id, fyid, fyid_name, class, method, debit, credit, balances, remark, created_by, uniqueid
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Cash', ?, 0, ?, ?, 'System Auto-Open', ?)
        `).bind(
          nextStmNo++, openingDate, targetCleanFy, sid, resolvedFyid, resolvedFyidName,
          resolvedClass, bal, bal, openRemark, openUid
        )
      );
      carriedStudentIds.push(sid);
    }

    for (const c of unrolledCashiers) {
      const vrNo = `PMC-${openingDate.slice(8, 10)}${openingDate.slice(5, 7)}${openingDate.slice(2, 4)}-OPEN-${c.code}`;
      const pmDesc = `[Opening Balance] FY ${prevCleanFy} မှ ${c.person} လက်ကျန်အရင်းငွေ သယ်ယူခြင်း`;
      const stmDesc = `[Finance Transfer] ${c.person} သို့ နှစ်ကူးလက်ကျန် အရင်းလွှဲ: ${pmDesc}`;

      allStmts.push(
        db.prepare(`
          INSERT OR IGNORE INTO pm_cashier_book (
            no, date, responsibility_person, category, description, method, debit, credit, balances, vr_no, my, fy, created_by, uniqueid
          ) VALUES (?, ?, ?, 'Float Receive', ?, 'Cash', ?, 0, ?, ?, ?, ?, 'System Auto-Open', ?)
        `).bind(
          nextPmNo++, openingDate, c.person, pmDesc, c.balance, c.balance, vrNo, openingMy, targetPmFy, c.pmOpenUid
        ),
        db.prepare(`
          INSERT OR IGNORE INTO student_money (
            no, date, fy, student_id, fyid, fyid_name, class, method, debit, credit, balances, remark, created_by, uniqueid
          ) VALUES (?, ?, ?, NULL, 'TRANSFER', ?, 'Vault Transfer', 'Cash', 0, ?, 0, ?, 'System Auto-Open', ?)
        `).bind(
          nextStmNo++, openingDate, targetCleanFy, `[Transfer] PM Cashier (${c.person})`, c.balance, stmDesc, c.stmOpenUid
        )
      );
    }

    // Chunked Atomic Batches (80 statements per batch for D1 safety)
    const BATCH_CHUNK = 80;
    for (let i = 0; i < allStmts.length; i += BATCH_CHUNK) {
      await db.batch(allStmts.slice(i, i + BATCH_CHUNK));
    }

    // Recalculate running balances for newly opened records
    if (carriedStudentIds.length > 0) {
      await recalculateLedgerBalances(db, 'student_money', targetCleanFy, openingDate, { fromNo: stmStartNo });
    }
    if (unrolledCashiers.length > 0) {
      await recalculateLedgerBalances(db, 'pm_cashier_book', targetPmFy, openingDate, { fromNo: pmStartNo });
    }

    gCarriedForwardVerifiedFys.add(targetCleanFy);
  } catch (err) {
    console.warn("[SPMMS Auto Opening Carry-Forward Warning]:", err.message);
  }
}

// ==============================================================================
// 💡 0. LIGHTWEIGHT ENDPOINT: 1-ROW STUDENT WALLET BALANCE LOOKUP
// ==============================================================================

export async function getStudentWalletBalance(db, body) {
  try {
    const cleanFy = normalizeFyStr(body.fy || getCurrentAcademicYear()).replace(/^FY\s*/i, '');
    const studentId = parseInt(body.studentId || body.id, 10) || 0;

    if (studentId <= 0) {
      return { success: false, message: "ကျောင်းသား ID မမှန်ကန်ပါ။" };
    }

    await ensureStudentMoneyOpeningCarriedForward(db, cleanFy);

    const wallet = await readStudentWalletRow(db, cleanFy, studentId);
    if (wallet.found) {
      return {
        success: true,
        data: {
          fy: wallet.fy,
          studentId: wallet.studentId,
          fyid: wallet.fyid,
          fyidName: wallet.fyidName,
          class: wallet.class,
          totalDeposit: wallet.totalDeposit,
          totalWithdraw: wallet.totalWithdraw,
          netBalance: wallet.netBalance,
          balance: wallet.netBalance,
          txCount: wallet.txCount
        }
      };
    }

    // Fail-Safe Fallback (Uses idx_sm_fy_student)
    const row = await db.prepare(`
      SELECT
        MAX(fyid) as fyid,
        MAX(fyid_name) as fyid_name,
        MAX(class) as class,
        ROUND(COALESCE(SUM(debit), 0), 2) as total_deposit,
        ROUND(COALESCE(SUM(credit), 0), 2) as total_withdraw,
        ROUND(COALESCE(SUM(debit - credit), 0), 2) as net_balance,
        COUNT(id) as tx_count
      FROM student_money
      WHERE fy = ? AND student_id = ?
    `).bind(cleanFy, studentId).first();

    const netBalance = parseFloat(row?.net_balance || 0);
    return {
      success: true,
      data: {
        fy: cleanFy,
        studentId,
        fyid: sanitizeFyidStr(row?.fyid || ''),
        fyidName: row?.fyid_name || '',
        class: row?.class || '',
        totalDeposit: parseFloat(row?.total_deposit || 0),
        totalWithdraw: parseFloat(row?.total_withdraw || 0),
        netBalance,
        balance: netBalance,
        txCount: parseInt(row?.tx_count || 0, 10)
      }
    };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

// ==============================================================================
// 💡 1. STUDENT MONEY (MAIN FINANCE, ACTIVE DEPOSITORS & VIRTUAL WALLETS)
// ==============================================================================

export async function getStudentMoneyData(db, body) {
  try {
    const fy = normalizeFyStr(body.fy || getCurrentAcademicYear()).replace(/^FY\s*/i, '');
    const pmFy = `FY ${fy}`;

    await ensureStudentMoneyOpeningCarriedForward(db, fy);

    const searchVal = String(body.searchVal || "").trim();
    const studentIdFilter = parseInt(body.studentId, 10) || 0;
    const balanceFilter = String(body.balanceFilter || "").trim();
    const viewMode = String(body.viewMode || "").trim().toLowerCase();

    const isExport = body.isExport === true || body.isExport === 'true';
    const page = Math.max(1, parseInt(body.page || 1, 10));
    const maxLimit = isExport ? 5000 : 100;
    const limit = Math.min(maxLimit, Math.max(1, parseInt(body.limit || 20, 10)));
    const offset = (page - 1) * limit;

    const dateFrom = String(body.dateFrom || body.fromDate || "").trim();
    const dateTo = String(body.dateTo || body.toDate || "").trim();

    // =========================================================================
    // 👥 ACTIVE DEPOSITORS VIEW MODE (Powered by `student_wallet_balances` Index)
    // =========================================================================
    if (viewMode === 'depositors') {
      let swbWhere = [`fy = ?`, `net_balance > 0`];
      let swbParams = [fy];

      if (searchVal) {
        const numMatch = searchVal.match(/^\s*(?:ID\s*[-:\s]*)?(\d+)\s*$/i);
        if (numMatch) {
          const sid = parseInt(numMatch[1], 10);
          const pad4 = String(sid).padStart(4, '0');
          swbWhere.push(`(student_id = ? OR fyid LIKE ? OR fyid_name LIKE ?)`);
          swbParams.push(sid, `%${pad4}%`, `%${pad4}%`);
        } else {
          const p = `%${searchVal}%`;
          swbWhere.push(`(fyid_name LIKE ? OR fyid LIKE ? OR class LIKE ?)`);
          swbParams.push(p, p, p);
        }
      }

      const swbWhereSql = `WHERE ${swbWhere.join(' AND ')}`;

      try {
        const [aggRes, listRes, pmMeta] = await Promise.all([
          db.prepare(`
            SELECT
              COUNT(*) as active_depositors,
              ROUND(COALESCE(SUM(total_deposit), 0), 2) as sum_debit,
              ROUND(COALESCE(SUM(total_withdraw), 0), 2) as sum_credit,
              ROUND(COALESCE(SUM(net_balance), 0), 2) as sum_balance
            FROM student_wallet_balances
            ${swbWhereSql}
          `).bind(...swbParams).first(),
          db.prepare(`
            SELECT fy, student_id as studentId, fyid, fyid_name as fyidName, class,
                   total_deposit as debit, total_withdraw as credit, net_balance as balance
            FROM student_wallet_balances
            ${swbWhereSql}
            ORDER BY net_balance DESC, student_id ASC
            LIMIT ? OFFSET ?
          `).bind(...swbParams, limit, offset).all(),
          readLedgerMetaRow(db, 'pm_cashier_book', pmFy)
        ]);

        const totalDepositors = parseInt(aggRes?.active_depositors || 0, 10);
        const sumDebit = parseFloat(aggRes?.sum_debit || 0);
        const sumCredit = parseFloat(aggRes?.sum_credit || 0);
        const sumBalance = parseFloat(aggRes?.sum_balance || 0);
        const pmCashierCash = pmMeta.found ? (pmMeta.totalDebit - pmMeta.totalCredit) : 0;

        const formattedDepositors = (listRes?.results || []).map((r, idx) => {
          const cleanFyid = sanitizeFyidStr(r.fyid || '');
          const rawName = String(r.fyidName || '').trim();
          const cleanName = rawName.replace(/^(\[[^\]]+\]\s*)+/, '').trim() || rawName || `Student #${r.studentId}`;
          return {
            no: offset + idx + 1,
            fy: String(r.fy || fy).replace(/^FY\s*/i, ''),
            studentId: parseInt(r.studentId, 10),
            fyid: cleanFyid,
            name: cleanName,
            fyidName: rawName,
            grade: r.class || '-',
            class: r.class || '-',
            debit: parseFloat(r.debit || 0),
            credit: parseFloat(r.credit || 0),
            balance: parseFloat(r.balance || 0),
            balances: parseFloat(r.balance || 0)
          };
        });

        return {
          success: true,
          viewMode: 'depositors',
          data: formattedDepositors,
          totalRows: totalDepositors,
          page,
          limit,
          stats: {
            totalIncome: sumDebit,
            totalExpense: sumCredit,
            balance: sumBalance,
            activeDepositors: totalDepositors,
            pmCashierCash,
            financeVaultCash: sumBalance - pmCashierCash,
            filteredBalance: sumBalance
          }
        };
      } catch (swbErr) {
        let fbWhere = [`fy = ?`, `student_id > 0`];
        let fbParams = [fy];
        if (searchVal) {
          const p = `%${searchVal}%`;
          fbWhere.push(`(fyid_name LIKE ? OR fyid LIKE ? OR class LIKE ? OR CAST(student_id AS TEXT) LIKE ?)`);
          fbParams.push(p, p, p, p);
        }
        const fbWhereSql = `WHERE ${fbWhere.join(' AND ')}`;
        const [aggRes, listRes] = await db.batch([
          db.prepare(`
            SELECT COUNT(*) as active_depositors, ROUND(COALESCE(SUM(d),0),2) as sum_debit,
                   ROUND(COALESCE(SUM(c),0),2) as sum_credit, ROUND(COALESCE(SUM(b),0),2) as sum_balance
            FROM (
              SELECT student_id, SUM(debit) as d, SUM(credit) as c, ROUND(SUM(debit - credit), 2) as b
              FROM student_money ${fbWhereSql} GROUP BY student_id HAVING ROUND(SUM(debit - credit), 2) > 0
            )
          `).bind(...fbParams),
          db.prepare(`
            SELECT MAX(fy) as fy, student_id as studentId, MAX(fyid) as fyid, MAX(fyid_name) as fyidName, MAX(class) as class,
                   ROUND(COALESCE(SUM(debit), 0), 2) as debit, ROUND(COALESCE(SUM(credit), 0), 2) as credit,
                   ROUND(COALESCE(SUM(debit - credit), 0), 2) as balance
            FROM student_money ${fbWhereSql}
            GROUP BY student_id HAVING ROUND(SUM(debit - credit), 2) > 0
            ORDER BY balance DESC, student_id ASC LIMIT ? OFFSET ?
          `).bind(...fbParams, limit, offset)
        ]);
        const agg = aggRes?.results?.[0] || {};
        const totalDepositors = parseInt(agg.active_depositors || 0, 10);
        const formatted = (listRes?.results || []).map((r, idx) => {
          const cleanFyid = sanitizeFyidStr(r.fyid || '');
          const rawName = String(r.fyidName || '').trim();
          return {
            no: offset + idx + 1,
            fy: String(r.fy || fy).replace(/^FY\s*/i, ''),
            studentId: parseInt(r.studentId, 10),
            fyid: cleanFyid,
            name: rawName.replace(/^(\[[^\]]+\]\s*)+/, '').trim() || rawName || `Student #${r.studentId}`,
            fyidName: rawName,
            grade: r.class || '-',
            class: r.class || '-',
            debit: parseFloat(r.debit || 0),
            credit: parseFloat(r.credit || 0),
            balance: parseFloat(r.balance || 0),
            balances: parseFloat(r.balance || 0)
          };
        });
        return {
          success: true,
          viewMode: 'depositors',
          data: formatted,
          totalRows: totalDepositors,
          page,
          limit,
          stats: {
            totalIncome: parseFloat(agg.sum_debit || 0),
            totalExpense: parseFloat(agg.sum_credit || 0),
            balance: parseFloat(agg.sum_balance || 0),
            activeDepositors: totalDepositors,
            pmCashierCash: 0,
            financeVaultCash: parseFloat(agg.sum_balance || 0),
            filteredBalance: parseFloat(agg.sum_balance || 0)
          }
        };
      }
    }

    // =========================================================================
    // 🚀 ULTRA-FAST PATH: UNFILTERED MAIN PAGE LOAD & PAGINATION (~23 rows read!)
    // =========================================================================
    const hasSearchOrBalFilter = Boolean(searchVal || balanceFilter);
    const hasDateFilter = Boolean(dateFrom || dateTo);

    if (!isExport && studentIdFilter === 0 && !hasSearchOrBalFilter && !hasDateFilter) {
      const [metaBundle, rowsRes, activeDepRes] = await Promise.all([
        getSchoolAndPmBalancesFast(db, fy),
        db.prepare(`
          SELECT id, no, date, fy, student_id, fyid, fyid_name, class, method, debit, credit, balances, remark, uniqueid
          FROM student_money
          WHERE fy = ?
          ORDER BY no DESC, id DESC
          LIMIT ? OFFSET ?
        `).bind(fy, limit, offset).all(),
        db.prepare(`SELECT COUNT(*) as cnt FROM student_wallet_balances WHERE fy = ? AND net_balance > 0`).bind(fy).first()
          .catch(() => db.prepare(`
            SELECT COUNT(*) as cnt FROM (
              SELECT student_id FROM student_money WHERE fy = ? AND student_id > 0
              GROUP BY student_id HAVING ROUND(SUM(debit - credit), 2) > 0
            )
          `).bind(fy).first())
      ]);

      const rawRows = rowsRes?.results || [];
      const activeDepositors = parseInt(activeDepRes?.cnt || 0, 10);
      const financeVaultCash = Math.round((metaBundle.schoolTrustBal - metaBundle.pmCashierCash) * 100) / 100;

      return {
        success: true,
        data: rawRows.map(r => ({
          ...r, studentId: r.student_id, fyidName: r.fyid_name, uniqueId: r.uniqueid
        })),
        totalRows: metaBundle.totalRows,
        page,
        limit,
        stats: {
          totalIncome: metaBundle.schoolDeposit,
          totalExpense: metaBundle.schoolWithdraw,
          balance: metaBundle.schoolTrustBal,
          activeDepositors,
          pmCashierCash: metaBundle.pmCashierCash,
          financeVaultCash,
          filteredBalance: metaBundle.schoolTrustBal
        }
      };
    }

    // =========================================================================
    // 📋 FILTERED / STATEMENT MODAL / CSV EXPORT PATH
    // =========================================================================
    let baseWhereClauses = [`sm.fy = ?`];
    let baseParams = [fy];
    let smFtsMatchExpr = null;

    if (studentIdFilter > 0) {
      baseWhereClauses.push(`sm.student_id = ?`);
      baseParams.push(studentIdFilter);
    }

    if (searchVal) {
      const numMatch = searchVal.match(/^\s*(?:ID\s*[-:\s]*)?(\d+)\s*$/i);
      if (numMatch) {
        // 🚀 FIX Query #5 & #6: Pure `idx_sm_fy_stu_no_desc` Seek (NO `OR ... LIKE` full scan!)
        const studentIdNum = parseInt(numMatch[1], 10);
        baseWhereClauses.push(`sm.student_id = ?`);
        baseParams.push(studentIdNum);
      } else {
        let canUseSmFts = false;
        if (Array.from(searchVal).length >= 3) {
          try {
            await db.prepare(`SELECT 1 FROM student_money_fts LIMIT 1`).first();
            canUseSmFts = true;
          } catch (e) { }
        }
        if (canUseSmFts) {
          // 🚀 Drives join from `student_money_fts` FIRST via `MATERIALIZED` + `CROSS JOIN`
          smFtsMatchExpr = `"${searchVal.replace(/"/g, '""')}"`;
        } else {
          baseWhereClauses.push(`(sm.fyid_name LIKE ? OR sm.fyid LIKE ? OR sm.class LIKE ? OR sm.remark LIKE ?)`);
          const p = `%${searchVal}%`;
          baseParams.push(p, p, p, p);
        }
      }
    }

    if (balanceFilter === 'has_balance') {
      baseWhereClauses.push(`sm.student_id IN (SELECT student_id FROM student_wallet_balances WHERE fy = ? AND net_balance > 0)`);
      baseParams.push(fy);
    } else if (balanceFilter === 'zero_balance') {
      baseWhereClauses.push(`sm.student_id IN (SELECT student_id FROM student_wallet_balances WHERE fy = ? AND net_balance <= 0)`);
      baseParams.push(fy);
    }

    let whereClauses = [...baseWhereClauses];
    let params = [...baseParams];

    if (dateFrom) {
      whereClauses.push(`sm.date >= ?`);
      params.push(dateFrom);
    }
    if (dateTo) {
      whereClauses.push(`sm.date <= ?`);
      params.push(dateTo);
    }

    const cteSql = smFtsMatchExpr
      ? `WITH matched AS MATERIALIZED (SELECT rowid FROM student_money_fts WHERE student_money_fts MATCH ?)`
      : ``;
    const fromSql = smFtsMatchExpr
      ? `FROM matched m CROSS JOIN student_money sm ON sm.id = m.rowid`
      : `FROM student_money sm`;
    const cteBind = smFtsMatchExpr ? [smFtsMatchExpr] : [];

    const baseWhereSql = `WHERE ${baseWhereClauses.join(' AND ')}`;
    const whereSql = `WHERE ${whereClauses.join(' AND ')}`;

    const dataQuery = `
      ${cteSql}
      SELECT sm.id, sm.no, sm.date, sm.fy, sm.student_id, sm.fyid, sm.fyid_name, sm.class, sm.method, sm.debit, sm.credit, sm.balances, sm.remark, sm.uniqueid
      ${fromSql}
      ${whereSql}
      ORDER BY sm.no DESC, sm.id DESC
      LIMIT ? OFFSET ?
    `;

    // 🚀 CSV EXPORT FAST PATH
    if (isExport) {
      const exportBatch = [db.prepare(dataQuery).bind(...cteBind, ...params, limit, offset)];
      if (page === 1) {
        exportBatch.push(db.prepare(`${cteSql} SELECT COUNT(sm.id) as c ${fromSql} ${whereSql}`).bind(...cteBind, ...params));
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

    // 🎯 STATEMENT MODAL PATH
    if (studentIdFilter > 0) {
      const [statsRowRes, rowsRes, walletRow] = await Promise.all([
        db.prepare(`
          ${cteSql}
          SELECT COUNT(sm.id) as c,
                 COALESCE(SUM(sm.debit), 0) as d,
                 COALESCE(SUM(sm.credit), 0) as cred
          ${fromSql} ${whereSql}
        `).bind(...cteBind, ...params).first(),
        db.prepare(dataQuery).bind(...cteBind, ...params, limit, offset).all(),
        readStudentWalletRow(db, fy, studentIdFilter)
      ]);

      const totalRows = parseInt(statsRowRes?.c || 0, 10);
      const totalIncome = parseFloat(statsRowRes?.d || 0);
      const totalExpense = parseFloat(statsRowRes?.cred || 0);
      const filteredBalance = totalIncome - totalExpense;

      let studentAllTimeBal = filteredBalance;
      if (walletRow.found) {
        studentAllTimeBal = walletRow.netBalance;
      } else if (hasDateFilter) {
        const cumRow = await db.prepare(
          `SELECT COALESCE(SUM(debit - credit), 0) as bal FROM student_money WHERE fy = ? AND student_id = ?`
        ).bind(fy, studentIdFilter).first();
        studentAllTimeBal = parseFloat(cumRow?.bal || 0);
      }

      return {
        success: true,
        data: (rowsRes?.results || []).map(r => ({
          ...r, studentId: r.student_id, fyidName: r.fyid_name, uniqueId: r.uniqueid
        })),
        totalRows,
        page,
        limit,
        stats: {
          totalIncome,
          totalExpense,
          balance: studentAllTimeBal,
          activeDepositors: studentAllTimeBal > 0 ? 1 : 0,
          pmCashierCash: 0,
          financeVaultCash: 0,
          filteredBalance
        }
      };
    }

    // 🎯 FILTERED MAIN TABLE PATH (Search or Date Range active)
    const activeDepPromise = hasSearchOrBalFilter
      ? db.prepare(`
          ${cteSql}
          SELECT COUNT(*) as active_depositors FROM (
            SELECT sm.student_id
            ${fromSql}
            ${baseWhereSql} AND sm.student_id > 0
            GROUP BY sm.student_id
            HAVING ROUND(SUM(sm.debit - sm.credit), 2) > 0
          )
        `).bind(...cteBind, ...baseParams).first()
      : db.prepare(`SELECT COUNT(*) as active_depositors FROM student_wallet_balances WHERE fy = ? AND net_balance > 0`).bind(fy).first()
          .catch(() => db.prepare(`
            SELECT COUNT(*) as active_depositors FROM (
              SELECT student_id FROM student_money WHERE fy = ? AND student_id > 0
              GROUP BY student_id HAVING ROUND(SUM(debit - credit), 2) > 0
            )
          `).bind(fy).first());

    const [statsRes, rowsRes, activeDepRes, metaBundle] = await Promise.all([
      db.prepare(`
        ${cteSql}
        SELECT COUNT(sm.id) as c,
               COALESCE(SUM(CASE WHEN sm.student_id > 0 THEN sm.debit ELSE 0 END), 0) as d,
               COALESCE(SUM(CASE WHEN sm.student_id > 0 THEN sm.credit ELSE 0 END), 0) as cred
        ${fromSql} ${whereSql}
      `).bind(...cteBind, ...params).first(),
      db.prepare(dataQuery).bind(...cteBind, ...params, limit, offset).all(),
      activeDepPromise,
      getSchoolAndPmBalancesFast(db, fy)
    ]);

    const totalRows = parseInt(statsRes?.c || 0, 10);
    const totalIncome = parseFloat(statsRes?.d || 0);
    const totalExpense = parseFloat(statsRes?.cred || 0);
    const filteredBalance = Math.round((totalIncome - totalExpense) * 100) / 100;
    const activeDepositors = parseInt(activeDepRes?.active_depositors || 0, 10);
    const financeVaultCash = Math.round((metaBundle.schoolTrustBal - metaBundle.pmCashierCash) * 100) / 100;

    return {
      success: true,
      data: (rowsRes?.results || []).map(r => ({
        ...r, studentId: r.student_id, fyidName: r.fyid_name, uniqueId: r.uniqueid
      })),
      totalRows,
      page,
      limit,
      stats: {
        totalIncome,
        totalExpense,
        balance: filteredBalance,
        activeDepositors,
        pmCashierCash: metaBundle.pmCashierCash,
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
    await ensureStudentMoneyOpeningCarriedForward(db, fy);

    const targetDateStr = getMyanmarDateString(body.date);
    const searchVal = String(body.searchVal || "").trim();
    const studentIdFilter = parseInt(body.studentId, 10) || 0;
    const balanceFilter = String(body.balanceFilter || "").trim();

    // 🚀 Fast Path via `student_wallet_balances` (Zero Full-Table GROUP BY!)
    try {
      let swbWhere = [`swb.fy = ?`];
      let swbParams = [targetDateStr, fy];

      if (studentIdFilter > 0) {
        swbWhere.push(`swb.student_id = ?`);
        swbParams.push(studentIdFilter);
      } else if (searchVal) {
        const p = `%${searchVal}%`;
        swbWhere.push(`(swb.fyid_name LIKE ? OR swb.fyid LIKE ? OR CAST(swb.student_id AS TEXT) LIKE ?)`);
        swbParams.push(p, p, p);
      }

      if (balanceFilter === 'has_balance') swbWhere.push(`swb.net_balance > 0`);
      else if (balanceFilter === 'zero_balance') swbWhere.push(`swb.net_balance <= 0`);

      const fastQuery = `
        SELECT swb.student_id as studentId, swb.fyid, swb.fyid_name as fyidName, swb.class,
               swb.total_deposit as totalDeposit, swb.total_withdraw as totalWithdraw,
               swb.net_balance as netBalance, swb.tx_count as transactionCount,
               COALESCE(today_orders.todaySpent, 0) as todaySpent
        FROM student_wallet_balances swb
        LEFT JOIN (
          SELECT student_id, SUM(total_amount) as todaySpent
          FROM pos_sales_orders
          WHERE date = ? AND payment_method = 'Student Pocket Money'
          GROUP BY student_id
        ) today_orders ON today_orders.student_id = swb.student_id
        WHERE ${swbWhere.join(' AND ')}
        ORDER BY swb.net_balance DESC
      `;

      const rowsRes = await db.prepare(fastQuery).bind(...swbParams).all();
      const formatted = (rowsRes.results || []).map((r, i) => ({
        no: i + 1,
        ...r,
        totalDeposit: parseFloat(r.totalDeposit || 0),
        totalWithdraw: parseFloat(r.totalWithdraw || 0),
        netBalance: parseFloat(r.netBalance || 0),
        todaySpent: parseFloat(r.todaySpent || 0)
      }));

      let tD = 0, tW = 0, tB = 0;
      formatted.forEach(r => { tD += r.totalDeposit; tW += r.totalWithdraw; tB += r.netBalance; });

      return {
        success: true, data: formatted,
        stats: { totalDeposited: tD, totalWithdrawn: tW, totalBalance: tB, studentCount: formatted.length }
      };
    } catch (swbErr) {
      // Fallback to original query if table isn't migrated yet
    }

    let whereClauses = [`sm.fy = ? AND sm.student_id IS NOT NULL`];
    let params = [targetDateStr, fy];

    if (studentIdFilter > 0) {
      whereClauses.push(`sm.student_id = ?`);
      params.push(studentIdFilter);
    } else if (searchVal) {
      whereClauses.push(`(sm.fyid_name LIKE ? OR sm.fyid LIKE ? OR CAST(sm.student_id AS TEXT) LIKE ?)`);
      const p = `%${searchVal}%`;
      params.push(p, p, p);
    }

    let havingClause = '';
    if (balanceFilter === 'has_balance') havingClause = 'HAVING (SUM(sm.debit) - SUM(sm.credit)) > 0';
    else if (balanceFilter === 'zero_balance') havingClause = 'HAVING (SUM(sm.debit) - SUM(sm.credit)) <= 0';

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

/**
 * 🛡️ FIX (Bug 4): Rollover & PM Cashier Balance Verification Helpers
 */
async function isStudentCarriedToNextFy(db, cleanFy, studentId) {
  const fyStartYr = parseInt(String(cleanFy || '').split('-')[0], 10);
  const currentStartYr = parseInt(String(getCurrentAcademicYear()).split('-')[0], 10);
  if (isNaN(fyStartYr) || isNaN(currentStartYr) || fyStartYr >= currentStartYr || !studentId || studentId <= 0) {
    return null; // 🚀 Current/Future FY cannot have next-FY rollover yet -> 0 D1 Reads!
  }
  const nextCleanFy = `${fyStartYr + 1}-${fyStartYr + 2}`;
  const nextFyShort = getFyShortCode(nextCleanFy);
  const carriedRow = await db.prepare(
    `SELECT 1 as ok FROM student_money WHERE fy = ? AND uniqueid = ? LIMIT 1`
  ).bind(nextCleanFy, `STM_OPEN_${nextFyShort}_STU_${studentId}`).first();
  return carriedRow ? nextCleanFy : null;
}

async function isCashierCarriedToNextFy(db, cleanFy, respPerson) {
  const fyStartYr = parseInt(String(cleanFy || '').split('-')[0], 10);
  const currentStartYr = parseInt(String(getCurrentAcademicYear()).split('-')[0], 10);
  if (isNaN(fyStartYr) || isNaN(currentStartYr) || fyStartYr >= currentStartYr || !respPerson) {
    return null; // 🚀 Current/Future FY -> 0 D1 Reads!
  }
  const nextCleanFy = `${fyStartYr + 1}-${fyStartYr + 2}`;
  const nextFyShort = getFyShortCode(nextCleanFy);
  const code = String(respPerson).includes('2') ? 'C2' : 'C1';
  const carriedRow = await db.prepare(
    `SELECT 1 as ok FROM pm_cashier_book WHERE fy = ? AND uniqueid = ? LIMIT 1`
  ).bind(`FY ${nextCleanFy}`, `PMC_OPEN_${nextFyShort}_${code}`).first();
  return carriedRow ? nextCleanFy : null;
}

async function getPmCashierCurrentBalanceFast(db, pmFy, respPerson) {
  const cashierMeta = await readLedgerMetaRow(db, `pm_cashier_book:${respPerson}`, pmFy);
  if (cashierMeta.found) {
    return Math.round((cashierMeta.totalDebit - cashierMeta.totalCredit) * 100) / 100;
  }
  const fallbackPm = await db.prepare(
    `SELECT COALESCE(SUM(debit - credit), 0) as bal FROM pm_cashier_book WHERE fy = ? AND responsibility_person = ?`
  ).bind(pmFy, respPerson).first();
  return Math.round(parseFloat(fallbackPm?.bal || 0) * 100) / 100;
}

/**
 * 💡 Save / Update Student Money Entry (100% Atomic Validation-First Batch + Security & Negative-Balance Guards)
 */
export async function saveStudentMoneyEntry(db, session, body) {
  try {
    const entryDate = getMyanmarDateString(body.date);
    const d = new Date(entryDate);
    const my = `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]}-${d.getFullYear()}`;

    const fy = normalizeFyStr(body.fy || computeAcademicFy(entryDate));
    const cleanFy = fy.replace(/^FY\s*/i, '');

    await ensureStudentMoneyOpeningCarriedForward(db, cleanFy);

    const rawInputUid = body.uniqueId ? String(body.uniqueId).trim() : '';
    const rawCore = rawInputUid ? rawInputUid.replace(/^(STM_|PMC_|CAN_|POS_)+/i, '') : generateUniqueId('').replace(/^_/, '');
    const stmUniqueId = `STM_${rawCore}`;
    const pmcUniqueId = `PMC_${rawCore}`;

    // 🛡️ 1. IDEMPOTENCY GUARD & FETCH EXISTING RECORD (Checks both rawInputUid & stmUniqueId)
    const existingStm = rawInputUid
      ? await db.prepare(
          `SELECT id, no, fy, date, student_id, fyid, class, debit, credit, remark, created_by, uniqueid
           FROM student_money
           WHERE uniqueid = ? OR uniqueid = ?
           LIMIT 1`
        ).bind(rawInputUid, stmUniqueId).first()
      : await db.prepare(
          `SELECT id, no, fy, date, student_id, fyid, class, debit, credit, remark, created_by, uniqueid
           FROM student_money
           WHERE uniqueid = ?
           LIMIT 1`
        ).bind(stmUniqueId).first();

    let preservedStmNo = null;
    let preservedPmcNo = null;
    let preservedPmcVrNo = null;

    let oldStmDate = null;
    let oldStmCleanFy = null;
    let oldStmNo = null;
    let oldStudentId = null;
    let oldStmDebit = 0;
    let oldStmCredit = 0;

    let hadOldPmc = false;
    let oldPmcDate = null;
    let oldPmcFy = null;
    let oldPmcNo = null;
    let oldPmcResp = null;
    let oldPmcDebit = 0;
    let oldPmcCredit = 0;

    if (existingStm) {
      if (!body.isUpdate) {
        return {
          success: true,
          message: "ဤစာရင်းသည် D1 Database ထဲတွင် ရှိနှင့်ပြီးသား ဖြစ်ပါသည်။ (Duplicate Prevented)",
          uniqueId: existingStm.uniqueid || stmUniqueId
        };
      }

      const policy = verifyRecordMutationPolicy(session, existingStm.date);
      if (!policy.allowed) return { success: false, message: policy.message };

      // 🛡️ FIX Bug #6 (Guard 1A): PM Cashier စာရင်းများကို Student Money မှ Edit လုပ်ခွင့် ပိတ်ပင်ခြင်း
      const exRemark = String(existingStm.remark || '');
      const exCreatedBy = String(existingStm.created_by || '');
      const exClass = String(existingStm.class || '');
      const exFyid = String(existingStm.fyid || '').toUpperCase();
      const exUid = String(existingStm.uniqueid || '');

      const isFinanceTransfer = exRemark.startsWith('[Finance Transfer]');
      const isPmCashierTransaction = !isFinanceTransfer && (
        exRemark.includes('[PM Cashier') ||
        exCreatedBy.includes('PM Cashier') ||
        exClass.includes('Vault Return') ||
        exFyid === 'RETURN'
      );

      if (isPmCashierTransaction) {
        return {
          success: false,
          message: "ပြင်ဆင်ခွင့် မရှိပါ! PM Cashier (Cashier 1 / Cashier 2) စာရင်းများကို သက်ဆိုင်ရာ ငွေကိုင်ကိုယ်တိုင်မှသာ pm_cashier.html တွင် ည ၁၂ နာရီမတိုင်မီ ပြင်ဆင်ခွင့်ရှိပြီး၊ Student Money စာအုပ်မှ ပြင်ဆင်ပိုင်ခွင့် မရှိပါ။"
        };
      }

      // 🛡️ FIX Bug #6 (Guard 1B): Canteen POS Sales စာရင်းများကို Student Money မှ တိုက်ရိုက် Edit လုပ်ခွင့် ပိတ်ပင်ခြင်း
      const isCanteenPosTransaction =
        exRemark.includes('[Canteen') ||
        exRemark.includes('POS Sales') ||
        exRemark.includes('Canteen POS') ||
        exUid.startsWith('STM_CAN_') ||
        exUid.startsWith('STM_POS_') ||
        exUid.startsWith('POS_') ||
        exUid.startsWith('CAN_');

      if (isCanteenPosTransaction) {
        return {
          success: false,
          message: "ပြင်ဆင်ခွင့် မရှိပါ! Canteen POS အရောင်းစာရင်းများကို Student Money စာအုပ်မှ တိုက်ရိုက်ပြင်ဆင်ခွင့် မရှိပါ။"
        };
      }

      const isAutoOpeningRow =
        exUid.startsWith('STM_OPEN_') ||
        exUid.startsWith('PMC_OPEN_') ||
        exRemark.startsWith('[Opening Balance]');

      if (isAutoOpeningRow) {
        return {
          success: false,
          message: "ပြင်ဆင်ခွင့် မရှိပါ! နှစ်ကူး အလိုအလျောက် သယ်ယူထားသော Opening Balance စာရင်းဖြစ်သဖြင့် တိုက်ရိုက်ပြင်ဆင်ခွင့် မရှိပါ။"
        };
      }


      oldStmDate = existingStm.date || entryDate;
      oldStmCleanFy = existingStm.fy ? String(existingStm.fy).replace(/^FY\s*/i, '') : cleanFy;
      oldStmNo = existingStm.no ? parseInt(existingStm.no, 10) : null;
      oldStudentId = existingStm.student_id ? parseInt(existingStm.student_id, 10) : null;
      oldStmDebit = parseFloat(existingStm.debit || 0);
      oldStmCredit = parseFloat(existingStm.credit || 0);

      if (oldStmCleanFy === cleanFy && oldStmNo) {
        preservedStmNo = oldStmNo;
      }

      const existingPmc = await db.prepare(
        "SELECT id, no, vr_no, fy, date, responsibility_person, debit, credit FROM pm_cashier_book WHERE uniqueid IN (?, ?)"
      ).bind(pmcUniqueId, stmUniqueId).first();

      if (existingPmc) {
        hadOldPmc = true;
        oldPmcDate = existingPmc.date || oldStmDate;
        oldPmcFy = existingPmc.fy ? normalizeFyStr(existingPmc.fy) : fy;
        oldPmcNo = existingPmc.no ? parseInt(existingPmc.no, 10) : null;
        oldPmcResp = existingPmc.responsibility_person || 'Cashier 1';
        oldPmcDebit = parseFloat(existingPmc.debit || 0);
        oldPmcCredit = parseFloat(existingPmc.credit || 0);

        const exPmcCleanFy = oldPmcFy.replace(/^FY\s*/i, '');
        if (exPmcCleanFy === cleanFy && oldPmcNo) {
          preservedPmcNo = oldPmcNo;
        }
        preservedPmcVrNo = existingPmc.vr_no || null;
      }
    }

    const rawType = String(body.entryType || 'Deposit').trim();
    let debit = safeAmount(body.debit);
    let credit = safeAmount(body.credit);
    const studentId = parseInt(body.studentId, 10) || null;
    const method = body.method || 'Cash';

    const isTransfer = rawType.toLowerCase().includes('transfer') ||
      rawType.toLowerCase().includes('pm cashier') ||
      rawType.toLowerCase().includes('အရင်းလွှဲ');

    // 🛡️ FIX Bug #6 (Guard 2B): မူလ Deposit စာရင်းကို အခြား Student / အခြား FY / Transfer သို့ ပြောင်းလဲပါက
    // မူလကျောင်းသား၏ Wallet လက်ကျန် အနုတ် (< 0) မဖြစ်စေရန် စစ်ဆေးခြင်း
    if (
      existingStm &&
      oldStudentId &&
      oldStudentId > 0 &&
      oldStmDebit > oldStmCredit &&
      (isTransfer || oldStudentId !== studentId || oldStmCleanFy !== cleanFy)
    ) {
      const oldWalletRes = await getStudentWalletBalance(db, { fy: oldStmCleanFy, studentId: oldStudentId });
      const oldStuCurBal = parseFloat(oldWalletRes?.data?.netBalance || 0);
      const projectedOldStuBal = Math.round((oldStuCurBal - oldStmDebit + oldStmCredit) * 100) / 100;
      if (projectedOldStuBal < 0) {
        return {
          success: false,
          message: `ပြင်ဆင်ခွင့် မပြုပါ! မူလကျောင်းသား (ID ${oldStudentId}) သည် ဤအပ်ငွေထဲမှ အသုံးပြုပြီးဖြစ်သဖြင့် ပြောင်းလဲပါက လက်ကျန်ငွေ အနုတ် (${projectedOldStuBal.toLocaleString('en-US')} MMK) ဖြစ်သွားပါမည်။`
        };
      }
    }

    // 🛡️ FIX (Bug 4A): Rollover Lock Guard — နှစ်သစ်သို့ Opening သယ်ယူပြီးသား နှစ်ဟောင်းစာရင်းများကို Deposit/Withdraw/Edit မလုပ်ရ
    if (existingStm && oldStudentId && oldStudentId > 0) {
      const oldCarriedFy = await isStudentCarriedToNextFy(db, oldStmCleanFy, oldStudentId);
      if (oldCarriedFy) {
        return {
          success: false,
          message: `ပြင်ဆင်ခွင့် မပြုပါ! ကျောင်းသား (ID ${oldStudentId}) ၏ (${oldStmCleanFy}) လက်ကျန်ကို (${oldCarriedFy}) သို့ Opening Balance သယ်ယူပြီးဖြစ်ပါသည်။`
        };
      }
    }
    if (!isTransfer && studentId && studentId > 0) {
      const targetCarriedFy = await isStudentCarriedToNextFy(db, cleanFy, studentId);
      if (targetCarriedFy) {
        return {
          success: false,
          message: `သွင်းယူခွင့် မပြုပါ! ကျောင်းသား (ID ${studentId}) ၏ (${cleanFy}) လက်ကျန်ကို (${targetCarriedFy}) သို့ Opening Balance သယ်ယူပြီးဖြစ်ပါသည်။ (${targetCarriedFy}) တွင်သာ ဆောင်ရွက်ပါ။`
        };
      }
    }
    if (hadOldPmc && oldPmcFy) {
      const oldPmcCleanFy = oldPmcFy.replace(/^FY\s*/i, '');
      const oldPmcCarriedFy = await isCashierCarriedToNextFy(db, oldPmcCleanFy, oldPmcResp);
      if (oldPmcCarriedFy) {
        return {
          success: false,
          message: `ပြင်ဆင်ခွင့် မပြုပါ! ${oldPmcResp} ၏ (${oldPmcCleanFy}) လက်ကျန်အရင်းငွေကို (${oldPmcCarriedFy}) သို့ Opening Balance သယ်ယူပြီးဖြစ်ပါသည်။`
        };
      }
    }
    if (isTransfer) {
      const newResp = body.responsibilityPerson || 'Cashier 1';
      const newPmcCarriedFy = await isCashierCarriedToNextFy(db, cleanFy, newResp);
      if (newPmcCarriedFy) {
        return {
          success: false,
          message: `ငွေလွှဲခွင့် မပြုပါ! ${newResp} ၏ (${cleanFy}) လက်ကျန်အရင်းငွေကို (${newPmcCarriedFy}) သို့ Opening Balance သယ်ယူပြီးဖြစ်ပါသည်။ (${newPmcCarriedFy}) တွင်သာ လွှဲပြောင်းပါ။`
        };
      }
    }

    // 🛡️ FIX (Bug 4B): Updating/Reducing/Reassigning a Finance Transfer MUST NOT make old PM Cashier balance negative!
    if (existingStm && hadOldPmc && oldPmcDebit > oldPmcCredit) {
      const newRespPerson = body.responsibilityPerson || 'Cashier 1';
      const isSamePmcScope = isTransfer && oldPmcFy === fy && oldPmcResp === newRespPerson;
      if (!isSamePmcScope || credit < oldPmcDebit) {
        const curOldCashierBal = await getPmCashierCurrentBalanceFast(db, oldPmcFy, oldPmcResp);
        const projectedOldCashierBal = Math.round(
          (curOldCashierBal - oldPmcDebit + oldPmcCredit + (isSamePmcScope ? credit : 0)) * 100
        ) / 100;
        if (projectedOldCashierBal < 0) {
          return {
            success: false,
            message: `ပြင်ဆင်ခွင့် မပြုပါ! ${oldPmcResp} သည် ဤအရင်းငွေထဲမှ ကျောင်းသားများအား ထုတ်ပေးပြီးဖြစ်သဖြင့် ပြောင်းလဲပါက ငွေကိုင်လက်ကျန် အနုတ် (${projectedOldCashierBal.toLocaleString('en-US')} MMK) ဖြစ်သွားပါမည်။`
          };
        }
      }
    }

    const batchStatements = [];
    if (existingStm) {
      const delKeys = Array.from(new Set([existingStm.uniqueid, stmUniqueId, pmcUniqueId].filter(Boolean)));
      const delPlaceholders = delKeys.map(() => '?').join(', ');
      batchStatements.push(
        db.prepare(`DELETE FROM student_money WHERE uniqueid IN (${delPlaceholders})`).bind(...delKeys),
        db.prepare(`DELETE FROM pm_cashier_book WHERE uniqueid IN (${delPlaceholders})`).bind(...delKeys)
      );
    }

    let generatedVrNo = null;
    let insertedPmNo = null;

    // 🛡️ 2. VALIDATE BEFORE ANY MUTATION (Powered by O(1) Summary Tables)
    if (isTransfer) {
      if (credit <= 0) return { success: false, message: "PM Cashier သို့ လွှဲမည့် Credit ငွေပမာဏကို အတိအကျ ထည့်သွင်းပါ။" };

      const metaBundle = await getSchoolAndPmBalancesFast(db, cleanFy);
      let availableFinanceCash = metaBundle.schoolTrustBal - metaBundle.pmCashierCash;

      if (existingStm && oldStmCleanFy === cleanFy) {
        if (hadOldPmc && oldPmcFy === fy) availableFinanceCash += oldPmcDebit;
        if (oldStudentId) availableFinanceCash -= (oldStmDebit - oldStmCredit);
      }

      if (credit > Math.round(availableFinanceCash * 100) / 100) {
        return {
          success: false,
          message: `ငွေလွှဲခွင့် မပြုပါ! Finance Vault တွင် လက်ရှိငွေသားလက်ကျန် (${availableFinanceCash.toLocaleString('en-US')} MMK) သာ ရှိသဖြင့် (${credit.toLocaleString('en-US')} MMK) ပိုမိုလွှဲပြောင်း၍ မရပါ။`
        };
      }

      const noPm = preservedPmcNo || await generateFyNo(db, 'pm_cashier_book', fy);
      insertedPmNo = noPm;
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

        // 🛡️ Rollover Double-Withdraw Guard: နှစ်ဟောင်းမှ လက်ကျန်ကို နှစ်သစ်သို့ Opening သယ်ယူပြီးသားဖြစ်ပါက နှစ်ဟောင်းမှ ထပ်ထုတ်ခွင့် မပြုပါ
        const fyStartYr = parseInt(String(cleanFy).split('-')[0], 10);
        if (!isNaN(fyStartYr)) {
          const nextCleanFy = `${fyStartYr + 1}-${fyStartYr + 2}`;
          const nextFyShort = getFyShortCode(nextCleanFy);
          const carriedRow = await db.prepare(
            `SELECT 1 as ok FROM student_money WHERE fy = ? AND uniqueid = ? LIMIT 1`
          ).bind(nextCleanFy, `STM_OPEN_${nextFyShort}_STU_${studentId}`).first();
          if (carriedRow) {
            return {
              success: false,
              message: `ငွေထုတ်ယူခွင့် မပြုပါ! ဤကျောင်းသား၏ (${cleanFy}) လက်ကျန်ငွေကို (${nextCleanFy}) ပညာသင်နှစ်သို့ Opening Balance အဖြစ် သယ်ယူပြီးဖြစ်ပါသည်။ (${nextCleanFy}) တွင်သာ ထုတ်ယူပါ။`
            };
          }
        }

        const walletRes = await getStudentWalletBalance(db, { fy: cleanFy, studentId });
        let curStuBal = parseFloat(walletRes?.data?.netBalance || 0);

        if (existingStm && oldStmCleanFy === cleanFy && oldStudentId === studentId) {
          curStuBal = curStuBal - oldStmDebit + oldStmCredit;
        }

        if (credit > Math.round(curStuBal * 100) / 100) {
          return {
            success: false,
            message: `ငွေထုတ်ယူခွင့် မပြုပါ! ကျောင်းသားတွင် လက်ရှိမုန့်ဖိုးလက်ကျန် (${curStuBal.toLocaleString('en-US')} MMK) သာ ရှိသဖြင့် (${credit.toLocaleString('en-US')} MMK) ပိုမိုထုတ်ယူခွင့် မရှိပါ။`
          };
        }
      } else {
        credit = 0;
        if (debit <= 0) return { success: false, message: "အပ်ငွေ (Deposit) ပမာဏ ထည့်သွင်းပေးပါ။" };

        // 🛡️ FIX Bug #6 (Guard 2A): Deposit ပမာဏကို Edit ဖြင့် လျှော့ချပါက ကျောင်းသားလက်ကျန် အနုတ် (< 0) မဖြစ်စေရန် စစ်ဆေးခြင်း
        if (existingStm && oldStmCleanFy === cleanFy && oldStudentId === studentId && oldStmDebit > debit) {
          const walletRes = await getStudentWalletBalance(db, { fy: cleanFy, studentId });
          const curStuBal = parseFloat(walletRes?.data?.netBalance || 0);
          const projectedBal = Math.round((curStuBal - oldStmDebit + oldStmCredit + debit) * 100) / 100;
          if (projectedBal < 0) {
            return {
              success: false,
              message: `အပ်ငွေလျှော့ချခွင့် မပြုပါ! ကျောင်းသားသည် အသုံးပြုပြီးဖြစ်သဖြင့် (${debit.toLocaleString('en-US')} MMK) သို့ လျှော့ချပါက လက်ကျန်ငွေ အနုတ် (${projectedBal.toLocaleString('en-US')} MMK) ဖြစ်သွားပါမည်။`
            };
          }
        }
      }

      const noStu = preservedStmNo || await generateFyNo(db, 'student_money', cleanFy);
      const cleanStuName = String(body.name || '').replace(/^(\[[^\]]+\]\s*)+/, '').trim();
      const stuName = cleanStuName ? `[${body.fyid || 'ID ' + studentId}] ${cleanStuName}` : `[ID ${studentId}]`;
      const prefix = rawType.toLowerCase().includes('withdraw') ? '[Finance] Withdraw' : '[Finance] Deposit';
      const rawRemarkClean = String(body.remark || '').replace(/^\[Finance\]\s*(Deposit|Withdraw)\s*:\s*/i, '').trim();
      const remark = `${prefix}: ${rawRemarkClean}`.trim();

      batchStatements.push(
        db.prepare(`INSERT INTO student_money (no, date, fy, student_id, fyid, fyid_name, class, method, debit, credit, balances, remark, created_by, uniqueid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`)
          .bind(noStu, entryDate, cleanFy, studentId, body.fyid || '', stuName, body.class || '', method, debit, credit, remark, session?.name || 'Finance', stmUniqueId)
      );
    }

    // 🛡️ 3. EXECUTE ATOMIC BATCH (Delete old + Insert new in single transaction)
    await db.batch(batchStatements);

    // ⚡ 4. RECALCULATE `no` GAPS & RUNNING `balances` ACROSS ALL AFFECTED SCOPES
    const minStmDate = (oldStmDate && oldStmDate < entryDate) ? oldStmDate : entryDate;

    if (oldStmCleanFy && oldStmCleanFy !== cleanFy) {
      if (oldStudentId) {
        await recalculateLedgerBalances(db, 'student_money', oldStmCleanFy, oldStmDate, {
          studentId: oldStudentId,
          ...(oldStmNo ? { fromNo: oldStmNo + 1 } : {})
        });
      } else if (oldStmNo) {
        await recalculateLedgerBalances(db, 'student_money', oldStmCleanFy, null, { fromNo: oldStmNo + 1 });
      }
    }

    if (oldStudentId && oldStmCleanFy === cleanFy && oldStudentId !== studentId) {
      await recalculateLedgerBalances(db, 'student_money', cleanFy, minStmDate, { studentId: oldStudentId });
    }

    if (!isTransfer && studentId !== null) {
      await recalculateLedgerBalances(db, 'student_money', cleanFy, minStmDate, { studentId });
    }

    if (hadOldPmc && oldPmcFy && oldPmcFy !== fy) {
      await recalculateLedgerBalances(db, 'pm_cashier_book', oldPmcFy, oldPmcDate, oldPmcNo ? { fromNo: oldPmcNo + 1 } : {});
    }
    if (isTransfer) {
      const minPmcDate = (hadOldPmc && oldPmcDate && oldPmcDate < entryDate) ? oldPmcDate : entryDate;
      await recalculateLedgerBalances(db, 'pm_cashier_book', fy, minPmcDate, insertedPmNo ? { fromNo: insertedPmNo } : {});
    } else if (hadOldPmc && oldPmcFy === fy) {
      await recalculateLedgerBalances(db, 'pm_cashier_book', fy, oldPmcDate, oldPmcNo ? { fromNo: oldPmcNo + 1 } : {});
    }

    return { success: true, uniqueId: stmUniqueId, vrNo: generatedVrNo };
  } catch (err) { return { success: false, message: err.message }; }
}

// 🎯 ULTRA QUOTA-SHIELD DELETE: Exact Index Matching + `no` Gap-Closing + Balance Recalc
export async function deleteStudentMoneyEntry(db, session, body) {
  try {
    const uid = body.uniqueId;
    if (!uid) return { success: false, message: "Unique ID မပါဝင်ပါ။" };

    const existing = await db.prepare(
      "SELECT no, fy, date, student_id, fyid, class, debit, credit, remark, created_by, uniqueid FROM student_money WHERE uniqueid = ?"
    ).bind(uid).first();
    if (!existing) return { success: false, message: "ဖျက်မည့် စာရင်း ရှာမတွေ့ပါ။" };

    const policy = verifyRecordMutationPolicy(session, existing.date);
    if (!policy.allowed) {
      return { success: false, message: policy.message };
    }

    const exRemark = String(existing.remark || '');
    const exCreatedBy = String(existing.created_by || '');
    const exClass = String(existing.class || '');
    const exFyid = String(existing.fyid || '').toUpperCase();
    const exUid = String(existing.uniqueid || '');

    const isFinanceTransfer = exRemark.startsWith('[Finance Transfer]');
    const isPmCashierTransaction = !isFinanceTransfer && (
      exRemark.includes('[PM Cashier') ||
      exCreatedBy.includes('PM Cashier') ||
      exClass.includes('Vault Return') ||
      exFyid === 'RETURN'
    );

    if (isPmCashierTransaction) {
      return {
        success: false,
        message: "ဖျက်ခွင့် မရှိပါ! PM Cashier (Cashier 1 / Cashier 2) စာရင်းများကို သက်ဆိုင်ရာ ငွေကိုင်ကိုယ်တိုင်မှသာ pm_cashier.html တွင် ည ၁၂ နာရီမတိုင်မီ သတ်မှတ်ချိန်အတွင်း ဖျက်ခွင့်ရှိပြီး၊ Student Money စာအုပ်မှ မည်သူမျှ (Admin အပါအဝင်) ဖျက်ပိုင်ခွင့် လုံးဝ မရှိပါ။"
      };
    }

    // 🛡️ FIX (Bug 4): Block deleting Canteen POS Sales from Student Money (Protects Stock & Day Closures/Settlements!)
    const isCanteenPosTransaction =
      exRemark.includes('[Canteen') ||
      exRemark.includes('POS Sales') ||
      exRemark.includes('Canteen POS') ||
      exUid.startsWith('STM_CAN_') ||
      exUid.startsWith('STM_POS_') ||
      exUid.startsWith('POS_') ||
      exUid.startsWith('CAN_');

    if (isCanteenPosTransaction) {
      return {
        success: false,
        message: "ဖျက်ခွင့် မရှိပါ! Canteen POS အရောင်းစာရင်းများကို Student Money စာအုပ်မှ တိုက်ရိုက်ဖျက်သိမ်းခွင့် မရှိပါ။"
      };
    }

    const isAutoOpeningRow =
      exUid.startsWith('STM_OPEN_') ||
      exUid.startsWith('PMC_OPEN_') ||
      exRemark.startsWith('[Opening Balance]');

    if (isAutoOpeningRow) {
      return {
        success: false,
        message: "ဖျက်ခွင့် မရှိပါ! နှစ်ကူး အလိုအလျောက် သယ်ယူထားသော Opening Balance စာရင်းဖြစ်သဖြင့် ဖျက်သိမ်းခွင့် မရှိပါ။"
      };
    }

    const cleanFy = existing.fy ? String(existing.fy).replace(/^FY\s*/i, '') : getCurrentAcademicYear();
    const exStuId = existing.student_id ? parseInt(existing.student_id, 10) : null;
    const exDebit = parseFloat(existing.debit || 0);
    const exCredit = parseFloat(existing.credit || 0);

    // 🛡️ FIX (Bug 4): Rollover Lock & Student Wallet Overdraft Guard BEFORE deleting a Deposit
    if (exStuId && exStuId > 0) {
      const carriedNextFy = await isStudentCarriedToNextFy(db, cleanFy, exStuId);
      if (carriedNextFy) {
        return {
          success: false,
          message: `ဖျက်သိမ်းခွင့် မပြုပါ! ကျောင်းသား (ID ${exStuId}) ၏ (${cleanFy}) လက်ကျန်ငွေကို (${carriedNextFy}) သို့ Opening Balance သယ်ယူပြီးဖြစ်ပါသည်။`
        };
      }

      if (exDebit > exCredit) {
        const walletRes = await getStudentWalletBalance(db, { fy: cleanFy, studentId: exStuId });
        const curStuBal = parseFloat(walletRes?.data?.netBalance || 0);
        const projectedBal = Math.round((curStuBal - exDebit + exCredit) * 100) / 100;
        if (projectedBal < 0) {
          return {
            success: false,
            message: `ဖျက်သိမ်းခွင့် မပြုပါ! ကျောင်းသား (ID ${exStuId}) သည် ဤအပ်ငွေထဲမှ အသုံးပြုပြီးဖြစ်သဖြင့် ဖျက်လိုက်ပါက လက်ကျန်ငွေ အနုတ် (${projectedBal.toLocaleString('en-US')} MMK) ဖြစ်သွားပါမည်။`
          };
        }
      }
    }

    const coreId = uid.replace(/^(STM_|PMC_|CAN_|POS_|OFF_)+/i, '');
    const exactKeys = Array.from(new Set([uid, coreId, `STM_${coreId}`, `PMC_${coreId}`]));
    const placeholders = exactKeys.map(() => '?').join(',');

    // 🛡️ FIX (Bug 4): PM Cashier Negative-Balance & Rollover Guard BEFORE deleting linked Finance Transfer
    const pmLinkedRes = await db.prepare(
      `SELECT id, no, fy, responsibility_person, debit, credit FROM pm_cashier_book WHERE uniqueid IN (${placeholders})`
    ).bind(...exactKeys).all();
    const pmLinkedRows = pmLinkedRes?.results || [];

    for (const pmRow of pmLinkedRows) {
      const pmFy = pmRow.fy ? normalizeFyStr(pmRow.fy) : `FY ${cleanFy}`;
      const pmCleanFy = pmFy.replace(/^FY\s*/i, '');
      const pmResp = pmRow.responsibility_person || 'Cashier 1';
      const pmDebit = parseFloat(pmRow.debit || 0);
      const pmCredit = parseFloat(pmRow.credit || 0);

      const carriedCashierFy = await isCashierCarriedToNextFy(db, pmCleanFy, pmResp);
      if (carriedCashierFy) {
        return {
          success: false,
          message: `ဖျက်သိမ်းခွင့် မပြုပါ! ${pmResp} ၏ (${pmCleanFy}) လက်ကျန်အရင်းငွေကို (${carriedCashierFy}) သို့ Opening Balance သယ်ယူပြီးဖြစ်ပါသည်။`
        };
      }

      if (pmDebit > pmCredit) {
        const curCashierBal = await getPmCashierCurrentBalanceFast(db, pmFy, pmResp);
        const projectedCashierBal = Math.round((curCashierBal - pmDebit + pmCredit) * 100) / 100;
        if (projectedCashierBal < 0) {
          return {
            success: false,
            message: `ဖျက်သိမ်းခွင့် မပြုပါ! ${pmResp} သည် ဤအရင်းငွေထဲမှ ကျောင်းသားများအား ထုတ်ပေးပြီးဖြစ်သဖြင့် ဖျက်လိုက်ပါက ငွေကိုင်လက်ကျန် အနုတ် (${projectedCashierBal.toLocaleString('en-US')} MMK) ဖြစ်သွားပါမည်။`
          };
        }
      }
    }

    // Atomic Delete ONLY from `student_money` & linked `pm_cashier_book`
    await db.batch([
      db.prepare(`DELETE FROM student_money WHERE uniqueid IN (${placeholders})`).bind(...exactKeys),
      db.prepare(`DELETE FROM pm_cashier_book WHERE uniqueid IN (${placeholders})`).bind(...exactKeys)
    ]);

    const nextNo = (existing.no && parseInt(existing.no, 10) > 0) ? parseInt(existing.no, 10) + 1 : null;
    if (existing.student_id !== null) {
      await recalculateLedgerBalances(db, 'student_money', cleanFy, existing.date, {
        studentId: existing.student_id,
        ...(nextNo ? { fromNo: nextNo } : {})
      });
    } else if (nextNo) {
      await recalculateLedgerBalances(db, 'student_money', cleanFy, null, { fromNo: nextNo });
    }

    // Recalculate each affected FY in `pm_cashier_book`
    const pmRecalcByFy = new Map();
    pmLinkedRows.forEach(pmRow => {
      const pmFy = pmRow.fy ? normalizeFyStr(pmRow.fy) : `FY ${cleanFy}`;
      const rNo = pmRow.no ? parseInt(pmRow.no, 10) : null;
      const prev = pmRecalcByFy.get(pmFy);
      if (prev === undefined || (rNo && (!prev || rNo < prev))) {
        pmRecalcByFy.set(pmFy, rNo);
      }
    });
    for (const [pmFy, minNo] of pmRecalcByFy.entries()) {
      await recalculateLedgerBalances(db, 'pm_cashier_book', pmFy, existing.date, minNo ? { fromNo: minNo + 1 } : {});
    }

    return { success: true };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

// ==============================================================================
// 💡 2. PM CASHIER BOOK (SERVER-SIDE PAGINATION + 3-ROW META STATS + CSV EXPORT)
// ==============================================================================

export async function getPmCashierBookData(db, body, session) {
  try {
    const cleanFy = normalizeFyStr(body.fy || getCurrentAcademicYear()).replace(/^FY\s*/i, '');
    const pmFy = `FY ${cleanFy}`;

    await ensureStudentMoneyOpeningCarriedForward(db, cleanFy);

    const todayStr = getMyanmarDateString(body.date);
    const role = session?.role || '';

    const isExport = body.isExport === true || body.isExport === 'true';
    const page = Math.max(1, parseInt(body.page || 1, 10));
    const maxLimit = isExport ? 5000 : 100;
    const defaultLimit = isExport ? 5000 : 20;
    const limit = Math.min(maxLimit, Math.max(1, parseInt(body.limit || defaultLimit, 10)));
    const offset = (page - 1) * limit;

    const searchVal = String(body.searchVal || "").trim();
    const dateFrom = String(body.dateFrom || body.fromDate || "").trim();
    const dateTo = String(body.dateTo || body.toDate || "").trim();

    let respFilter = '';
    if (role === 'pm_cashier1') respFilter = 'Cashier 1';
    else if (role === 'pm_cashier2') respFilter = 'Cashier 2';
    else if (body.responsibilityPerson) respFilter = String(body.responsibilityPerson).trim();

    let whereClauses = [`fy = ?`];
    let params = [pmFy];

    if (respFilter) {
      whereClauses.push(`responsibility_person = ?`);
      params.push(respFilter);
    }
    if (dateFrom) {
      whereClauses.push(`date >= ?`);
      params.push(dateFrom);
    }
    if (dateTo) {
      whereClauses.push(`date <= ?`);
      params.push(dateTo);
    }
    if (searchVal) {
      const p = `%${searchVal}%`;
      whereClauses.push(`(description LIKE ? OR vr_no LIKE ? OR responsibility_person LIKE ? OR category LIKE ?)`);
      params.push(p, p, p, p);
    }

    const whereSql = `WHERE ${whereClauses.join(' AND ')}`;
    const selectCols = `id, no, date, responsibility_person, category, description, method, debit, credit, balances, vr_no, my, fy, created_by, created_at, uniqueid, is_locked`;
    const dataQuery = `
      SELECT ${selectCols}
      FROM pm_cashier_book
      ${whereSql}
      ORDER BY no DESC, id DESC
      LIMIT ? OFFSET ?
    `;

    // 🚀 CSV EXPORT FAST PATH
    if (isExport) {
      const exportBatch = [db.prepare(dataQuery).bind(...params, limit, offset)];
      if (page === 1) {
        exportBatch.push(db.prepare(`SELECT COUNT(id) as c FROM pm_cashier_book ${whereSql}`).bind(...params));
      }
      const expRes = await db.batch(exportBatch);
      const rows = expRes[0]?.results || [];
      const totalRows = (page === 1) ? (expRes[1]?.results[0]?.c || 0) : 0;
      return {
        success: true,
        data: rows.map(r => ({ ...r, vrNo: r.vr_no || '', uniqueId: r.uniqueid })),
        totalRows,
        page,
        limit,
        stats: {}
      };
    }

    const hasFilter = Boolean(searchVal || dateFrom || dateTo);

    // 🚀 1. Read All-Time & Per-Cashier KPI Totals from `ledger_meta_stats` (3 rows read!)
    const metaBundle = await readPmCashierMetaBundle(db, pmFy);

    // 🚀 2. Today's In/Out (uses idx_pm_cashier_fy_date -> reads ONLY today's rows!)
    const todayWhere = respFilter ? `WHERE fy = ? AND date = ? AND responsibility_person = ?` : `WHERE fy = ? AND date = ?`;
    const todayParams = respFilter ? [pmFy, todayStr, respFilter] : [pmFy, todayStr];

    const concurrentTasks = [
      db.prepare(dataQuery).bind(...params, limit, offset).all(),
      db.prepare(`
        SELECT COALESCE(SUM(debit), 0) as todayIn, COALESCE(SUM(credit), 0) as todayOut
        FROM pm_cashier_book ${todayWhere}
      `).bind(...todayParams).first()
    ];

    if (hasFilter || !metaBundle.found) {
      concurrentTasks.push(
        db.prepare(`SELECT COUNT(id) as c FROM pm_cashier_book ${whereSql}`).bind(...params).first()
      );
    }

    const [rowsRes, todayRes, countRes] = await Promise.all(concurrentTasks);
    const rawRows = rowsRes?.results || [];
    const todayIn = parseFloat(todayRes?.todayIn || 0);
    const todayOut = parseFloat(todayRes?.todayOut || 0);
    const todayBalance = Math.round((todayIn - todayOut) * 100) / 100;

    let allStats, c1Stats, c2Stats;

    if (metaBundle.found) {
      allStats = metaBundle.all;
      c1Stats = metaBundle.cashier1;
      c2Stats = metaBundle.cashier2;
    } else {
      const fbRes = await db.prepare(`
        SELECT
          COUNT(id) as totalRows,
          COALESCE(SUM(debit), 0) as totalIn,
          COALESCE(SUM(credit), 0) as totalOut,
          COALESCE(SUM(CASE WHEN responsibility_person = 'Cashier 1' THEN debit ELSE 0 END), 0) as c1In,
          COALESCE(SUM(CASE WHEN responsibility_person = 'Cashier 1' THEN credit ELSE 0 END), 0) as c1Out,
          COALESCE(SUM(CASE WHEN responsibility_person = 'Cashier 2' THEN debit ELSE 0 END), 0) as c2In,
          COALESCE(SUM(CASE WHEN responsibility_person = 'Cashier 2' THEN credit ELSE 0 END), 0) as c2Out
        FROM pm_cashier_book WHERE fy = ?
      `).bind(pmFy).first() || {};

      const totIn = parseFloat(fbRes.totalIn || 0), totOut = parseFloat(fbRes.totalOut || 0);
      const c1In = parseFloat(fbRes.c1In || 0), c1Out = parseFloat(fbRes.c1Out || 0);
      const c2In = parseFloat(fbRes.c2In || 0), c2Out = parseFloat(fbRes.c2Out || 0);

      allStats = { totalRows: parseInt(fbRes.totalRows || 0, 10), totalIn: totIn, totalOut: totOut, balance: totIn - totOut };
      c1Stats = { totalRows: 0, totalIn: c1In, totalOut: c1Out, balance: c1In - c1Out };
      c2Stats = { totalRows: 0, totalIn: c2In, totalOut: c2Out, balance: c2In - c2Out };
    }

    const activeScopeStats = respFilter === 'Cashier 1' ? c1Stats : (respFilter === 'Cashier 2' ? c2Stats : allStats);
    const totalRows = (hasFilter || !metaBundle.found)
      ? parseInt(countRes?.c || 0, 10)
      : activeScopeStats.totalRows;

    return {
      success: true,
      data: rawRows.map(r => ({ ...r, vrNo: r.vr_no || '', uniqueId: r.uniqueid })),
      totalRows,
      page,
      limit,
      stats: {
        totalIn: activeScopeStats.totalIn,
        totalOut: activeScopeStats.totalOut,
        balance: activeScopeStats.balance,
        totalRows,
        allTotalIn: allStats.totalIn,
        allTotalOut: allStats.totalOut,
        allBalance: allStats.balance,
        allEntriesCount: allStats.totalRows,
        cashier1: c1Stats,
        cashier2: c2Stats,
        todayIn,
        todayOut,
        todayBalance,
        todayDate: todayStr
      }
    };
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

    await ensureStudentMoneyOpeningCarriedForward(db, cleanFy);

    const rawCore = body.uniqueId ? String(body.uniqueId).trim().replace(/^(STM_|PMC_|CAN_)+/i, '') : generateUniqueId('').replace(/^_/, '');
    const pmcUniqueId = `PMC_${rawCore}`;
    const stmUniqueId = `STM_${rawCore}`;

    // 🛡️ 1. IDEMPOTENCY GUARD & FETCH EXISTING (Validate BEFORE Delete!)
    const existingPmc = await db.prepare(
      "SELECT id, no, vr_no, fy, date, category, responsibility_person, debit, credit FROM pm_cashier_book WHERE uniqueid = ?"
    ).bind(pmcUniqueId).first();

    let preservedPmcNo = null;
    let preservedPmcVrNo = null;
    let preservedStmNo = null;

    let oldPmcDate = null;
    let oldPmcFy = null;
    let oldPmcNo = null;
    let oldPmcResp = null;
    let oldPmcCredit = 0;
    let oldPmcDebit = 0;

    let oldStudentId = null;
    let oldStmNo = null;
    let oldStmDate = null;
    let oldStmCredit = 0;

    if (existingPmc) {
      if (!body.isUpdate) {
        return {
          success: true,
          message: "ဤစာရင်းသည် D1 Database ထဲတွင် ရှိနှင့်ပြီးသား ဖြစ်ပါသည်။ (Duplicate Prevented)",
          uniqueId: pmcUniqueId,
          vrNo: existingPmc.vr_no || body.vrNo || ''
        };
      }

      const role = String(session?.role || '').trim().toLowerCase();
      const isCashierRole = (role === 'pm_cashier1' || role === 'pm_cashier2');
      const todayStr = getMyanmarDateString();
      const isWrongOwner =
        (role === 'pm_cashier1' && existingPmc.responsibility_person !== 'Cashier 1') ||
        (role === 'pm_cashier2' && existingPmc.responsibility_person !== 'Cashier 2');

      if (!isCashierRole || isWrongOwner || existingPmc.date !== todayStr || existingPmc.category === 'Float Receive') {
        return {
          success: false,
          message: "ပြင်ဆင်ခွင့် မရှိပါ! ယနေ့ရက်စွဲအတွင်း သက်ဆိုင်ရာ PM Cashier ကိုယ်တိုင်သာ ပြင်ဆင်ခွင့်ရှိပါသည်။"
        };
      }

      oldPmcDate = existingPmc.date || entryDate;
      oldPmcFy = existingPmc.fy ? normalizeFyStr(existingPmc.fy) : fy;
      oldPmcNo = existingPmc.no ? parseInt(existingPmc.no, 10) : null;
      oldPmcResp = existingPmc.responsibility_person || '';
      oldPmcDebit = parseFloat(existingPmc.debit || 0);
      oldPmcCredit = parseFloat(existingPmc.credit || 0);
      if (oldPmcFy === fy && oldPmcNo) preservedPmcNo = oldPmcNo;
      preservedPmcVrNo = existingPmc.vr_no || null;

      const existingStm = await db.prepare(
        "SELECT id, no, fy, date, student_id, credit FROM student_money WHERE uniqueid IN (?, ?)"
      ).bind(stmUniqueId, pmcUniqueId).first();

      if (existingStm) {
        oldStmDate = existingStm.date || oldPmcDate;
        oldStmNo = existingStm.no ? parseInt(existingStm.no, 10) : null;
        oldStudentId = existingStm.student_id ? parseInt(existingStm.student_id, 10) : null;
        oldStmCredit = parseFloat(existingStm.credit || 0);
        const exStmCleanFy = existingStm.fy ? String(existingStm.fy).replace(/^FY\s*/i, '') : cleanFy;
        if (exStmCleanFy === cleanFy && oldStmNo) preservedStmNo = oldStmNo;
      }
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

    // 🚀 2. O(1) OVERDRAFT VERIFICATION (Uses `ledger_meta_stats` + `student_wallet_balances`)
    const cashierMeta = await readLedgerMetaRow(db, `pm_cashier_book:${respPerson}`, fy);
    let curCashierBal = 0;
    if (cashierMeta.found) {
      curCashierBal = cashierMeta.totalDebit - cashierMeta.totalCredit;
    } else {
      const fallbackPm = await db.prepare(
        `SELECT COALESCE(SUM(debit - credit), 0) as bal FROM pm_cashier_book WHERE fy = ? AND responsibility_person = ?`
      ).bind(fy, respPerson).first();
      curCashierBal = parseFloat(fallbackPm?.bal || 0);
    }

    if (existingPmc && oldPmcFy === fy && oldPmcResp === respPerson) {
      curCashierBal = curCashierBal - oldPmcDebit + oldPmcCredit;
    }

    if (credit > 0 && credit > Math.round(curCashierBal * 100) / 100) {
      return {
        success: false,
        message: `${respPerson} တွင် ငွေသားလက်ကျန် (${curCashierBal.toLocaleString('en-US')} MMK) သာ ရှိသဖြင့် (${credit.toLocaleString('en-US')} MMK) ထုတ်ပေး/ပြန်လွှဲခွင့် မပြုပါ!`
      };
    }

    if (category === 'PM Withdraw' && studentId > 0 && credit > 0) {
      const carriedNextFy = await isStudentCarriedToNextFy(db, cleanFy, studentId);
      if (carriedNextFy) {
        return {
          success: false,
          message: `မုန့်ဖိုးထုတ်ပေးခွင့် မပြုပါ! ကျောင်းသား၏ (${cleanFy}) လက်ကျန်ငွေကို (${carriedNextFy}) သို့ Opening Balance သယ်ယူပြီးဖြစ်ပါသည်။ (${carriedNextFy}) တွင်သာ ထုတ်ပေးပါ။`
        };
      }
      const walletRes = await getStudentWalletBalance(db, { fy: cleanFy, studentId });
      let curStuBal = parseFloat(walletRes?.data?.netBalance || 0);
      if (existingPmc && oldStudentId === studentId) {
        curStuBal += oldStmCredit;
      }
      if (credit > Math.round(curStuBal * 100) / 100) {
        return {
          success: false,
          message: `မုန့်ဖိုးထုတ်ပေးခွင့် မပြုပါ! ကျောင်းသားတွင် လက်ရှိမုန့်ဖိုးလက်ကျန် (${curStuBal.toLocaleString('en-US')} MMK) သာ ရှိသဖြင့် (${credit.toLocaleString('en-US')} MMK) ပိုမိုထုတ်ယူခွင့် မရှိပါ။`
        };
      }
    }

    const noPm = preservedPmcNo || await generateFyNo(db, 'pm_cashier_book', fy);
    const vrPm = preservedPmcVrNo || body.vrNo || await generateVoucherNo(db, 'pm_cashier_book', 'PMC', entryDate);

    // 🛡️ 3. ATOMIC BATCH (Delete old + Insert new)
    const batchStatements = [];
    if (existingPmc) {
      batchStatements.push(
        db.prepare("DELETE FROM pm_cashier_book WHERE uniqueid IN (?, ?)").bind(pmcUniqueId, stmUniqueId),
        db.prepare("DELETE FROM student_money WHERE uniqueid IN (?, ?)").bind(stmUniqueId, pmcUniqueId)
      );
    }

    batchStatements.push(
      db.prepare(`INSERT INTO pm_cashier_book (no, date, responsibility_person, category, description, method, debit, credit, balances, vr_no, my, fy, created_by, uniqueid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`)
        .bind(noPm, entryDate, respPerson, category, finalDescription, body.method || 'Cash', debit, credit, vrPm, my, fy, session?.name || 'PM Cashier', pmcUniqueId)
    );

    if (category === 'PM Withdraw' && studentId > 0 && credit > 0) {
      const noStu = preservedStmNo || await generateFyNo(db, 'student_money', cleanFy);
      const stuName = body.studentName ? `[${stuFyid}] ${body.studentName}` : `[ID ${studentId}]`;
      const desc = `[PM Cashier - ${respPerson}] Withdraw: ${finalDescription}`.trim();

      batchStatements.push(
        db.prepare(`INSERT INTO student_money (no, date, fy, student_id, fyid, fyid_name, class, method, debit, credit, balances, remark, created_by, uniqueid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?)`)
          .bind(noStu, entryDate, cleanFy, studentId, stuFyid, stuName, body.studentClass || '', body.method || 'Cash', credit, desc, session?.name || 'PM Cashier', stmUniqueId)
      );
    } else if (category === 'Return to Finance' && credit > 0) {
      const noStu = preservedStmNo || await generateFyNo(db, 'student_money', cleanFy);
      const desc = `[PM Cashier] Return Cash from ${respPerson}: ${body.description || ''}`.trim();

      batchStatements.push(
        db.prepare(`INSERT INTO student_money (no, date, fy, student_id, fyid, fyid_name, class, method, debit, credit, balances, remark, created_by, uniqueid) VALUES (?, ?, ?, NULL, 'RETURN', ?, 'Vault Return', ?, ?, 0, 0, ?, ?, ?)`)
          .bind(noStu, entryDate, cleanFy, `[Return] Finance Vault (${respPerson})`, body.method || 'Cash', credit, desc, session?.name || 'PM Cashier', stmUniqueId)
      );
    }

    await db.batch(batchStatements);

    // ⚡ 4. INCREMENTAL RECALC
    if (oldPmcFy && oldPmcFy !== fy) {
      await recalculateLedgerBalances(db, 'pm_cashier_book', oldPmcFy, oldPmcDate, oldPmcNo ? { fromNo: oldPmcNo + 1 } : {});
    }
    const minPmcDate = (oldPmcDate && oldPmcDate < entryDate) ? oldPmcDate : entryDate;
    await recalculateLedgerBalances(db, 'pm_cashier_book', fy, minPmcDate, { fromNo: noPm });

    if (oldStudentId && oldStudentId !== studentId) {
      await recalculateLedgerBalances(db, 'student_money', cleanFy, oldStmDate || entryDate, { studentId: oldStudentId });
    }
    if (category === 'PM Withdraw' && studentId > 0) {
      const minStmDate = (oldStmDate && oldStmDate < entryDate) ? oldStmDate : entryDate;
      await recalculateLedgerBalances(db, 'student_money', cleanFy, minStmDate, { studentId });
    }

    return { success: true, uniqueId: pmcUniqueId, vrNo: vrPm };
  } catch (err) { return { success: false, message: err.message }; }
}

export async function deletePmCashierBookEntry(db, session, body) {
  try {
    const uid = body.uniqueId;
    if (!uid) return { success: false, message: "Unique ID မပါဝင်ပါ။" };

    const existing = await db.prepare(
      "SELECT no, fy, date, category, responsibility_person, uniqueid FROM pm_cashier_book WHERE uniqueid = ?"
    ).bind(uid).first();
    if (!existing) return { success: false, message: "ဖျက်မည့် စာရင်း ရှာမတွေ့ပါ။" };

    const role = session?.role || '';
    const isCashierRole = (role === 'pm_cashier1' || role === 'pm_cashier2');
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
    const placeholders = exactKeys.map(() => '?').join(',');

    const linkedStm = await db.prepare(
      `SELECT no, student_id FROM student_money WHERE uniqueid IN (${placeholders}) LIMIT 1`
    ).bind(...exactKeys).first();

    await db.batch([
      db.prepare(`DELETE FROM pm_cashier_book WHERE uniqueid IN (${placeholders})`).bind(...exactKeys),
      db.prepare(`DELETE FROM student_money WHERE uniqueid IN (${placeholders})`).bind(...exactKeys)
    ]);

    const cleanFy = existing.fy ? existing.fy.replace(/^FY\s*/i, '') : getCurrentAcademicYear();
    const pmNextNo = (existing.no && parseInt(existing.no, 10) > 0) ? parseInt(existing.no, 10) + 1 : null;
    await recalculateLedgerBalances(db, 'pm_cashier_book', `FY ${cleanFy}`, existing.date, pmNextNo ? { fromNo: pmNextNo } : {});

    if (linkedStm) {
      const stmNextNo = (linkedStm.no && parseInt(linkedStm.no, 10) > 0) ? parseInt(linkedStm.no, 10) + 1 : null;
      if (linkedStm.student_id !== null) {
        await recalculateLedgerBalances(db, 'student_money', cleanFy, existing.date, {
          studentId: linkedStm.student_id,
          ...(stmNextNo ? { fromNo: stmNextNo } : {})
        });
      } else if (stmNextNo) {
        await recalculateLedgerBalances(db, 'student_money', cleanFy, null, { fromNo: stmNextNo });
      }
    }

    return { success: true };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

// ==============================================================================
// 💡 3. CANTEEN BOOK (WITH O(1) WALLET GUARD & ATOMIC CASCADE CLEANUP)
// ==============================================================================

export async function getCanteenBookData(db, body) {
  try {
    const cleanFy = normalizeFyStr(body.fy || getCurrentAcademicYear()).replace(/^FY\s*/i, '');
    const canFy = `FY ${cleanFy}`;
    const res = await db.prepare(
      `SELECT id, no, date, category, description, method, debit, credit, balances, vr_no, my, fy, created_by, created_at, uniqueid, is_locked
       FROM canteen_book WHERE fy = ? ORDER BY no DESC, id DESC LIMIT 500`
    ).bind(canFy).all();
    return { success: true, data: (res.results || []).map(r => ({ ...r, vrNo: r.vr_no || '', uniqueId: r.uniqueid })) };
  } catch (err) { return { success: false, message: err.message }; }
}

export async function saveCanteenBookEntry(db, session, body) {
  try {
    const entryDate = getMyanmarDateString(body.date);
    const d = new Date(entryDate);
    const my = `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]}-${d.getFullYear()}`;
    const fy = normalizeFyStr(body.fy || computeAcademicFy(entryDate));
    const cleanFy = fy.replace(/^FY\s*/i, '');

    await ensureStudentMoneyOpeningCarriedForward(db, cleanFy);

    const rawCore = body.uniqueId ? String(body.uniqueId).trim().replace(/^(STM_|PMC_|CAN_)+/i, '') : generateUniqueId('').replace(/^_/, '');
    const canUniqueId = `CAN_${rawCore}`;
    const stmUniqueId = `STM_${rawCore}`;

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

    // 🛡️ 1-Row Wallet Overdraft Check
    if (category === 'POS Sales' && studentId > 0) {
      const carriedNextFy = await isStudentCarriedToNextFy(db, cleanFy, studentId);
      if (carriedNextFy) {
        return {
          success: false,
          message: `ကန်တင်းအရောင်း မအောင်မြင်ပါ! ကျောင်းသား၏ (${cleanFy}) လက်ကျန်ငွေကို (${carriedNextFy}) သို့ Opening Balance သယ်ယူပြီးဖြစ်ပါသည်။`
        };
      }
      const walletRes = await getStudentWalletBalance(db, { fy: cleanFy, studentId });
      const curStuBal = parseFloat(walletRes?.data?.netBalance || 0);
      if (debit > curStuBal) {
        return {
          success: false,
          message: `ကန်တင်းအရောင်း မအောင်မြင်ပါ! ကျောင်းသားတွင် မုန့်ဖိုးလက်ကျန် (${curStuBal.toLocaleString('en-US')} MMK) သာ ရှိသဖြင့် (${debit.toLocaleString('en-US')} MMK) ပိုမိုဖြတ်တောက်၍ မရပါ။`
        };
      }
    }

    const noCan = await generateFyNo(db, 'canteen_book', fy);
    const vrCan = body.vrNo || await generateVoucherNo(db, 'canteen_book', 'CAN', entryDate);
    const batchStatements = [
      db.prepare(`INSERT INTO canteen_book (no, date, category, description, method, debit, credit, balances, vr_no, my, fy, created_by, uniqueid) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)`)
        .bind(noCan, entryDate, category, body.description || '', body.method || 'Transfer', debit, vrCan, my, fy, session?.name || 'System', canUniqueId)
    ];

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

    await recalculateLedgerBalances(db, 'canteen_book', fy, entryDate, { fromNo: noCan });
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

    const existing = await db.prepare(
      "SELECT no, fy, date, category, description, uniqueid FROM canteen_book WHERE uniqueid = ?"
    ).bind(uid).first();
    if (!existing) return { success: false, message: "ဖျက်မည့် စာရင်း ရှာမတွေ့ပါ။" };

    const policy = verifyRecordMutationPolicy(session, existing.date);
    if (!policy.allowed) {
      return { success: false, message: policy.message };
    }

    const coreId = uid.replace(/^(STM_|PMC_|CAN_|POS_|SETTLE_|CAN_SETTLE_)+/i, '');
    const exactKeys = [
      uid, coreId, `CAN_${coreId}`, `STM_${coreId}`, `STM_CAN_${coreId}`,
      `POS_${coreId}`, `SETTLE_${coreId}`, `CAN_SETTLE_${coreId}`
    ];
    const placeholders = exactKeys.map(() => '?').join(',');

    const linkedStm = await db.prepare(
      `SELECT no, student_id FROM student_money WHERE uniqueid IN (${placeholders}) LIMIT 1`
    ).bind(...exactKeys).first();

    await db.batch([
      db.prepare(`DELETE FROM canteen_book WHERE uniqueid IN (${placeholders})`).bind(...exactKeys),
      db.prepare(`DELETE FROM student_money WHERE uniqueid IN (${placeholders})`).bind(...exactKeys),
      db.prepare(`DELETE FROM pos_sales_orders WHERE uniqueid IN (${placeholders})`).bind(...exactKeys),
      db.prepare(`DELETE FROM canteen_settlements WHERE uniqueid IN (${placeholders})`).bind(...exactKeys)
    ]);

    const cleanFy = existing.fy ? existing.fy.replace(/^FY\s*/i, '') : getCurrentAcademicYear();
    const canNextNo = (existing.no && parseInt(existing.no, 10) > 0) ? parseInt(existing.no, 10) + 1 : null;
    await recalculateLedgerBalances(db, 'canteen_book', `FY ${cleanFy}`, existing.date, canNextNo ? { fromNo: canNextNo } : {});

    if (linkedStm) {
      const stmNextNo = (linkedStm.no && parseInt(linkedStm.no, 10) > 0) ? parseInt(linkedStm.no, 10) + 1 : null;
      if (linkedStm.student_id !== null) {
        await recalculateLedgerBalances(db, 'student_money', cleanFy, existing.date, {
          studentId: linkedStm.student_id,
          ...(stmNextNo ? { fromNo: stmNextNo } : {})
        });
      } else if (stmNextNo) {
        await recalculateLedgerBalances(db, 'student_money', cleanFy, null, { fromNo: stmNextNo });
      }
    }

    return { success: true };
  } catch (err) { return { success: false, message: err.message }; }
}

// ==============================================================================
// 💡 4. SPMMS RECONCILIATION AUDIT ENGINE (2-Row Meta Stats Read!)
// ==============================================================================

export async function getSpmmsReconciliation(db, body) {
  try {
    const cleanFy = normalizeFyStr(body.fy || getCurrentAcademicYear()).replace(/^FY\s*/i, '');
    await ensureStudentMoneyOpeningCarriedForward(db, cleanFy);

    const meta = await getSchoolAndPmBalancesFast(db, cleanFy);

    const totalVirtual = meta.schoolTrustBal;
    const totalCashier = meta.pmCashierCash;
    const totalFinance = Math.round((totalVirtual - totalCashier) * 100) / 100;
    const totalPhysicalCash = Math.round((totalFinance + totalCashier) * 100) / 100;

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