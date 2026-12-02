/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - BACKEND UTILITIES (CLOUDFLARE D1 ENTERPRISE V9.6 FULL)
 * File: utils.js (Location: cashbook-api/utils.js)
 * 💡 Features: 
 *    - DRY Principle: Centralized Date, FY, and ID Generators
 *    - Strict MMT: Universal UTC+06:30 Myanmar Standard Time Engine
 *    - Security: crypto.randomUUID() for secure Unique IDs
 *    - Quota-Shield: O(1) Shared Recalculation Engine for all ledgers
 *    - Accounting Accuracy: Clean Canteen Receivable Balances (Cash sales excluded from debt)
 *    - Data Parsers: Safe Float & Int Parsing, Myanmar Gender Auto-Detection
 *    🚀 ULTRA-OPTIMIZED: Prevented Full Table Scans. Replaced OR with IN().
 *    🚀 PHASE 1 (INCREMENTAL RECALC): Fast Window Functions bounded by `fromDate`
 * ==============================================================================
 */

// ==========================================
// 💡 1. DATE & TIME HELPERS (STRICT MMT UTC+06:30)
// ==========================================

export function getMyanmarDateString(inputDate = null) {
  if (inputDate && typeof inputDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(inputDate.trim())) {
    return inputDate.trim();
  }
  const d = inputDate ? new Date(inputDate) : new Date();
  const targetMs = isNaN(d.getTime()) ? Date.now() : d.getTime();
  const mmt = new Date(targetMs + (6.5 * 3600 * 1000));
  return mmt.toISOString().slice(0, 10);
}

export function getCurrentAcademicYear(dateInput = null) {
  const d = dateInput ? new Date(dateInput) : new Date(Date.now() + (6.5 * 3600 * 1000));
  const validDate = isNaN(d.getTime()) ? new Date() : d;
  let y = validDate.getFullYear();
  if (validDate.getMonth() < 2) {
    y -= 1; // Before March belongs to previous academic year
  }
  return `${y}-${y + 1}`;
}

export function calculateAcademicFyFromDate(dateStr) {
  const d = new Date(dateStr);
  let fyYear = d.getFullYear();
  if (d.getMonth() < 2) fyYear -= 1;
  return `FY ${fyYear}-${fyYear + 1}`;
}

// ==========================================
// 💡 2. FORMATTERS & PARSERS
// ==========================================

export function normalizeFyStr(fy, dateInput = null) {
  let s = fy ? String(fy).trim() : `FY ${getCurrentAcademicYear(dateInput)}`;
  if (!s) s = `FY ${getCurrentAcademicYear(dateInput)}`;
  if (!s.toUpperCase().startsWith('FY ')) {
    s = 'FY ' + s;
  }
  return s;
}

export function normalizeFyClean(fy, dateInput = null) {
  let s = fy ? String(fy).trim() : getCurrentAcademicYear(dateInput);
  if (!s) s = getCurrentAcademicYear(dateInput);
  return s.replace(/^FY\s*/i, '');
}

export function getFyShortCode(fyStr) {
  if (fyStr) {
    const clean = String(fyStr).replace(/^FY\s*/i, '').trim();
    const parts = clean.split(/[-/]/);
    if (parts.length >= 2 && parts[0].trim() && parts[1].trim()) {
      return parts[0].trim().slice(-2) + parts[1].trim().slice(-2);
    }
    if (/^\d{4}$/.test(clean)) return clean;
  }
  const currentFy = getCurrentAcademicYear();
  const p = currentFy.split('-');
  return p[0].slice(-2) + p[1].slice(-2);
}

export function sanitizeFyidStr(fyidStr) {
  const s = String(fyidStr || '').trim();
  if (!s) return s;
  if (s.indexOf('.0') === -1) return s;
  const cleaned = s.replace(/\.0/g, '');
  const parts = cleaned.split('-STU-');
  if (parts.length === 2) {
    const numPart = parseInt(parts[1], 10) || 0;
    return `${parts[0]}-STU-${String(numPart).padStart(4, '0')}`;
  }
  return cleaned;
}

export function parseCleanIntId(val) {
  if (val === undefined || val === null || val === '') return 0;
  if (typeof val === 'number') return isNaN(val) ? 0 : Math.trunc(val);
  const n = parseInt(String(val).trim(), 10);
  return isNaN(n) ? 0 : n;
}

