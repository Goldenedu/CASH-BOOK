/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - MAIN INCOME BOOK HANDLER (CLOUDFLARE D1)
 * File: handlers-income.js (Location: cashbook-api/handlers-income.js)
 * 💡 Features: Refactored with utils.js for DRY Principle,
 *              🚀 OPTIMIZED: Aggregations natively in SQL (SUM/COUNT), 
 *              🎯 EXPLICIT SELECTS: Safely avoided SELECT * with exact DB columns
 *              🚀 ULTRA-OPTIMIZED: Prevented Full Table Scans. Replaced OR with IN().
 *              🚀 PHASE 1 & 2 (INCREMENTAL + QUEUE): Batched O(1) Window Function Recalcs
 * ==============================================================================
 */

import {
  getMyanmarDateString,
  calculateAcademicFyFromDate,
  getCurrentAcademicYear,
  normalizeFyStr,
  getFyShortCode,
  sanitizeFyidStr,
  parseCleanIntId,
  generateVoucherNo,
  generateFyNo,
  recalculateLedgerBalances,
  generateUniqueId,
  verifyRecordMutationPolicy
} from './utils.js';

// ==========================================
// 💡 RECALCULATION QUEUE ENGINE (PHASE 2)
// ==========================================
function makeRecalcQueue() {
  const targets = new Map();
  return {
    add(table, fy, date, fromNo = null) {
      if (!table || !fy) return;
      if (!date && !fromNo) return;
      const key = `${table}|${normalizeFyStr(fy).replace(/^FY\s*/i, '')}`;
      const parsedNo = (fromNo && parseInt(fromNo, 10) > 0) ? parseInt(fromNo, 10) : null;
      const existing = targets.get(key);
      if (!existing) {
        targets.set(key, { table, fy, date: date || null, fromNo: parsedNo });
      } else {
        if (date && (!existing.date || date < existing.date)) {
          existing.date = date;
        }
        if (parsedNo && (!existing.fromNo || parsedNo < existing.fromNo)) {
          existing.fromNo = parsedNo;
        }
      }
    },
    async flush(db) {
      for (const { table, fy, date, fromNo } of targets.values()) {
        await recalculateLedgerBalances(db, table, fy, date, fromNo ? { fromNo } : {});
      }
    }
  };
}

// ==========================================
// 💡 UTILITY FUNCTIONS
// ==========================================

function formatDDMMYY(entryDate) {
  const parts = String(entryDate || '').split('-');
  if (parts.length === 3) {
    const yy = parts[0].slice(-2);
    return `${parts[2]}-${parts[1]}-${yy}`;
  }
  return entryDate || '';
}

function getMonthYearLabel(entryDate) {
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const d = new Date(entryDate);
  if (isNaN(d.getTime())) return '';
  return `${monthNames[d.getMonth()]}-${d.getFullYear()}`;
}

function buildStudentDetailedDesc(body, prefix) {
  const studentId = parseCleanIntId(body.id || body.studentId);
  let name = String(body.fyidName || body.name || '').trim();

  if (name.includes(']')) {
    const parts = name.split(']');
    name = parts.length > 1 ? parts[1].trim() : name;
  }

  const className = String(body.class || '').trim();
  const category = String(body.category || '').trim();
  const accName = String(body.accountName || '').trim();

  let details = [];
  if (studentId > 0) details.push(`ID ${studentId}`);
  if (name) details.push(name);
  if (className) details.push(className);
  if (category) details.push(category);

  const mainInfo = details.join(' ');
  const fullDesc = accName ? `${mainInfo} - ${accName}` : mainInfo;

  return prefix ? `[${prefix}] ${fullDesc}` : fullDesc;
}

function createInsertIncomeStatement(db, p, isMigration = false) {
  const normFy = normalizeFyStr(p.fy);
  const sqlVerb = isMigration ? "INSERT OR REPLACE INTO" : "INSERT INTO";
  const stmt = `
    ${sqlVerb} income (
      no, effect_date, date, fy, student_id, fyid, fyid_name, class, category, account_name, method, debit, credit, aut_amount, promo, my, vr_no, remark, created_by, created_at, uniqueid
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
  `;
  return db.prepare(stmt).bind(
    p.no, p.effDate, p.entryDate, normFy, p.studentId, p.fyid, p.fyidName,
    p.class, p.category, p.accountName, p.method, p.debit, p.credit,
    p.autAmount, p.promo, p.my, p.vrNo, p.remark, p.createdBy, p.uniqueid
  );
}

/**
 * ⚡ Phase 2.1: Atomic Batch Clean for Linked Income Records (With `no` & `vr_no` Preservation Map)
 */
