/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - CASHIER SUB-LEDGER HANDLER (CLOUDFLARE D1 - WAVE 2)
 * File: handlers-cashier.js (Location: cashbook-api/handlers-cashier.js)
 * 💡 Features:
 *   - 🚀 1-Row Materialized KPI Stats & Count via `ledger_meta_stats` (with fail-safe fallback)
 *   - ⚡ Index-Only Pagination (`WHERE fy = ? ORDER BY no DESC, id DESC`, Zero Temp B-Tree Sort)
 *   - 🔍 Single-Pass Filtered Search (`COUNT(*) OVER()`)
 *   - 🎯 Exact `{ fromNo }` Incremental Recalc on Save / Edit / FY-Change / Transfer-Change / Delete
 *   - 🛡️ 100% Preserved Features: Today Income Feed, Linked Transfers, `no`/`vr_no` Preservation, Idempotency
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

const CASHIER_TABLE_MAP = {
  "cabank": "ca_bank",
  "ca_bank": "ca_bank",
  "cashier bank book": "ca_bank",
  "cacash": "ca_cash",
  "ca_cash": "ca_cash",
  "cashier cash book": "ca_cash",
  "caoffice": "ca_office",
  "ca_office": "ca_office",
  "cashier office book": "ca_office",
  "cakitchen": "ca_kitchen",
  "ca_kitchen": "ca_kitchen",
  "cashier kitchen book": "ca_kitchen",
  "capayroll": "ca_payroll",
  "ca_payroll": "ca_payroll",
  "cashier payroll book": "ca_payroll"
};

function getCashierMeta(rawBook) {
  const key = String(rawBook || "CABank").trim().toLowerCase();
  const tableName = CASHIER_TABLE_MAP[key] || "ca_bank";

  let prefix = "CAB";
  let bookTitle = "Cashier Bank Book";

  switch (tableName) {
    case 'ca_cash':
      prefix = 'CAC';
      bookTitle = 'Cashier Cash Book';
      break;
    case 'ca_office':
      prefix = 'CAO';
      bookTitle = 'Cashier Office Book';
      break;
    case 'ca_kitchen':
      prefix = 'CAK';
      bookTitle = 'Cashier Kitchen Book';
      break;
    case 'ca_payroll':
      prefix = 'CAP';
      bookTitle = 'Cashier Payroll Book';
      break;
    default:
      prefix = 'CAB';
      bookTitle = 'Cashier Bank Book';
      break;
  }

  return { tableName, prefix, bookTitle };
}

/**
 * 🚀 1-Row Materialized Stats Reader (Fail-Safe Fallback)
 */