export function parseAccountingNum(val) {
  if (val === undefined || val === null || val === '') return 0;
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  let s = String(val).trim().replace(/,/g, '');
  if (s.startsWith('(') && s.endsWith(')')) {
    s = '-' + s.slice(1, -1).trim();
  }
  const n = parseFloat(s);
  return isNaN(n) ? 0 : n;
}

// ==========================================
// 💡 3. MYANMAR GENDER AUTO-DETECTOR
// ==========================================

export function autoDetectGender(nameStr) {
  if (!nameStr) return 'Male';
  const clean = String(nameStr).trim();

  if (
    clean.startsWith('မောင်') || clean.startsWith('ကို') || clean.startsWith('ဦး') ||
    clean.startsWith('မင်း') || clean.startsWith('စော') || clean.startsWith('ဆရာ') ||
    /^(Mg|Ko|U|Min|Saw|Saya|Mr)\b/i.test(clean)
  ) {
    return 'Male';
  }

  if (
    clean.startsWith('မေ') || clean.startsWith('ဒေါ်') || clean.startsWith('နန်း') ||
    clean.startsWith('နော်') || clean.startsWith('ဆရာမ') || clean.startsWith('တီချာ') ||
    clean.startsWith('ခင်') || clean.startsWith('နှင်း') || clean.startsWith('နွယ်') ||
    /^(May|Daw|Nang|Naw|Khin|Hnin|Nwe|Miss|Mrs|Teacher|Sayama)\b/i.test(clean)
  ) {
    return 'Female';
  }

  if ((clean.startsWith('မ') && !clean.startsWith('မောင်') && !clean.startsWith('မင်း')) || /^(Ma)\b/i.test(clean)) {
    return 'Female';
  }

  return 'Male';
}

// ==========================================
// 💡 4. DATABASE GENERATORS & OPTIMIZERS
// ==========================================

export function generateUniqueId(prefix) {
  const uuid = crypto.randomUUID().replace(/-/g, '').substring(0, 8);
  return `${prefix}_${Date.now()}_${uuid}`;
}

export async function generateVoucherNo(db, tableName, prefix, entryDate) {
  const cleanDate = getMyanmarDateString(entryDate);
  const parts = cleanDate.split('-');
  const ddmmyy = `${parts[2]}${parts[1]}${parts[0].slice(-2)}`;

  const basePrefix = `${prefix}-${ddmmyy}-`;
  const upperBound = `${prefix}-${ddmmyy}.`; // ASCII '.' (46) သည် '-' (45) ထက် ကြီးသဖြင့် Range Seek ရသည်

  // 🚀 1-Row Index Seek (date + vr_no) -> ? ၃ ခု၊ .bind() ၃ ခု အတိအကျ
  const lastVrRow = await db.prepare(
    `SELECT vr_no FROM ${tableName}
     WHERE date = ? AND vr_no >= ? AND vr_no < ?
     ORDER BY vr_no DESC
     LIMIT 1`
  ).bind(cleanDate, basePrefix, upperBound).first();

  let maxSeq = 0;
  if (lastVrRow && lastVrRow.vr_no) {
    const suffix = String(lastVrRow.vr_no).slice(basePrefix.length);
    const parsed = parseInt(suffix, 10);
    if (!isNaN(parsed)) maxSeq = parsed;
  }

  return `${basePrefix}${String(maxSeq + 1).padStart(3, '0')}`;
}

export async function generateFyNo(db, tableName, fy) {
  const normFy = normalizeFyStr(fy);
  const cleanFy = normFy.replace(/^FY\s*/i, '');

  // 🎯 Table အလိုက် သိမ်းထားသော FY Format ကို တိကျစွာ ရွေးချယ်ခြင်း
  const targetFy = (tableName === 'student_money' || tableName === 'student' || tableName === 'promotion')
    ? cleanFy
    : normFy;

  // 🚀 1-Row Index Seek (fy + no DESC) -> ? ၁ ခု၊ .bind() ၁ ခု အတိအကျ
  const lastNoRow = await db.prepare(
    `SELECT no FROM ${tableName} WHERE fy = ? ORDER BY no DESC LIMIT 1`
  ).bind(targetFy).first();

  const maxNo = lastNoRow && lastNoRow.no ? parseInt(lastNoRow.no, 10) : 0;
  return (isNaN(maxNo) ? 0 : maxNo) + 1;
}

