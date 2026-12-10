/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - PROMOTION MATRIX HANDLER (CLOUDFLARE D1 - QUOTA-SHIELD V2)
 * File: handlers-promotion.js (Location: cashbook-api/handlers-promotion.js)
 * 💡 Features:
 *   - 🚀 1-Row Materialized Income Stats via `ledger_meta_stats` (9,770 rows -> 1 row!)
 *   - ⚡ `matrixOnly` Fast Path for Income Entry Rate Auto-Calculation (0 income/student reads)
 *   - ⚡ O(1) `generateFyNo` & Indexed `WHERE fy = ?` Seeks + 1-Wave `db.batch()`
 *   - 💯 100% Preserved Original Features: `balance`, `totalActiveStudents`, Multi-FY Matrix,
 *     Search, Duplicate Rate Guard (`FY + Class + Category`), Dual Payload Keys, Mutation Policy
 * ==============================================================================
 */

import {
  normalizeFyClean,
  generateUniqueId,
  generateFyNo,
  getCurrentAcademicYear,
  verifyRecordMutationPolicy
} from './utils.js';

/**
 * 💡 Fetch Promotion Fee Rates Matrix Data
 */
export async function getPromotionData(db, body) {
  try {
    const search = String(body.searchVal || "").trim();
    const activeFy = normalizeFyClean(body.fy || getCurrentAcademicYear());
    const fyPrefixed = `FY ${activeFy}`;
    const fyFilter = body.fy ? normalizeFyClean(body.fy) : "";
    const matrixOnly = body.matrixOnly === true || body.matrixOnly === 'true';

    let whereClauses = [];
    let params = [];

    if (fyFilter) {
      whereClauses.push(`fy = ?`);
      params.push(fyFilter);
    }

    if (search) {
      whereClauses.push(`(fy LIKE ? OR class LIKE ? OR category LIKE ? OR remark LIKE ?)`);
      const p = `%${search}%`;
      params.push(p, p, p, p);
    }

    const whereSql = whereClauses.length > 0 ? ` WHERE ${whereClauses.join(' AND ')}` : '';
    const promoStmt = db.prepare(`
      SELECT id, no, fy, class, category, registration, original_price, pro_a, pro_b, pro_c, pro_d, pro_e, half_scholar, full_scholar, remark, uniqueid 
      FROM promotion 
      ${whereSql} 
      ORDER BY fy DESC, id ASC 
      LIMIT 500
    `).bind(...params);

    let rawList = [];
    let totalIncome = 0;
    let totalRefund = 0;
    let totalActiveStudents = 0;

    if (matrixOnly) {
      // ⚡ FAST PATH: Called by `income.js` (`preloadPromotionMatrix`) -> 0 income/student reads!
      const rowsRes = await promoStmt.all();
      rawList = rowsRes.results || [];
    } else {
      // 🚀 1-Wave `db.batch()`: Promotion Matrix + 1-Row Income Meta Stats + Active Student Count
      const [promoRes, metaRes, stuRes] = await db.batch([
        promoStmt,
        db.prepare(`
          SELECT total_debit, total_credit
          FROM ledger_meta_stats
          WHERE table_name = 'income' AND fy = ?
        `).bind(fyPrefixed),
        db.prepare(`
          SELECT COUNT(id) as totalActiveStudents
          FROM student
          WHERE fy = ? AND status = 'Active' AND COALESCE(transfer_date, '') = ''
        `).bind(activeFy)
      ]);

      rawList = promoRes?.results || [];
      totalActiveStudents = parseInt(stuRes?.results?.[0]?.totalActiveStudents || 0, 10);

      const metaRow = metaRes?.results?.[0];
      if (metaRow) {
        totalIncome = parseFloat(metaRow.total_credit || 0);
        totalRefund = parseFloat(metaRow.total_debit || 0);
      } else {
        // Fail-Safe Fallback: Only scan `income` if `ledger_meta_stats` has no 'income' entries at all
        const anyMeta = await db.prepare(
          `SELECT 1 as ok FROM ledger_meta_stats WHERE table_name = 'income' LIMIT 1`
        ).first();
        if (!anyMeta) {
          const incStatsRes = await db.prepare(`
            SELECT COALESCE(SUM(credit), 0) as totalIncome, COALESCE(SUM(debit), 0) as totalRefund
            FROM income
            WHERE fy = ?
          `).bind(fyPrefixed).first();
          totalIncome = parseFloat(incStatsRes?.totalIncome || 0);
          totalRefund = parseFloat(incStatsRes?.totalRefund || 0);
        }
      }
    }

    const balance = totalIncome - totalRefund;

    const list = rawList.map((item, idx) => ({
      id: item.id,
      no: Math.floor(parseFloat(item.no || (idx + 1))),
      fy: item.fy || activeFy,
      class: item.class || '',
      category: item.category || '',
      registration: parseFloat(item.registration || 0),
      originalPrice: parseFloat(item.original_price || 0),
      proA: parseFloat(item.pro_a || 0),
      proB: parseFloat(item.pro_b || 0),
      proC: parseFloat(item.pro_c || 0),
      proD: parseFloat(item.pro_d || 0),
      proE: parseFloat(item.pro_e || 0),
      halfScholar: parseFloat(item.half_scholar || 0),
      fullScholar: parseFloat(item.full_scholar || 0),
      remark: item.remark || '',
      uniqueId: item.uniqueid || item.uniqueId || `PRO_${item.id}`
    }));

    return {
      success: true,
      data: list,
      totalRows: list.length,
      stats: {
        totalIncome,
        totalRefund,
        balance,
        totalActiveStudents
      }
    };
  } catch (err) {
    console.error("Error in getPromotionData handler:", err);
    return {
      success: false,
      message: "Promotion Data ခေါ်ယူရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message
    };
  }
}