async function cleanLinkedIncomeEntries(db, uniqueid, captureMeta = false) {
  const emptyMinNo = { income: null, cash: null, bank: null, ca_cash: null, ca_bank: null };
  if (!uniqueid) {
    return { cash: false, bank: false, ca_cash: false, ca_bank: false, deletedMinNo: emptyMinNo, preservedMap: new Map() };
  }

  const uids = [
    uniqueid,
    `${uniqueid}_CASH`,
    `${uniqueid}_BANK`,
    `INCMAIN_${uniqueid}`,
    `INCMAIN_${uniqueid}_CASH`,
    `INCMAIN_${uniqueid}_BANK`,
    `INCMAIN_REFUND_${uniqueid}`,
    `INCCASHIER_${uniqueid}`,
    `INCCASHIER_${uniqueid}_CASH`,
    `INCCASHIER_${uniqueid}_BANK`,
    `INCCASHIER_REFUND_${uniqueid}`
  ];

  const placeholders = uids.map(() => '?').join(', ');
  const tables = ['income', 'cash', 'bank', 'ca_cash', 'ca_bank'];
  const preservedMap = new Map();
  const deletedMinNo = { ...emptyMinNo };
  const affected = { income: false, cash: false, bank: false, ca_cash: false, ca_bank: false };

  // UNIQUE index ဖြင့် အမှန်တကယ်ရှိသော rows များနှင့် ၎င်းတို့၏ `no` / `vr_no` ကို စစ်ဆေးသည်
  const selectBatch = tables.map(tbl =>
    db.prepare(`SELECT uniqueid, no, vr_no, fy FROM ${tbl} WHERE uniqueid IN (${placeholders})`).bind(...uids)
  );
  const results = await db.batch(selectBatch);

  const deleteStmts = [];
  results.forEach((res, idx) => {
    const tbl = tables[idx];
    const rows = res?.results || [];
    if (rows.length > 0) {
      affected[tbl] = true;
      deleteStmts.push(
        db.prepare(`DELETE FROM ${tbl} WHERE uniqueid IN (${placeholders})`).bind(...uids)
      );
      rows.forEach(r => {
        const n = parseInt(r.no, 10);
        if (!isNaN(n) && n > 0 && (deletedMinNo[tbl] === null || n < deletedMinNo[tbl])) {
          deletedMinNo[tbl] = n;
        }
        if (captureMeta && r.uniqueid) {
          preservedMap.set(`${tbl}:${r.uniqueid}`, { no: r.no, vrNo: r.vr_no, fy: r.fy });
        }
      });
    }
  });

  if (deleteStmts.length > 0) {
    await db.batch(deleteStmts);
  }

  return {
    cash: affected.cash,
    bank: affected.bank,
    ca_cash: affected.ca_cash,
    ca_bank: affected.ca_bank,
    deletedMinNo,
    preservedMap
  };
}

/**
 * ⚡ Safe SELECT -> UPDATE/INSERT (Preserves Cashier `no` & `vr_no` on Edit)
 */
async function postCashierIndividualLine(db, targetMethod, amount, body, entryDate, my, fy, createdBy, uidSuffix, recalcQueue, preservedMap = null) {
  if (amount <= 0) return;

  const normFy = normalizeFyStr(fy);
  const methodKey = String(targetMethod).toLowerCase() === 'bank' ? 'bank' : 'cash';
  const caTable = methodKey === 'bank' ? 'ca_bank' : 'ca_cash';
  const caPrefix = methodKey === 'bank' ? 'CAB' : 'CAC';

  const caUid = `INCCASHIER_${uidSuffix}`;
  const caDesc = buildStudentDetailedDesc(body, null);

  const existing = await db.prepare(`SELECT id FROM ${caTable} WHERE uniqueid = ?`).bind(caUid).first();
  if (existing) {
    await db.prepare(`
      UPDATE ${caTable} SET
        date = ?, responsibility_person = ?, description = ?, method = ?,
        debit = ?, credit = 0, my = ?, fy = ?
      WHERE uniqueid = ?
    `).bind(entryDate, createdBy || 'Cashier', caDesc, targetMethod, amount, my, normFy, caUid).run();
  } else {
    const meta = preservedMap ? preservedMap.get(`${caTable}:${caUid}`) : null;
    const isSameFy = meta && normalizeFyStr(meta.fy || normFy) === normFy;
    const caVrNo = meta?.vrNo || await generateVoucherNo(db, caTable, caPrefix, entryDate);
    const caNo = (isSameFy && meta?.no) ? meta.no : await generateFyNo(db, caTable, normFy);

    await db.prepare(`
      INSERT INTO ${caTable} (
        no, date, responsibility_person, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
      ) VALUES (?, ?, ?, 'Student Income', ?, ?, ?, 0, 0, '', ?, ?, ?, 'Main Income Book', ?, datetime('now'), ?)
    `).bind(
      caNo, entryDate, createdBy || 'Cashier', caDesc, targetMethod, amount,
      caVrNo, my, normFy, createdBy || 'Cashier', caUid
    ).run();
  }

  recalcQueue?.add(caTable, normFy, entryDate);
}

