/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - MAIN BANK & CASH BOOKS HANDLER (CLOUDFLARE D1 - WAVE 2)
 * File: handlers-bank-cash.js (Location: cashbook-api/handlers-bank-cash.js)
 * 💡 Features:
 *   - 🚀 1-Row Materialized KPI Stats & Count via `ledger_meta_stats` (with fail-safe fallback)
 *   - ⚡ Index-Only Pagination (`WHERE fy = ? ORDER BY no DESC, id DESC`, Zero Temp B-Tree Sort)
 *   - 🔍 Single-Pass Filtered Search (`COUNT(*) OVER()`)
 *   - 🎯 Exact `{ fromNo }` Incremental Recalc on Save / Edit / FY-Change / Transfer-Change / Delete
 *   - 🛡️ 100% Preserved Features: Linked Transfers, `no`/`vr_no` Preservation, Idempotency, Migration, Policy Guard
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
  "bank book": "bank",
  "main bank book": "bank",
  "cash": "cash",
  "cash book": "cash",
  "main cash book": "cash",
  "office": "office",
  "office book": "office",
  "office exp book": "office",
  "office expense book": "office",
  "kitchen": "kitchen",
  "kitchen book": "kitchen",
  "kitchen exp book": "kitchen",
  "kitchen expense book": "kitchen",
  "payroll": "payroll",
  "payroll book": "payroll",
  "salary book": "payroll",
  "hr payroll exp book": "payroll"
};

function getTableName(rawBook) {
  if (!rawBook) return "cash";
  const key = String(rawBook).trim().toLowerCase();
  return BOOK_TABLE_MAP[key] || "cash";
}