async function readCashierMetaStats(db, tableName, isAllFy, activeFy) {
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
 * 💡 Cashier Target Transfer Statement Factory (Returns `{ stmt, targetNo }`)
 */
async function createTargetCashierTransferStatement(db, body, sourceBookTitle, targetTable, targetPrefix, targetBookTitle, entryDate, my, normFy, createdBy, transferUid, preservedMeta = null) {
  const debit = parseFloat(body.debit || 0);
  const credit = parseFloat(body.credit || 0);

  const targetDebit = credit;
  const targetCredit = debit;

  const targetVrNo = preservedMeta?.vrNo || await generateVoucherNo(db, targetTable, targetPrefix, entryDate);
  const targetNo = preservedMeta?.no ? parseInt(preservedMeta.no, 10) : await generateFyNo(db, targetTable, normFy);
  const targetDesc = `[Transfer from ${sourceBookTitle}] ${body.description || ''}`.trim();
  const respPersonVal = body.respPerson || body.responsibility_person || '';

  const stmt = db.prepare(`
    INSERT INTO ${targetTable} (
      no, date, responsibility_person, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid,  is_locked
    ) VALUES (?, ?, ?, 'Transfer', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, datetime('now'), ?, 1)
  `).bind(
    targetNo, entryDate, respPersonVal, targetDesc, body.method || 'Cash',
    targetDebit, targetCredit, sourceBookTitle, targetVrNo, my, normFy,
    targetBookTitle, createdBy, transferUid
  );

  return { stmt, targetNo };
}

/**
 * 💡 Fetch Cashier Sub-Ledger Data (True Server-Side 20-Row Pagination + Date Range + CSV Export)
 */
export async function getCashierData(db, body) {
  try {
    const rawBook = body.bookName || "CABank";
    const { tableName, bookTitle } = getCashierMeta(rawBook);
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

    // 🚀 1. Stats & Unfiltered Count via `ledger_meta_stats` (1 Row Read!)
    let totalIncome = 0;
    let totalExpense = 0;
    let metaTotalRows = null;

    if (!isExport) {
      const metaStats = await readCashierMetaStats(db, tableName, isAllFy, activeFy);
      if (metaStats.found) {
        totalIncome = metaStats.totalIncome;
        totalExpense = metaStats.totalExpense;
        metaTotalRows = metaStats.totalRows;
      } else {
        const fallbackStats = !isAllFy
          ? await db.prepare(`
              SELECT COUNT(id) as cnt, COALESCE(SUM(debit), 0) as totalIncome, COALESCE(SUM(credit), 0) as totalExpense
              FROM ${tableName} WHERE fy = ?
            `).bind(activeFy).first()
          : await db.prepare(`
              SELECT COUNT(id) as cnt, COALESCE(SUM(debit), 0) as totalIncome, COALESCE(SUM(credit), 0) as totalExpense
              FROM ${tableName}
            `).first();

        totalIncome = parseFloat(fallbackStats?.totalIncome || 0);
        totalExpense = parseFloat(fallbackStats?.totalExpense || 0);
        metaTotalRows = parseInt(fallbackStats?.cnt || 0, 10);
      }
    }

    const balance = totalIncome - totalExpense;

    const whereClauses = !isAllFy ? [`fy = ?`] : [];
    const params = !isAllFy ? [activeFy] : [];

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
      whereClauses.push(
        `(description LIKE ? OR category LIKE ? OR responsibility_person LIKE ? OR vr_no LIKE ? OR method LIKE ? OR transfer LIKE ? OR CAST(debit AS TEXT) LIKE ? OR CAST(credit AS TEXT) LIKE ?)`
      );
      params.push(p, p, p, p, p, p, p, p);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const selectCols = `id, no, date, responsibility_person as respPerson, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, is_locked, uniqueid`;

    const hasFilters = Boolean(searchVal || dateFrom || dateTo);
    let rawRows = [];
    let totalRows = 0;

    if (isExport) {
      const expBatch = [
        db.prepare(`SELECT ${selectCols} FROM ${tableName} ${whereSql} ORDER BY no DESC, id DESC LIMIT ? OFFSET ?`).bind(...params, limit, offset)
      ];
      if (page === 1) {
        expBatch.push(db.prepare(`SELECT COUNT(id) as c FROM ${tableName} ${whereSql}`).bind(...params));
      }
      const expRes = await db.batch(expBatch);
      rawRows = expRes[0]?.results || [];
      totalRows = (page === 1) ? parseInt(expRes[1]?.results?.[0]?.c || 0, 10) : 0;
    } else if (!hasFilters) {
      // 🚀 Pure Index-Only Range Pagination (20 rows read, 0 COUNT scan!)
      totalRows = metaTotalRows || 0;
      const rowsRes = await db.prepare(`
        SELECT ${selectCols}
        FROM ${tableName}
        ${whereSql}
        ORDER BY no DESC, id DESC
        LIMIT ? OFFSET ?
      `).bind(...params, limit, offset).all();
      rawRows = rowsRes.results || [];
    } else {
      // 🚀 Single-Pass Filtered Search / Date Range (`COUNT(*) OVER()`)
      const rowsRes = await db.prepare(`
        SELECT COUNT(*) OVER() as _total_count, ${selectCols}
        FROM ${tableName}
        ${whereSql}
        ORDER BY no DESC, id DESC
        LIMIT ? OFFSET ?
      `).bind(...params, limit, offset).all();
      rawRows = rowsRes.results || [];
      totalRows = rawRows.length > 0 ? parseInt(rawRows[0]._total_count || 0, 10) : 0;
    }

    const formattedRows = rawRows.map(row => {
      const uid = String(row.uniqueid || '');
      const isAutoLocked = Boolean(
        row.is_locked ||
        uid.startsWith('UNIPROFIT_') ||
        uid.startsWith('UNICASHIER_') ||
        uid.startsWith('INCCASHIER_') ||
        uid.startsWith('TRANS_') ||
        uid.startsWith('DAILY_INC_')
      );

      return {
        id: row.id,
        no: Math.floor(parseFloat(row.no || row.id || 1)),
        date: row.date || '',
        respPerson: row.respPerson || row.responsibility_person || '',
        category: row.category || '',
        description: row.description || '',
        method: row.method || 'Cash',
        debit: parseFloat(row.debit || 0),
        credit: parseFloat(row.credit || 0),
        balances: parseFloat(row.balances || 0),
        transfer: row.transfer || '',
        vrNo: row.vr_no || '',
        my: row.my || '',
        fy: normalizeFyStr(row.fy || activeFy),
        bookName: row.book_name || bookTitle,
        createdBy: row.created_by || 'Cashier',
        createdAt: row.created_at || '',
        uniqueId: uid || `ID_${row.id}`,
        isLocked: isAutoLocked
      };
    });

    return {
      success: true,
      data: formattedRows,
      totalRows,
      page,
      limit,
      stats: { totalIncome, totalExpense, balance }
    };
  } catch (err) {
    console.error("Error in getCashierData handler:", err);
    return {
      success: false,
      message: "Cashier စာရင်း ရယူရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message
    };
  }
}

/**
 * 💡 Load Today's Student Income Entries Live Feed
 */
export async function getTodayIncomeForCashier(db, body) {
  try {
    const todayDate = body.date ? getMyanmarDateString(body.date) : getMyanmarDateString();
    const page = parseInt(body.page || 1, 10);
    const limit = parseInt(body.limit || 500, 10);
    const offset = (page - 1) * limit;

    const rowsRes = await db.prepare(
      `SELECT student_id, id, no, effect_date, date, fy, fyid, fyid_name, class, category, account_name, method, debit, credit, aut_amount, promo, my, vr_no, remark, uniqueid, is_locked 
       FROM income 
       WHERE date = ? 
       ORDER BY id DESC 
       LIMIT ? OFFSET ?`
    ).bind(todayDate, limit, offset).all();

    const rawRows = rowsRes.results || [];
    const fallbackFy = `FY ${getCurrentAcademicYear()}`;
    const formattedRows = rawRows.map(row => ({
      id: row.student_id || row.id,
      no: Math.floor(parseFloat(row.no || row.id || 1)),
      effDate: row.effect_date || row.date || '',
      date: row.date || '',
      fy: normalizeFyStr(row.fy || fallbackFy),
      fyid: row.fyid || '',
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
      uniqueId: row.uniqueid || `INC_${row.id}`,
      isLocked: Boolean(row.is_locked)
    }));

    return {
      success: true,
      data: formattedRows,
      totalRows: formattedRows.length
    };
  } catch (err) {
    console.error("Error in getTodayIncomeForCashier handler:", err);
    return {
      success: false,
      message: "ယနေ့ ဝင်ငွေစာရင်း ရယူရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message
    };
  }
}

/**
 * 💡 Save Cashier Entry (Atomic Batch + Exact `{ fromNo }` Incremental Recalc)
 */
export async function saveCashierEntry(db, session, body) {
  try {
    const rawBook = body.bookName || "CABank";
    const { tableName, prefix, bookTitle } = getCashierMeta(rawBook);
    const createdBy = session?.name || body.createdBy || "Cashier";

    const entryDate = getMyanmarDateString(body.date);
    const d = new Date(entryDate);
    const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const my = `${monthNames[d.getMonth()]}-${d.getFullYear()}`;
    const fy = normalizeFyStr(body.fy || calculateAcademicFyFromDate(entryDate));

    const debit = parseFloat(body.debit || 0);
    const credit = parseFloat(body.credit || 0);
    const respPersonVal = body.respPerson || body.responsibility_person || '';

    const isPrivilegedAdmin = ['Owner', 'Admin', 'Finance', 'Accountant'].includes(session?.role || '');
    const isMigration = isPrivilegedAdmin && Boolean(body.isMigration || body.directImport || body.skipAutoPost);

    const uniqueid = body.uniqueId
      ? String(body.uniqueId).trim()
      : generateUniqueId(prefix || 'CAS');

    // 🛡️ IDEMPOTENCY GUARD
    const existingCheck = await db.prepare(`SELECT id, vr_no FROM ${tableName} WHERE uniqueid = ?`).bind(uniqueid).first();
    if (existingCheck && !body.isUpdate && !isMigration) {
      return {
        success: true,
        message: "ဤ Cashier စာရင်းသည် D1 Database ထဲတွင် ရှိနှင့်ပြီးသား ဖြစ်ပါသည်။ (Duplicate Prevented)",
        uniqueId: uniqueid,
        vrNo: existingCheck.vr_no || body.vrNo || ''
      };
    }

    const newNo = (isMigration && body.no) ? parseInt(body.no, 10) : await generateFyNo(db, tableName, fy);
    const isTempVr = !body.vrNo || body.isOfflineTempVr || String(body.vrNo).startsWith('TEMP-') || /^OFF-\d{6}$/.test(String(body.vrNo));
    const vrNo = (!isTempVr && body.vrNo)
      ? body.vrNo
      : await generateVoucherNo(db, tableName, prefix, entryDate);

    if (isMigration) {
      await db.prepare(`
        INSERT OR REPLACE INTO ${tableName} (
          no, date, responsibility_person, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
      `).bind(
        newNo, entryDate, respPersonVal, body.category || 'Income', body.description || '',
        body.method || 'Cash', debit, credit, body.transfer || '', vrNo, my, fy,
        bookTitle, createdBy, uniqueid
      ).run();

      return {
        success: true,
        message: "Cashier စာရင်းသစ် အောင်မြင်စွာ တိုက်ရိုက် သွင်းယူပြီးပါပြီ။",
        uniqueId: uniqueid,
        vrNo
      };
    }

    const batchStatements = [
      db.prepare(`
        INSERT INTO ${tableName} (
          no, date, responsibility_person, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
      `).bind(
        newNo, entryDate, respPersonVal, body.category || 'Income', body.description || '',
        body.method || 'Cash', debit, credit, body.transfer || '', vrNo, my, fy,
        bookTitle, createdBy, uniqueid
      )
    ];

    const isTransfer = String(body.category || '').trim() === 'Transfer' && body.transfer;
    let targetTableName = null;
    let targetInsertedNo = null;

    if (isTransfer) {
      const { tableName: targetTable, prefix: targetPrefix, bookTitle: targetBookTitle } = getCashierMeta(body.transfer);
      if (targetTable !== tableName) {
        targetTableName = targetTable;
        const transferUid = `TRANS_${uniqueid}`;
        const targetCheck = await db.prepare(`SELECT id FROM ${targetTable} WHERE uniqueid = ?`).bind(transferUid).first();
        if (!targetCheck) {
          const built = await createTargetCashierTransferStatement(
            db, body, bookTitle, targetTable, targetPrefix, targetBookTitle, entryDate, my, fy, createdBy, transferUid
          );
          batchStatements.push(built.stmt);
          targetInsertedNo = built.targetNo;
        }
      }
    }

    await db.batch(batchStatements);

    // ⚡ Exact `{ fromNo }` Incremental Recalc (Touches ONLY 1 newly inserted row!)
    await recalculateLedgerBalances(db, tableName, fy, entryDate, { fromNo: newNo });
    if (targetTableName && targetTableName !== tableName) {
      await recalculateLedgerBalances(db, targetTableName, fy, entryDate, targetInsertedNo ? { fromNo: targetInsertedNo } : {});
    }

    return {
      success: true,
      message: "Cashier စာရင်းသစ် အောင်မြင်စွာ သိမ်းဆည်းပြီးပါပြီ။",
      uniqueId: uniqueid,
      vrNo
    };
  } catch (err) {
    console.error("Error in saveCashierEntry handler:", err);
    return {
      success: false,
      message: "Cashier စာရင်း သိမ်းဆည်းရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message
    };
  }
}

/**
 * 💡 Update Cashier Entry (With FY-Change Auto-Sequence + Linked Transfer `no`/`vr_no` Preservation)
 */
export async function updateCashierEntry(db, session, body) {
  try {
    const rawBook = body.bookName || "CABank";
    const { tableName, bookTitle } = getCashierMeta(rawBook);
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
    const respPersonVal = body.respPerson || body.responsibility_person || '';

    const isTransfer = String(body.category || '').trim() === 'Transfer' && body.transfer;
    let targetTableName = null;
    let targetMetaObj = null;

    if (isTransfer) {
      targetMetaObj = getCashierMeta(body.transfer);
      if (targetMetaObj.tableName !== tableName) {
        targetTableName = targetMetaObj.tableName;
      }
    }

    const batchStatements = [];
    const deletedTransferTables = new Map();
    let preservedTargetMeta = null;

    if (existing.transfer || isTransfer) {
      const tables = ['ca_bank', 'ca_cash', 'ca_office', 'ca_kitchen', 'ca_payroll'];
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

          if (targetTableName && tbl === targetTableName) {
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
          no = ?, date = ?, responsibility_person = ?, category = ?, description = ?, method = ?,
          debit = ?, credit = ?, transfer = ?, my = ?, fy = ?
        WHERE uniqueid = ?
      `).bind(
        assignedNo, entryDate, respPersonVal, body.category || 'Income', body.description || '',
        body.method || 'Cash', debit, credit, body.transfer || '', my, fy, uniqueid
      )
    );

    let targetInsertedNo = null;
    if (targetTableName && targetMetaObj) {
      const built = await createTargetCashierTransferStatement(
        db, body, bookTitle, targetMetaObj.tableName, targetMetaObj.prefix, targetMetaObj.bookTitle,
        entryDate, my, fy, session?.name || 'Cashier', transferUid, preservedTargetMeta
      );
      batchStatements.push(built.stmt);
      targetInsertedNo = built.targetNo;
    }

    await db.batch(batchStatements);

    // ⚡ Exact `{ fromNo }` Recalculate
    await recalculateLedgerBalances(db, tableName, fy, recalcDate, assignedNo ? { fromNo: assignedNo } : {});
    if (fyChanged) {
      await recalculateLedgerBalances(db, tableName, oldFy, oldDate, oldNo ? { fromNo: oldNo + 1 } : {});
    }

    if (targetTableName && targetTableName !== tableName) {
      await recalculateLedgerBalances(db, targetTableName, fy, recalcDate, targetInsertedNo ? { fromNo: targetInsertedNo } : {});
    }
    for (const [delTbl, meta] of deletedTransferTables.entries()) {
      if (delTbl === tableName) continue;
      if (delTbl !== targetTableName || meta.fy !== fy) {
        const nextNo = (meta.no && meta.no > 0) ? meta.no + 1 : null;
        await recalculateLedgerBalances(db, delTbl, meta.fy, oldDate, nextNo ? { fromNo: nextNo } : {});
      }
    }

    return {
      success: true,
      message: "Cashier စာရင်း အောင်မြင်စွာ ပြင်ဆင်ပြီးပါပြီ။"
    };
  } catch (err) {
    console.error("Error in updateCashierEntry handler:", err);
    return {
      success: false,
      message: "Cashier စာရင်း ပြင်ဆင်ရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message
    };
  }
}

/**
 * 💡 Delete Cashier Entry (Atomic Batch Delete + Exact `no` Gap-Closing & Balance Recalc)
 */
export async function deleteCashierEntry(db, session, body) {
  try {
    const rawBook = body.bookName || "CABank";
    const { tableName } = getCashierMeta(rawBook);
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

    const targetFy = existing.fy ? normalizeFyStr(existing.fy) : null;
    const oldDate = existing.date || null;
    const transferUid = `TRANS_${uniqueid}`;

    const batchStatements = [
      db.prepare(`DELETE FROM ${tableName} WHERE uniqueid = ?`).bind(uniqueid)
    ];

    const linkedRecalcs = [];
    if (existing.transfer || uid.startsWith('TRANS_')) {
      const tables = ['ca_bank', 'ca_cash', 'ca_office', 'ca_kitchen', 'ca_payroll'];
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
      message: "Cashier စာရင်း အောင်မြင်စွာ ဖျက်သိမ်းပြီးပါပြီ။"
    };
  } catch (err) {
    console.error("Error in deleteCashierEntry handler:", err);
    return {
      success: false,
      message: "Cashier စာရင်း ဖျက်သိမ်းရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message
    };
  }
}