/**
 * 💡 Save New Promotion Rate Entry (With Dual Payload Keys & Duplicate Protection)
 */
export async function savePromotionEntry(db, userSession, body) {
  try {
    const uniqueid = body.uniqueId || generateUniqueId('PRO');
    const createdBy = userSession?.name || userSession?.username || body.createdBy || "Admin";

    const fy = normalizeFyClean(body.fy || getCurrentAcademicYear());
    const className = String(body.class || '').trim();
    const category = String(body.category || '').trim();

    // 💡 Duplicate Check: Prevent identical FY + Class + Category rate rows
    if (className && category) {
      const existing = await db.prepare(
        `SELECT id FROM promotion WHERE fy = ? AND class = ? COLLATE NOCASE AND category = ? COLLATE NOCASE`
      ).bind(fy, className, category).first();

      if (existing) {
        return {
          success: false,
          message: `"${fy}" ပညာသင်နှစ်အတွက် "${className} (${category})" နှုန်းထား စာရင်းရှိနှင့်ပြီးဖြစ်ပါသည်။ ကျေးဇူးပြု၍ မူရင်းစာရင်းကို Edit ပြုလုပ်ပေးပါ။`
        };
      }
    }

    const nextNo = await generateFyNo(db, 'promotion', fy);

    const stmt = `
      INSERT INTO promotion (
        no, fy, class, category, registration, original_price, pro_a, pro_b, pro_c, pro_d, pro_e, half_scholar, full_scholar, remark, created_by, created_at, uniqueid
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

    await db.prepare(stmt).bind(
      nextNo,
      fy,
      className,
      category,
      parseFloat(body.registration || 0),
      parseFloat(body.originalPrice ?? body.original_price ?? 0),
      parseFloat(body.proA ?? body.pro_a ?? 0),
      parseFloat(body.proB ?? body.pro_b ?? 0),
      parseFloat(body.proC ?? body.pro_c ?? 0),
      parseFloat(body.proD ?? body.pro_d ?? 0),
      parseFloat(body.proE ?? body.pro_e ?? 0),
      parseFloat(body.halfScholar ?? body.half_scholar ?? 0),
      parseFloat(body.fullScholar ?? body.full_scholar ?? 0),
      body.remark || '',
      createdBy,
      new Date().toISOString(),
      uniqueid
    ).run();

    return {
      success: true,
      message: "Promotion Rate နှုန်းထားများ အောင်မြင်စွာ သိမ်းဆည်းပြီးပါပြီ။",
      uniqueId: uniqueid
    };
  } catch (err) {
    console.error("Error in savePromotionEntry handler:", err);
    return {
      success: false,
      message: "Promotion Rate သိမ်းဆည်းရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message
    };
  }
}

/**
 * 💡 Update Existing Promotion Rate Entry (With Dual Payload Keys)
 */
export async function updatePromotionEntry(db, userSession, body) {
  try {
    const uniqueid = body.uniqueId || body.uniqueid;
    if (!uniqueid) {
      return { success: false, message: "Unique ID မပါဝင်ပါ။" };
    }

    const existing = await db.prepare(
      "SELECT id, created_at FROM promotion WHERE uniqueid = ?"
    ).bind(uniqueid).first();

    if (!existing) {
      return { success: false, message: "ပြင်ဆင်မည့် Promotion Rate ရှာမတွေ့ပါ။" };
    }

    const recordDate = existing.created_at ? String(existing.created_at).slice(0, 10) : null;
    const policy = verifyRecordMutationPolicy(userSession, recordDate, true);
    if (!policy.allowed) {
      return { success: false, message: policy.message };
    }

    const fy = normalizeFyClean(body.fy || getCurrentAcademicYear());

    const stmt = `
      UPDATE promotion SET 
        fy = ?, class = ?, category = ?, registration = ?, original_price = ?,
        pro_a = ?, pro_b = ?, pro_c = ?, pro_d = ?, pro_e = ?,
        half_scholar = ?, full_scholar = ?, remark = ?
      WHERE uniqueid = ?
    `;

    await db.prepare(stmt).bind(
      fy,
      body.class || '',
      body.category || '',
      parseFloat(body.registration || 0),
      parseFloat(body.originalPrice ?? body.original_price ?? 0),
      parseFloat(body.proA ?? body.pro_a ?? 0),
      parseFloat(body.proB ?? body.pro_b ?? 0),
      parseFloat(body.proC ?? body.pro_c ?? 0),
      parseFloat(body.proD ?? body.pro_d ?? 0),
      parseFloat(body.proE ?? body.pro_e ?? 0),
      parseFloat(body.halfScholar ?? body.half_scholar ?? 0),
      parseFloat(body.fullScholar ?? body.full_scholar ?? 0),
      body.remark || '',
      uniqueid
    ).run();

    return {
      success: true,
      message: "Promotion Rate နှုန်းထားများ အောင်မြင်စွာ ပြင်ဆင်ပြီးပါပြီ။"
    };
  } catch (err) {
    console.error("Error in updatePromotionEntry handler:", err);
    return {
      success: false,
      message: "Promotion Rate ပြင်ဆင်ရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message
    };
  }
}

/**
 * 💡 Delete Promotion Rate Entry (Protected with Mutation Policy)
 */
export async function deletePromotionEntry(db, userSession, body) {
  try {
    const uniqueid = body.uniqueId || body.uniqueid;
    if (!uniqueid) {
      return { success: false, message: "Unique ID မပါဝင်ပါ။" };
    }

    const existing = await db.prepare(
      "SELECT id, created_at FROM promotion WHERE uniqueid = ?"
    ).bind(uniqueid).first();

    if (!existing) {
      return { success: false, message: "ဖျက်သိမ်းမည့် Promotion Rate ရှာမတွေ့ပါ။" };
    }

    const recordDate = existing.created_at ? String(existing.created_at).slice(0, 10) : null;
    const policy = verifyRecordMutationPolicy(userSession, recordDate, true);
    if (!policy.allowed) {
      return { success: false, message: policy.message };
    }

    await db.prepare("DELETE FROM promotion WHERE uniqueid = ?").bind(uniqueid).run();

    return {
      success: true,
      message: "Promotion Rate နှုန်းထား အောင်မြင်စွာ ဖျက်သိမ်းပြီးပါပြီ။"
    };
  } catch (err) {
    console.error("Error in deletePromotionEntry handler:", err);
    return {
      success: false,
      message: "Promotion Rate ဖျက်သိမ်းရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message
    };
  }
}