/**
 * ⚡ FIX: Safe Daily Income Rollup (Zero ON CONFLICT Errors & Queued Recalculate)
 */
async function upsertDailyIncomeRollup(db, tableName, entryDate, fy, createdBy, recalcQueue) {
  const normFy = normalizeFyStr(fy);
  const isBank = tableName === 'bank';
  const prefix = isBank ? 'BNK' : 'CAH';
  const methodLabel = isBank ? 'Bank' : 'Cash';
  const uniqueid = `DAILY_INC_${tableName.toUpperCase()}_${entryDate}`;

  // 🚀 ULTRA-OPTIMIZATION: Check specific methods directly to utilize Index
  const stats = await db.prepare(`
    SELECT 
      COALESCE(SUM(credit - debit), 0) as netAmount,
      COUNT(DISTINCT student_id) as studentCount
    FROM income 
    WHERE date = ? AND (method LIKE ? OR remark LIKE ?)
  `).bind(entryDate, `${methodLabel}%`, `%[Split - ${methodLabel}]%`).first();

  const netAmount = parseFloat(stats?.netAmount || 0);
  const count = parseInt(stats?.studentCount || 0, 10);

  if (count <= 0 || netAmount <= 0) {
    const existingDel = await db.prepare(`SELECT no FROM ${tableName} WHERE uniqueid = ?`).bind(uniqueid).first();
    if (existingDel) {
      await db.prepare(`DELETE FROM ${tableName} WHERE uniqueid = ?`).bind(uniqueid).run();
      const delNextNo = (existingDel.no && parseInt(existingDel.no, 10) > 0) ? parseInt(existingDel.no, 10) + 1 : null;
      recalcQueue?.add(tableName, normFy, entryDate, delNextNo);
    }
    return;
  }

  const ddmmyy = formatDDMMYY(entryDate);
  const studentWord = count === 1 ? 'Student' : 'Students';
  const desc = `Daily Income | ${ddmmyy} | ${count} ${studentWord}`;
  const debit = netAmount > 0 ? netAmount : 0;
  const credit = netAmount < 0 ? Math.abs(netAmount) : 0;
  const my = getMonthYearLabel(entryDate);

  const existing = await db.prepare(`SELECT id FROM ${tableName} WHERE uniqueid = ?`).bind(uniqueid).first();
  if (existing) {
    await db.prepare(`
      UPDATE ${tableName} SET
        date = ?, description = ?, debit = ?, credit = ?, my = ?, fy = ?
      WHERE uniqueid = ?
    `).bind(entryDate, desc, debit, credit, my, normFy, uniqueid).run();
  } else {
    const vrNo = await generateVoucherNo(db, tableName, prefix, entryDate);
    const no = await generateFyNo(db, tableName, normFy);

    await db.prepare(`
      INSERT INTO ${tableName} (
        no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
      ) VALUES (?, ?, 'Student Income', ?, ?, ?, ?, 0, '', ?, ?, ?, 'Main Income Book', ?, datetime('now'), ?)
    `).bind(
      no, entryDate, desc, methodLabel, debit, credit,
      vrNo, my, normFy, createdBy, uniqueid
    ).run();
  }

  recalcQueue?.add(tableName, normFy, entryDate);
}

async function syncDailyIncomeRollupForDate(db, entryDate, fy, createdBy, targetMethod = null, recalcQueue) {
  if (!entryDate) return;

  if (targetMethod) {
    const m = String(targetMethod).toLowerCase();
    if (m === 'cash') {
      await upsertDailyIncomeRollup(db, 'cash', entryDate, fy, createdBy, recalcQueue);
    } else if (m === 'bank') {
      await upsertDailyIncomeRollup(db, 'bank', entryDate, fy, createdBy, recalcQueue);
    } else {
      await upsertDailyIncomeRollup(db, 'cash', entryDate, fy, createdBy, recalcQueue);
      await upsertDailyIncomeRollup(db, 'bank', entryDate, fy, createdBy, recalcQueue);
    }
  } else {
    await upsertDailyIncomeRollup(db, 'cash', entryDate, fy, createdBy, recalcQueue);
    await upsertDailyIncomeRollup(db, 'bank', entryDate, fy, createdBy, recalcQueue);
  }
}

