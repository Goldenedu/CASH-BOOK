/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - MAIN INCOME BOOK HANDLER (CLOUDFLARE D1 - QUOTA-SHIELD V3)
 * File: handlers-income.js (Location: cashbook-api/handlers-income.js)
 * 💡 Features:
 *   - 1-Row Materialized Stats & Total Count via `ledger_meta_stats` (with fail-safe fallback)
 *   - Index-Only Pagination (`ORDER BY no DESC, id DESC`, zero Temp B-Tree Sort)
 *   - Smart Search Routing (Voucher/FYID/StudentID Index Seek + Single-Pass COUNT(*) OVER())
 *   - Unified Edit/Delete `fromNo` Recalculation Queue (Fixed `no` on Edit, Auto Gap-Close on Delete)
 *   - Split Payment Sequential `no` & `vr_no` Collision Fix
 * ==============================================================================
 */

import {
  getMyanmarDateString,
  calculateAcademicFyFromDate,
  getCurrentAcademicYear,
  normalizeFyStr,
  sanitizeFyidStr,
  parseCleanIntId,
  generateVoucherNo,
  generateFyNo,
  recalculateLedgerBalances,
  generateUniqueId,
  verifyRecordMutationPolicy
} from './utils.js';

// ==========================================
// 💡 RECALCULATION QUEUE ENGINE (V3 - `fromNo` Aware)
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

function makePrefixUpperBound(prefix) {
  if (!prefix) return '';
  const lastCode = prefix.charCodeAt(prefix.length - 1);
  return prefix.slice(0, -1) + String.fromCharCode(lastCode + 1);
}

