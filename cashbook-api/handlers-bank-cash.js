/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - MAIN BANK & CASH BOOKS HANDLER (CLOUDFLARE D1)
 * File: handlers-bank-cash.js (Location: cashbook-api/handlers-bank-cash.js)
 * 💡 Features: Refactored with utils.js for DRY Principle,
 *              🚀 OPTIMIZED: Aggregations natively in SQL (SUM/COUNT),
 *              🎯 EXPLICIT SELECTS: Avoided SELECT *, Exact Column Mapping
 *              🚀 ULTRA-OPTIMIZED: Prevented Full Table Scans. Replaced OR with IN().
 *              🚀 PHASE 1 (INCREMENTAL RECALC): Passed fromDate to cut 95% of row reads
 * ==============================================================================
 */

import {
  getMyanmarDateString,
  calculateAcademicFyFromDate,
  normalizeFyStr,
  generateVoucherNo,
  generateFyNo,
  recalculateLedgerBalances,
  generateUniqueId,
  getCurrentAcademicYear,
  verifyRecordMutationPolicy
} from './utils.js';

const BOOK_TABLE_MAP = {
  "bank": "bank",
  "main bank book": "bank",
  "cash": "cash",
  "main cash book": "cash",
  "office": "office",
  "office exp book": "office",
  "kitchen": "kitchen",
  "kitchen exp book": "kitchen",
  "payroll": "payroll",
  "hr payroll exp book": "payroll"
};

function getTableName(rawBook) {
  if (!rawBook) return "cash";
  const key = String(rawBook).trim().toLowerCase();
  return BOOK_TABLE_MAP[key] || "cash";
}

function getTablePrefix(tableName) {
  switch (tableName) {
    case 'bank': return 'BNK';
    case 'cash': return 'CAH';
    case 'office': return 'OFF';
    case 'kitchen': return 'KIT';
    case 'payroll': return 'SAL';
    default: return 'BCK';
  }
}

/**
 * 💡 Table Name -> Human-Readable Book Title
 */
function getBookTitle(tableName) {
  switch (tableName) {
    case 'bank': return 'Main Bank Book';
    case 'cash': return 'Main Cash Book';
    case 'office': return 'Office Exp Book';
    case 'kitchen': return 'Kitchen Exp Book';
    case 'payroll': return 'HR Payroll Exp Book';
    default: return tableName;
  }
}

/**
 * 💡 Target Transfer Statement Factory (Preserves `no` & `vr_no` on Edit)
 */
async function createTargetTransferStatement(db, body, sourceTable, targetTable, entryDate, my, normFy, createdBy, transferUid, preservedMeta = null) {
  const debit = parseFloat(body.debit || 0);
  const credit = parseFloat(body.credit || 0);

  const targetDebit = credit;
  const targetCredit = debit;

  const targetPrefix = getTablePrefix(targetTable);
  const targetVrNo = preservedMeta?.vrNo || await generateVoucherNo(db, targetTable, targetPrefix, entryDate);
  const targetNo = preservedMeta?.no || await generateFyNo(db, targetTable, normFy);
  const sourceBookTitle = getBookTitle(sourceTable);
  const targetBookTitle = getBookTitle(targetTable);
  const targetDesc = `[Transfer from ${sourceBookTitle}] ${body.description || ''}`.trim();

  if (targetTable === 'office') {
    return db.prepare(`
      INSERT INTO office (
        no, date, category, description, unit, unit_price, method, debit, credit, balances, liabilities, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
      ) VALUES (?, ?, 'Transfer', ?, 0, 0, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
    `).bind(
      targetNo, entryDate, targetDesc, body.method || 'Cash',
      targetDebit, targetCredit, sourceBookTitle, targetVrNo, my, normFy,
      targetBookTitle, createdBy, transferUid
    );
  } else if (targetTable === 'payroll') {
    return db.prepare(`
      INSERT INTO payroll (
        no, date, category, description, method, debit, credit, balances, unpaid_bonus, unpaid_fund, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
      ) VALUES (?, ?, 'Transfer', ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
    `).bind(
      targetNo, entryDate, targetDesc, body.method || 'Cash',
      targetDebit, targetCredit, sourceBookTitle, targetVrNo, my, normFy,
      targetBookTitle, createdBy, transferUid
    );
  } else {
    return db.prepare(`
      INSERT INTO ${targetTable} (
        no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
      ) VALUES (?, ?, 'Transfer', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
    `).bind(
      targetNo, entryDate, targetDesc, body.method || 'Cash',
      targetDebit, targetCredit, sourceBookTitle, targetVrNo, my, normFy,
      targetBookTitle, createdBy, transferUid
    );
  }
}