/**
 * ⚡ Post Linked Refund Auto Entries (Preserves `no` & `vr_no` on Edit)
 */
async function postLinkedIncomeAutoEntries(db, body, entryDate, my, fy, createdBy, uniqueid, recalcQueue, preservedMap = null) {
  const normFy = normalizeFyStr(fy);
  const method = String(body.method || 'Cash').toLowerCase();
  const debit = parseFloat(body.debit || 0);

  if (debit > 0) {
    const refundTable = (method === 'bank') ? 'bank' : 'cash';
    const refundPrefix = (method === 'bank') ? 'BNK' : 'CAH';
    const refundDesc = buildStudentDetailedDesc(body, 'Student Refund');
    const mainRefUid = `INCMAIN_REFUND_${uniqueid}`;

    const caTable = (method === 'bank') ? 'ca_bank' : 'ca_cash';
    const caPrefix = (method === 'bank') ? 'CAB' : 'CAC';
    const caRefUid = `INCCASHIER_REFUND_${uniqueid}`;

    const exMain = await db.prepare(`SELECT id FROM ${refundTable} WHERE uniqueid = ?`).bind(mainRefUid).first();
    if (exMain) {
      await db.prepare(`
        UPDATE ${refundTable} SET
          date = ?, description = ?, credit = ?, my = ?, fy = ?
        WHERE uniqueid = ?
      `).bind(entryDate, refundDesc, debit, my, normFy, mainRefUid).run();
    } else {
      const mainMeta = preservedMap ? preservedMap.get(`${refundTable}:${mainRefUid}`) : null;
      const isSameMainFy = mainMeta && normalizeFyStr(mainMeta.fy || normFy) === normFy;
      const mainVrNo = mainMeta?.vrNo || await generateVoucherNo(db, refundTable, refundPrefix, entryDate);
      const mainNo = (isSameMainFy && mainMeta?.no) ? mainMeta.no : await generateFyNo(db, refundTable, normFy);
      await db.prepare(`
        INSERT INTO ${refundTable} (
          no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
        ) VALUES (?, ?, 'Student Refund', ?, ?, 0, ?, 0, '', ?, ?, ?, 'Main Income Book', ?, datetime('now'), ?)
      `).bind(
        mainNo, entryDate, refundDesc, body.method || 'Cash', debit,
        mainVrNo, my, normFy, createdBy, mainRefUid
      ).run();
    }

    const exCa = await db.prepare(`SELECT id FROM ${caTable} WHERE uniqueid = ?`).bind(caRefUid).first();
    if (exCa) {
      await db.prepare(`
        UPDATE ${caTable} SET
          date = ?, responsibility_person = ?, description = ?, credit = ?, my = ?, fy = ?
        WHERE uniqueid = ?
      `).bind(entryDate, createdBy || 'Cashier', refundDesc, debit, my, normFy, caRefUid).run();
    } else {
      const caMeta = preservedMap ? preservedMap.get(`${caTable}:${caRefUid}`) : null;
      const isSameCaFy = caMeta && normalizeFyStr(caMeta.fy || normFy) === normFy;
      const caVrNo = caMeta?.vrNo || await generateVoucherNo(db, caTable, caPrefix, entryDate);
      const caNo = (isSameCaFy && caMeta?.no) ? caMeta.no : await generateFyNo(db, caTable, normFy);
      await db.prepare(`
        INSERT INTO ${caTable} (
          no, date, responsibility_person, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
        ) VALUES (?, ?, ?, 'Student Refund', ?, ?, 0, ?, 0, '', ?, ?, ?, 'Main Income Book', ?, datetime('now'), ?)
      `).bind(
        caNo, entryDate, createdBy || 'Cashier', refundDesc, body.method || 'Cash', debit,
        caVrNo, my, normFy, createdBy, caRefUid
      ).run();
    }

    recalcQueue?.add(refundTable, normFy, entryDate);
    recalcQueue?.add(caTable, normFy, entryDate);
  }

  await syncDailyIncomeRollupForDate(db, entryDate, normFy, createdBy, null, recalcQueue);
}

/**
 * 💡 Get Income Data
 */