const ALLOWED_RECALC_TABLES = new Set([
  'bank', 'cash', 'office', 'kitchen', 'payroll',
  'ca_bank', 'ca_cash', 'ca_office', 'ca_kitchen', 'ca_payroll',
  'income', 'student_money', 'pm_cashier_book', 'canteen_book', 'pos_cash_book'
]);

/**
 * ⚡ QUOTA-SHIELD V3: Incremental Balance Recalculation + Auto Gap Re-Numbering
 * 🎯 Features Verified 100%:
 *    - Save / Edit: Keeps `no` fixed & recalculates `balances` incrementally from `startNo` onwards
 *    - Delete: Detects `no` gap in 1 row read (`prevNo + 1 !== startNo`), closes `no` gaps & recalculates `balances` from `startNo` onwards
 *    - Student Money: Closes `no` gaps (on delete) + recalculates per-student `balances` ONLY for affected student(s)
 *    - Canteen Book: Excludes Cash sales from inter-department receivable balance
 *    - Full Heal Mode (targetFy === null or options.forceFullHeal === true): Full FY / All-FY sequence & balance repair
 */
export async function recalculateLedgerBalances(db, tableName, targetFy = null, fromDate = null, options = {}) {
  if (!tableName || !ALLOWED_RECALC_TABLES.has(tableName)) return;

  const forceFullHeal = Boolean(options && options.forceFullHeal);
  const explicitStudentId = (options && options.studentId) ? parseInt(options.studentId, 10) : null;
  const explicitFromNo = (options && options.fromNo) ? parseInt(options.fromNo, 10) : null;

  const deltaExpr = (tableName === 'canteen_book')
    ? "CASE WHEN method = 'Cash' THEN 0 ELSE debit END - credit"
    : "debit - credit";

  try {
    // =========================================================================
    // 🚀 PATH A: INCREMENTAL FAST-PATH (Save / Edit / Delete Operations)
    // =========================================================================
    if (targetFy && (fromDate || explicitFromNo || explicitStudentId) && !forceFullHeal) {
      const normFy = normalizeFyStr(targetFy);
      const cleanFy = normFy.replace(/^FY\s*/i, '');
      const unifiedFy = (tableName === 'student_money') ? cleanFy : normFy;

      // 1️⃣ startNo ရှာဖွေခြင်း (Delete ဖြစ်လျှင် ကျန်ရစ်သော နောက်တစ်ကြောင်းကို 1-row seek ဖြင့် အတိအကျ ယူသည်)
      let startNo = null;
      if (explicitFromNo && !isNaN(explicitFromNo)) {
        const nextRow = await db.prepare(`
          SELECT no FROM ${tableName}
          WHERE fy = ? AND no >= ?
          ORDER BY no ASC
          LIMIT 1
        `).bind(unifiedFy, explicitFromNo).first();

        startNo = (nextRow && nextRow.no !== null && nextRow.no !== undefined)
          ? parseInt(nextRow.no, 10)
          : null;
      } else if (fromDate) {
        const startRow = await db.prepare(`
          SELECT MIN(no) as startNo
          FROM ${tableName}
          WHERE fy = ? AND date >= ?
        `).bind(unifiedFy, fromDate).first();

        startNo = (startRow && startRow.startNo !== null && startRow.startNo !== undefined)
          ? parseInt(startRow.startNo, 10)
          : null;
      }

      // 2️⃣ INCOME TABLE: `balances` မရှိသဖြင့် Delete လုပ်၍ no ကျော်သွားမှသာ Incremental Re-number လုပ်မည်
      if (tableName === 'income') {
        if (!startNo || isNaN(startNo)) return;

        const prevRow = await db.prepare(`
          SELECT no
          FROM income
          WHERE fy = ? AND no < ?
          ORDER BY no DESC, id DESC
          LIMIT 1
        `).bind(unifiedFy, startNo).first();

        const prevNo = prevRow ? parseInt(prevRow.no || 0, 10) : 0;
        const hasGap = (prevNo + 1 !== startNo);

        if (!hasGap) return; // Save / Edit ဖြစ်ပါက 0 writes ဖြင့် တန်းထွက်မည်

        // Delete ဖြစ်၍ Gap ရှိနေပါက startNo မှစ၍ နောက်ပိုင်း rows များကိုသာ no ပြန်စီပေးမည်
        await db.prepare(`
          WITH calculated AS (
            SELECT id,
                   ? + ROW_NUMBER() OVER (ORDER BY no ASC, id ASC) as calc_no
            FROM income
            WHERE fy = ? AND no >= ?
          )
          UPDATE income
          SET no = calculated.calc_no
          FROM calculated
          WHERE income.id = calculated.id
            AND income.no IS NOT calculated.calc_no;
        `).bind(prevNo, unifiedFy, startNo).run();
        return;
      }

      // 3️⃣ STUDENT MONEY TABLE: (A) Delete ဖြစ်ပါက `no` Gap ပြန်ပိတ်ခြင်း + (B) သက်ဆိုင်ရာ ကျောင်းသား Balance ပြန်တွက်ခြင်း
      if (tableName === 'student_money') {
        // (A) `no` Gap Check & Incremental Re-number (Delete လုပ်ချိန်တွင် အလုပ်လုပ်မည်)
        if (startNo && !isNaN(startNo)) {
          const prevRow = await db.prepare(`
            SELECT no
            FROM student_money
            WHERE fy = ? AND no < ?
            ORDER BY no DESC, id DESC
            LIMIT 1
          `).bind(unifiedFy, startNo).first();

          const prevNo = prevRow ? parseInt(prevRow.no || 0, 10) : 0;
          if (prevNo + 1 !== startNo) {
            await db.prepare(`
              WITH calculated AS (
                SELECT id,
                       ? + ROW_NUMBER() OVER (ORDER BY no ASC, id ASC) as calc_no
                FROM student_money
                WHERE fy = ? AND no >= ?
              )
              UPDATE student_money
              SET no = calculated.calc_no
              FROM calculated
              WHERE student_money.id = calculated.id
                AND student_money.no IS NOT calculated.calc_no;
            `).bind(prevNo, unifiedFy, startNo).run();
          }
        }

        // (B) Per-Student Running Balance Recalculation
        let affectedStudentIds = [];
        if (explicitStudentId && explicitStudentId > 0) {
          affectedStudentIds = [explicitStudentId];
        } else if (fromDate) {
          const stuRes = await db.prepare(`
            SELECT DISTINCT student_id
            FROM student_money
            WHERE fy = ? AND date >= ? AND student_id IS NOT NULL
          `).bind(unifiedFy, fromDate).all();

          affectedStudentIds = (stuRes.results || [])
            .map(r => parseInt(r.student_id, 10))
            .filter(id => Number.isInteger(id) && id > 0);
        }

        if (affectedStudentIds.length === 0) return;

        if (affectedStudentIds.length <= 150) {
          const CHUNK_SIZE = 50;
          for (let i = 0; i < affectedStudentIds.length; i += CHUNK_SIZE) {
            const chunk = affectedStudentIds.slice(i, i + CHUNK_SIZE);
            const placeholders = chunk.map(() => '?').join(', ');

            await db.prepare(`
              WITH calculated AS (
                SELECT id,
                       SUM(debit - credit) OVER (
                         PARTITION BY student_id
                         ORDER BY no ASC, id ASC
                         ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                       ) as calc_bal
                FROM student_money
                WHERE fy = ? AND student_id IN (${placeholders})
              )
              UPDATE student_money
              SET balances = calculated.calc_bal
              FROM calculated
              WHERE student_money.id = calculated.id
                AND ROUND(student_money.balances, 2) IS NOT ROUND(calculated.calc_bal, 2);
            `).bind(unifiedFy, ...chunk).run();
          }
          return;
        }
        // (> 150 students ဖြစ်နေပါက အောက်ပါ Single-FY Full Heal သို့ ဆက်ဆင်းမည်)
      } else {
        // 4️⃣ STANDARD LEDGERS & CANTEEN BOOK (bank, cash, office, kitchen, payroll, ca_*, pm_cashier_book, canteen_book)
        if (!startNo || isNaN(startNo)) return;

        // 1-Row Index Seek: startNo အရှေ့ရှိ နောက်ဆုံး no နှင့် balances ကို ဆွဲယူသည်
        const prevRow = await db.prepare(`
          SELECT no, balances
          FROM ${tableName}
          WHERE fy = ? AND no < ?
          ORDER BY no DESC, id DESC
          LIMIT 1
        `).bind(unifiedFy, startNo).first();

        const prevNo = prevRow ? parseInt(prevRow.no || 0, 10) : 0;
        const baseBal = prevRow ? parseFloat(prevRow.balances || 0) : 0;
        const hasGap = (prevNo + 1 !== startNo);

        if (hasGap) {
          // 🗑️ DELETE MODE: `no` နံပါတ်စဉ် ပြန်တပ်ပေးခြင်း + `balances` ပြန်တွက်ပေးခြင်း (၂ မျိုးလုံး တစ်ပြိုင်နက်)
          await db.prepare(`
            WITH calculated AS (
              SELECT id,
                     ? + ROW_NUMBER() OVER (ORDER BY no ASC, id ASC) as calc_no,
                     ? + SUM(${deltaExpr}) OVER (
                           ORDER BY no ASC, id ASC
                           ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                         ) as calc_bal
              FROM ${tableName}
              WHERE fy = ? AND no >= ?
            )
            UPDATE ${tableName}
            SET no = calculated.calc_no,
                balances = calculated.calc_bal
            FROM calculated
            WHERE ${tableName}.id = calculated.id
              AND (${tableName}.no IS NOT calculated.calc_no
                   OR ROUND(${tableName}.balances, 2) IS NOT ROUND(calculated.calc_bal, 2));
          `).bind(prevNo, baseBal, unifiedFy, startNo).run();
        } else {
          // ✏️ SAVE / EDIT MODE: `no` နံပါတ်စဉ်ကို မထိဘဲ `balances` များကိုသာ ပြန်တွက်ပေးခြင်း
          await db.prepare(`
            WITH calculated AS (
              SELECT id,
                     ? + SUM(${deltaExpr}) OVER (
                           ORDER BY no ASC, id ASC
                           ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                         ) as calc_bal
              FROM ${tableName}
              WHERE fy = ? AND no >= ?
            )
            UPDATE ${tableName}
            SET balances = calculated.calc_bal
            FROM calculated
            WHERE ${tableName}.id = calculated.id
              AND ROUND(${tableName}.balances, 2) IS NOT ROUND(calculated.calc_bal, 2);
          `).bind(baseBal, unifiedFy, startNo).run();
        }
        return;
      }
    }

    // =========================================================================
    // 🛡️ PATH B: SINGLE-FY FULL HEAL (Fallback / Specific FY Full Repair)
    // =========================================================================
    if (targetFy) {
      const normFy = normalizeFyStr(targetFy);
      const cleanFy = normFy.replace(/^FY\s*/i, '');
      const unifiedFy = (tableName === 'student_money') ? cleanFy : normFy;

      if (tableName === 'income') {
        await db.prepare(`
          WITH calculated AS (
            SELECT id,
                   ROW_NUMBER() OVER (
                     ORDER BY CASE WHEN no IS NULL OR CAST(no AS INTEGER) <= 0 THEN 0 ELSE 1 END ASC,
                              CASE WHEN UPPER(TRIM(COALESCE(fy, ''))) LIKE 'FY %' THEN 1 ELSE 0 END ASC,
                              CAST(no AS INTEGER) ASC, id ASC
                   ) as calc_no
            FROM income
            WHERE fy IN (?, ?)
          )
          UPDATE income
          SET no = calculated.calc_no,
              fy = ?
          FROM calculated
          WHERE income.id = calculated.id
            AND (income.no IS NOT calculated.calc_no OR income.fy IS NOT ?);
        `).bind(normFy, cleanFy, unifiedFy, unifiedFy).run();
      } else if (tableName === 'student_money') {
        await db.prepare(`
          WITH calculated AS (
            SELECT id,
                   ROW_NUMBER() OVER (
                     ORDER BY CASE WHEN no IS NULL OR CAST(no AS INTEGER) <= 0 THEN 0 ELSE 1 END ASC,
                              CASE WHEN UPPER(TRIM(COALESCE(fy, ''))) LIKE 'FY %' THEN 1 ELSE 0 END ASC,
                              CAST(no AS INTEGER) ASC, id ASC
                   ) as calc_no,
                   CASE
                     WHEN student_id IS NOT NULL THEN
                       SUM(debit - credit) OVER (
                         PARTITION BY student_id
                         ORDER BY CASE WHEN no IS NULL OR CAST(no AS INTEGER) <= 0 THEN 0 ELSE 1 END ASC,
                                  CASE WHEN UPPER(TRIM(COALESCE(fy, ''))) LIKE 'FY %' THEN 1 ELSE 0 END ASC,
                                  CAST(no AS INTEGER) ASC, id ASC
                         ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                       )
                     ELSE 0
                   END as calc_bal
            FROM student_money
            WHERE fy IN (?, ?)
          )
          UPDATE student_money
          SET no = calculated.calc_no,
              balances = calculated.calc_bal,
              fy = ?
          FROM calculated
          WHERE student_money.id = calculated.id
            AND (student_money.no IS NOT calculated.calc_no
                 OR ROUND(student_money.balances, 2) IS NOT ROUND(calculated.calc_bal, 2)
                 OR student_money.fy IS NOT ?);
        `).bind(normFy, cleanFy, unifiedFy, unifiedFy).run();
      } else {
        await db.prepare(`
          WITH calculated AS (
            SELECT id,
                   ROW_NUMBER() OVER (
                     ORDER BY CASE WHEN no IS NULL OR CAST(no AS INTEGER) <= 0 THEN 0 ELSE 1 END ASC,
                              CASE WHEN UPPER(TRIM(COALESCE(fy, ''))) LIKE 'FY %' THEN 1 ELSE 0 END ASC,
                              CAST(no AS INTEGER) ASC, id ASC
                   ) as calc_no,
                   SUM(${deltaExpr}) OVER (
                     ORDER BY CASE WHEN no IS NULL OR CAST(no AS INTEGER) <= 0 THEN 0 ELSE 1 END ASC,
                              CASE WHEN UPPER(TRIM(COALESCE(fy, ''))) LIKE 'FY %' THEN 1 ELSE 0 END ASC,
                              CAST(no AS INTEGER) ASC, id ASC
                     ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                   ) as calc_bal
            FROM ${tableName}
            WHERE fy IN (?, ?)
          )
          UPDATE ${tableName}
          SET no = calculated.calc_no,
              balances = calculated.calc_bal,
              fy = ?
          FROM calculated
          WHERE ${tableName}.id = calculated.id
            AND (${tableName}.no IS NOT calculated.calc_no
                 OR ROUND(${tableName}.balances, 2) IS NOT ROUND(calculated.calc_bal, 2)
                 OR ${tableName}.fy IS NOT ?);
        `).bind(normFy, cleanFy, unifiedFy, unifiedFy).run();
      }
      return;
    }

    // =========================================================================
    // 💡 PATH C: ALL-FY FULL HEAL (Settings -> Auto Recalculate All Balances)
    // =========================================================================
    if (tableName === 'income') {
      await db.prepare(`
        WITH calculated AS (
          SELECT id,
                 'FY ' || REPLACE(UPPER(TRIM(COALESCE(fy, '2026-2027'))), 'FY ', '') as norm_fy,
                 ROW_NUMBER() OVER (
                   PARTITION BY REPLACE(UPPER(TRIM(COALESCE(fy, '2026-2027'))), 'FY ', '')
                   ORDER BY CASE WHEN no IS NULL OR CAST(no AS INTEGER) <= 0 THEN 0 ELSE 1 END ASC,
                            CASE WHEN UPPER(TRIM(COALESCE(fy, ''))) LIKE 'FY %' THEN 1 ELSE 0 END ASC,
                            CAST(no AS INTEGER) ASC, id ASC
                 ) as calc_no
          FROM income
        )
        UPDATE income
        SET no = calculated.calc_no,
            fy = calculated.norm_fy
        FROM calculated
        WHERE income.id = calculated.id
          AND (income.no IS NOT calculated.calc_no OR income.fy IS NOT calculated.norm_fy);
      `).run();
    } else if (tableName === 'student_money') {
      await db.prepare(`
        WITH calculated AS (
          SELECT id,
                 REPLACE(UPPER(TRIM(COALESCE(fy, '2026-2027'))), 'FY ', '') as norm_fy,
                 ROW_NUMBER() OVER (
                   PARTITION BY REPLACE(UPPER(TRIM(COALESCE(fy, '2026-2027'))), 'FY ', '')
                   ORDER BY CASE WHEN no IS NULL OR CAST(no AS INTEGER) <= 0 THEN 0 ELSE 1 END ASC,
                            CASE WHEN UPPER(TRIM(COALESCE(fy, ''))) LIKE 'FY %' THEN 1 ELSE 0 END ASC,
                            CAST(no AS INTEGER) ASC, id ASC
                 ) as calc_no,
                 CASE
                   WHEN student_id IS NOT NULL THEN
                     SUM(debit - credit) OVER (
                       PARTITION BY REPLACE(UPPER(TRIM(COALESCE(fy, '2026-2027'))), 'FY ', ''), student_id
                       ORDER BY CASE WHEN no IS NULL OR CAST(no AS INTEGER) <= 0 THEN 0 ELSE 1 END ASC,
                                CASE WHEN UPPER(TRIM(COALESCE(fy, ''))) LIKE 'FY %' THEN 1 ELSE 0 END ASC,
                                CAST(no AS INTEGER) ASC, id ASC
                       ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                     )
                   ELSE 0
                 END as calc_bal
          FROM student_money
        )
        UPDATE student_money
        SET no = calculated.calc_no,
            balances = calculated.calc_bal,
            fy = calculated.norm_fy
        FROM calculated
        WHERE student_money.id = calculated.id
          AND (student_money.no IS NOT calculated.calc_no
               OR ROUND(student_money.balances, 2) IS NOT ROUND(calculated.calc_bal, 2)
               OR student_money.fy IS NOT calculated.norm_fy);
      `).run();
    } else {
      await db.prepare(`
        WITH calculated AS (
          SELECT id,
                 'FY ' || REPLACE(UPPER(TRIM(COALESCE(fy, '2026-2027'))), 'FY ', '') as norm_fy,
                 ROW_NUMBER() OVER (
                   PARTITION BY REPLACE(UPPER(TRIM(COALESCE(fy, '2026-2027'))), 'FY ', '')
                   ORDER BY CASE WHEN no IS NULL OR CAST(no AS INTEGER) <= 0 THEN 0 ELSE 1 END ASC,
                            CASE WHEN UPPER(TRIM(COALESCE(fy, ''))) LIKE 'FY %' THEN 1 ELSE 0 END ASC,
                            CAST(no AS INTEGER) ASC, id ASC
                 ) as calc_no,
                 SUM(${deltaExpr}) OVER (
                   PARTITION BY REPLACE(UPPER(TRIM(COALESCE(fy, '2026-2027'))), 'FY ', '')
                   ORDER BY CASE WHEN no IS NULL OR CAST(no AS INTEGER) <= 0 THEN 0 ELSE 1 END ASC,
                            CASE WHEN UPPER(TRIM(COALESCE(fy, ''))) LIKE 'FY %' THEN 1 ELSE 0 END ASC,
                            CAST(no AS INTEGER) ASC, id ASC
                   ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                 ) as calc_bal
          FROM ${tableName}
        )
        UPDATE ${tableName}
        SET no = calculated.calc_no,
            balances = calculated.calc_bal,
            fy = calculated.norm_fy
        FROM calculated
        WHERE ${tableName}.id = calculated.id
          AND (${tableName}.no IS NOT calculated.calc_no
               OR ROUND(${tableName}.balances, 2) IS NOT ROUND(calculated.calc_bal, 2)
               OR ${tableName}.fy IS NOT calculated.norm_fy);
      `).run();
    }
  } catch (e) {
    console.warn(`[Utils] Running Balance Recalculation Warning for ${tableName}:`, e.message);
  }
}