/**
 * 💡 Fetch Main Bank & Cash Data
 */
export async function getBankCashData(db, body) {
  try {
    const rawBook = body.bookName || body.book || "cash";
    const tableName = getTableName(rawBook);
    const searchVal = String(body.searchVal || "").trim();
    const page = parseInt(body.page || 1, 10);
    const limit = parseInt(body.limit || 30, 10);
    const offset = (page - 1) * limit;

    const activeFy = normalizeFyStr(body.fy || `FY ${getCurrentAcademicYear()}`);
    const fyClean = activeFy.replace(/^FY\s*/i, '');
    const isAllFy = String(body.fy || '').toLowerCase() === 'all';

    // 🚀 ULTRA-OPTIMIZATION: Scoped Stats by Fiscal Year (Zero Full-Table Scan)
    let statsResult;
    if (!isAllFy) {
      statsResult = await db.prepare(`
        SELECT 
          COALESCE(SUM(debit), 0) as totalIncome,
          COALESCE(SUM(credit), 0) as totalExpense
        FROM ${tableName}
        WHERE fy IN (?, ?)
      `).bind(activeFy, fyClean).first();
    } else {
      statsResult = await db.prepare(`
        SELECT 
          COALESCE(SUM(debit), 0) as totalIncome,
          COALESCE(SUM(credit), 0) as totalExpense
        FROM ${tableName}
      `).first();
    }

    const totalIncome = parseFloat(statsResult?.totalIncome || 0);
    const totalExpense = parseFloat(statsResult?.totalExpense || 0);
    const balance = totalIncome - totalExpense;

    let whereClauses = [];
    let params = [];

    // 🚀 Default Scoped by Active FY (Index Range Scan သာ ဖတ်စေခြင်း)
    if (!isAllFy) {
      whereClauses.push(`fy IN (?, ?)`);
      params.push(activeFy, fyClean);
    }

    if (searchVal) {
      whereClauses.push(`(description LIKE ? OR category LIKE ? OR CAST(debit AS TEXT) LIKE ? OR CAST(credit AS TEXT) LIKE ? OR vr_no LIKE ?)`);
      const p = `%${searchVal}%`;
      params.push(p, p, p, p, p);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    // 🚀 OPTIMIZATION: COUNT(id) using Index
    const countRow = await db.prepare(`SELECT COUNT(id) as count FROM ${tableName} ${whereSql}`).bind(...params).first();
    const totalRows = countRow ? countRow.count : 0;

    // 🚀 OPTIMIZATION: Explicit Columns
    const dataQuery = `
      SELECT id, no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, is_locked, uniqueid 
      FROM ${tableName} 
      ${whereSql} 
      ORDER BY CAST(no AS INTEGER) DESC, id DESC 
      LIMIT ? OFFSET ?
    `;
    const rowsRes = await db.prepare(dataQuery).bind(...params, limit, offset).all();
    const rawRows = rowsRes.results || [];

    const formattedRows = rawRows.map(row => {
      const uid = String(row.uniqueid || '');
      const isAutoLocked = Boolean(
        row.is_locked ||
        uid.startsWith('UNIPROFIT_') ||
        uid.startsWith('UNICASHIER_') ||
        uid.startsWith('TRANS_') ||
        uid.startsWith('DAILY_INC_')
      );

      return {
        id: row.id,
        no: Math.floor(parseFloat(row.no || row.id || 1)),
        date: row.date || '',
        category: row.category || '',
        description: row.description || '',
        method: row.method || (tableName === 'bank' ? 'Bank' : 'Cash'),
        debit: parseFloat(row.debit || 0),
        credit: parseFloat(row.credit || 0),
        balances: parseFloat(row.balances || 0),
        transfer: row.transfer || '',
        vrNo: row.vr_no || '',
        my: row.my || '',
        fy: normalizeFyStr(row.fy || activeFy),
        bookName: row.book_name || rawBook,
        uniqueId: uid || `ID_${row.id}`,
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
    console.error("Error in getBankCashData handler:", err);
    return {
      success: false,
      message: "Bank/Cash စာရင်း ရယူရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message
    };
  }
}

/**
 * 💡 Save Bank / Cash Entry
 */
export async function saveBankCashEntry(db, session, body) {
  try {
    const rawBook = body.bookName || body.book || "cash";
    const tableName = getTableName(rawBook);
    const createdBy = session?.name || body.createdBy || "Admin";

    const entryDate = getMyanmarDateString(body.date);
    const d = new Date(entryDate);
    const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const my = `${monthNames[d.getMonth()]}-${d.getFullYear()}`;
    const fy = normalizeFyStr(body.fy || calculateAcademicFyFromDate(entryDate));

    const debit = parseFloat(body.debit || 0);
    const credit = parseFloat(body.credit || 0);

    const isPrivilegedAdmin = ['Owner', 'Admin', 'Finance', 'Accountant'].includes(session?.role || '');
    const isMigration = isPrivilegedAdmin && Boolean(body.isMigration || body.directImport || body.skipAutoPost);

    const prefix = getTablePrefix(tableName);

    // 🎯 FIX 1: Frontend (Offline Queue သို့မဟုတ် Client Pre-generated) မှ uniqueId ပါလာပါက အတည်ယူသုံးမည်
    const uniqueid = body.uniqueId
      ? String(body.uniqueId).trim()
      : generateUniqueId(prefix || 'BCK');

    // 🎯 FIX 2: 🛡️ IDEMPOTENCY GUARD: ဤ uniqueid ဖြင့် စာရင်းရှိပြီးသားဖြစ်ပါက Duplicate မဖြစ်စေရန် Return ပေးသည်
    const existingCheck = await db.prepare(`SELECT id, vr_no FROM ${tableName} WHERE uniqueid = ?`).bind(uniqueid).first();
    if (existingCheck && !body.isUpdate && !isMigration) {
      return {
        success: true,
        message: "ဤစာရင်းသည် D1 Database ထဲတွင် ရှိနှင့်ပြီးသား ဖြစ်ပါသည်။ (Duplicate Prevented)",
        uniqueId: uniqueid,
        vrNo: existingCheck.vr_no || body.vrNo || ''
      };
    }

    const newNo = (isMigration && body.no) ? parseInt(body.no, 10) : await generateFyNo(db, tableName, fy);
    // 🎯 FIX: ယာယီဘောင်ချာနံပါတ် မဟုတ်မှသာ လက်ခံမည်
    const isTempVr = !body.vrNo || body.isOfflineTempVr || String(body.vrNo).startsWith('TEMP-') || String(body.vrNo).startsWith('OFF-');
    const vrNo = (!isTempVr && body.vrNo) ? body.vrNo : await generateVoucherNo(db, tableName, prefix, entryDate);

    // ⚡ MIGRATION DIRECT IMPORT MODE
    if (isMigration) {
      await db.prepare(`
        INSERT OR REPLACE INTO ${tableName} (
          no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
      `).bind(
        newNo, entryDate, body.category || 'Income', body.description || '',
        body.method || (tableName === 'bank' ? 'Bank' : 'Cash'), debit, credit,
        body.transfer || '', vrNo, my, fy, rawBook, createdBy, uniqueid
      ).run();

      return {
        success: true,
        message: "စာရင်းသစ် အောင်မြင်စွာ တိုက်ရိုက် သွင်းယူပြီးပါပြီ။",
        uniqueId: uniqueid,
        vrNo: vrNo
      };
    }

    // ⚡ LIVE OPERATIONAL MODE: D1 ATOMIC BATCH TRANSACTION
    const batchStatements = [];

    batchStatements.push(
      db.prepare(`
        INSERT INTO ${tableName} (
          no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
      `).bind(
        newNo, entryDate, body.category || 'Income', body.description || '',
        body.method || (tableName === 'bank' ? 'Bank' : 'Cash'), debit, credit,
        body.transfer || '', vrNo, my, fy, rawBook, createdBy, uniqueid
      )
    );

    const isTransfer = String(body.category || '').trim() === 'Transfer' && body.transfer;
    let targetTable = null;

    if (isTransfer) {
      targetTable = getTableName(body.transfer);
      if (targetTable !== tableName) {
        const transferUid = `TRANS_${uniqueid}`;
        const targetStmt = await createTargetTransferStatement(
          db, body, tableName, targetTable, entryDate, my, fy, createdBy, transferUid
        );
        batchStatements.push(targetStmt);
      }
    }

    await db.batch(batchStatements);

    // ⚡ Quota-Shield Recalculate - Incremental (Phase 1)
    await recalculateLedgerBalances(db, tableName, fy, entryDate);
    if (targetTable && targetTable !== tableName) {
      await recalculateLedgerBalances(db, targetTable, fy, entryDate);
    }

    return {
      success: true,
      message: "စာရင်းသစ် အောင်မြင်စွာ သိမ်းဆည်းပြီးပါပြီ။",
      uniqueId: uniqueid,
      vrNo: vrNo
    };
  } catch (err) {
    console.error("Error in saveBankCashEntry handler:", err);
    return {
      success: false,
      message: "စာရင်း သိမ်းဆည်းရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message
    };
  }
}


/**
 * 💡 Update Bank / Cash Entry (With Linked Transfer `no` & `vr_no` Preservation)
 */
export async function updateBankCashEntry(db, session, body) {
  try {
    const rawBook = body.bookName || body.book || "cash";
    const tableName = getTableName(rawBook);
    const uniqueid = body.uniqueId || body.uniqueid;

    if (!uniqueid) {
      return { success: false, message: "Unique ID မပါဝင်ပါ။" };
    }

    const existing = await db.prepare(`SELECT fy, date, transfer, is_locked, uniqueid FROM ${tableName} WHERE uniqueid = ?`).bind(uniqueid).first();
    if (!existing) {
      return { success: false, message: "ပြင်ဆင်မည့် စာရင်း ရှာမတွေ့ပါ။" };
    }

    const policy = verifyRecordMutationPolicy(session, existing.date);
    if (!policy.allowed) {
      return { success: false, message: policy.message };
    }

    const uid = String(existing.uniqueid || '');
    const isAutoLocked = Boolean(existing.is_locked) ||
      uid.startsWith('TRANS_') ||
      uid.startsWith('UNIPROFIT_') ||
      uid.startsWith('UNICASHIER_') ||
      uid.startsWith('DAILY_INC_');

    const isPrivilegedAdmin = ['Owner', 'Admin', 'Finance', 'Accountant'].includes(session?.role || '');

    if (isAutoLocked && !isPrivilegedAdmin) {
      return {
        success: false,
        message: "ဤစာရင်းသည် စနစ်မှ အလိုအလျောက် သို့မဟုတ် အခြားစာအုပ်မှ လွှဲပြောင်းထားသော စာရင်းဖြစ်သဖြင့် မူရင်းစာအုပ်မှသာ ပြင်ဆင်နိုင်ပါသည်။"
      };
    }

    const oldFy = existing.fy ? normalizeFyStr(existing.fy) : null;
    const oldDate = existing.date || '9999-12-31';
    const oldTargetTable = existing.transfer ? getTableName(existing.transfer) : null;
    const transferUid = `TRANS_${uniqueid}`;

    const entryDate = getMyanmarDateString(body.date || existing.date);
    const d = new Date(entryDate);
    const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const my = `${monthNames[d.getMonth()]}-${d.getFullYear()}`;
    const fy = normalizeFyStr(body.fy || calculateAcademicFyFromDate(entryDate));

    const recalcDate = (entryDate < oldDate) ? entryDate : oldDate;

    const debit = parseFloat(body.debit || 0);
    const credit = parseFloat(body.credit || 0);

    const isTransfer = String(body.category || '').trim() === 'Transfer' && body.transfer;
    let targetTable = isTransfer ? getTableName(body.transfer) : null;

    // 🛡️ Preserve existing `no` and `vr_no` in Target Transfer Book if it already exists
    let preservedTargetMeta = null;
    if (targetTable && targetTable !== tableName) {
      const exTarget = await db.prepare(`SELECT no, vr_no, fy FROM ${targetTable} WHERE uniqueid = ?`).bind(transferUid).first();
      if (exTarget) {
        const exTargetFy = exTarget.fy ? normalizeFyStr(exTarget.fy) : fy;
        preservedTargetMeta = {
          no: (exTargetFy === fy) ? exTarget.no : null,
          vrNo: exTarget.vr_no || null
        };
      }
    }

    const batchStatements = [];

    const tables = ['bank', 'cash', 'office', 'kitchen', 'payroll'];
    for (const tbl of tables) {
      batchStatements.push(
        db.prepare(`DELETE FROM ${tbl} WHERE uniqueid = ?`).bind(transferUid)
      );
    }

    batchStatements.push(
      db.prepare(`
        UPDATE ${tableName} SET
          date = ?, category = ?, description = ?, method = ?, debit = ?, credit = ?,
          transfer = ?, my = ?, fy = ?
        WHERE uniqueid = ?
      `).bind(
        entryDate, body.category || 'Income', body.description || '',
        body.method || (tableName === 'bank' ? 'Bank' : 'Cash'), debit, credit,
        body.transfer || '', my, fy, uniqueid
      )
    );

    if (isTransfer && targetTable && targetTable !== tableName) {
      const targetStmt = await createTargetTransferStatement(
        db, body, tableName, targetTable, entryDate, my, fy, session?.name || 'Admin', transferUid, preservedTargetMeta
      );
      batchStatements.push(targetStmt);
    }

    await db.batch(batchStatements);

    // ⚡ Quota-Shield Recalculate
    await recalculateLedgerBalances(db, tableName, fy, recalcDate);
    if (oldFy && oldFy !== fy) {
      await recalculateLedgerBalances(db, tableName, oldFy, oldDate);
    }

    if (targetTable && targetTable !== tableName) {
      await recalculateLedgerBalances(db, targetTable, fy, recalcDate);
    }
    if (oldTargetTable && oldTargetTable !== tableName && oldTargetTable !== targetTable) {
      await recalculateLedgerBalances(db, oldTargetTable, oldFy || fy, oldDate);
    }

    return {
      success: true,
      message: "စာရင်း အောင်မြင်စွာ ပြင်ဆင်ပြီးပါပြီ။"
    };
  } catch (err) {
    console.error("Error in updateBankCashEntry handler:", err);
    return {
      success: false,
      message: "စာရင်း ပြင်ဆင်ရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message
    };
  }
}

/**
 * 💡 Delete Bank / Cash Entry
 */
export async function deleteBankCashEntry(db, session, body) {
  try {
    const rawBook = body.bookName || body.book || "cash";
    const tableName = getTableName(rawBook);
    const uniqueid = body.uniqueId || body.uniqueid;

    if (!uniqueid) {
      return { success: false, message: "Unique ID မပါဝင်ပါ။" };
    }

    // 🚀 OPTIMIZATION: Fetch `no` & `date` for Incremental Recalc + Auto Re-numbering
    const existing = await db.prepare(`SELECT no, fy, date, transfer, is_locked, uniqueid FROM ${tableName} WHERE uniqueid = ?`).bind(uniqueid).first();
    if (!existing) {
      return { success: false, message: "ဖျက်သိမ်းမည့် စာရင်း ရှာမတွေ့ပါ။" };
    }

    // 🎯 Phase 2: Mutation Policy Check
    const policy = verifyRecordMutationPolicy(session, existing.date);
    if (!policy.allowed) {
      return { success: false, message: policy.message };
    }

    const uid = String(existing.uniqueid || '');
    const isAutoLocked = Boolean(existing.is_locked) ||
      uid.startsWith('TRANS_') ||
      uid.startsWith('UNIPROFIT_') ||
      uid.startsWith('UNICASHIER_') ||
      uid.startsWith('DAILY_INC_');

    const isPrivilegedAdmin = ['Owner', 'Admin', 'Finance', 'Accountant'].includes(session?.role || '');

    if (isAutoLocked && !isPrivilegedAdmin) {
      return {
        success: false,
        message: "ဤစာရင်းသည် စနစ်မှ အလိုအလျောက် သို့မဟုတ် အခြားစာအုပ်မှ လွှဲပြောင်းထားသော စာရင်းဖြစ်သဖြင့် မူရင်းစာအုပ်မှသာ ဖျက်သိမ်းနိုင်ပါသည်။"
      };
    }

    const targetFy = existing.fy ? normalizeFyStr(existing.fy) : null;
    const oldDate = existing.date || null;
    const transferUid = `TRANS_${uniqueid}`;

    // Transfer စာရင်းဖြစ်ပါက တစ်ဖက်စာအုပ်၏ မူလ `no` ကိုပါ မဖျက်မီ ကြိုယူထားသည်
    const linkedTable = existing.transfer ? getTableName(existing.transfer) : null;
    let linkedExistingNo = null;
    if (linkedTable && linkedTable !== tableName) {
      const linkedRow = await db.prepare(`SELECT no FROM ${linkedTable} WHERE uniqueid = ?`).bind(transferUid).first();
      if (linkedRow && linkedRow.no) linkedExistingNo = parseInt(linkedRow.no, 10);
    }

    const batchStatements = [
      db.prepare(`DELETE FROM ${tableName} WHERE uniqueid = ?`).bind(uniqueid),
      db.prepare(`DELETE FROM bank WHERE uniqueid = ?`).bind(transferUid),
      db.prepare(`DELETE FROM cash WHERE uniqueid = ?`).bind(transferUid),
      db.prepare(`DELETE FROM office WHERE uniqueid = ?`).bind(transferUid),
      db.prepare(`DELETE FROM kitchen WHERE uniqueid = ?`).bind(transferUid),
      db.prepare(`DELETE FROM payroll WHERE uniqueid = ?`).bind(transferUid)
    ];

    await db.batch(batchStatements);

    // ⚡ ဖျက်လိုက်သော `existing.no` ၏ နောက်တစ်ကြောင်း (existing.no + 1) မှစ၍ နံပါတ်ပြန်တပ်ပြီး Balance ပြန်တွက်မည်
    const nextNo = (existing.no && parseInt(existing.no, 10) > 0) ? parseInt(existing.no, 10) + 1 : null;
    await recalculateLedgerBalances(db, tableName, targetFy, oldDate, nextNo ? { fromNo: nextNo } : {});

    if (linkedTable && linkedTable !== tableName) {
      const linkedNextNo = (linkedExistingNo && linkedExistingNo > 0) ? linkedExistingNo + 1 : null;
      await recalculateLedgerBalances(db, linkedTable, targetFy, oldDate, linkedNextNo ? { fromNo: linkedNextNo } : {});
    }

    return {
      success: true,
      message: "စာရင်း အောင်မြင်စွာ ဖျက်သိမ်းပြီးပါပြီ။"
    };
  } catch (err) {
    console.error("Error in deleteBankCashEntry handler:", err);
    return {
      success: false,
      message: "စာရင်း ဖျက်သိမ်းရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message
    };
  }
}