export async function getIncomeData(db, body) {
  try {
    const searchVal = String(body.searchVal || "").trim();
    const page = parseInt(body.page || 1, 10);
    const limit = parseInt(body.limit || 50, 10);
    const offset = (page - 1) * limit;

    const activeFy = normalizeFyStr(body.fy || `FY ${getCurrentAcademicYear()}`);

    // 🚀 ULTRA-OPTIMIZATION: Prevented Full Table Scans. Replaced OR with IN().
    let statsResult;
    if (body.fy && body.fy !== 'all') {
      statsResult = await db.prepare(`
        SELECT 
          COALESCE(SUM(credit), 0) as totalIncome,
          COALESCE(SUM(debit), 0) as totalExpense
        FROM income
        WHERE fy IN (?, ?)
      `).bind(activeFy, activeFy.replace(/^FY\s*/i, '')).first();
    } else {
      statsResult = await db.prepare(`
        SELECT 
          COALESCE(SUM(credit), 0) as totalIncome,
          COALESCE(SUM(debit), 0) as totalExpense
        FROM income
      `).first();
    }
    statsResult = statsResult || { totalIncome: 0, totalExpense: 0 };

    let totalIncome = parseFloat(statsResult.totalIncome || 0);
    let totalExpense = parseFloat(statsResult.totalExpense || 0);
    const balance = totalIncome - totalExpense;

    let whereClauses = [];
    let params = [];

    if (body.fy && body.fy !== 'all') {
      whereClauses.push(`(fy IN (?, ?))`);
      params.push(activeFy, activeFy.replace(/^FY\s*/i, ''));
    }

    if (searchVal) {
      whereClauses.push(`(fyid_name LIKE ? OR fyid LIKE ? OR CAST(student_id AS TEXT) LIKE ? OR account_name LIKE ? OR category LIKE ? OR class LIKE ? OR vr_no LIKE ? OR remark LIKE ?)`);
      const p = `%${searchVal}%`;
      params.push(p, p, p, p, p, p, p, p);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    // 🚀 OPTIMIZATION: COUNT(id) for faster scan
    const countRow = await db.prepare(`SELECT COUNT(id) as count FROM income ${whereSql}`).bind(...params).first();
    const totalRows = countRow ? countRow.count : 0;

    // 🚀 OPTIMIZATION: Strict Exact Match Schema Columns only
    const dataQuery = `
      SELECT id, no, effect_date, date, fy, student_id, fyid, fyid_name, class, category, account_name, method, debit, credit, aut_amount, promo, my, vr_no, remark, uniqueid, is_locked 
      FROM income 
      ${whereSql} 
      ORDER BY CAST(no AS INTEGER) DESC, id DESC 
      LIMIT ? OFFSET ?
    `;
    const rowsRes = await db.prepare(dataQuery).bind(...params, limit, offset).all();
    const rawRows = rowsRes.results || [];

    // Map Exact Database Column names back to Front-end JSON format safely
    const formattedRows = rawRows.map(row => {
      const uid = String(row.uniqueid || '');
      const isAutoLocked = Boolean(
        row.is_locked ||
        uid.startsWith('INCMAIN_') ||
        uid.startsWith('INCCASHIER_') ||
        uid.startsWith('DAILY_INC_')
      );

      return {
        id: parseCleanIntId(row.student_id || row.id),
        no: Math.floor(parseFloat(row.no || row.id || 1)),
        effDate: row.effect_date || row.date || '',
        date: row.date || '',
        fy: normalizeFyStr(row.fy || activeFy),
        fyid: sanitizeFyidStr(row.fyid || ''),
        fyidName: row.fyid_name || '',
        class: row.class || '',
        category: row.category || '',
        accountName: row.account_name || '',
        method: row.method || 'Cash',
        debit: parseFloat(row.debit || 0),
        credit: parseFloat(row.credit || 0),
        autAmount: parseFloat(row.aut_amount || 0),
        promo: row.promo || '',
        my: row.my || '',
        vrNo: row.vr_no || '',
        remark: row.remark || '',
        uniqueId: uid || `INC_${row.id}`,
        isLocked: isAutoLocked
      };
    });

    return {
      success: true,
      data: formattedRows,
      totalRows: totalRows,
      page: page,
      limit: limit,
      stats: {
        totalIncome: totalIncome,
        totalExpense: totalExpense,
        balance: balance
      }
    };
  } catch (err) {
    console.error("Error in getIncomeData handler:", err);
    return {
      success: false,
      message: "Income ဒေတာ ရယူရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message
    };
  }
}

export async function saveIncomeEntry(db, session, body) {
  const isPrivilegedAdmin = ['Owner', 'Admin', 'Finance', 'Accountant'].includes(session?.role || '');
  const isMigration = isPrivilegedAdmin && Boolean(body.isMigration || body.directImport || body.skipAutoPost);

  // 🎯 FIX: Offline Sync မှ ပါလာသော uniqueId ကို အတည်ယူသုံးရမည်
  const uniqueid = body.uniqueId
    ? String(body.uniqueId).trim()
    : generateUniqueId('INC');

  // 🚀 Initialize Recalc Queue
  const recalcQueue = makeRecalcQueue();
  const res = await _saveIncomeEntryCore(db, session, body, uniqueid, isMigration, recalcQueue);

  // 🚀 Flush Recalc Queue ONCE at the end
  await recalcQueue.flush(db);

  return res;
}

async function _saveIncomeEntryCore(db, session, body, uniqueid, isMigration, recalcQueue, preservedMap = null) {
  try {
    const existingCheck = await db.prepare(`SELECT id FROM income WHERE uniqueid = ?`).bind(uniqueid).first();
    if (existingCheck && !body.isUpdate && !isMigration) {
      return {
        success: true,
        message: "ဤစာရင်းသည် D1 Database ထဲတွင် ရှိနှင့်ပြီးသား ဖြစ်ပါသည်။ (Idempotent Sync)",
        uniqueId: uniqueid
      };
    }

    const createdBy = session?.name || body.createdBy || "Admin";

    const entryDate = getMyanmarDateString(body.date);
    const effDate = body.effDate ? getMyanmarDateString(body.effDate) : entryDate;
    const my = getMonthYearLabel(effDate);
    const fy = normalizeFyStr(body.fy || calculateAcademicFyFromDate(entryDate));

    const cleanStudentId = parseCleanIntId(body.id || body.studentId);
    const cleanFyid = sanitizeFyidStr(body.fyid || '');

    const mainMeta = preservedMap ? (preservedMap.get(`income:${uniqueid}`) || preservedMap.get(`income:${uniqueid}_CASH`)) : null;
    const isSameMainFy = mainMeta && normalizeFyStr(mainMeta.fy || fy) === fy;

    const assignedNo = (isSameMainFy && mainMeta?.no)
      ? parseInt(mainMeta.no, 10)
      : ((isMigration && body.no) ? parseInt(body.no, 10) : await generateFyNo(db, 'income', fy));

    if (body.isSplit) {
      const cashAmt = parseFloat(body.cashAmount || 0);
      const bankAmt = parseFloat(body.bankAmount || 0);
      const batchStmts = [];

      if (cashAmt > 0) {
        const cashUid = `${uniqueid}_CASH`;
        const cashMeta = preservedMap ? preservedMap.get(`income:${cashUid}`) : null;
        const cashNo = assignedNo;
        const cashVrNo = cashMeta?.vrNo || await generateVoucherNo(db, 'income', 'INC', entryDate);
        const cashRemark = `[Split - Cash] ${body.remark || ''}`.trim();

        batchStmts.push(createInsertIncomeStatement(db, {
          no: cashNo, effDate, entryDate, fy, studentId: cleanStudentId, fyid: cleanFyid,
          fyidName: body.fyidName || '', class: body.class || '', category: body.category || 'Boarder',
          accountName: body.accountName || 'Registration', method: 'Cash', debit: 0, credit: cashAmt,
          autAmount: parseFloat(body.autAmount || 0), promo: body.promo || '', my, vrNo: cashVrNo,
          remark: cashRemark, createdBy, uniqueid: cashUid
        }, isMigration));
      }

      if (bankAmt > 0) {
        const bankUid = `${uniqueid}_BANK`;
        const bankMeta = preservedMap ? preservedMap.get(`income:${bankUid}`) : null;
        const isSameBankFy = bankMeta && normalizeFyStr(bankMeta.fy || fy) === fy;
        const bankNo = (isSameBankFy && bankMeta?.no) ? parseInt(bankMeta.no, 10) : (isMigration ? assignedNo : await generateFyNo(db, 'income', fy));
        const bankVrNo = bankMeta?.vrNo || await generateVoucherNo(db, 'income', 'INC', entryDate);
        const bankRemark = `[Split - Bank] ${body.remark || ''}`.trim();

        batchStmts.push(createInsertIncomeStatement(db, {
          no: bankNo, effDate, entryDate, fy, studentId: cleanStudentId, fyid: cleanFyid,
          fyidName: body.fyidName || '', class: body.class || '', category: body.category || 'Boarder',
          accountName: body.accountName || 'Registration', method: 'Bank', debit: 0, credit: bankAmt,
          autAmount: 0, promo: body.promo || '', my, vrNo: bankVrNo,
          remark: bankRemark, createdBy, uniqueid: bankUid
        }, isMigration));
      }

      if (batchStmts.length > 0) {
        await db.batch(batchStmts);
      }

      if (!isMigration) {
        if (cashAmt > 0) {
          await postCashierIndividualLine(db, 'Cash', cashAmt, body, entryDate, my, fy, createdBy, `${uniqueid}_CASH`, recalcQueue, preservedMap);
        }
        if (bankAmt > 0) {
          await postCashierIndividualLine(db, 'Bank', bankAmt, body, entryDate, my, fy, createdBy, `${uniqueid}_BANK`, recalcQueue, preservedMap);
        }
      }
    } else {
      const isInvalidTemp = !body.vrNo || String(body.vrNo).startsWith('TEMP-') || /^OFF-\d{6}$/.test(String(body.vrNo));
      const vrNo = (!isInvalidTemp && body.vrNo)
        ? body.vrNo
        : (mainMeta?.vrNo || await generateVoucherNo(db, 'income', 'INC', entryDate));

      const debit = parseFloat(body.debit || 0);
      const credit = parseFloat(body.credit || 0);

      const singleStmt = createInsertIncomeStatement(db, {
        no: assignedNo, effDate, entryDate, fy, studentId: cleanStudentId, fyid: cleanFyid,
        fyidName: body.fyidName || '', class: body.class || '', category: body.category || 'Boarder',
        accountName: body.accountName || 'Registration', method: body.method || 'Cash', debit, credit,
        autAmount: parseFloat(body.autAmount || 0), promo: body.promo || '', my, vrNo,
        remark: body.remark || '', createdBy, uniqueid
      }, isMigration);

      await singleStmt.run();

      const netAmount = credit - debit;
      if (!isMigration && netAmount > 0) {
        await postCashierIndividualLine(db, body.method || 'Cash', netAmount, body, entryDate, my, fy, createdBy, uniqueid, recalcQueue, preservedMap);
      }
    }

    if (isMigration) {
      return {
        success: true,
        message: "ဝင်ငွေစာရင်းသစ် အောင်မြင်စွာ တိုက်ရိုက် သွင်းယူပြီးပါပြီ။",
        uniqueId: uniqueid
      };
    }

    await postLinkedIncomeAutoEntries(db, body, entryDate, my, fy, createdBy, uniqueid, recalcQueue, preservedMap);

    return {
      success: true,
      message: "ဝင်ငွေစာရင်းသစ် အောင်မြင်စွာ သိမ်းဆည်းပြီးပါပြီ။",
      uniqueId: uniqueid
    };
  } catch (err) {
    console.error("Error in saveIncomeEntry handler:", err);
    return {
      success: false,
      message: "ဝင်ငွေစာရင်း သိမ်းဆည်းရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message
    };
  }
}

export async function updateIncomeEntry(db, session, body) {
  try {
    const uniqueid = body.uniqueId || body.uniqueid;
    if (!uniqueid) {
      return { success: false, message: "Unique ID မပါဝင်ပါ။" };
    }

    const existing = await db.prepare(`SELECT no, vr_no, fy, date, method, is_locked, uniqueid FROM income WHERE uniqueid = ?`).bind(uniqueid).first();
    if (!existing) {
      return { success: false, message: "ပြင်ဆင်မည့် ဝင်ငွေစာရင်း ရှာမတွေ့ပါ။" };
    }

    const policy = verifyRecordMutationPolicy(session, existing.date);
    if (!policy.allowed) {
      return { success: false, message: policy.message };
    }

    const uid = String(existing.uniqueid || '');
    const isAutoLocked = Boolean(existing.is_locked || existing.isLocked) ||
      uid.startsWith('INCMAIN_') ||
      uid.startsWith('INCCASHIER_') ||
      uid.startsWith('DAILY_INC_');

    const isPrivilegedAdmin = ['Owner', 'Admin', 'Finance', 'Accountant'].includes(session?.role || '');
    if (isAutoLocked && !isPrivilegedAdmin) {
      return {
        success: false,
        message: "ဤစာရင်းသည် စနစ်မှ အလိုအလျောက် သို့မဟုတ် ချိတ်ဆက်ထားသော စာရင်းဖြစ်သဖြင့် မူရင်းစာအုပ်မှသာ ပြင်ဆင်နိုင်ပါသည်။"
      };
    }

    const oldDate = existing?.date || null;
    const oldFy = existing?.fy || null;

    const recalcQueue = makeRecalcQueue();
    // 🛡️ Capture existing `no` & `vr_no` across all linked books before cleaning
    const cleanResults = await cleanLinkedIncomeEntries(db, uniqueid, true);

    if (cleanResults.ca_cash) recalcQueue.add('ca_cash', oldFy || body.fy, oldDate || body.date);
    if (cleanResults.ca_bank) recalcQueue.add('ca_bank', oldFy || body.fy, oldDate || body.date);
    if (cleanResults.cash) recalcQueue.add('cash', oldFy || body.fy, oldDate || body.date);
    if (cleanResults.bank) recalcQueue.add('bank', oldFy || body.fy, oldDate || body.date);

    body.isUpdate = true;
    const res = await _saveIncomeEntryCore(db, session, body, uniqueid, false, recalcQueue, cleanResults.preservedMap);

    const entryDate = getMyanmarDateString(body.date || existing.date);
    const createdBy = session?.name || 'Admin';

    const normFy = normalizeFyStr(body.fy || calculateAcademicFyFromDate(entryDate));
    const method = body.method || existing.method || 'Cash';

    if (oldDate && oldDate !== entryDate) {
      await syncDailyIncomeRollupForDate(db, oldDate, oldFy || normFy, createdBy, method, recalcQueue);
    }

    await recalcQueue.flush(db);

    return res;
  } catch (err) {
    console.error("Error in updateIncomeEntry handler:", err);
    return {
      success: false,
      message: "ဝင်ငွေစာရင်း ပြင်ဆင်ရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message
    };
  }
}

/**
 * 💡 Delete Income Entry
 */
export async function deleteIncomeEntry(db, session, body) {
  try {
    const uniqueid = body.uniqueId || body.uniqueid;
    if (!uniqueid) {
      return { success: false, message: "Unique ID မပါဝင်ပါ။" };
    }

    const existing = await db.prepare(`SELECT no, fy, date, method, is_locked, uniqueid FROM income WHERE uniqueid = ?`).bind(uniqueid).first();
    if (!existing) {
      return { success: false, message: "ဖျက်သိမ်းမည့် ဝင်ငွေစာရင်း ရှာမတွေ့ပါ။" };
    }

    // 🎯 Phase 2: Mutation Policy Check
    const policy = verifyRecordMutationPolicy(session, existing.date);
    if (!policy.allowed) {
      return { success: false, message: policy.message };
    }

    const uid = String(existing.uniqueid || '');
    const isAutoLocked = Boolean(existing.is_locked || existing.isLocked) ||
      uid.startsWith('INCMAIN_') ||
      uid.startsWith('INCCASHIER_') ||
      uid.startsWith('DAILY_INC_');

    const isPrivilegedAdmin = ['Owner', 'Admin', 'Finance', 'Accountant'].includes(session?.role || '');
    if (isAutoLocked && !isPrivilegedAdmin) {
      return {
        success: false,
        message: "ဤစာရင်းသည် စနစ်မှ အလိုအလျောက် သို့မဟုတ် ချိတ်ဆက်ထားသော စာရင်းဖြစ်သဖြင့် မူရင်းစာအုပ်မှသာ ဖျက်သိမ်းနိုင်ပါသည်။"
      };
    }

    const entryDate = existing.date || null;
    const fy = existing.fy || null;

    const recalcQueue = makeRecalcQueue();
    const cleanResults = await cleanLinkedIncomeEntries(db, uniqueid, false);
    const minNos = cleanResults.deletedMinNo || {};

    // အမှန်တကယ် ဖျက်လိုက်ရသော Table များကိုသာ ၎င်းတို့၏ `no + 1` ဖြင့် Recalc Queue ထဲ ထည့်မည်
    if (cleanResults.ca_cash) recalcQueue.add('ca_cash', fy, entryDate, minNos.ca_cash ? minNos.ca_cash + 1 : null);
    if (cleanResults.ca_bank) recalcQueue.add('ca_bank', fy, entryDate, minNos.ca_bank ? minNos.ca_bank + 1 : null);
    if (cleanResults.cash) recalcQueue.add('cash', fy, entryDate, minNos.cash ? minNos.cash + 1 : null);
    if (cleanResults.bank) recalcQueue.add('bank', fy, entryDate, minNos.bank ? minNos.bank + 1 : null);

    const incMinNo = minNos.income || (existing.no ? parseInt(existing.no, 10) : null);
    recalcQueue.add('income', fy, entryDate, incMinNo ? incMinNo + 1 : null);

    if (entryDate) {
      const targetMethod = (cleanResults.ca_cash && cleanResults.ca_bank) ? null : (existing.method || null);
      await syncDailyIncomeRollupForDate(db, entryDate, fy, session?.name || 'Admin', targetMethod, recalcQueue);
    }

    await recalcQueue.flush(db);

    return {
      success: true,
      message: "ဝင်ငွေစာရင်း အောင်မြင်စွာ ဖျက်သိမ်းပြီးပါပြီ။"
    };
  } catch (err) {
    console.error("Error in deleteIncomeEntry handler:", err);
    return {
      success: false,
      message: "ဝင်ငွေစာရင်း ဖျက်သိမ်းရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message
    };
  }
}