function incrementVoucherNoStr(vrNo) {
  const m = String(vrNo || '').match(/^(.*-)(\d+)$/);
  if (!m) return vrNo;
  const nextNum = parseInt(m[2], 10) + 1;
  return `${m[1]}${String(nextNum).padStart(m[2].length, '0')}`;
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

  const details = [];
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

function formatIncomeRow(row, activeFy) {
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
}

/**
 * 🚀 1-Row Materialized Stats Reader (with Fail-Safe Fallback if table isn't created yet)
 */
async function getIncomeMetaStats(db, isAllFy, activeFy) {
  try {
    if (!isAllFy) {
      const row = await db.prepare(
        `SELECT total_rows, total_debit, total_credit FROM ledger_meta_stats WHERE table_name = 'income' AND fy = ?`
      ).bind(activeFy).first();
      if (row) {
        return {
          found: true,
          totalRows: parseInt(row.total_rows || 0, 10),
          totalIncome: parseFloat(row.total_credit || 0),
          totalExpense: parseFloat(row.total_debit || 0)
        };
      }
      const anyStat = await db.prepare(
        `SELECT 1 as ok FROM ledger_meta_stats WHERE table_name = 'income' LIMIT 1`
      ).first();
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
        WHERE table_name = 'income'
      `).first();
      if (row && parseInt(row.fyCnt || 0, 10) > 0) {
        return {
          found: true,
          totalRows: parseInt(row.total_rows || 0, 10),
          totalIncome: parseFloat(row.total_credit || 0),
          totalExpense: parseFloat(row.total_debit || 0)
        };
      }
    }
  } catch (e) {
    // ledger_meta_stats မဆောက်ရသေးပါက Fallback Query ဖြင့် ဆက်လုပ်မည်
  }
  return { found: false };
}

/**
 * ⚡ Atomic Batch Clean for Linked Income Records
 * - Checks ONLY actually existing rows via UNIQUE index
 * - Captures exact `deletedMinNo` & `deletedCounts` per table for exact Edit/Delete Recalc
 * - Captures `preservedMap` (`no` & `vr_no`) on Update
 */
async function cleanLinkedIncomeEntries(db, uniqueid, captureMeta = false) {
  const emptyMinNo = { income: null, cash: null, bank: null, ca_cash: null, ca_bank: null };
  const emptyCounts = { income: 0, cash: 0, bank: 0, ca_cash: 0, ca_bank: 0 };
  if (!uniqueid) {
    return {
      cash: false, bank: false, ca_cash: false, ca_bank: false,
      deletedMinNo: emptyMinNo, deletedCounts: emptyCounts, preservedMap: new Map()
    };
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
  const deletedCounts = { ...emptyCounts };
  const affected = { income: false, cash: false, bank: false, ca_cash: false, ca_bank: false };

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
      deletedCounts[tbl] = rows.length;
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
    deletedCounts,
    preservedMap
  };
}

/**
 * ⚡ Safe SELECT -> UPDATE/INSERT (Preserves Cashier `no` & `vr_no` on Edit, passes exact `fromNo`)
 */
async function postCashierIndividualLine(db, targetMethod, amount, body, entryDate, my, fy, createdBy, uidSuffix, recalcQueue, preservedMap = null) {
  if (amount <= 0) return;

  const normFy = normalizeFyStr(fy);
  const methodKey = String(targetMethod).toLowerCase() === 'bank' ? 'bank' : 'cash';
  const caTable = methodKey === 'bank' ? 'ca_bank' : 'ca_cash';
  const caPrefix = methodKey === 'bank' ? 'CAB' : 'CAC';

  const caUid = `INCCASHIER_${uidSuffix}`;
  const caDesc = buildStudentDetailedDesc(body, null);

  let targetNo = null;
  const existing = await db.prepare(`SELECT id, no FROM ${caTable} WHERE uniqueid = ?`).bind(caUid).first();
  if (existing) {
    targetNo = existing.no ? parseInt(existing.no, 10) : null;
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
    const caNo = (isSameFy && meta?.no) ? parseInt(meta.no, 10) : await generateFyNo(db, caTable, normFy);
    targetNo = caNo;

    await db.prepare(`
      INSERT INTO ${caTable} (
        no, date, responsibility_person, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
      ) VALUES (?, ?, ?, 'Student Income', ?, ?, ?, 0, 0, '', ?, ?, ?, 'Main Income Book', ?, datetime('now'), ?)
    `).bind(
      caNo, entryDate, createdBy || 'Cashier', caDesc, targetMethod, amount,
      caVrNo, my, normFy, createdBy || 'Cashier', caUid
    ).run();
  }

  recalcQueue?.add(caTable, normFy, entryDate, targetNo);
}

/**
 * ⚡ Safe Daily Income Rollup (Exact `fromNo` Queued Recalc for both Update & Delete)
 */
async function upsertDailyIncomeRollup(db, tableName, entryDate, fy, createdBy, recalcQueue) {
  const normFy = normalizeFyStr(fy);
  const isBank = tableName === 'bank';
  const prefix = isBank ? 'BNK' : 'CAH';
  const methodLabel = isBank ? 'Bank' : 'Cash';
  const uniqueid = `DAILY_INC_${tableName.toUpperCase()}_${entryDate}`;

  // Uses idx_income_date (reads only rows of `entryDate`)
  const stats = await db.prepare(`
    SELECT
      COALESCE(SUM(credit - debit), 0) as netAmount,
      COUNT(DISTINCT student_id) as studentCount
    FROM income
    WHERE date = ? AND (method LIKE ? OR remark LIKE ?)
  `).bind(entryDate, `${methodLabel}%`, `%[Split - ${methodLabel}]%`).first();

  const netAmount = parseFloat(stats?.netAmount || 0);
  const count = parseInt(stats?.studentCount || 0, 10);

  const existing = await db.prepare(`SELECT id, no FROM ${tableName} WHERE uniqueid = ?`).bind(uniqueid).first();

  if (count <= 0 || netAmount <= 0) {
    if (existing) {
      await db.prepare(`DELETE FROM ${tableName} WHERE uniqueid = ?`).bind(uniqueid).run();
      const deletedNo = existing.no ? parseInt(existing.no, 10) : null;
      recalcQueue?.add(tableName, normFy, entryDate, deletedNo);
    }
    return;
  }

  const ddmmyy = formatDDMMYY(entryDate);
  const studentWord = count === 1 ? 'Student' : 'Students';
  const desc = `Daily Income | ${ddmmyy} | ${count} ${studentWord}`;
  const debit = netAmount > 0 ? netAmount : 0;
  const credit = netAmount < 0 ? Math.abs(netAmount) : 0;
  const my = getMonthYearLabel(entryDate);

  let targetNo = null;
  if (existing) {
    targetNo = existing.no ? parseInt(existing.no, 10) : null;
    await db.prepare(`
      UPDATE ${tableName} SET
        date = ?, description = ?, debit = ?, credit = ?, my = ?, fy = ?
      WHERE uniqueid = ?
    `).bind(entryDate, desc, debit, credit, my, normFy, uniqueid).run();
  } else {
    const vrNo = await generateVoucherNo(db, tableName, prefix, entryDate);
    const no = await generateFyNo(db, tableName, normFy);
    targetNo = no;

    await db.prepare(`
      INSERT INTO ${tableName} (
        no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
      ) VALUES (?, ?, 'Student Income', ?, ?, ?, ?, 0, '', ?, ?, ?, 'Main Income Book', ?, datetime('now'), ?)
    `).bind(
      no, entryDate, desc, methodLabel, debit, credit,
      vrNo, my, normFy, createdBy, uniqueid
    ).run();
  }

  recalcQueue?.add(tableName, normFy, entryDate, targetNo);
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
 * ⚡ Post Linked Refund Auto Entries (Preserves `no` & `vr_no` on Edit, passes exact `fromNo`)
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

    let mainTargetNo = null;
    const exMain = await db.prepare(`SELECT id, no FROM ${refundTable} WHERE uniqueid = ?`).bind(mainRefUid).first();
    if (exMain) {
      mainTargetNo = exMain.no ? parseInt(exMain.no, 10) : null;
      await db.prepare(`
        UPDATE ${refundTable} SET
          date = ?, description = ?, credit = ?, my = ?, fy = ?
        WHERE uniqueid = ?
      `).bind(entryDate, refundDesc, debit, my, normFy, mainRefUid).run();
    } else {
      const mainMeta = preservedMap ? preservedMap.get(`${refundTable}:${mainRefUid}`) : null;
      const isSameMainFy = mainMeta && normalizeFyStr(mainMeta.fy || normFy) === normFy;
      const mainVrNo = mainMeta?.vrNo || await generateVoucherNo(db, refundTable, refundPrefix, entryDate);
      const mainNo = (isSameMainFy && mainMeta?.no) ? parseInt(mainMeta.no, 10) : await generateFyNo(db, refundTable, normFy);
      mainTargetNo = mainNo;

      await db.prepare(`
        INSERT INTO ${refundTable} (
          no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
        ) VALUES (?, ?, 'Student Refund', ?, ?, 0, ?, 0, '', ?, ?, ?, 'Main Income Book', ?, datetime('now'), ?)
      `).bind(
        mainNo, entryDate, refundDesc, body.method || 'Cash', debit,
        mainVrNo, my, normFy, createdBy, mainRefUid
      ).run();
    }

    let caTargetNo = null;
    const exCa = await db.prepare(`SELECT id, no FROM ${caTable} WHERE uniqueid = ?`).bind(caRefUid).first();
    if (exCa) {
      caTargetNo = exCa.no ? parseInt(exCa.no, 10) : null;
      await db.prepare(`
        UPDATE ${caTable} SET
          date = ?, responsibility_person = ?, description = ?, credit = ?, my = ?, fy = ?
        WHERE uniqueid = ?
      `).bind(entryDate, createdBy || 'Cashier', refundDesc, debit, my, normFy, caRefUid).run();
    } else {
      const caMeta = preservedMap ? preservedMap.get(`${caTable}:${caRefUid}`) : null;
      const isSameCaFy = caMeta && normalizeFyStr(caMeta.fy || normFy) === normFy;
      const caVrNo = caMeta?.vrNo || await generateVoucherNo(db, caTable, caPrefix, entryDate);
      const caNo = (isSameCaFy && caMeta?.no) ? parseInt(caMeta.no, 10) : await generateFyNo(db, caTable, normFy);
      caTargetNo = caNo;

      await db.prepare(`
        INSERT INTO ${caTable} (
          no, date, responsibility_person, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
        ) VALUES (?, ?, ?, 'Student Refund', ?, ?, 0, ?, 0, '', ?, ?, ?, 'Main Income Book', ?, datetime('now'), ?)
      `).bind(
        caNo, entryDate, createdBy || 'Cashier', refundDesc, body.method || 'Cash', debit,
        caVrNo, my, normFy, createdBy, caRefUid
      ).run();
    }

    recalcQueue?.add(refundTable, normFy, entryDate, mainTargetNo);
    recalcQueue?.add(caTable, normFy, entryDate, caTargetNo);
  }

  // Split ဖြစ်လျှင် ၂ ခုလုံး၊ Single ဖြစ်လျှင် သက်ဆိုင်ရာ method ကိုသာ Rollup Sync လုပ်မည်
  const targetRollupMethod = body.isSplit ? null : (body.method || null);
  await syncDailyIncomeRollupForDate(db, entryDate, normFy, createdBy, targetRollupMethod, recalcQueue);
}

/**
 * 💡 Get Income Data (QUOTA-SHIELD V3: ~51 rows read on page load, Indexed Smart Search)
 */
export async function getIncomeData(db, body) {
  try {
    const searchVal = String(body.searchVal || "").trim();
    const page = Math.max(1, parseInt(body.page || 1, 10) || 1);
    const limit = Math.min(500, Math.max(1, parseInt(body.limit || 50, 10) || 50));
    const offset = (page - 1) * limit;

    const isAllFy = String(body.fy || "").trim().toLowerCase() === 'all';
    const activeFy = normalizeFyStr(body.fy || `FY ${getCurrentAcademicYear()}`);

    // 🚀 1. Stats & Unfiltered Total Rows (1 Row Read via ledger_meta_stats)
    let totalIncome = 0;
    let totalExpense = 0;
    let metaTotalRows = null;

    const metaStats = await getIncomeMetaStats(db, isAllFy, activeFy);
    if (metaStats.found) {
      totalIncome = metaStats.totalIncome;
      totalExpense = metaStats.totalExpense;
      metaTotalRows = metaStats.totalRows;
    } else {
      // Fail-Safe Fallback (ledger_meta_stats မဆောက်ရသေးခင်သာ အလုပ်လုပ်မည်)
      const fallbackRow = !isAllFy
        ? await db.prepare(`
            SELECT COUNT(id) as cnt, COALESCE(SUM(credit), 0) as totalIncome, COALESCE(SUM(debit), 0) as totalExpense
            FROM income WHERE fy = ?
          `).bind(activeFy).first()
        : await db.prepare(`
            SELECT COUNT(id) as cnt, COALESCE(SUM(credit), 0) as totalIncome, COALESCE(SUM(debit), 0) as totalExpense
            FROM income
          `).first();

      totalIncome = parseFloat(fallbackRow?.totalIncome || 0);
      totalExpense = parseFloat(fallbackRow?.totalExpense || 0);
      metaTotalRows = parseInt(fallbackRow?.cnt || 0, 10);
    }

    const balance = totalIncome - totalExpense;

    const baseSelectCols = `id, no, effect_date, date, fy, student_id, fyid, fyid_name, class, category, account_name, method, debit, credit, aut_amount, promo, my, vr_no, remark, uniqueid, is_locked`;
    const baseWhere = !isAllFy ? [`fy = ?`] : [];
    const baseParams = !isAllFy ? [activeFy] : [];

    let rawRows = [];
    let totalRows = 0;

    // 🚀 2. NO SEARCH: Index-Only Range Pagination (50 rows read, zero COUNT scan, zero Temp Sort)
    if (!searchVal) {
      totalRows = metaTotalRows || 0;
      const whereSql = baseWhere.length > 0 ? `WHERE ${baseWhere.join(' AND ')}` : '';
      const dataQuery = `
        SELECT ${baseSelectCols}
        FROM income
        ${whereSql}
        ORDER BY no DESC, id DESC
        LIMIT ? OFFSET ?
      `;
      const rowsRes = await db.prepare(dataQuery).bind(...baseParams, limit, offset).all();
      rawRows = rowsRes.results || [];
    } else {
      // 🚀 3. SMART SEARCH ROUTING
      let handledByFastPath = false;

      // 3A. Voucher Prefix Seek (e.g. INC-021226 / INC-021226-001) -> uses idx_income_fy_vrno
      if (/^[A-Z]{2,5}-\d{4,6}/i.test(searchVal)) {
        const upper = searchVal.toUpperCase();
        const upperBound = makePrefixUpperBound(upper);
        const w = [...baseWhere, `vr_no >= ? AND vr_no < ?`];
        const p = [...baseParams, upper, upperBound];
        const res = await db.prepare(`
          SELECT COUNT(*) OVER() as _total_count, ${baseSelectCols}
          FROM income
          WHERE ${w.join(' AND ')}
          ORDER BY no DESC, id DESC
          LIMIT ? OFFSET ?
        `).bind(...p, limit, offset).all();
        rawRows = res.results || [];
        totalRows = rawRows.length > 0 ? parseInt(rawRows[0]._total_count || 0, 10) : 0;
        handledByFastPath = true;
      }
      // 3B. FYID Prefix Seek (e.g. 2627-STU-0076) -> uses idx_income_fy_fyid
      else if (/^\d{4}-STU-/i.test(searchVal)) {
        const upper = searchVal.toUpperCase();
        const upperBound = makePrefixUpperBound(upper);
        const w = [...baseWhere, `fyid >= ? AND fyid < ?`];
        const p = [...baseParams, upper, upperBound];
        const res = await db.prepare(`
          SELECT COUNT(*) OVER() as _total_count, ${baseSelectCols}
          FROM income
          WHERE ${w.join(' AND ')}
          ORDER BY no DESC, id DESC
          LIMIT ? OFFSET ?
        `).bind(...p, limit, offset).all();
        rawRows = res.results || [];
        totalRows = rawRows.length > 0 ? parseInt(rawRows[0]._total_count || 0, 10) : 0;
        handledByFastPath = true;
      }
      // 3C. Pure Student ID Seek (e.g. "76", "0076", "ID 76") -> uses idx_income_fy_student (Fallback to LIKE if 0 match)
      else {
        const stuMatch = searchVal.match(/^(?:ID\s*[-:\s]*)?(\d{1,5})$/i);
        if (stuMatch) {
          const stuIdNum = parseInt(stuMatch[1], 10);
          if (stuIdNum > 0) {
            const w = [...baseWhere, `student_id = ?`];
            const p = [...baseParams, stuIdNum];
            const res = await db.prepare(`
              SELECT COUNT(*) OVER() as _total_count, ${baseSelectCols}
              FROM income
              WHERE ${w.join(' AND ')}
              ORDER BY no DESC, id DESC
              LIMIT ? OFFSET ?
            `).bind(...p, limit, offset).all();
            const foundRows = res.results || [];
            if (foundRows.length > 0 || offset > 0) {
              rawRows = foundRows;
              totalRows = rawRows.length > 0 ? parseInt(rawRows[0]._total_count || 0, 10) : 0;
              handledByFastPath = true;
            }
          }
        }
      }

      // 3D. General Free-Text Search (Single-Pass COUNT(*) OVER() — cuts 2 full scans down to 1, Index-Ordered)
      if (!handledByFastPath) {
        const likePattern = `%${searchVal}%`;
        const w = [
          ...baseWhere,
          `(fyid_name LIKE ? OR fyid LIKE ? OR CAST(student_id AS TEXT) LIKE ? OR account_name LIKE ? OR category LIKE ? OR class LIKE ? OR vr_no LIKE ? OR remark LIKE ?)`
        ];
        const p = [
          ...baseParams,
          likePattern, likePattern, likePattern, likePattern,
          likePattern, likePattern, likePattern, likePattern
        ];

        const res = await db.prepare(`
          SELECT COUNT(*) OVER() as _total_count, ${baseSelectCols}
          FROM income
          WHERE ${w.join(' AND ')}
          ORDER BY no DESC, id DESC
          LIMIT ? OFFSET ?
        `).bind(...p, limit, offset).all();

        rawRows = res.results || [];
        totalRows = rawRows.length > 0 ? parseInt(rawRows[0]._total_count || 0, 10) : 0;
      }
    }

    const formattedRows = rawRows.map(row => formatIncomeRow(row, activeFy));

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

  const uniqueid = body.uniqueId
    ? String(body.uniqueId).trim()
    : generateUniqueId('INC');

  const recalcQueue = makeRecalcQueue();
  const res = await _saveIncomeEntryCore(db, session, body, uniqueid, isMigration, recalcQueue);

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

      let usedCashNo = null;
      let usedCashVrNo = null;

      if (cashAmt > 0) {
        const cashUid = `${uniqueid}_CASH`;
        const cashMeta = preservedMap ? preservedMap.get(`income:${cashUid}`) : null;
        const cashNo = assignedNo;
        const cashVrNo = cashMeta?.vrNo || await generateVoucherNo(db, 'income', 'INC', entryDate);
        const cashRemark = `[Split - Cash] ${body.remark || ''}`.trim();

        usedCashNo = cashNo;
        usedCashVrNo = cashVrNo;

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

        // 🛠️ FIX: Batch မ run ခင် DB ထပ်မေး၍ cashNo/cashVrNo နှင့် ထပ်နေသည့် Bug ကို ရှင်းထားသည်
        const bankNo = (isSameBankFy && bankMeta?.no)
          ? parseInt(bankMeta.no, 10)
          : (usedCashNo ? usedCashNo + 1 : assignedNo);
        const bankVrNo = bankMeta?.vrNo
          ? bankMeta.vrNo
          : (usedCashVrNo ? incrementVoucherNoStr(usedCashVrNo) : await generateVoucherNo(db, 'income', 'INC', entryDate));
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

/**
 * 💡 Update Income Entry (Preserves `no`/`vr_no`, Heals Gaps on Method/FY/Split Change & Recalcs Balances)
 */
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

    const oldDate = existing.date || null;
    const oldFy = existing.fy ? normalizeFyStr(existing.fy) : null;
    const oldNo = existing.no ? parseInt(existing.no, 10) : null;
    const oldMethod = String(existing.method || 'Cash').toLowerCase();

    const entryDate = getMyanmarDateString(body.date || existing.date);
    const normFy = normalizeFyStr(body.fy || calculateAcademicFyFromDate(entryDate));
    const newMethod = String(body.method || existing.method || 'Cash').toLowerCase();
    const createdBy = session?.name || 'Admin';

    const recalcQueue = makeRecalcQueue();

    // 🛡️ မဖျက်မီ `no` & `vr_no` များကို သိမ်းဆည်းပြီး အမှန်တကယ်ရှိသော Linked rows များကိုသာ ရှင်းလင်းသည်
    const cleanResults = await cleanLinkedIncomeEntries(db, uniqueid, true);
    const minNos = cleanResults.deletedMinNo || {};

    // မူလစာအုပ်များကို `fromNo` အတိအကျဖြင့် Recalc Queue ထဲ ထည့်သည်
    // (Edit တွင် တူညီသော `no` ပြန်ဝင်ပါက `no` မပြောင်းဘဲ Balance ပြန်တွက်ပြီး၊ Method/FY ပြောင်း၍ ဖျက်ခံရပါက `no` Gap ပြန်ပိတ်ပေးမည်)
    if (cleanResults.ca_cash) recalcQueue.add('ca_cash', oldFy || normFy, oldDate || entryDate, minNos.ca_cash);
    if (cleanResults.ca_bank) recalcQueue.add('ca_bank', oldFy || normFy, oldDate || entryDate, minNos.ca_bank);
    if (cleanResults.cash) recalcQueue.add('cash', oldFy || normFy, oldDate || entryDate, minNos.cash);
    if (cleanResults.bank) recalcQueue.add('bank', oldFy || normFy, oldDate || entryDate, minNos.bank);

    // FY ပြောင်းလဲပါက မူလ FY ထဲရှိ `income` နံပါတ်စဉ် ကွက်လပ်ပြန်ပိတ်ရန် Queue ထည့်သည်
    if (oldFy && oldFy !== normFy) {
      recalcQueue.add('income', oldFy, oldDate, minNos.income || oldNo);
    }

    body.isUpdate = true;
    const res = await _saveIncomeEntryCore(db, session, body, uniqueid, false, recalcQueue, cleanResults.preservedMap);

    // Split (2 rows) -> Single (1 row) ပြောင်းလဲ၍ နံပါတ် ၁ ခု ကျော်သွားပါက Gap ပြန်ပိတ်သည်
    const insertedCount = body.isSplit
      ? ((parseFloat(body.cashAmount || 0) > 0 ? 1 : 0) + (parseFloat(body.bankAmount || 0) > 0 ? 1 : 0))
      : 1;
    if (oldFy === normFy && cleanResults.deletedCounts.income > insertedCount && minNos.income) {
      recalcQueue.add('income', normFy, entryDate, minNos.income + 1);
    }

    // ရက်စွဲပြောင်းလဲပါက မူလရက်စွဲ၏ Cash/Bank Rollup ၂ ခုလုံး ပြန်ညှိသည်
    if (oldDate && oldDate !== entryDate) {
      await syncDailyIncomeRollupForDate(db, oldDate, oldFy || normFy, createdBy, null, recalcQueue);
    } else if (oldMethod !== newMethod || body.isSplit) {
      // ရက်စွဲတူပြီး Method ပြောင်းလဲပါက မူလ Method ၏ Daily Rollup ပါ ပြန်ညှိသည်
      await syncDailyIncomeRollupForDate(db, entryDate, normFy, createdBy, oldMethod, recalcQueue);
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
 * 💡 Delete Income Entry (Exact Gap-Closing & Balance Recalc on All Affected Books)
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
    const fy = existing.fy ? normalizeFyStr(existing.fy) : null;

    const recalcQueue = makeRecalcQueue();
    const cleanResults = await cleanLinkedIncomeEntries(db, uniqueid, false);
    const minNos = cleanResults.deletedMinNo || {};

    // အမှန်တကယ် ဖျက်လိုက်ရသော စာအုပ်များကိုသာ ၎င်းတို့၏ မူလ `no` ဖြင့် Recalc Queue ထဲ ထည့်မည်
    if (cleanResults.ca_cash) recalcQueue.add('ca_cash', fy, entryDate, minNos.ca_cash);
    if (cleanResults.ca_bank) recalcQueue.add('ca_bank', fy, entryDate, minNos.ca_bank);
    if (cleanResults.cash) recalcQueue.add('cash', fy, entryDate, minNos.cash);
    if (cleanResults.bank) recalcQueue.add('bank', fy, entryDate, minNos.bank);

    const incMinNo = minNos.income || (existing.no ? parseInt(existing.no, 10) : null);
    recalcQueue.add('income', fy, entryDate, incMinNo);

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