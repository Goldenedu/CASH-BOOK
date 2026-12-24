/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - OFFICE, KITCHEN & PAYROLL EXPENSE HANDLER (CLOUDFLARE D1 - WAVE 2)
 * File: handlers-office-kit.js (Location: cashbook-api/handlers-office-kit.js)
 * 💡 Features:
 *   - 🚀 1-Row Materialized KPI Stats & Count via `ledger_meta_stats` (with fail-safe fallback)
 *   - ⚡ Index-Only Pagination (`WHERE fy = ? ORDER BY no DESC, id DESC`, Zero Temp B-Tree Sort)
 *   - 🔍 Single-Pass Filtered Search (`COUNT(*) OVER()`)
 *   - 🎯 Exact `{ fromNo }` Incremental Recalc on Save / Edit / FY-Change / Delete (Primary + Uniform + Transfers)
 *   - 🛡️ Targeted Uniform Cleanup: Only deletes & recalculates books that actually hold linked rows
 *   - 💯 100% Preserved Features: Uniform Stock Sync, CACash/CABank/CAOffice Linked Entries, HR Bonus/Fund Sync
 * ==============================================================================
 */

import {
  getMyanmarDateString,
  calculateAcademicFyFromDate,
  normalizeFyStr,
  parseAccountingNum,
  generateVoucherNo,
  generateFyNo,
  recalculateLedgerBalances,
  generateUniqueId,
  getCurrentAcademicYear,
  verifyRecordMutationPolicy
} from './utils.js';
import { saveHrPayrollForm } from './handlers-payroll-staff.js';

// 🎯 FIX (Bug 5): Strict 3 Expense Tables ONLY (Removed `ca_office`/`ca_kitchen` which belong to handlers-cashier.js)
const BOOK_TABLE_MAP = {
  "kitchen": "kitchen",
  "kitchen book": "kitchen",
  "kitchen exp book": "kitchen",
  "kitchen expense book": "kitchen",
  "office": "office",
  "office book": "office",
  "office exp book": "office",
  "office expense book": "office",
  "payroll": "payroll",
  "payroll book": "payroll",
  "salary book": "payroll",
  "hr payroll exp book": "payroll"
};

// 🎯 FIX (Bug 2): Full 5-Book Transfer Target Map (Aligned with config.js)
const TRANSFER_TARGET_MAP = {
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
  if (!rawBook) return "office";
  const key = String(rawBook).trim().toLowerCase();
  return BOOK_TABLE_MAP[key] || "office";
}

function resolveTransferTargetTable(rawBook) {
  if (!rawBook) return null;
  const key = String(rawBook).trim().toLowerCase();
  return TRANSFER_TARGET_MAP[key] || null;
}

