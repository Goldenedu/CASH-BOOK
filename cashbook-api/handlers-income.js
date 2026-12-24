/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - MAIN INCOME BOOK HANDLER (CLOUDFLARE D1 - QUOTA-SHIELD V3.2)
 * File: handlers-income.js (Location: cashbook-api/handlers-income.js)
 * 💡 Features:
 *   - 1-Row Materialized Stats & Total Count via `ledger_meta_stats` (with fail-safe fallback)
 *   - Index-Only Pagination (`ORDER BY no DESC, id DESC`, zero Temp B-Tree Sort)
 *   - Smart Search Routing (Voucher/FYID/StudentID Index Seek + Single-Pass COUNT(*) OVER())
 *   - 🛡️ 100% ATOMIC BATCH UPDATE & SPLIT-SAFE SCOPE (Bug #4 Fixed — Zero Data Loss Risk)
 *   - 📊 FY-SCOPED DAILY INCOME ROLLUP: Advance Next-FY Registration & Current-FY Tuition
 *     collected on the same date never overwrite each other in Main Cash/Bank Books!
 *   - Unified Edit/Delete `fromNo` Recalculation Queue (Fixed `no` on Edit, Auto Gap-Close on Delete)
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
  } catch (e) { }
  return { found: false };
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
      } else if (/^\d{4}-STU-/i.test(searchVal)) {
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
      } else {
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

      if (!handledByFastPath) {
        const likePattern = `%${searchVal}%`;
        const charLen = Array.from(searchVal).length;
        let usedFts = false;

        // 🚀 FTS5 Trigram (`MATERIALIZED` + `MATCH` + `CROSS JOIN` -> Forces FTS First, ~30 rows instead of 9,770!)
        if (charLen >= 3) {
          try {
            const ftsMatchExpr = `"${searchVal.replace(/"/g, '""')}"`;
            const ftsSelectCols = `i.id, i.no, i.effect_date, i.date, i.fy, i.student_id, i.fyid, i.fyid_name, i.class, i.category, i.account_name, i.method, i.debit, i.credit, i.aut_amount, i.promo, i.my, i.vr_no, i.remark, i.uniqueid, i.is_locked`;
            const ftsWhereSql = !isAllFy ? `WHERE i.fy = ?` : ``;
            const ftsParams = !isAllFy ? [ftsMatchExpr, activeFy, limit, offset] : [ftsMatchExpr, limit, offset];

            const ftsRes = await db.prepare(`
              WITH matched AS MATERIALIZED (
                SELECT rowid FROM income_fts WHERE income_fts MATCH ?
              )
              SELECT COUNT(*) OVER() as _total_count, ${ftsSelectCols}
              FROM matched m
              CROSS JOIN income i ON i.id = m.rowid
              ${ftsWhereSql}
              ORDER BY i.no DESC, i.id DESC
              LIMIT ? OFFSET ?
            `).bind(...ftsParams).all();

            rawRows = ftsRes.results || [];
            totalRows = rawRows.length > 0 ? parseInt(rawRows[0]._total_count || 0, 10) : 0;
            usedFts = true;
          } catch (ftsErr) {
            // Safe fallback if `income_fts` is not created yet
          }
        }

        if (!usedFts) {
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

// ==========================================
// 🛡️ ATOMIC BATCH PREP & SPLIT-SAFE HELPERS (BUG #4 FIXED)
// ==========================================

/**
 * ⚡ Read-Only Inspector for Linked Income Records (ZERO WRITES — Prepares Atomic Delete Statements)
 */
async function inspectLinkedIncomeEntries(db, uniqueid, { captureMeta = false, includeSplitSiblings = true } = {}) {
  const emptyMinNo = { income: null, cash: null, bank: null, ca_cash: null, ca_bank: null };
  const emptyCounts = { income: 0, cash: 0, bank: 0, ca_cash: 0, ca_bank: 0 };
  if (!uniqueid) {
    return {
      cash: false, bank: false, ca_cash: false, ca_bank: false,
      deletedMinNo: emptyMinNo, deletedCounts: emptyCounts,
      preservedMap: new Map(), deleteStmts: []
    };
  }

  const uidSet = new Set([
    uniqueid,
    `INCMAIN_${uniqueid}`,
    `INCMAIN_REFUND_${uniqueid}`,
    `INCCASHIER_${uniqueid}`,
    `INCCASHIER_REFUND_${uniqueid}`
  ]);

  if (includeSplitSiblings) {
    const baseUid = String(uniqueid).replace(/_(CASH|BANK)$/i, '');
    [
      baseUid,
      `${baseUid}_CASH`,
      `${baseUid}_BANK`,
      `INCMAIN_${baseUid}`,
      `INCMAIN_${baseUid}_CASH`,
      `INCMAIN_${baseUid}_BANK`,
      `INCMAIN_REFUND_${baseUid}`,
      `INCCASHIER_${baseUid}`,
      `INCCASHIER_${baseUid}_CASH`,
      `INCCASHIER_${baseUid}_BANK`,
      `INCCASHIER_REFUND_${baseUid}`
    ].forEach(u => uidSet.add(u));
  }

  const uids = Array.from(uidSet);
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

  return {
    cash: affected.cash,
    bank: affected.bank,
    ca_cash: affected.ca_cash,
    ca_bank: affected.ca_bank,
    deletedMinNo,
    deletedCounts,
    preservedMap,
    deleteStmts
  };
}

/**
 * 💡 In-Memory Sequence Allocator (Prevents `no` / `vr_no` collisions when inserting multiple rows into same table in 1 atomic batch)
 */
async function allocateLedgerSeq(db, allocState, tableName, prefix, normFy, entryDate, preferredNo = null, preferredVrNo = null) {
  const key = `${tableName}|${normFy}`;
  let state = allocState.get(key);
  if (!state) {
    state = { lastNo: null, lastVrNo: null };
    allocState.set(key, state);
  }

  let no;
  if (preferredNo && !isNaN(parseInt(preferredNo, 10))) {
    no = parseInt(preferredNo, 10);
  } else if (state.lastNo !== null) {
    no = state.lastNo + 1;
  } else {
    no = await generateFyNo(db, tableName, normFy);
  }
  state.lastNo = (state.lastNo === null || no > state.lastNo) ? no : state.lastNo;

  let vrNo;
  if (preferredVrNo) {
    vrNo = preferredVrNo;
  } else if (state.lastVrNo !== null) {
    vrNo = incrementVoucherNoStr(state.lastVrNo);
  } else {
    vrNo = await generateVoucherNo(db, tableName, prefix, entryDate);
  }
  state.lastVrNo = vrNo;

  return { no, vrNo };
}

/**
 * ⚡ Build Cashier Individual Line INSERT Statement (Read-Only Prep for Atomic Batch)
 */
async function buildCashierIndividualLineStmt(db, allocState, targetMethod, amount, body, entryDate, my, fy, createdBy, uidSuffix, recalcQueue, preservedMap = null) {
  if (amount <= 0) return null;

  const normFy = normalizeFyStr(fy);
  const methodKey = String(targetMethod).toLowerCase() === 'bank' ? 'bank' : 'cash';
  const caTable = methodKey === 'bank' ? 'ca_bank' : 'ca_cash';
  const caPrefix = methodKey === 'bank' ? 'CAB' : 'CAC';

  const caUid = `INCCASHIER_${uidSuffix}`;
  const caDesc = buildStudentDetailedDesc(body, null);

  const meta = preservedMap ? preservedMap.get(`${caTable}:${caUid}`) : null;
  const isSameFy = meta && normalizeFyStr(meta.fy || normFy) === normFy;

  const { no: caNo, vrNo: caVrNo } = await allocateLedgerSeq(
    db, allocState, caTable, caPrefix, normFy, entryDate,
    (isSameFy && meta?.no) ? meta.no : null,
    meta?.vrNo || null
  );

  recalcQueue?.add(caTable, normFy, entryDate, caNo);

  return db.prepare(`
    INSERT INTO ${caTable} (
      no, date, responsibility_person, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
    ) VALUES (?, ?, ?, 'Student Income', ?, ?, ?, 0, 0, '', ?, ?, ?, 'Main Income Book', ?, datetime('now'), ?)
  `).bind(
    caNo, entryDate, createdBy || 'Cashier', caDesc, targetMethod, amount,
    caVrNo, my, normFy, createdBy || 'Cashier', caUid
  );
}

/**
 * ⚡ Build Linked Refund INSERT Statements (Read-Only Prep for Atomic Batch)
 */
async function buildRefundAutoStmts(db, allocState, body, entryDate, my, fy, createdBy, uniqueid, recalcQueue, preservedMap = null) {
  const stmts = [];
  const normFy = normalizeFyStr(fy);
  const method = String(body.method || 'Cash').toLowerCase();
  const debit = parseFloat(body.debit || 0);

  if (debit <= 0) return stmts;

  const refundTable = (method === 'bank') ? 'bank' : 'cash';
  const refundPrefix = (method === 'bank') ? 'BNK' : 'CAH';
  const refundDesc = buildStudentDetailedDesc(body, 'Student Refund');
  const mainRefUid = `INCMAIN_REFUND_${uniqueid}`;

  const caTable = (method === 'bank') ? 'ca_bank' : 'ca_cash';
  const caPrefix = (method === 'bank') ? 'CAB' : 'CAC';
  const caRefUid = `INCCASHIER_REFUND_${uniqueid}`;

  const mainMeta = preservedMap ? preservedMap.get(`${refundTable}:${mainRefUid}`) : null;
  const isSameMainFy = mainMeta && normalizeFyStr(mainMeta.fy || normFy) === normFy;
  const { no: mainNo, vrNo: mainVrNo } = await allocateLedgerSeq(
    db, allocState, refundTable, refundPrefix, normFy, entryDate,
    (isSameMainFy && mainMeta?.no) ? mainMeta.no : null,
    mainMeta?.vrNo || null
  );

  stmts.push(
    db.prepare(`
      INSERT INTO ${refundTable} (
        no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
      ) VALUES (?, ?, 'Student Refund', ?, ?, 0, ?, 0, '', ?, ?, ?, 'Main Income Book', ?, datetime('now'), ?)
    `).bind(
      mainNo, entryDate, refundDesc, body.method || 'Cash', debit,
      mainVrNo, my, normFy, createdBy, mainRefUid
    )
  );
  recalcQueue?.add(refundTable, normFy, entryDate, mainNo);

  const caMeta = preservedMap ? preservedMap.get(`${caTable}:${caRefUid}`) : null;
  const isSameCaFy = caMeta && normalizeFyStr(caMeta.fy || normFy) === normFy;
  const { no: caNo, vrNo: caVrNo } = await allocateLedgerSeq(
    db, allocState, caTable, caPrefix, normFy, entryDate,
    (isSameCaFy && caMeta?.no) ? caMeta.no : null,
    caMeta?.vrNo || null
  );

  stmts.push(
    db.prepare(`
      INSERT INTO ${caTable} (
        no, date, responsibility_person, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid
      ) VALUES (?, ?, ?, 'Student Refund', ?, ?, 0, ?, 0, '', ?, ?, ?, 'Main Income Book', ?, datetime('now'), ?)
    `).bind(
      caNo, entryDate, createdBy || 'Cashier', refundDesc, body.method || 'Cash', debit,
      caVrNo, my, normFy, createdBy, caRefUid
    )
  );
  recalcQueue?.add(caTable, normFy, entryDate, caNo);

  return stmts;
}

/**
 * ⚡ FY-Scoped Daily Income Rollup (Prevents Next-FY Advance Registration from overwriting Current-FY Daily Cash/Bank Rollup!)
 */
async function upsertDailyIncomeRollup(db, tableName, entryDate, fy, createdBy, recalcQueue) {
  const normFy = normalizeFyStr(fy);
  const dateAcademicFy = calculateAcademicFyFromDate(entryDate);
  const fyShort = getFyShortCode(normFy);
  const isBank = tableName === 'bank';
  const prefix = isBank ? 'BNK' : 'CAH';
  const methodLabel = isBank ? 'Bank' : 'Cash';
  const otherMethodLabel = isBank ? 'Cash' : 'Bank';

  const legacyUid = `DAILY_INC_${tableName.toUpperCase()}_${entryDate}`;
  const fyScopedUid = `DAILY_INC_${tableName.toUpperCase()}_${entryDate}_${fyShort}`;

  // 🎯 FIX (Bug 1): Refunds (`debit > 0`) are posted individually via `INCMAIN_REFUND_*`.
  // Daily Rollup MUST sum gross positive receipts (`credit > 0`) ONLY to prevent double deduction!
  // Uses idx_income_fy_date (reads ONLY rows of `entryDate` for `normFy`)
  const stats = await db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN credit > 0 THEN credit ELSE 0 END), 0) as grossAmount,
      COUNT(DISTINCT CASE
        WHEN credit > 0 THEN CASE WHEN COALESCE(student_id, 0) > 0 THEN student_id ELSE -id END
      END) as studentCount
    FROM income
    WHERE fy = ? AND date = ?
      AND (
        LOWER(TRIM(COALESCE(method, ''))) LIKE ?
        OR (
          LOWER(TRIM(COALESCE(method, ''))) NOT LIKE ?
          AND remark LIKE ?
        )
      )
  `).bind(
    normFy,
    entryDate,
    `${methodLabel.toLowerCase()}%`,
    `${otherMethodLabel.toLowerCase()}%`,
    `%[Split - ${methodLabel}]%`
  ).first();

  const grossAmount = Math.round(parseFloat(stats?.grossAmount || 0) * 100) / 100;
  const count = parseInt(stats?.studentCount || 0, 10);

  // Backward-compatible lookup: check fyScopedUid or legacyUid belonging to normFy
  let existing = await db.prepare(
    `SELECT id, no, uniqueid FROM ${tableName} WHERE uniqueid IN (?, ?) AND fy = ? LIMIT 1`
  ).bind(fyScopedUid, legacyUid, normFy).first();

  const targetUid = existing ? existing.uniqueid : (normFy === dateAcademicFy ? legacyUid : fyScopedUid);
  if (!existing) {
    existing = await db.prepare(`SELECT id, no, uniqueid FROM ${tableName} WHERE uniqueid = ?`).bind(targetUid).first();
  }

  if (count <= 0 || grossAmount <= 0) {
    if (existing) {
      await db.prepare(`DELETE FROM ${tableName} WHERE id = ?`).bind(existing.id).run();
      const deletedNo = existing.no ? parseInt(existing.no, 10) : null;
      recalcQueue?.add(tableName, normFy, entryDate, deletedNo);
    }
    return;
  }

  const ddmmyy = formatDDMMYY(entryDate);
  const studentWord = count === 1 ? 'Student' : 'Students';
  const desc = `Daily Income | ${ddmmyy} | ${count} ${studentWord}`;
  const debit = grossAmount;
  const credit = 0;
  const my = getMonthYearLabel(entryDate);

  let targetNo = null;
  if (existing) {
    targetNo = existing.no ? parseInt(existing.no, 10) : null;
    await db.prepare(`
      UPDATE ${tableName} SET
        date = ?, description = ?, debit = ?, credit = ?, my = ?, fy = ?
      WHERE id = ?
    `).bind(entryDate, desc, debit, credit, my, normFy, existing.id).run();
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
      vrNo, my, normFy, createdBy, targetUid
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

// ==========================================
// 💡 SAVE / UPDATE / DELETE INCOME HANDLERS
// ==========================================

export async function saveIncomeEntry(db, session, body) {
  const isPrivilegedAdmin = ['Owner', 'Admin', 'Finance', 'Accountant'].includes(session?.role || '');
  const isMigration = isPrivilegedAdmin && Boolean(body.isMigration || body.directImport || body.skipAutoPost);

  const uniqueid = body.uniqueId
    ? String(body.uniqueId).trim()
    : generateUniqueId('INC');

  const recalcQueue = makeRecalcQueue();
  const res = await _saveIncomeEntryCore(db, session, body, uniqueid, isMigration, recalcQueue, null, []);

  await recalcQueue.flush(db);

  return res;
}

/**
 * 🛡️ 100% ATOMIC CORE: Executes `[...preDeleteStmts, ...allInsertStmts]` in ONE single `db.batch()`
 */
async function _saveIncomeEntryCore(db, session, body, uniqueid, isMigration, recalcQueue, preservedMap = null, preDeleteStmts = []) {
  try {
    if (!body.isUpdate && !isMigration) {
      const checkUids = body.isSplit ? [uniqueid, `${uniqueid}_CASH`, `${uniqueid}_BANK`] : [uniqueid];
      const ph = checkUids.map(() => '?').join(', ');
      const existingCheck = await db.prepare(`SELECT id, vr_no FROM income WHERE uniqueid IN (${ph}) LIMIT 1`).bind(...checkUids).first();
      if (existingCheck) {
        return {
          success: true,
          message: "ဤစာရင်းသည် D1 Database ထဲတွင် ရှိနှင့်ပြီးသား ဖြစ်ပါသည်။ (Idempotent Sync)",
          uniqueId: uniqueid,
          vrNo: existingCheck.vr_no || body.vrNo || ''
        };
      }
    }

    const createdBy = session?.name || body.createdBy || "Admin";
    const entryDate = getMyanmarDateString(body.date);
    const effDate = body.effDate ? getMyanmarDateString(body.effDate) : entryDate;
    const my = getMonthYearLabel(effDate);
    const fy = normalizeFyStr(body.fy || calculateAcademicFyFromDate(entryDate));

    const cleanStudentId = parseCleanIntId(body.id || body.studentId);
    const cleanFyid = sanitizeFyidStr(body.fyid || '');

    const allocState = new Map();
    const insertStmts = [];
    let primaryVrNo = '';

    if (body.isSplit) {
      const cashAmt = parseFloat(body.cashAmount || 0);
      const bankAmt = parseFloat(body.bankAmount || 0);
      if (cashAmt <= 0 && bankAmt <= 0) {
        return { success: false, message: "Split ငွေပေးချေမှုအတွက် Cash သို့မဟုတ် Bank ပမာဏ ထည့်သွင်းပေးပါ။" };
      }

      if (cashAmt > 0) {
        const cashUid = `${uniqueid}_CASH`;
        const cashMeta = preservedMap ? (preservedMap.get(`income:${cashUid}`) || preservedMap.get(`income:${uniqueid}`)) : null;
        const isSameCashFy = cashMeta && normalizeFyStr(cashMeta.fy || fy) === fy;
        const { no: cashNo, vrNo: cashVrNo } = await allocateLedgerSeq(
          db, allocState, 'income', 'INC', fy, entryDate,
          (isSameCashFy && cashMeta?.no) ? cashMeta.no : ((isMigration && body.no) ? body.no : null),
          cashMeta?.vrNo || null
        );
        primaryVrNo = cashVrNo;
        const cashRemark = `[Split - Cash] ${String(body.remark || '').replace(/^\[Split - (Cash|Bank)\]\s*/i, '')}`.trim();

        insertStmts.push(createInsertIncomeStatement(db, {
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
        const { no: bankNo, vrNo: bankVrNo } = await allocateLedgerSeq(
          db, allocState, 'income', 'INC', fy, entryDate,
          (isSameBankFy && bankMeta?.no) ? bankMeta.no : null,
          bankMeta?.vrNo || null
        );
        if (!primaryVrNo) primaryVrNo = bankVrNo;
        const bankRemark = `[Split - Bank] ${String(body.remark || '').replace(/^\[Split - (Cash|Bank)\]\s*/i, '')}`.trim();

        insertStmts.push(createInsertIncomeStatement(db, {
          no: bankNo, effDate, entryDate, fy, studentId: cleanStudentId, fyid: cleanFyid,
          fyidName: body.fyidName || '', class: body.class || '', category: body.category || 'Boarder',
          accountName: body.accountName || 'Registration', method: 'Bank', debit: 0, credit: bankAmt,
          autAmount: 0, promo: body.promo || '', my, vrNo: bankVrNo,
          remark: bankRemark, createdBy, uniqueid: bankUid
        }, isMigration));
      }

      if (!isMigration) {
        if (cashAmt > 0) {
          const caCashStmt = await buildCashierIndividualLineStmt(
            db, allocState, 'Cash', cashAmt, body, entryDate, my, fy, createdBy, `${uniqueid}_CASH`, recalcQueue, preservedMap
          );
          if (caCashStmt) insertStmts.push(caCashStmt);
        }
        if (bankAmt > 0) {
          const caBankStmt = await buildCashierIndividualLineStmt(
            db, allocState, 'Bank', bankAmt, body, entryDate, my, fy, createdBy, `${uniqueid}_BANK`, recalcQueue, preservedMap
          );
          if (caBankStmt) insertStmts.push(caBankStmt);
        }
      }
    } else {
      const mainMeta = preservedMap ? preservedMap.get(`income:${uniqueid}`) : null;
      const isSameMainFy = mainMeta && normalizeFyStr(mainMeta.fy || fy) === fy;
      const isInvalidTemp = !body.vrNo || String(body.vrNo).startsWith('TEMP-') || /^OFF-\d{6}$/.test(String(body.vrNo));
      const preferredVrNo = (!isInvalidTemp && body.vrNo) ? body.vrNo : (mainMeta?.vrNo || null);

      const { no: assignedNo, vrNo } = await allocateLedgerSeq(
        db, allocState, 'income', 'INC', fy, entryDate,
        (isSameMainFy && mainMeta?.no) ? mainMeta.no : ((isMigration && body.no) ? body.no : null),
        preferredVrNo
      );
      primaryVrNo = vrNo;

      const debit = parseFloat(body.debit || 0);
      const credit = parseFloat(body.credit || 0);
      const cleanSingleMethod = body.method || 'Cash';
      let cleanSingleRemark = String(body.remark || '').trim();
      if (/^\[Split - (Cash|Bank)\]/i.test(cleanSingleRemark)) {
        const mTag = String(cleanSingleMethod).toLowerCase() === 'bank' ? 'Bank' : 'Cash';
        cleanSingleRemark = cleanSingleRemark.replace(/^\[Split - (Cash|Bank)\]/i, `[Split - ${mTag}]`);
      }

      insertStmts.push(createInsertIncomeStatement(db, {
        no: assignedNo, effDate, entryDate, fy, studentId: cleanStudentId, fyid: cleanFyid,
        fyidName: body.fyidName || '', class: body.class || '', category: body.category || 'Boarder',
        accountName: body.accountName || 'Registration', method: cleanSingleMethod, debit, credit,
        autAmount: parseFloat(body.autAmount || 0), promo: body.promo || '', my, vrNo,
        remark: cleanSingleRemark, createdBy, uniqueid
      }, isMigration));

      if (!isMigration) {
        // 🎯 FIX (Bug 1): Post gross positive receipt (`credit`) to Cashier Individual Line
        // and post Refund (`debit`) separately via `buildRefundAutoStmts` (100% matches Main Cash/Bank)
        if (credit > 0) {
          const caStmt = await buildCashierIndividualLineStmt(
            db, allocState, body.method || 'Cash', credit, body, entryDate, my, fy, createdBy, uniqueid, recalcQueue, preservedMap
          );
          if (caStmt) insertStmts.push(caStmt);
        }
        if (debit > 0) {
          const refundStmts = await buildRefundAutoStmts(
            db, allocState, body, entryDate, my, fy, createdBy, uniqueid, recalcQueue, preservedMap
          );
          insertStmts.push(...refundStmts);
        }
      }
    }

    // 🛡️ SINGLE ATOMIC TRANSACTION (Deletes + Inserts execute together; Rollback on any error!)
    const atomicBatch = [...preDeleteStmts, ...insertStmts];
    if (atomicBatch.length > 0) {
      await db.batch(atomicBatch);
    }

    if (isMigration) {
      return {
        success: true,
        message: "ဝင်ငွေစာရင်းသစ် အောင်မြင်စွာ တိုက်ရိုက် သွင်းယူပြီးပါပြီ။",
        uniqueId: uniqueid,
        vrNo: primaryVrNo
      };
    }

    const targetRollupMethod = body.isSplit ? null : (body.method || null);
    await syncDailyIncomeRollupForDate(db, entryDate, fy, createdBy, targetRollupMethod, recalcQueue);

    return {
      success: true,
      message: body.isUpdate
        ? "ဝင်ငွေစာရင်း အောင်မြင်စွာ ပြင်ဆင်ပြီးပါပြီ။"
        : "ဝင်ငွေစာရင်းသစ် အောင်မြင်စွာ သိမ်းဆည်းပြီးပါပြီ။",
      uniqueId: uniqueid,
      vrNo: primaryVrNo
    };
  } catch (err) {
    console.error("Error in _saveIncomeEntryCore handler:", err);
    return {
      success: false,
      message: "ဝင်ငွေစာရင်း သိမ်းဆည်းရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message
    };
  }
}

/**
 * 💡 Update Income Entry (100% Atomic Batch + Split-Safe + Preserves `no`/`vr_no`)
 */
export async function updateIncomeEntry(db, session, body) {
  try {
    const rawUniqueid = String(body.uniqueId || body.uniqueid || '').trim();
    if (!rawUniqueid) {
      return { success: false, message: "Unique ID မပါဝင်ပါ။" };
    }

    const existing = await db.prepare(`SELECT no, vr_no, fy, date, method, is_locked, uniqueid FROM income WHERE uniqueid = ?`).bind(rawUniqueid).first();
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

    // 🛡️ Split-Safe Scope Resolution
    const isSplitHalfRow = /_(CASH|BANK)$/i.test(rawUniqueid);
    const includeSplitSiblings = Boolean(body.isSplit) || !isSplitHalfRow;
    const effectiveUniqueId = body.isSplit ? rawUniqueid.replace(/_(CASH|BANK)$/i, '') : rawUniqueid;

    const recalcQueue = makeRecalcQueue();

    // 🛡️ Read-Only Inspection (NO Deletes executed yet!)
    const inspected = await inspectLinkedIncomeEntries(db, effectiveUniqueId, {
      captureMeta: true,
      includeSplitSiblings
    });
    const minNos = inspected.deletedMinNo || {};

    if (inspected.ca_cash) recalcQueue.add('ca_cash', oldFy || normFy, oldDate || entryDate, minNos.ca_cash);
    if (inspected.ca_bank) recalcQueue.add('ca_bank', oldFy || normFy, oldDate || entryDate, minNos.ca_bank);
    if (inspected.cash) recalcQueue.add('cash', oldFy || normFy, oldDate || entryDate, minNos.cash);
    if (inspected.bank) recalcQueue.add('bank', oldFy || normFy, oldDate || entryDate, minNos.bank);

    if (oldFy && oldFy !== normFy) {
      recalcQueue.add('income', oldFy, oldDate, minNos.income || oldNo);
    }

    body.isUpdate = true;
    const res = await _saveIncomeEntryCore(
      db, session, body, effectiveUniqueId, false, recalcQueue,
      inspected.preservedMap, inspected.deleteStmts
    );

    if (!res || !res.success) {
      return res;
    }

    const insertedCount = body.isSplit
      ? ((parseFloat(body.cashAmount || 0) > 0 ? 1 : 0) + (parseFloat(body.bankAmount || 0) > 0 ? 1 : 0))
      : 1;
    if (oldFy === normFy && inspected.deletedCounts.income > insertedCount && minNos.income) {
      recalcQueue.add('income', normFy, entryDate, minNos.income + 1);
    }

    const wasSplitEntry = inspected.ca_cash && inspected.ca_bank;
    if ((oldDate && oldDate !== entryDate) || (oldFy && oldFy !== normFy)) {
      await syncDailyIncomeRollupForDate(db, oldDate || entryDate, oldFy || normFy, createdBy, null, recalcQueue);
    } else if (wasSplitEntry || body.isSplit) {
      await syncDailyIncomeRollupForDate(db, entryDate, normFy, createdBy, null, recalcQueue);
    } else if (oldMethod !== newMethod) {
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
 * 💡 Delete Income Entry (Atomic Batch Delete + Split-Safe + Exact Recalc)
 */
export async function deleteIncomeEntry(db, session, body) {
  try {
    const uniqueid = String(body.uniqueId || body.uniqueid || '').trim();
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

    const includeSplitSiblings = !/_(CASH|BANK)$/i.test(uniqueid);

    const recalcQueue = makeRecalcQueue();
    const inspected = await inspectLinkedIncomeEntries(db, uniqueid, {
      captureMeta: false,
      includeSplitSiblings
    });

    if (inspected.deleteStmts.length > 0) {
      await db.batch(inspected.deleteStmts);
    }

    const minNos = inspected.deletedMinNo || {};
    if (inspected.ca_cash) recalcQueue.add('ca_cash', fy, entryDate, minNos.ca_cash);
    if (inspected.ca_bank) recalcQueue.add('ca_bank', fy, entryDate, minNos.ca_bank);
    if (inspected.cash) recalcQueue.add('cash', fy, entryDate, minNos.cash);
    if (inspected.bank) recalcQueue.add('bank', fy, entryDate, minNos.bank);

    const incMinNo = minNos.income || (existing.no ? parseInt(existing.no, 10) : null);
    recalcQueue.add('income', fy, entryDate, incMinNo);

    if (entryDate) {
      const targetMethod = (inspected.ca_cash && inspected.ca_bank) ? null : (existing.method || null);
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