function resolveTransferTargetTable(rawBook) {
  if (!rawBook) return null;
  const key = String(rawBook).trim().toLowerCase();
  return BOOK_TABLE_MAP[key] || null;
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
 * 🚀 1-Row Materialized Stats Reader (Fail-Safe Fallback if table isn't backfilled yet)
 */
async function readTableMetaStats(db, tableName, isAllFy, activeFy) {
  try {
    if (!isAllFy) {
      const row = await db.prepare(
        `SELECT total_rows, total_debit, total_credit FROM ledger_meta_stats WHERE table_name = ? AND fy = ?`
      ).bind(tableName, activeFy).first();
      if (row) {
        return {
          found: true,
          totalRows: parseInt(row.total_rows || 0, 10),
          totalIncome: parseFloat(row.total_debit || 0),
          totalExpense: parseFloat(row.total_credit || 0)
        };
      }
      const anyStat = await db.prepare(
        `SELECT 1 as ok FROM ledger_meta_stats WHERE table_name = ? LIMIT 1`
      ).bind(tableName).first();
      if (anyStat) {
        return { found: true, totalRows: 0, totalIncome: 0, totalExpense: 0 };
      }
    } else {
      const row = await db.prepare(`
        SELECT COUNT(fy) as fyCnt,
               COALESCE(SUM(total_rows), 0) as total_rows,
               COALESCE(SUM(total_debit), 0) as total_debit,
               COALESCE(SUM(total_credit), 0) as total_credit
        FROM ledger_meta_stats
        WHERE table_name = ?
      `).bind(tableName).first();
      if (row && parseInt(row.fyCnt || 0, 10) > 0) {
        return {
          found: true,
          totalRows: parseInt(row.total_rows || 0, 10),
          totalIncome: parseFloat(row.total_debit || 0),
          totalExpense: parseFloat(row.total_credit || 0)
        };
      }
    }
  } catch (e) { }
  return { found: false };
}

/**
 * 💡 Target Transfer Statement Factory (Returns `{ stmt, targetNo }`, Preserves `no` & `vr_no` on Edit)
 */
async function createTargetTransferStatement(db, body, sourceTable, targetTable, entryDate, my, normFy, createdBy, transferUid, preservedMeta = null) {
  const debit = parseFloat(body.debit || 0);
  const credit = parseFloat(body.credit || 0);

  const targetDebit = credit;
  const targetCredit = debit;

  const targetPrefix = getTablePrefix(targetTable);
  const targetVrNo = preservedMeta?.vrNo || await generateVoucherNo(db, targetTable, targetPrefix, entryDate);
  const targetNo = preservedMeta?.no ? parseInt(preservedMeta.no, 10) : await generateFyNo(db, targetTable, normFy);
  const sourceBookTitle = getBookTitle(sourceTable);
  const targetBookTitle = getBookTitle(targetTable);
  const targetDesc = `[Transfer from ${sourceBookTitle}] ${body.description || ''}`.trim();

  let stmt;
  if (targetTable === 'office') {
    stmt = db.prepare(`
      INSERT INTO office (
        no, date, category, description, unit, unit_price, method, debit, credit, balances, liabilities, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid, is_locked
      ) VALUES (?, ?, 'Transfer', ?, 0, 0, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, datetime('now'), ?, 1)
    `).bind(
      targetNo, entryDate, targetDesc, body.method || 'Cash',
      targetDebit, targetCredit, sourceBookTitle, targetVrNo, my, normFy,
      targetBookTitle, createdBy, transferUid
    );
  } else if (targetTable === 'payroll') {
    stmt = db.prepare(`
      INSERT INTO payroll (
        no, date, category, staff_id, description, method, debit, credit, balances, unpaid_bonus, unpaid_fund, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid, is_locked
      ) VALUES (?, ?, 'Transfer', 'Normal', ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?, datetime('now'), ?, 1)
    `).bind(
      targetNo, entryDate, targetDesc, body.method || 'Cash',
      targetDebit, targetCredit, sourceBookTitle, targetVrNo, my, normFy,
      targetBookTitle, createdBy, transferUid
    );
  } else {
    stmt = db.prepare(`
      INSERT INTO ${targetTable} (
        no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid, is_locked
      ) VALUES (?, ?, 'Transfer', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, datetime('now'), ?, 1)
    `).bind(
      targetNo, entryDate, targetDesc, body.method || 'Cash',
      targetDebit, targetCredit, sourceBookTitle, targetVrNo, my, normFy,
      targetBookTitle, createdBy, transferUid
    );
  }

  return { stmt, targetNo };
}

export async function getBankCashData(db, body) {
  try {
    const rawBook = body.bookName || body.book || "cash";
    const tableName = getTableName(rawBook);
    const searchVal = String(body.searchVal || "").trim();
    const dateFrom = String(body.dateFrom || body.fromDate || "").trim();
    const dateTo = String(body.dateTo || body.toDate || "").trim();
    const isExport = body.isExport === true || body.isExport === 'true';

    const page = Math.max(1, parseInt(body.page || 1, 10) || 1);
    const maxLimit = isExport ? 5000 : 2000;
    const limit = Math.min(maxLimit, Math.max(1, parseInt(body.limit || 20, 10) || 20));
    const offset = (page - 1) * limit;

    const activeFy = normalizeFyStr(body.fy || `FY ${getCurrentAcademicYear()}`);
    const isAllFy = String(body.fy || '').trim().toLowerCase() === 'all';

    let totalIncome = 0;
    let totalExpense = 0;
    let metaTotalRows = null;

    if (!isExport) {
      const metaStats = await readTableMetaStats(db, tableName, isAllFy, activeFy);
      if (metaStats.found) {
        totalIncome = metaStats.totalIncome;
        totalExpense = metaStats.totalExpense;
        metaTotalRows = metaStats.totalRows;
      } else {
        const fallbackStats = !isAllFy
          ? await db.prepare(`SELECT COUNT(id) as cnt, COALESCE(SUM(debit), 0) as totalIncome, COALESCE(SUM(credit), 0) as totalExpense FROM ${tableName} WHERE fy = ?`).bind(activeFy).first()
          : await db.prepare(`SELECT COUNT(id) as cnt, COALESCE(SUM(debit), 0) as totalIncome, COALESCE(SUM(credit), 0) as totalExpense FROM ${tableName}`).first();
        totalIncome = parseFloat(fallbackStats?.totalIncome || 0);
        totalExpense = parseFloat(fallbackStats?.totalExpense || 0);
        metaTotalRows = parseInt(fallbackStats?.cnt || 0, 10);
      }
    }

    const balance = totalIncome - totalExpense;
    const whereClauses = !isAllFy ? [`fy = ?`] : [];
    const params = !isAllFy ? [activeFy] : [];

    if (dateFrom) { whereClauses.push(`date >= ?`); params.push(dateFrom); }
    if (dateTo) { whereClauses.push(`date <= ?`); params.push(dateTo); }
    if (searchVal) {
      const p = `%${searchVal}%`;
      whereClauses.push(`(description LIKE ? OR category LIKE ? OR CAST(debit AS TEXT) LIKE ? OR CAST(credit AS TEXT) LIKE ? OR vr_no LIKE ?)`);
      params.push(p, p, p, p, p);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const selectCols = `id, no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, is_locked, uniqueid`;
    const hasFilters = Boolean(searchVal || dateFrom || dateTo);

    let rawRows = [];
    let totalRows = 0;

    if (isExport) {
      const expBatch = [db.prepare(`SELECT ${selectCols} FROM ${tableName} ${whereSql} ORDER BY no DESC, id DESC LIMIT ? OFFSET ?`).bind(...params, limit, offset)];
      if (page === 1) expBatch.push(db.prepare(`SELECT COUNT(id) as c FROM ${tableName} ${whereSql}`).bind(...params));
      const expRes = await db.batch(expBatch);
      rawRows = expRes[0]?.results || [];
      totalRows = (page === 1) ? parseInt(expRes[1]?.results?.[0]?.c || 0, 10) : 0;
    } else if (!hasFilters) {
      totalRows = metaTotalRows || 0;
      const rowsRes = await db.prepare(`SELECT ${selectCols} FROM ${tableName} ${whereSql} ORDER BY no DESC, id DESC LIMIT ? OFFSET ?`).bind(...params, limit, offset).all();
      rawRows = rowsRes.results || [];
    } else {
      const rowsRes = await db.prepare(`SELECT COUNT(*) OVER() as _total_count, ${selectCols} FROM ${tableName} ${whereSql} ORDER BY no DESC, id DESC LIMIT ? OFFSET ?`).bind(...params, limit, offset).all();
      rawRows = rowsRes.results || [];
      totalRows = rawRows.length > 0 ? parseInt(rawRows[0]._total_count || 0, 10) : 0;
    }

    const formattedRows = rawRows.map(row => {
      const uid = String(row.uniqueid || '');
      const isAutoLocked = Boolean(
        row.is_locked ||
        uid.startsWith('UNIPROFIT_') ||
        uid.startsWith('UNICASHIER_') ||
        uid.startsWith('INCMAIN_') ||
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

    return { success: true, data: formattedRows, totalRows, page, limit, stats: { totalIncome, totalExpense, balance } };
  } catch (err) {
    console.error("Error in getBankCashData handler:", err);
    return { success: false, message: "Bank/Cash စာရင်း ရယူရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}

/**
 * 💡 Save Bank / Cash Entry (Atomic Batch + Exact `{ fromNo }` Incremental Recalc)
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
    const uniqueid = body.uniqueId
      ? String(body.uniqueId).trim()
      : generateUniqueId(prefix || 'BCK');

    // 🛡️ IDEMPOTENCY GUARD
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
        vrNo
      };
    }

    // ⚡ LIVE OPERATIONAL MODE: D1 ATOMIC BATCH TRANSACTION
    const batchStatements = [
      db.prepare(`
        INSERT INTO ${tableName} (
          no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
      `).bind(
        newNo, entryDate, body.category || 'Income', body.description || '',
        body.method || (tableName === 'bank' ? 'Bank' : 'Cash'), debit, credit,
        body.transfer || '', vrNo, my, fy, rawBook, createdBy, uniqueid
      )
    ];

    const isTransfer = String(body.category || '').trim() === 'Transfer' && body.transfer;
    let targetTable = null;
    let targetInsertedNo = null;

    if (isTransfer) {
    targetTable = resolveTransferTargetTable(body.transfer);
    if (targetTable && targetTable !== tableName) {
        const transferUid = `TRANS_${uniqueid}`;
        const built = await createTargetTransferStatement(
          db, body, tableName, targetTable, entryDate, my, fy, createdBy, transferUid
        );
        batchStatements.push(built.stmt);
        targetInsertedNo = built.targetNo;
      }
    }

    await db.batch(batchStatements);

    // ⚡ Exact `{ fromNo }` Incremental Recalc (Touches ONLY 1 newly inserted row!)
    await recalculateLedgerBalances(db, tableName, fy, entryDate, { fromNo: newNo });
    if (targetTable && targetTable !== tableName) {
      await recalculateLedgerBalances(db, targetTable, fy, entryDate, targetInsertedNo ? { fromNo: targetInsertedNo } : {});
    }

    return {
      success: true,
      message: "စာရင်းသစ် အောင်မြင်စွာ သိမ်းဆည်းပြီးပါပြီ။",
      uniqueId: uniqueid,
      vrNo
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
 * 💡 Update Bank / Cash Entry (With FY-Change Auto-Sequence + Linked Transfer `no`/`vr_no` Preservation)
 */
export async function updateBankCashEntry(db, session, body) {
  try {
    const rawBook = body.bookName || body.book || "cash";
    const tableName = getTableName(rawBook);
    const uniqueid = body.uniqueId || body.uniqueid;

    if (!uniqueid) {
      return { success: false, message: "Unique ID မပါဝင်ပါ။" };
    }

    const existing = await db.prepare(
      `SELECT no, fy, date, transfer, is_locked, uniqueid FROM ${tableName} WHERE uniqueid = ?`
    ).bind(uniqueid).first();
    if (!existing) {
      return { success: false, message: "ပြင်ဆင်မည့် စာရင်း ရှာမတွေ့ပါ။" };
    }

    const policy = verifyRecordMutationPolicy(session, existing.date);
    if (!policy.allowed) {
      return { success: false, message: policy.message };
    }

    const uid = String(existing.uniqueid || '');
    const isLinkedFromAnotherBook =
      uid.startsWith('TRANS_') ||
      uid.startsWith('UNIPROFIT_') ||
      uid.startsWith('UNICASHIER_') ||
      uid.startsWith('INCMAIN_') ||
      uid.startsWith('DAILY_INC_');

    // 🛡️ STRICT SOURCE-BOOK LOCK: Even Admin/Finance MUST edit/delete transferred rows from the SOURCE book!
    if (isLinkedFromAnotherBook) {
      return {
        success: false,
        message: "ဤစာရင်းသည် အခြားစာအုပ်မှ လွှဲပြောင်း/ချိတ်ဆက်ထားသော စာရင်းဖြစ်သဖြင့် မူရင်းလွှဲပေးသည့် စာအုပ်မှသာ ပြင်ဆင်/ဖျက်သိမ်းနိုင်ပါသည်။"
      };
    }

    const isPrivilegedAdmin = ['Owner', 'Admin', 'Finance', 'Accountant'].includes(session?.role || '');
    if (Boolean(existing.is_locked) && !isPrivilegedAdmin) {
      return {
        success: false,
        message: "ဤစာရင်းသည် Lock ချထားသော စာရင်းဖြစ်သဖြင့် ပြင်ဆင်/ဖျက်သိမ်းခွင့် မရှိပါ။"
      };
    }

    const oldNo = existing.no ? parseInt(existing.no, 10) : null;
    const oldFy = existing.fy ? normalizeFyStr(existing.fy) : null;
    const oldDate = existing.date || '9999-12-31';
    const transferUid = `TRANS_${uniqueid}`;

    const entryDate = getMyanmarDateString(body.date || existing.date);
    const d = new Date(entryDate);
    const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const my = `${monthNames[d.getMonth()]}-${d.getFullYear()}`;
    const fy = normalizeFyStr(body.fy || calculateAcademicFyFromDate(entryDate));

    const fyChanged = Boolean(oldFy && oldFy !== fy);
    const assignedNo = fyChanged ? await generateFyNo(db, tableName, fy) : oldNo;
    const recalcDate = (entryDate < oldDate) ? entryDate : oldDate;

    const debit = parseFloat(body.debit || 0);
    const credit = parseFloat(body.credit || 0);

    const isTransfer = String(body.category || '').trim() === 'Transfer' && body.transfer;
    const targetTable = isTransfer ? resolveTransferTargetTable(body.transfer) : null;

    const batchStatements = [];
    const deletedTransferTables = new Map(); // tbl -> { no, fy }
    let preservedTargetMeta = null;

    // 🛡️ Inspect existing linked Transfer rows ONLY when old or new record involves Transfer
    if (existing.transfer || isTransfer) {
      const tables = ['bank', 'cash', 'office', 'kitchen', 'payroll'];
      const checks = await db.batch(
        tables.map(tbl => db.prepare(`SELECT no, vr_no, fy FROM ${tbl} WHERE uniqueid = ?`).bind(transferUid))
      );
      checks.forEach((res, idx) => {
        const row = res?.results?.[0];
        if (row) {
          const tbl = tables[idx];
          const rFy = row.fy ? normalizeFyStr(row.fy) : (oldFy || fy);
          const rNo = row.no ? parseInt(row.no, 10) : null;
          deletedTransferTables.set(tbl, { no: rNo, fy: rFy });
          batchStatements.push(db.prepare(`DELETE FROM ${tbl} WHERE uniqueid = ?`).bind(transferUid));

          if (targetTable && tbl === targetTable) {
            preservedTargetMeta = {
              no: (rFy === fy) ? rNo : null,
              vrNo: row.vr_no || null
            };
          }
        }
      });
    }

    batchStatements.push(
      db.prepare(`
        UPDATE ${tableName} SET
          no = ?, date = ?, category = ?, description = ?, method = ?, debit = ?, credit = ?,
          transfer = ?, my = ?, fy = ?
        WHERE uniqueid = ?
      `).bind(
        assignedNo, entryDate, body.category || 'Income', body.description || '',
        body.method || (tableName === 'bank' ? 'Bank' : 'Cash'), debit, credit,
        body.transfer || '', my, fy, uniqueid
      )
    );

    let targetInsertedNo = null;
    if (isTransfer && targetTable && targetTable !== tableName) {
      const built = await createTargetTransferStatement(
        db, body, tableName, targetTable, entryDate, my, fy, session?.name || 'Admin', transferUid, preservedTargetMeta
      );
      batchStatements.push(built.stmt);
      targetInsertedNo = built.targetNo;
    }

    await db.batch(batchStatements);

    // ⚡ Exact `{ fromNo }` Recalculate for Primary Book
    await recalculateLedgerBalances(db, tableName, fy, recalcDate, assignedNo ? { fromNo: assignedNo } : {});
    if (fyChanged) {
      await recalculateLedgerBalances(db, tableName, oldFy, oldDate, oldNo ? { fromNo: oldNo + 1 } : {});
    }

    // ⚡ Exact `{ fromNo }` Recalculate for Active & Previously-Linked Transfer Books
    if (targetTable && targetTable !== tableName) {
      await recalculateLedgerBalances(db, targetTable, fy, recalcDate, targetInsertedNo ? { fromNo: targetInsertedNo } : {});
    }
    for (const [delTbl, meta] of deletedTransferTables.entries()) {
      if (delTbl === tableName) continue;
      if (delTbl !== targetTable || meta.fy !== fy) {
        const nextNo = (meta.no && meta.no > 0) ? meta.no + 1 : null;
        await recalculateLedgerBalances(db, delTbl, meta.fy, oldDate, nextNo ? { fromNo: nextNo } : {});
      }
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
 * 💡 Delete Bank / Cash Entry (Atomic Delete + Exact `no` Gap-Closing & Balance Recalc)
 */
export async function deleteBankCashEntry(db, session, body) {
  try {
    const rawBook = body.bookName || body.book || "cash";
    const tableName = getTableName(rawBook);
    const uniqueid = body.uniqueId || body.uniqueid;

    if (!uniqueid) {
      return { success: false, message: "Unique ID မပါဝင်ပါ။" };
    }

    const existing = await db.prepare(
      `SELECT no, fy, date, transfer, is_locked, uniqueid FROM ${tableName} WHERE uniqueid = ?`
    ).bind(uniqueid).first();
    if (!existing) {
      return { success: false, message: "ဖျက်သိမ်းမည့် စာရင်း ရှာမတွေ့ပါ။" };
    }

    const policy = verifyRecordMutationPolicy(session, existing.date);
    if (!policy.allowed) {
      return { success: false, message: policy.message };
    }

    const uid = String(existing.uniqueid || '');
    const isLinkedFromAnotherBook =
      uid.startsWith('TRANS_') ||
      uid.startsWith('UNIPROFIT_') ||
      uid.startsWith('UNICASHIER_') ||
      uid.startsWith('INCMAIN_') ||
      uid.startsWith('DAILY_INC_');

    // 🛡️ STRICT SOURCE-BOOK LOCK: Even Admin/Finance MUST edit/delete transferred rows from the SOURCE book!
    if (isLinkedFromAnotherBook) {
      return {
        success: false,
        message: "ဤစာရင်းသည် အခြားစာအုပ်မှ လွှဲပြောင်း/ချိတ်ဆက်ထားသော စာရင်းဖြစ်သဖြင့် မူရင်းလွှဲပေးသည့် စာအုပ်မှသာ ပြင်ဆင်/ဖျက်သိမ်းနိုင်ပါသည်။"
      };
    }

    const isPrivilegedAdmin = ['Owner', 'Admin', 'Finance', 'Accountant'].includes(session?.role || '');
    if (Boolean(existing.is_locked) && !isPrivilegedAdmin) {
      return {
        success: false,
        message: "ဤစာရင်းသည် Lock ချထားသော စာရင်းဖြစ်သဖြင့် ပြင်ဆင်/ဖျက်သိမ်းခွင့် မရှိပါ။"
      };
    }

    const targetFy = existing.fy ? normalizeFyStr(existing.fy) : null;
    const oldDate = existing.date || null;
    const transferUid = `TRANS_${uniqueid}`;

    const batchStatements = [
      db.prepare(`DELETE FROM ${tableName} WHERE uniqueid = ?`).bind(uniqueid)
    ];

    const linkedRecalcs = [];
    if (existing.transfer || uid.startsWith('TRANS_')) {
      const tables = ['bank', 'cash', 'office', 'kitchen', 'payroll'];
      const checks = await db.batch(
        tables.map(tbl => db.prepare(`SELECT no, fy FROM ${tbl} WHERE uniqueid = ?`).bind(transferUid))
      );
      checks.forEach((res, idx) => {
        const row = res?.results?.[0];
        if (row) {
          const tbl = tables[idx];
          batchStatements.push(db.prepare(`DELETE FROM ${tbl} WHERE uniqueid = ?`).bind(transferUid));
          if (tbl !== tableName) {
            linkedRecalcs.push({
              tbl,
              fy: row.fy ? normalizeFyStr(row.fy) : targetFy,
              no: row.no ? parseInt(row.no, 10) : null
            });
          }
        }
      });
    }

    await db.batch(batchStatements);

    const nextNo = (existing.no && parseInt(existing.no, 10) > 0) ? parseInt(existing.no, 10) + 1 : null;
    await recalculateLedgerBalances(db, tableName, targetFy, oldDate, nextNo ? { fromNo: nextNo } : {});

    for (const item of linkedRecalcs) {
      const linkedNextNo = (item.no && item.no > 0) ? item.no + 1 : null;
      await recalculateLedgerBalances(db, item.tbl, item.fy, oldDate, linkedNextNo ? { fromNo: linkedNextNo } : {});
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