function getTablePrefix(tableName) {
  switch (tableName) {
    case 'bank': return 'BNK';
    case 'cash': return 'CAH';
    case 'kitchen': return 'KIT';
    case 'payroll': return 'SAL';
    default: return 'OFF';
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
 * 💡 FIX (Bug 2): Target Transfer Statement Factory for Expense Books (Mirrors handlers-bank-cash.js)
 */
async function createLinkedTransferStatement(
  db, body, sourceDebit, sourceCredit, sourceTable, targetTable,
  entryDate, my, normFy, createdBy, transferUid, preservedMeta = null
) {
  const targetDebit = sourceCredit;
  const targetCredit = sourceDebit;

  const targetPrefix = getTablePrefix(targetTable);
  const targetVrNo = preservedMeta?.vrNo || await generateVoucherNo(db, targetTable, targetPrefix, entryDate);
  const targetNo = preservedMeta?.no ? parseInt(preservedMeta.no, 10) : await generateFyNo(db, targetTable, normFy);
  const sourceBookTitle = getBookTitle(sourceTable);
  const targetBookTitle = getBookTitle(targetTable);
  const targetDesc = `[Transfer from ${sourceBookTitle}] ${body.description || ''}`.trim();
  const targetMethod = body.method || (targetTable === 'bank' ? 'Bank' : 'Cash');

  let stmt;
  if (targetTable === 'office') {
    stmt = db.prepare(`
      INSERT INTO office (
        no, date, category, description, unit, unit_price, method, debit, credit, balances, liabilities, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid, is_locked
      ) VALUES (?, ?, 'Transfer', ?, 0, 0, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, datetime('now'), ?, 1)
    `).bind(
      targetNo, entryDate, targetDesc, targetMethod,
      targetDebit, targetCredit, sourceBookTitle, targetVrNo, my, normFy,
      targetBookTitle, createdBy, transferUid
    );
  } else if (targetTable === 'payroll') {
    stmt = db.prepare(`
      INSERT INTO payroll (
        no, date, category, staff_id, description, method, debit, credit, balances, unpaid_bonus, unpaid_fund, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid, is_locked
      ) VALUES (?, ?, 'Transfer', 'Normal', ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?, datetime('now'), ?, 1)
    `).bind(
      targetNo, entryDate, targetDesc, targetMethod,
      targetDebit, targetCredit, sourceBookTitle, targetVrNo, my, normFy,
      targetBookTitle, createdBy, transferUid
    );
  } else {
    stmt = db.prepare(`
      INSERT INTO ${targetTable} (
        no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid, is_locked
      ) VALUES (?, ?, 'Transfer', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, datetime('now'), ?, 1)
    `).bind(
      targetNo, entryDate, targetDesc, targetMethod,
      targetDebit, targetCredit, sourceBookTitle, targetVrNo, my, normFy,
      targetBookTitle, createdBy, transferUid
    );
  }

  return { stmt, targetNo };
}

/**
 * 🚀 1-Row Materialized Stats Reader (Fail-Safe Fallback)
 */
async function readExpenseMetaStats(db, tableName, isAllFy, activeFy) {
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

function extractProductId(body = {}, description = '', fallbackId = null) {
  // 🎯 FIX: NEVER treat a DB row's primary key (`existing.id` from office table) as a Product ID!
  if (body && body.productId) return String(body.productId).trim();
  if (body && body.product_id) return String(body.product_id).trim();
  const isDbLedgerRow = Boolean(body && ('uniqueid' in body || 'no' in body || 'book_name' in body));
  if (!isDbLedgerRow && body && body.id) return String(body.id).trim();

  if (description) {
    const str = String(description).trim();
    const match = str.match(/PID\s*0*(\d+)/i);
    if (match && match[1]) return `PID ${match[1].padStart(3, '0')}`;
    const numMatch = str.match(/^(\d+)\s/);
    if (numMatch && numMatch[1]) return `PID ${numMatch[1].padStart(3, '0')}`;
  }

  return fallbackId ? String(fallbackId).trim() : null;
}

/**
 * 🚀 D1 QUOTA-SHIELD: Pure 1-Row Index Seeks (Zero `OR` Full Table Scan!)
 */
async function lookupUniformProduct(db, productId) {
  if (!productId) return null;
  const rawPid = String(productId).trim();
  if (!rawPid) return null;

  const cleanNum = rawPid.replace(/^PID\s*/i, '').trim();
  const isNumericCode = /^\d+$/.test(cleanNum);
  const formattedPid = isNumericCode ? `PID ${cleanNum.padStart(3, '0')}` : rawPid;
  const cols = `id, product_id, opening_stock, selling_unit, unit_price, selling_price`;

  // 1. Primary Seek via `idx_uniform_product_id` (99.9% hit in 1 row read!)
  let item = (formattedPid !== rawPid)
    ? await db.prepare(`SELECT ${cols} FROM uniform_ledger WHERE product_id IN (?, ?) LIMIT 1`).bind(formattedPid, rawPid).first()
    : await db.prepare(`SELECT ${cols} FROM uniform_ledger WHERE product_id = ? LIMIT 1`).bind(rawPid).first();

  if (item) return item;

  // 2. Fallback Seek via `uniqueid` UNIQUE index (if rawPid is a UNI_* key)
  if (rawPid.startsWith('UNI_')) {
    item = await db.prepare(`SELECT ${cols} FROM uniform_ledger WHERE uniqueid = ? LIMIT 1`).bind(rawPid).first();
    if (item) return item;
  }

  // 3. Fallback Seek via PRIMARY KEY `id` (only if explicitly numeric)
  if (isNumericCode) {
    const numId = parseInt(cleanNum, 10);
    if (numId > 0) {
      item = await db.prepare(`SELECT ${cols} FROM uniform_ledger WHERE id = ? LIMIT 1`).bind(numId).first();
    }
  }

  return item || null;
}

function computeUniformProfitFromItem(uniItem, unit, inputUnitPrice, fallbackProfit = 0) {
  if (!unit || unit <= 0) return 0;
  if (uniItem) {
    const costPrice = (inputUnitPrice && inputUnitPrice > 0) ? inputUnitPrice : parseFloat(uniItem.unit_price || 0);
    const sellingPrice = parseFloat(uniItem.selling_price || 0);
    return Math.round(Math.max(0, unit * (sellingPrice - costPrice)) * 100) / 100;
  }
  return Math.round(Math.max(0, parseFloat(fallbackProfit || 0)) * 100) / 100;
}

async function syncUniformStock(db, productId, unitDelta, preloadedItem = null) {
  if ((!productId && !preloadedItem) || !unitDelta || unitDelta === 0) return;
  try {
    const item = preloadedItem || await lookupUniformProduct(db, productId);
    if (item) {
      const openStock = parseFloat(item.opening_stock || 0);
      const currentSellingUnit = parseFloat(item.selling_unit || 0);
      const newSellingUnit = Math.max(0, Math.round((currentSellingUnit + unitDelta) * 100) / 100);
      const newCurrentQty = Math.max(0, Math.round((openStock - newSellingUnit) * 100) / 100);
      const unitPrice = parseFloat(item.unit_price || 0);
      const newStockVal = Math.round((newCurrentQty * unitPrice) * 100) / 100;

      await db.prepare(`
        UPDATE uniform_ledger SET 
          selling_unit = ?, 
          current_qty = ?, 
          total_stock_value = ? 
        WHERE id = ?
      `).bind(newSellingUnit, newCurrentQty, newStockVal, item.id).run();
    }
  } catch (e) {
    console.warn("Uniform Stock Sync Warning:", e);
  }
}

export async function getExpenseData(db, body) {
  try {
    const rawBook = body.bookName || body.book || "office";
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
      const metaStats = await readExpenseMetaStats(db, tableName, isAllFy, activeFy);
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
      whereClauses.push(`(description LIKE ? OR category LIKE ? OR vr_no LIKE ? OR method LIKE ? OR transfer LIKE ? OR CAST(debit AS TEXT) LIKE ? OR CAST(credit AS TEXT) LIKE ?)`);
      params.push(p, p, p, p, p, p, p);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    let selectCols = '';
    if (tableName === 'payroll') {
      selectCols = `id, no, date, category, staff_id, description, method, debit, credit, balances, unpaid_bonus, unpaid_fund, transfer, vr_no, my, fy, book_name, is_locked, uniqueid`;
    } else if (tableName === 'office') {
      selectCols = `id, no, date, category, description, unit, unit_price, method, debit, credit, balances, liabilities, transfer, vr_no, my, fy, book_name, is_locked, uniqueid`;
    } else {
      selectCols = `id, no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, is_locked, uniqueid`;
    }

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
      const isAutoLocked = Boolean(row.is_locked || uid.startsWith('UNIPROFIT_') || uid.startsWith('UNICASHIER_') || uid.startsWith('TRANS_') || uid.startsWith('DAILY_INC_') || uid.startsWith('INCMAIN_'));
      let staffIdVal = String(row.staff_id || '').trim();
      if (!staffIdVal || staffIdVal === '') {
        const descMatch = String(row.description || '').match(/(?:FID|PID)\s*0*(\d+)/i);
        staffIdVal = descMatch ? `${descMatch[0].slice(0, 3).toUpperCase()} ${descMatch[1].padStart(3, '0')}` : 'Normal';
      }
      return {
        id: row.id,
        no: Math.floor(parseFloat(row.no || row.id || 1)),
        date: row.date || '',
        category: row.category || '',
        staffId: staffIdVal,
        description: row.description || '',
        unit: parseFloat(row.unit || 0),
        unitPrice: parseFloat(row.unit_price || 0),
        method: row.method || 'Cash',
        debit: parseFloat(row.debit || 0),
        credit: parseFloat(row.credit || 0),
        balances: parseFloat(row.balances || 0),
        liabilities: parseFloat(row.liabilities || 0),
        unpaidBonus: parseFloat(row.unpaid_bonus || 0),
        unpaidFund: parseFloat(row.unpaid_fund || 0),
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
    console.error("Error in getExpenseData handler:", err);
    return { success: false, message: "Expense ဒေတာ ရယူရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}

/**
 * 💡 Save New Expense Entry (Atomic Batch + Exact `{ fromNo }` Incremental Recalc)
 */
export async function saveExpenseEntry(db, session, body) {
  try {
    const rawBook = body.bookName || body.book || "office";
    const tableName = getTableName(rawBook);

    // 🎯 FIX (Bug 5): Delegate Payroll creation strictly to `saveHrPayrollForm`
    // (Enforces locked salary/bonus/fund & atomic `staff_fulltime` accrual sync!)
    if (tableName === 'payroll') {
      return await saveHrPayrollForm(db, session, body);
    }

    const createdBy = session?.name || body.createdBy || "Admin";

    const entryDate = getMyanmarDateString(body.date);
    const d = new Date(entryDate);
    const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const my = `${monthNames[d.getMonth()]}-${d.getFullYear()}`;
    const fy = normalizeFyStr(body.fy || calculateAcademicFyFromDate(entryDate));

    const debit = parseAccountingNum(body.debit);
    const credit = parseAccountingNum(body.credit);
    const unit = parseFloat(body.unit || 0);
    const unitPrice = parseFloat(body.unitPrice || 0);
    const liabilities = parseAccountingNum(body.liabilities);

    const isPrivilegedAdmin = ['Owner', 'Admin', 'Finance', 'Accountant'].includes(session?.role || '');
    const isMigration = isPrivilegedAdmin && Boolean(body.isMigration || body.directImport || body.skipAutoPost);

    const bookPrefix = getTablePrefix(tableName);
    const uniqueid = body.uniqueId
      ? String(body.uniqueId).trim()
      : generateUniqueId(bookPrefix);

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
    const isTempVr = !body.vrNo || body.isOfflineTempVr || String(body.vrNo).startsWith('TEMP-') || /^OFF-\d{6}$/.test(String(body.vrNo));
    const vrNo = (!isTempVr && body.vrNo)
      ? body.vrNo
      : await generateVoucherNo(db, tableName, bookPrefix, entryDate);

    // ⚡ DIRECT IMPORT / MIGRATION MODE
    if (isMigration) {
      if (tableName === 'kitchen') {
        await db.prepare(`
          INSERT OR REPLACE INTO kitchen (
            no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
        `).bind(
          newNo, entryDate, body.category || 'General', body.description || '',
          body.method || 'Cash', debit, credit, body.transfer || '',
          vrNo, my, fy, rawBook, createdBy, uniqueid
        ).run();
      } else {
        await db.prepare(`
          INSERT OR REPLACE INTO office (
            no, date, category, description, unit, unit_price, method, debit, credit, balances, liabilities, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
        `).bind(
          newNo, entryDate, body.category || 'General', body.description || '',
          unit, unitPrice, body.method || 'Cash', debit, credit, liabilities,
          body.transfer || '', vrNo, my, fy, rawBook, createdBy, uniqueid
        ).run();
      }

      return {
        success: true,
        message: "စာရင်းသစ် အောင်မြင်စွာ တိုက်ရိုက် သွင်းယူပြီးပါပြီ။",
        uniqueId: uniqueid,
        vrNo
      };
    }

    // ⚡ LIVE OPERATIONAL MODE: ATOMIC BATCH TRANSACTION
    const batchStatements = [];

    if (tableName === 'kitchen') {
      batchStatements.push(
        db.prepare(`
          INSERT INTO kitchen (
            no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
        `).bind(
          newNo, entryDate, body.category || 'General', body.description || '',
          body.method || 'Cash', debit, credit, body.transfer || '',
          vrNo, my, fy, rawBook, createdBy, uniqueid
        )
      );
    } else {
      batchStatements.push(
        db.prepare(`
          INSERT INTO office (
            no, date, category, description, unit, unit_price, method, debit, credit, balances, liabilities, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
        `).bind(
          newNo, entryDate, body.category || 'General', body.description || '',
          unit, unitPrice, body.method || 'Cash', debit, credit, liabilities,
          body.transfer || '', vrNo, my, fy, rawBook, createdBy, uniqueid
        )
      );
    }

    // 🎯 FIX (Bug 3): Separate Uniform SALE (`debit > 0, credit === 0`) from PURCHASE (`credit > 0`)
    const isUniform = (tableName === 'office') && (body.category === "Advance Uniform" || body.category === "Advance Unifrom");
    const isUniformSale = isUniform && debit > 0 && credit === 0;
    const method = String(body.method || 'Cash').toLowerCase();
    const targetPid = isUniform ? extractProductId(body, body.description, null) : null;
    const uniformItem = (isUniformSale && targetPid) ? await lookupUniformProduct(db, targetPid) : null;
    const profit = isUniformSale
      ? computeUniformProfitFromItem(uniformItem, unit, unitPrice, body.profit)
      : 0;
    const costDebit = debit;
    const totalCashierIncome = profit;

    const mainTable = (method === 'bank') ? 'bank' : 'cash';
    const caTable = (method === 'bank') ? 'ca_bank' : 'ca_cash';
    let mainInsertedNo = null;
    let caInsertedNo = null;
    let caOffInsertedNo = null;

    if (isUniform) {
      if (isUniformSale && profit > 0) {
        const mainPrefix = (method === 'bank') ? 'BNK' : 'CAH';
        const mainVrNo = await generateVoucherNo(db, mainTable, mainPrefix, entryDate);
        const mainNo = await generateFyNo(db, mainTable, fy);
        mainInsertedNo = mainNo;
        const mainProfitUid = `UNIPROFIT_${uniqueid}`;
        const mainDesc = `[Uniform Profit] ${body.description || ''}`.trim();

        batchStatements.push(
          db.prepare(`
            INSERT INTO ${mainTable} (
              no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
            ) VALUES (?, ?, 'Uniform Profit', ?, ?, ?, 0, 0, '', ?, ?, ?, 'Office Exp Book', ?, datetime('now'), ?)
          `).bind(
            mainNo, entryDate, mainDesc, body.method || 'Cash', profit,
            mainVrNo, my, fy, createdBy, mainProfitUid
          )
        );
      }

      if (isUniformSale && totalCashierIncome > 0) {
        const caPrefix = (method === 'bank') ? 'CAB' : 'CAC';
        const caVrNo = await generateVoucherNo(db, caTable, caPrefix, entryDate);
        const caNo = await generateFyNo(db, caTable, fy);
        caInsertedNo = caNo;
        const caUid = `UNICASHIER_${uniqueid}`;
        const caDesc = String(body.description || '').trim();

        batchStatements.push(
          db.prepare(`
            INSERT INTO ${caTable} (
              no, date, responsibility_person, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
            ) VALUES (?, ?, ?, 'Income Uniform', ?, ?, ?, 0, 0, '', ?, ?, ?, 'Office Exp Book', ?, datetime('now'), ?)
          `).bind(
            caNo, entryDate, createdBy, caDesc, body.method || 'Cash', totalCashierIncome,
            caVrNo, my, fy, createdBy, caUid
          )
        );
      }

      if (costDebit > 0 || credit > 0) {
        const caOffVrNo = await generateVoucherNo(db, 'ca_office', 'CAO', entryDate);
        const caOffNo = await generateFyNo(db, 'ca_office', fy);
        caOffInsertedNo = caOffNo;
        const caOffUid = `UNICASHIER_OFF_${uniqueid}`;
        const caOffDesc = String(body.description || '').trim();

        batchStatements.push(
          db.prepare(`
            INSERT INTO ca_office (
              no, date, responsibility_person, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, '', ?, ?, ?, 'Office Exp Book', ?, datetime('now'), ?)
          `).bind(
            caOffNo, entryDate, createdBy, body.category || 'Advance Uniform', caOffDesc,
            body.method || 'Cash', costDebit, credit, caOffVrNo, my, fy, createdBy, caOffUid
          )
        );
      }
    }

    // 🎯 FIX (Bug 2): Auto-post linked Transfer (`TRANS_${uniqueid}`) to Destination Book
    const isTransfer = String(body.category || '').trim() === 'Transfer' && Boolean(String(body.transfer || '').trim());
    const transferTargetTable = isTransfer ? resolveTransferTargetTable(body.transfer) : null;
    let transferInsertedNo = null;

    if (isTransfer && transferTargetTable && transferTargetTable !== tableName) {
      const transferUid = `TRANS_${uniqueid}`;
      const built = await createLinkedTransferStatement(
        db, body, debit, credit, tableName, transferTargetTable, entryDate, my, fy, createdBy, transferUid
      );
      batchStatements.push(built.stmt);
      transferInsertedNo = built.targetNo;
    }

    await db.batch(batchStatements);

    // 🎯 FIX (Bug 3): Only decrease stock (`selling_unit += unit`) on Uniform SALES, never Purchases!
    if (isUniformSale && (uniformItem || targetPid) && unit > 0) {
      await syncUniformStock(db, targetPid, unit, uniformItem);
    }

    // ⚡ Exact `{ fromNo }` Incremental Recalc
    await recalculateLedgerBalances(db, tableName, fy, entryDate, { fromNo: newNo });
    if (mainInsertedNo) await recalculateLedgerBalances(db, mainTable, fy, entryDate, { fromNo: mainInsertedNo });
    if (caInsertedNo) await recalculateLedgerBalances(db, caTable, fy, entryDate, { fromNo: caInsertedNo });
    if (caOffInsertedNo) await recalculateLedgerBalances(db, 'ca_office', fy, entryDate, { fromNo: caOffInsertedNo });
    if (transferTargetTable && transferTargetTable !== tableName && transferInsertedNo) {
      await recalculateLedgerBalances(db, transferTargetTable, fy, entryDate, { fromNo: transferInsertedNo });
    }

    return {
      success: true,
      message: "စာရင်းသစ် အောင်မြင်စွာ သိမ်းဆည်းပြီးပါပြီ။",
      uniqueId: uniqueid,
      vrNo
    };
  } catch (err) {
    console.error("Error in saveExpenseEntry handler:", err);
    return { success: false, message: "စာရင်း သိမ်းဆည်းရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}

/**
 * 💡 Update Expense Entry (FY-Change Safe + Targeted Uniform Sync + HR Bonus/Fund Delta Sync)
 */
export async function updateExpenseEntry(db, session, body) {
  try {
    const rawBook = body.bookName || body.book || "office";
    const tableName = getTableName(rawBook);
    const uniqueid = body.uniqueId || body.uniqueid;

    if (!uniqueid) return { success: false, message: "Unique ID မပါဝင်ပါ။" };

    let existingQuery = '';
    if (tableName === 'payroll') {
      existingQuery = `SELECT no, fy, date, category, staff_id, description, debit, credit, unpaid_bonus, unpaid_fund, id, transfer, is_locked, uniqueid FROM payroll WHERE uniqueid = ?`;
    } else if (tableName === 'office') {
      existingQuery = `SELECT no, fy, date, unit, description, id, category, debit, credit, transfer, is_locked, uniqueid FROM office WHERE uniqueid = ?`;
    } else {
      existingQuery = `SELECT no, fy, date, description, id, category, transfer, is_locked, uniqueid FROM kitchen WHERE uniqueid = ?`;
    }

    const existing = await db.prepare(existingQuery).bind(uniqueid).first();
    if (!existing) return { success: false, message: "ပြင်ဆင်မည့် စာရင်း ရှာမတွေ့ပါ။" };

    const policy = verifyRecordMutationPolicy(session, existing.date);
    if (!policy.allowed) {
      return { success: false, message: policy.message };
    }

    const uid = String(existing.uniqueid || '');
    const isLinkedFromAnotherBook =
      uid.startsWith('TRANS_') ||
      uid.startsWith('UNIPROFIT_') ||
      uid.startsWith('UNICASHIER_') ||
      uid.startsWith('DAILY_INC_') ||
      uid.startsWith('INCMAIN_');

    if (isLinkedFromAnotherBook) {
      return {
        success: false,
        message: "ဤစာရင်းသည် အခြားစာအုပ်မှ လွှဲပြောင်း/ချိတ်ဆက်ထားသော စာရင်းဖြစ်သဖြင့် မူရင်းလွှဲပေးသည့် စာအုပ်မှသာ ပြင်ဆင်နိုင်ပါသည်။"
      };
    }
    const isPrivilegedAdmin = ['Owner', 'Admin', 'Finance', 'Accountant'].includes(session?.role || '');
    if (Boolean(existing.is_locked) && !isPrivilegedAdmin) {
      return { success: false, message: "ဤစာရင်းသည် Lock ချထားသော စာရင်းဖြစ်သဖြင့် ပြင်ဆင်ခွင့် မရှိပါ။" };
    }

    const oldNo = existing.no ? parseInt(existing.no, 10) : null;
    const oldFy = existing.fy ? normalizeFyStr(existing.fy) : null;
    const oldDate = existing.date || '9999-12-31';
    const oldUnit = parseFloat(existing.unit || 0);
    const oldPid = extractProductId({}, existing.description, null);

    const wasUniform = (tableName === 'office') && (existing.category === "Advance Uniform" || existing.category === "Advance Unifrom");
    const wasUniformSale = wasUniform && parseFloat(existing.debit || 0) > 0 && parseFloat(existing.credit || 0) === 0;
    const isUniform = (tableName === 'office') && (body.category === "Advance Uniform" || body.category === "Advance Unifrom");

    const entryDate = getMyanmarDateString(body.date || existing.date);
    const d = new Date(entryDate);
    const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const my = `${monthNames[d.getMonth()]}-${d.getFullYear()}`;
    const fy = normalizeFyStr(body.fy || calculateAcademicFyFromDate(entryDate));

    const fyChanged = Boolean(oldFy && oldFy !== fy);
    const assignedNo = fyChanged ? await generateFyNo(db, tableName, fy) : oldNo;
    const recalcDate = (entryDate < oldDate) ? entryDate : oldDate;

    const debit = parseAccountingNum(body.debit);
    const credit = parseAccountingNum(body.credit);
    const unit = parseFloat(body.unit || 0);
    const unitPrice = parseFloat(body.unitPrice || 0);
    const liabilities = parseAccountingNum(body.liabilities);

    const isUniformSale = isUniform && debit > 0 && credit === 0;
    const method = String(body.method || 'Cash').toLowerCase();
    const targetPid = isUniform ? extractProductId(body, body.description, null) : null;
    const profit = isUniformSale
      ? await computeServerUniformProfit(db, targetPid, unit, unitPrice, body.profit)
      : 0;
    const costDebit = debit;
    const totalCashierIncome = profit;

    const profitUid = `UNIPROFIT_${uniqueid}`;
    const cashierUid = `UNICASHIER_${uniqueid}`;
    const caOfficeUid = `UNICASHIER_OFF_${uniqueid}`;
    const transferUid = `TRANS_${uniqueid}`;
    const mainTable = (method === 'bank') ? 'bank' : 'cash';
    const caTable = (method === 'bank') ? 'ca_bank' : 'ca_cash';
    const createdBy = session?.name || 'Admin';

    const isTransfer = String(body.category || '').trim() === 'Transfer' && Boolean(String(body.transfer || '').trim());
    const transferTargetTable = isTransfer ? resolveTransferTargetTable(body.transfer) : null;

    const batchStatements = [];

    // 🛡️ Targeted Inspection of Uniform Linked Rows
    const deletedUniRows = new Map(); // tbl -> { no, fy }
    let exMainMeta = null;
    let exCaMeta = null;
    let exCaOffMeta = null;

    if (wasUniform || isUniform) {
      const uniTargets = [
        { tbl: 'cash', uid: profitUid },
        { tbl: 'bank', uid: profitUid },
        { tbl: 'ca_cash', uid: cashierUid },
        { tbl: 'ca_bank', uid: cashierUid },
        { tbl: 'ca_office', uid: caOfficeUid }
      ];
      const checks = await db.batch(
        uniTargets.map(t => db.prepare(`SELECT no, vr_no, fy FROM ${t.tbl} WHERE uniqueid = ?`).bind(t.uid))
      );
      checks.forEach((res, idx) => {
        const row = res?.results?.[0];
        if (row) {
          const t = uniTargets[idx];
          const rFy = row.fy ? normalizeFyStr(row.fy) : (oldFy || fy);
          const rNo = row.no ? parseInt(row.no, 10) : null;
          deletedUniRows.set(t.tbl, { no: rNo, fy: rFy });
          batchStatements.push(db.prepare(`DELETE FROM ${t.tbl} WHERE uniqueid = ?`).bind(t.uid));

          if (isUniform) {
            if (t.tbl === mainTable) exMainMeta = { no: (rFy === fy) ? rNo : null, vrNo: row.vr_no || null };
            if (t.tbl === caTable) exCaMeta = { no: (rFy === fy) ? rNo : null, vrNo: row.vr_no || null };
            if (t.tbl === 'ca_office') exCaOffMeta = { no: (rFy === fy) ? rNo : null, vrNo: row.vr_no || null };
          }
        }
      });
    }

    // 🛡️ FIX (Bug 2): Inspect existing linked Transfer rows (Preserves `no` & `vr_no` on Edit!)
    const deletedTransferTables = new Map(); // tbl -> { no, fy }
    let preservedTransferMeta = null;

    if (existing.transfer || isTransfer) {
      const transTables = ['bank', 'cash', 'office', 'kitchen', 'payroll'];
      const transChecks = await db.batch(
        transTables.map(tbl => db.prepare(`SELECT no, vr_no, fy FROM ${tbl} WHERE uniqueid = ?`).bind(transferUid))
      );
      transChecks.forEach((res, idx) => {
        const row = res?.results?.[0];
        if (row) {
          const tbl = transTables[idx];
          const rFy = row.fy ? normalizeFyStr(row.fy) : (oldFy || fy);
          const rNo = row.no ? parseInt(row.no, 10) : null;
          deletedTransferTables.set(tbl, { no: rNo, fy: rFy });
          batchStatements.push(db.prepare(`DELETE FROM ${tbl} WHERE uniqueid = ?`).bind(transferUid));

          if (transferTargetTable && tbl === transferTargetTable) {
            preservedTransferMeta = {
              no: (rFy === fy) ? rNo : null,
              vrNo: row.vr_no || null
            };
          }
        }
      });
    }

    if (tableName === 'kitchen') {
      batchStatements.push(
        db.prepare(`
          UPDATE kitchen SET no=?, date=?, category=?, description=?, method=?, debit=?, credit=?, transfer=?, my=?, fy=? WHERE uniqueid=?
        `).bind(assignedNo, entryDate, body.category || 'General', body.description || '', body.method || 'Cash', debit, credit, body.transfer || '', my, fy, uniqueid)
      );
    } else if (tableName === 'payroll') {
      const newCategory = String(body.category || 'Full Time Salary').trim();
      const newCatLower = newCategory.toLowerCase();
      const isNewPartTime = newCatLower.includes('part time');
      const isNewFullTime = newCatLower.includes('full time') && !isNewPartTime;
      const isNonStaffCategory = ['Bank Interest', 'Other', 'Opening', 'Closing', 'Transfer'].includes(newCategory);

      if (isNewPartTime && (newCatLower.includes('bonus') || newCatLower.includes('fund'))) {
        return { success: false, message: "Part Time ဝန်ထမ်းများအတွက် Bonus / Fund ခံစားခွင့် မရှိပါ။" };
      }

      if (newCategory === 'Bank Interest' && credit > 0) {
        return { success: false, message: "Bank Interest အတွက် Debit (ရရှိငွေ) သာ ထည့်သွင်းခွင့်ပြုပါသည်။" };
      }

      const staffIdStr = String(body.staffId || '').trim();
      let dbStaffId = 'Normal';
      let newTargetStaffId = null;
      if (!isNonStaffCategory && staffIdStr && staffIdStr.toLowerCase() !== 'normal') {
        const numMatch = staffIdStr.match(/\d+/);
        newTargetStaffId = numMatch ? parseInt(numMatch[0], 10) : null;
        if (newTargetStaffId && newTargetStaffId > 0) {
          const prefix = isNewPartTime ? 'PID' : 'FID';
          dbStaffId = `${prefix} ${String(newTargetStaffId).padStart(3, '0')}`;
        } else {
          newTargetStaffId = null;
        }
      }

      // 🛡️ Fetch Staff Master Record for Strict Server-Side Amount Locking
      let newFtStaffRow = null;
      let newPtStaffRow = null;

      if (isNewFullTime && !isNonStaffCategory) {
        if (newTargetStaffId && newTargetStaffId > 0) {
          newFtStaffRow = await db.prepare(
            `SELECT id, staff_id, total_salary, bonus, fund, unpaid_bonus, unpaid_fund FROM staff_fulltime WHERE staff_id = ? LIMIT 1`
          ).bind(newTargetStaffId).first();
        }
        if (!newFtStaffRow) {
          return {
            success: false,
            message: `Full Time ဝန်ထမ်း (ID ${newTargetStaffId || staffIdStr || '-'}) ကို Staff List တွင် ရှာမတွေ့ပါ။`
          };
        }
      } else if (isNewPartTime && !isNonStaffCategory) {
        if (newTargetStaffId && newTargetStaffId > 0) {
          newPtStaffRow = await db.prepare(
            `SELECT id, staff_id, total_salary FROM staff_parttime WHERE staff_id = ? LIMIT 1`
          ).bind(newTargetStaffId).first();
        }
        if (!newPtStaffRow) {
          return {
            success: false,
            message: `Part Time ဝန်ထမ်း (ID ${newTargetStaffId || staffIdStr || '-'}) ကို Staff List တွင် ရှာမတွေ့ပါ။`
          };
        }
      }

      const extractStaffNumId = (sIdStr, descStr) => {
        if (sIdStr && sIdStr !== 'Normal') {
          const m = String(sIdStr).match(/\d+/);
          if (m) return parseInt(m[0], 10);
        }
        const dm = String(descStr || '').match(/(?:FID|PID|ID|STF)\s*[-:]*\s*(\d+)/i);
        return dm ? parseInt(dm[1], 10) : null;
      };

      const oldCatLower = String(existing.category || '').trim().toLowerCase();
      const isOldPartTime = oldCatLower.includes('part time');
      const isOldFullTime = oldCatLower.includes('full time') && !isOldPartTime;
      const oldAnyStaffId = extractStaffNumId(existing.staff_id, existing.description);
      const oldTargetStaffId = isOldFullTime ? oldAnyStaffId : null;
      const newFtStaffId = newFtStaffRow ? newTargetStaffId : null;

      // 1. Compute Exact OLD Revert Delta first
      let oldRevertBonus = 0;
      let oldRevertFund = 0;
      if (oldTargetStaffId) {
        const oldCred = Math.abs(parseFloat(existing.credit || 0));
        if (oldCatLower.includes('salary')) {
          oldRevertBonus = -Math.abs(parseFloat(existing.unpaid_bonus || 0));
          oldRevertFund = -Math.abs(parseFloat(existing.unpaid_fund || 0));
        } else if (oldCatLower.includes('bonus')) {
          oldRevertBonus = Math.abs(parseFloat(existing.unpaid_bonus || 0)) || oldCred;
        } else if (oldCatLower.includes('fund')) {
          oldRevertFund = Math.abs(parseFloat(existing.unpaid_fund || 0)) || oldCred;
        }
      }

      // 2. 🔒 SERVER-ENFORCED LOCKED CREDIT, BONUS & FUND
      // - Same Staff & Same Category Edit (e.g. Date/Method/Desc edit): Locks strictly to original DB record (0 tampering, 0 historical drift!)
      // - Changed Staff or Changed Category: Locks strictly to the new Staff's current Staff List Matrix / Unpaid Balance!
      let lockedCredit = credit;
      let dbUnpaidBonus = 0;
      let dbUnpaidFund = 0;

      if (isNewFullTime && !isNonStaffCategory && newFtStaffRow) {
        const isSameFtStaff = Boolean(oldTargetStaffId && oldTargetStaffId === newFtStaffId);
        const isSameCategory = (oldCatLower === newCatLower);

        if (isSameFtStaff && isSameCategory) {
          // 🔒 Same Staff & Same Category: Preserve exact DB locked credit/bonus/fund (Method/Date edit cannot alter amount!)
          const exCredit = Math.round(Math.max(0, parseFloat(existing.credit || 0)) * 100) / 100;
          if (newCatLower.includes('salary')) {
            lockedCredit = exCredit > 0 ? exCredit : Math.round(Math.max(0, parseFloat(newFtStaffRow.total_salary || 0)) * 100) / 100;
            dbUnpaidBonus = Math.round(Math.abs(parseFloat(existing.unpaid_bonus || 0)) * 100) / 100;
            dbUnpaidFund = Math.round(Math.abs(parseFloat(existing.unpaid_fund || 0)) * 100) / 100;
          } else if (newCatLower.includes('bonus')) {
            lockedCredit = oldRevertBonus;
            dbUnpaidBonus = -oldRevertBonus;
            dbUnpaidFund = 0;
          } else if (newCatLower.includes('fund')) {
            lockedCredit = oldRevertFund;
            dbUnpaidBonus = 0;
            dbUnpaidFund = -oldRevertFund;
          }
        } else {
          // 🔒 Changed Staff ID or Changed Category: Lock strictly from Staff List (`staff_fulltime`)
          if (newCatLower.includes('salary')) {
            lockedCredit = Math.round(Math.max(0, parseFloat(newFtStaffRow.total_salary || 0)) * 100) / 100;
            dbUnpaidBonus = Math.round(Math.max(0, parseFloat(newFtStaffRow.bonus || 0)) * 100) / 100;
            dbUnpaidFund = Math.round(Math.max(0, parseFloat(newFtStaffRow.fund || 0)) * 100) / 100;
            if (lockedCredit <= 0) {
              return { success: false, message: "ဤ Full Time ဝန်ထမ်း၏ Staff List လစာ (Total Salary) သည် 0 MMK ဖြစ်နေပါသည်။" };
            }
          } else if (newCatLower.includes('bonus')) {
            const effUnpaidBonus = Math.round(
              Math.max(0, parseFloat(newFtStaffRow.unpaid_bonus || 0) + (isSameFtStaff ? oldRevertBonus : 0)) * 100
            ) / 100;
            if (effUnpaidBonus <= 0) {
              return { success: false, message: "ဤဝန်ထမ်းတွင် ထုတ်ပေးရန် Unpaid Bonus လက်ကျန် (0 MMK) မရှိပါ။" };
            }
            lockedCredit = effUnpaidBonus;
            dbUnpaidBonus = -effUnpaidBonus;
            dbUnpaidFund = 0;
          } else if (newCatLower.includes('fund')) {
            const effUnpaidFund = Math.round(
              Math.max(0, parseFloat(newFtStaffRow.unpaid_fund || 0) + (isSameFtStaff ? oldRevertFund : 0)) * 100
            ) / 100;
            if (effUnpaidFund <= 0) {
              return { success: false, message: "ဤဝန်ထမ်းတွင် ထုတ်ပေးရန် Unpaid Fund လက်ကျန် (0 MMK) မရှိပါ။" };
            }
            lockedCredit = effUnpaidFund;
            dbUnpaidBonus = 0;
            dbUnpaidFund = -effUnpaidFund;
          }
        }
      } else if (isNewPartTime && !isNonStaffCategory && newPtStaffRow) {
        const isSamePtStaff = Boolean(isOldPartTime && oldAnyStaffId && oldAnyStaffId === newTargetStaffId);
        const isSameCategory = (oldCatLower === newCatLower);
        if (isSamePtStaff && isSameCategory && parseFloat(existing.credit || 0) > 0) {
          lockedCredit = Math.round(parseFloat(existing.credit || 0) * 100) / 100;
        } else {
          lockedCredit = Math.round(Math.max(0, parseFloat(newPtStaffRow.total_salary || 0)) * 100) / 100;
        }
        dbUnpaidBonus = 0;
        dbUnpaidFund = 0;
        if (lockedCredit <= 0) {
          return { success: false, message: "ဤ Part Time ဝန်ထမ်း၏ Staff List လစာ (Total Salary) သည် 0 MMK ဖြစ်နေပါသည်။" };
        }
      }

      batchStatements.push(
        db.prepare(`
          UPDATE payroll SET no=?, date=?, category=?, staff_id=?, description=?, method=?, debit=?, credit=?, unpaid_bonus=?, unpaid_fund=?, transfer=?, my=?, fy=? WHERE uniqueid=?
        `).bind(assignedNo, entryDate, newCategory, dbStaffId, body.description || '', body.method || 'Cash', debit, lockedCredit, dbUnpaidBonus, dbUnpaidFund, body.transfer || '', my, fy, uniqueid)
      );

      // 3. 🛡️ Exact Old -> New Net Delta Sync on `staff_fulltime` (Zero Double-Add / Zero Double-Subtract!)
      const staffDeltas = new Map();
      const addDelta = (sid, bDelta, fDelta) => {
        if (!sid || (bDelta === 0 && fDelta === 0)) return;
        const cur = staffDeltas.get(sid) || { b: 0, f: 0 };
        cur.b = Math.round((cur.b + bDelta) * 100) / 100;
        cur.f = Math.round((cur.f + fDelta) * 100) / 100;
        staffDeltas.set(sid, cur);
      };

      if (oldTargetStaffId) addDelta(oldTargetStaffId, oldRevertBonus, oldRevertFund);
      if (newFtStaffId) addDelta(newFtStaffId, dbUnpaidBonus, dbUnpaidFund);

      for (const [sid, delta] of staffDeltas.entries()) {
        if (delta.b !== 0 || delta.f !== 0) {
          batchStatements.push(
            db.prepare(`
              UPDATE staff_fulltime
              SET unpaid_bonus = MAX(0, ROUND(COALESCE(unpaid_bonus, 0) + ?, 2)),
                  unpaid_fund  = MAX(0, ROUND(COALESCE(unpaid_fund, 0) + ?, 2))
              WHERE staff_id = ?
            `).bind(delta.b, delta.f, sid)
          );
        }
      }
    } else {
      batchStatements.push(
        db.prepare(`
          UPDATE office SET no=?, date=?, category=?, description=?, unit=?, unit_price=?, method=?, debit=?, credit=?, liabilities=?, transfer=?, my=?, fy=? WHERE uniqueid=?
        `).bind(assignedNo, entryDate, body.category || 'General', body.description || '', unit, unitPrice, body.method || 'Cash', debit, credit, liabilities, body.transfer || '', my, fy, uniqueid)
      );
    }

    const insertedUniTables = new Map(); // tbl -> no

    if (isUniform) {
      if (isUniformSale && profit > 0) {
        const mainPrefix = (method === 'bank') ? 'BNK' : 'CAH';
        const mainVrNo = exMainMeta?.vrNo || await generateVoucherNo(db, mainTable, mainPrefix, entryDate);
        const mainNo = exMainMeta?.no || await generateFyNo(db, mainTable, fy);
        insertedUniTables.set(mainTable, mainNo);
        const mainDesc = `[Uniform Profit] ${body.description || ''}`.trim();

        batchStatements.push(
          db.prepare(`
            INSERT INTO ${mainTable} (
              no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
            ) VALUES (?, ?, 'Uniform Profit', ?, ?, ?, 0, 0, '', ?, ?, ?, 'Office Exp Book', ?, datetime('now'), ?)
          `).bind(
            mainNo, entryDate, mainDesc, body.method || 'Cash', profit,
            mainVrNo, my, fy, createdBy, profitUid
          )
        );
      }

      if (isUniformSale && totalCashierIncome > 0) {
        const caPrefix = (method === 'bank') ? 'CAB' : 'CAC';
        const caVrNo = exCaMeta?.vrNo || await generateVoucherNo(db, caTable, caPrefix, entryDate);
        const caNo = exCaMeta?.no || await generateFyNo(db, caTable, fy);
        insertedUniTables.set(caTable, caNo);
        const caDesc = String(body.description || '').trim();

        batchStatements.push(
          db.prepare(`
            INSERT INTO ${caTable} (
              no, date, responsibility_person, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
            ) VALUES (?, ?, ?, 'Income Uniform', ?, ?, ?, 0, 0, '', ?, ?, ?, 'Office Exp Book', ?, datetime('now'), ?)
          `).bind(
            caNo, entryDate, createdBy, caDesc, body.method || 'Cash', totalCashierIncome,
            caVrNo, my, fy, createdBy, cashierUid
          )
        );
      }

      if (costDebit > 0 || credit > 0) {
        const caOffVrNo = exCaOffMeta?.vrNo || await generateVoucherNo(db, 'ca_office', 'CAO', entryDate);
        const caOffNo = exCaOffMeta?.no || await generateFyNo(db, 'ca_office', fy);
        insertedUniTables.set('ca_office', caOffNo);
        const caOffDesc = String(body.description || '').trim();

        batchStatements.push(
          db.prepare(`
            INSERT INTO ca_office (
              no, date, responsibility_person, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, '', ?, ?, ?, 'Office Exp Book', ?, datetime('now'), ?)
          `).bind(
            caOffNo, entryDate, createdBy, body.category || 'Advance Uniform', caOffDesc,
            body.method || 'Cash', costDebit, credit, caOffVrNo, my, fy, createdBy, caOfficeUid
          )
        );
      }
    }

    // 🎯 FIX (Bug 2): Re-insert updated linked Transfer row in Destination Book
    let transferInsertedNo = null;
    if (isTransfer && transferTargetTable && transferTargetTable !== tableName) {
      const built = await createLinkedTransferStatement(
        db, body, debit, credit, tableName, transferTargetTable,
        entryDate, my, fy, createdBy, transferUid, preservedTransferMeta
      );
      batchStatements.push(built.stmt);
      transferInsertedNo = built.targetNo;
    }

    await db.batch(batchStatements);

    // 🎯 FIX: Same product Edit -> Single Net Delta update (1 write instead of 2 + zero clamping loss!)
    if (wasUniformSale && isUniformSale && oldPid && targetPid && oldPid.toUpperCase() === targetPid.toUpperCase()) {
      const netUnitDelta = Math.round((unit - oldUnit) * 100) / 100;
      if (netUnitDelta !== 0) {
        await syncUniformStock(db, targetPid, netUnitDelta, uniformItem);
      }
    } else {
      if (wasUniformSale && oldPid && oldUnit > 0) {
        await syncUniformStock(db, oldPid, -oldUnit);
      }
      if (isUniformSale && (uniformItem || targetPid) && unit > 0) {
        await syncUniformStock(db, targetPid, unit, uniformItem);
      }
    }

    // ⚡ Exact `{ fromNo }` Recalc for Primary Book
    await recalculateLedgerBalances(db, tableName, fy, recalcDate, assignedNo ? { fromNo: assignedNo } : {});
    if (fyChanged) {
      await recalculateLedgerBalances(db, tableName, oldFy, oldDate, oldNo ? { fromNo: oldNo + 1 } : {});
    }

    // ⚡ Targeted Recalc for Uniform-Affected Books
    for (const [tbl, insNo] of insertedUniTables.entries()) {
      await recalculateLedgerBalances(db, tbl, fy, recalcDate, insNo ? { fromNo: insNo } : {});
    }
    for (const [delTbl, meta] of deletedUniRows.entries()) {
      if (!insertedUniTables.has(delTbl) || meta.fy !== fy) {
        const nextNo = (meta.no && meta.no > 0) ? meta.no + 1 : null;
        await recalculateLedgerBalances(db, delTbl, meta.fy, oldDate, nextNo ? { fromNo: nextNo } : {});
      }
    }

    // ⚡ Targeted Recalc for Active & Previously-Linked Transfer Books
    if (transferTargetTable && transferTargetTable !== tableName && transferInsertedNo) {
      await recalculateLedgerBalances(db, transferTargetTable, fy, recalcDate, { fromNo: transferInsertedNo });
    }
    for (const [delTbl, meta] of deletedTransferTables.entries()) {
      if (delTbl === tableName) continue;
      if (delTbl !== transferTargetTable || meta.fy !== fy) {
        const nextNo = (meta.no && meta.no > 0) ? meta.no + 1 : null;
        await recalculateLedgerBalances(db, delTbl, meta.fy, oldDate, nextNo ? { fromNo: nextNo } : {});
      }
    }

    return { success: true, message: "စာရင်း အောင်မြင်စွာ ပြင်ဆင်ပြီးပါပြီ။" };
  } catch (err) {
    console.error("Error in updateExpenseEntry handler:", err);
    return { success: false, message: "စာရင်း ပြင်ဆင်ရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}

/**
 * 💡 Delete Expense Entry (Atomic Delete + Exact `no` Gap-Closing & Balance Recalc)
 */
export async function deleteExpenseEntry(db, session, body) {
  try {
    const rawBook = body.bookName || body.book || "office";
    const tableName = getTableName(rawBook);
    const uniqueid = body.uniqueId || body.uniqueid;

    if (!uniqueid) return { success: false, message: "Unique ID မပါဝင်ပါ။" };

    let existingQuery = '';
    if (tableName === 'payroll') {
      existingQuery = `SELECT no, fy, date, category, staff_id, description, debit, credit, unpaid_bonus, unpaid_fund, id, transfer, is_locked, uniqueid FROM payroll WHERE uniqueid = ?`;
    } else if (tableName === 'office') {
      existingQuery = `SELECT no, fy, date, category, unit, debit, credit, description, id, transfer, is_locked, uniqueid FROM office WHERE uniqueid = ?`;
    } else {
      existingQuery = `SELECT no, fy, date, category, description, id, transfer, is_locked, uniqueid FROM kitchen WHERE uniqueid = ?`;
    }

    const existing = await db.prepare(existingQuery).bind(uniqueid).first();
    if (!existing) return { success: false, message: "ဖျက်သိမ်းမည့် စာရင်း ရှာမတွေ့ပါ။" };

    const policy = verifyRecordMutationPolicy(session, existing.date);
    if (!policy.allowed) {
      return { success: false, message: policy.message };
    }

    const uid = String(existing.uniqueid || '');
    const isAutoLocked = Boolean(existing.is_locked) ||
      uid.startsWith('TRANS_') ||
      uid.startsWith('UNIPROFIT_') ||
      uid.startsWith('UNICASHIER_') ||
      uid.startsWith('DAILY_INC_') ||
      uid.startsWith('INCMAIN_');

    const isPrivilegedAdmin = ['Owner', 'Admin', 'Finance', 'Accountant'].includes(session?.role || '');
    if (isAutoLocked && !isPrivilegedAdmin) {
      return {
        success: false,
        message: "ဤစာရင်းသည် စနစ်မှ အလိုအလျောက် သို့မဟုတ် အခြားစာအုပ်မှ ချိတ်ဆက်ထားသော စာရင်းဖြစ်သဖြင့် မူရင်းစာအုပ်မှသာ ဖျက်သိမ်းနိုင်ပါသည်။"
      };
    }

    const targetFy = existing.fy ? normalizeFyStr(existing.fy) : null;
    const oldDate = existing.date || null;
    const profitUid = `UNIPROFIT_${uniqueid}`;
    const cashierUid = `UNICASHIER_${uniqueid}`;
    const caOfficeUid = `UNICASHIER_OFF_${uniqueid}`;
    const transferUid = `TRANS_${uniqueid}`;

    const batchStatements = [
      db.prepare(`DELETE FROM ${tableName} WHERE uniqueid = ?`).bind(uniqueid)
    ];

    const linkedRecalcs = new Map(); // `tbl|fy` -> { tbl, fy, minDeletedNo }
    const trackLinked = (tbl, fyVal, noVal) => {
      if (!tbl || tbl === tableName) return;
      const resolvedFy = fyVal ? normalizeFyStr(fyVal) : targetFy;
      const key = `${tbl}|${resolvedFy}`;
      const parsed = (noVal && parseInt(noVal, 10) > 0) ? parseInt(noVal, 10) : null;
      const prev = linkedRecalcs.get(key);
      if (!prev) {
        linkedRecalcs.set(key, { tbl, fy: resolvedFy, minNo: parsed });
      } else if (parsed && (!prev.minNo || parsed < prev.minNo)) {
        prev.minNo = parsed;
      }
    };

    const wasUniform = (tableName === 'office') && (existing.category === "Advance Uniform" || existing.category === "Advance Unifrom");
    const wasUniformSale = wasUniform && parseFloat(existing.debit || 0) > 0 && parseFloat(existing.credit || 0) === 0;

    if (wasUniform) {
      const uniTargets = [
        { tbl: 'cash', uid: profitUid },
        { tbl: 'bank', uid: profitUid },
        { tbl: 'ca_cash', uid: cashierUid },
        { tbl: 'ca_bank', uid: cashierUid },
        { tbl: 'ca_office', uid: caOfficeUid }
      ];
      const uniChecks = await db.batch(
        uniTargets.map(t => db.prepare(`SELECT no, fy FROM ${t.tbl} WHERE uniqueid = ?`).bind(t.uid))
      );
      uniChecks.forEach((res, idx) => {
        const row = res?.results?.[0];
        if (row) {
          const t = uniTargets[idx];
          trackLinked(t.tbl, row.fy, row.no);
          batchStatements.push(db.prepare(`DELETE FROM ${t.tbl} WHERE uniqueid = ?`).bind(t.uid));
        }
      });
    }

    // 🎯 HR PAYROLL BONUS & FUND EXACT REVERT ON DELETE (Full-Time Only, Zero Over-Subtract!)
    if (tableName === 'payroll') {
      const catNorm = String(existing.category || '').trim().toLowerCase();
      const isFullTimeEntry = catNorm.includes('full time') && !catNorm.includes('part time');

      if (isFullTimeEntry) {
        let targetStaffId = null;
        if (existing.staff_id && existing.staff_id !== 'Normal') {
          const numMatch = String(existing.staff_id).match(/\d+/);
          if (numMatch) targetStaffId = parseInt(numMatch[0], 10);
        }
        if (!targetStaffId) {
          const staffIdMatch = String(existing.description || '').match(/(?:FID|ID|STF)\s*[-:]*\s*(\d+)/i);
          if (staffIdMatch) targetStaffId = parseInt(staffIdMatch[1], 10);
        }

        if (targetStaffId) {
          const staffRow = await db.prepare(
            "SELECT id FROM staff_fulltime WHERE staff_id = ? LIMIT 1"
          ).bind(targetStaffId).first();

          if (staffRow) {
            let bRevert = 0;
            let fRevert = 0;
            const oldCred = Math.abs(parseFloat(existing.credit || 0));

            if (catNorm.includes('salary')) {
              // 🛡️ ONLY deduct the exact bonus/fund stored on THIS payroll row (Never fallback to staffRow.bonus!)
              bRevert = -Math.abs(parseFloat(existing.unpaid_bonus || 0));
              fRevert = -Math.abs(parseFloat(existing.unpaid_fund || 0));
            } else if (catNorm.includes('bonus')) {
              bRevert = Math.abs(parseFloat(existing.unpaid_bonus || 0)) || oldCred;
            } else if (catNorm.includes('fund')) {
              fRevert = Math.abs(parseFloat(existing.unpaid_fund || 0)) || oldCred;
            }

            if (bRevert !== 0 || fRevert !== 0) {
              batchStatements.push(
                db.prepare(`
                  UPDATE staff_fulltime
                  SET unpaid_bonus = MAX(0, ROUND(COALESCE(unpaid_bonus, 0) + ?, 2)),
                      unpaid_fund  = MAX(0, ROUND(COALESCE(unpaid_fund, 0) + ?, 2))
                  WHERE id = ?
                `).bind(bRevert, fRevert, staffRow.id)
              );
            }
          }
        }
      }
    }

    if (existing.transfer || uid.startsWith('TRANS_')) {
      const transTables = ['bank', 'cash', 'office', 'kitchen', 'payroll'];
      const transChecks = await db.batch(
        transTables.map(t => db.prepare(`SELECT no, fy FROM ${t} WHERE uniqueid = ?`).bind(transferUid))
      );
      transChecks.forEach((res, idx) => {
        const row = res?.results?.[0];
        if (row) {
          const tbl = transTables[idx];
          trackLinked(tbl, row.fy, row.no);
          batchStatements.push(db.prepare(`DELETE FROM ${tbl} WHERE uniqueid = ?`).bind(transferUid));
        }
      });
    }

    await db.batch(batchStatements);

    if (wasUniformSale) {
      const oldUnit = parseFloat(existing.unit || 0);
      const oldPid = extractProductId({}, existing.description, null);
      if (oldPid && oldUnit > 0) {
        await syncUniformStock(db, oldPid, -oldUnit);
      }
    }

    const nextNo = (existing.no && parseInt(existing.no, 10) > 0) ? parseInt(existing.no, 10) + 1 : null;
    await recalculateLedgerBalances(db, tableName, targetFy, oldDate, nextNo ? { fromNo: nextNo } : {});

    for (const item of linkedRecalcs.values()) {
      const linkedNextNo = (item.minNo && item.minNo > 0) ? item.minNo + 1 : null;
      await recalculateLedgerBalances(db, item.tbl, item.fy, oldDate, linkedNextNo ? { fromNo: linkedNextNo } : {});
    }

    return { success: true, message: "စာရင်း အောင်မြင်စွာ ဖျက်သိမ်းပြီးပါပြီ။" };
  } catch (err) {
    console.error("Error in deleteExpenseEntry handler:", err);
    return { success: false, message: "စာရင်း ဖျက်သိမ်းရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}