// 💡 Direct Interoperability Helper for Canteen Handlers
export async function recalculateCanteenBookBalances(db, fy, fromDate = null) {
  return recalculateLedgerBalances(db, 'canteen_book', fy, fromDate);
}

/**
 * 💡 Phase 2/3: Record Mutation Policy Engine (Daily Lock, Friday & Master Directory Policy)
 * 🛡️ Enforces Strict Edit / Delete Window:
 *    - Owner / Viewer: 100% Read-Only (Forbidden)
 *    - 🎯 Master Directories: Admin, Finance, HR, HR Staff can ALWAYS edit/delete (No Daily Lock)
 *    - Today's MMT Records: Allowed for all mutating roles
 *    - Past Records (Admin): Allowed ONLY on Fridays within 30 days (for Daily Ledgers)
 *    - Past Records (Other Roles): Strictly Denied (Daily Lock)
 */
export function verifyRecordMutationPolicy(userSession, existingRecordDate, isMasterDirectory = false) {
  if (!userSession) {
    return { allowed: false, message: "အသုံးပြုသူ စစ်မှန်ကြောင်း အတည်မပြုနိုင်ပါ။" };
  }

  const rawRole = String(userSession?.role || 'Viewer').trim();
  const normRole = rawRole.toLowerCase().replace(/[\s_-]/g, '');

  // ၁။ Owner နှင့် Viewer အား Pure Read-Only အဖြစ် အမြဲ ပိတ်ပင်သည်
  if (normRole === 'owner' || normRole === 'viewer') {
    return {
      allowed: false,
      message: "Owner နှင့် Viewer သည် ကြည့်ရှုခွင့် (Read-Only) သာ ရှိသဖြင့် ပြင်ဆင်/ဖျက်သိမ်းခွင့် မရှိပါ။"
    };
  }

  // 🎯 ၂။ Master Directory ခြွင်းချက်: Admin, Finance, HR, HR Staff ဖြစ်ပါက Daily Lock မလိုဘဲ အမြဲ ခွင့်ပြုသည်
  if (isMasterDirectory) {
    if (['admin', 'finance', 'hr', 'hrstaff', 'accountant', 'cashier', 'maincashier'].includes(normRole)) {
      return { allowed: true };
    }
  }

  // ၃။ မြန်မာစံတော်ချိန် (MMT UTC+06:30) တွက်ချက်ခြင်း
  const nowMs = Date.now();
  const mmtDate = new Date(nowMs + (6.5 * 3600 * 1000));
  const todayMmt = mmtDate.toISOString().slice(0, 10);
  const dayOfWeek = mmtDate.getUTCDay(); // 0 = Sun, ..., 5 = Fri, 6 = Sat

  const cleanRecordDate = existingRecordDate ? String(existingRecordDate).split('T')[0].trim() : '';

  // ၄။ ယနေ့ရက်စွဲ (Today) စာရင်းဖြစ်ပါက သက်ဆိုင်ရာ Role အားလုံးကို ပြင်/ဖျက် ခွင့်ပြုသည်
  if (cleanRecordDate === todayMmt) {
    return { allowed: true };
  }

  // ၅။ ယနေ့ရက်စွဲ မဟုတ်သော စာရင်းဟောင်းများအတွက် စစ်ဆေးချက်
  if (normRole === 'admin') {
    if (dayOfWeek === 5) {
      if (cleanRecordDate) {
        const recordTime = new Date(`${cleanRecordDate}T00:00:00Z`).getTime();
        const todayTime = new Date(`${todayMmt}T00:00:00Z`).getTime();
        const diffDays = Math.round((todayTime - recordTime) / (24 * 3600 * 1000));

        if (diffDays >= 0 && diffDays <= 30) {
          return { allowed: true };
        } else if (diffDays > 30) {
          return {
            allowed: false,
            message: "ရက်ပေါင်း ၃၀ (၁ လ) ကျော်လွန်သွားသော စာရင်းဟောင်းများကို ပြင်ဆင်/ဖျက်သိမ်းခွင့် မရှိပါ။"
          };
        } else {
          return {
            allowed: false,
            message: "အနာဂတ်ရက်စွဲဖြင့် သွင်းထားသော စာရင်းများကို ပြင်ဆင်/ဖျက်သိမ်းခွင့် မရှိပါ။"
          };
        }
      }
      return { allowed: true };
    } else {
      return {
        allowed: false,
        message: "Admin သည် ရက်စွဲဟောင်း စာရင်းများကို သောကြာနေ့များတွင်သာ ပြင်ဆင်/ဖျက်သိမ်းခွင့် ရှိပါသည် (၁ လအတွင်း)။"
      };
    }
  }

  // ၆။ Daily Lock: သတ်မှတ်ရက်စွဲမဟုတ်ပါက ကျန် Role များကို တားမြစ်သည်
  return {
    allowed: false,
    message: "ယနေ့ရက်စွဲမဟုတ်သော စာရင်းဟောင်းများကို ပြင်ဆင်/ဖျက်သိမ်းခွင့် မရှိပါ (Daily Lock)။"
  };
}