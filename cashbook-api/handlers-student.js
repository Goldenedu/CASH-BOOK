/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - STUDENT DIRECTORY D1 HANDLER MODULE
 * File: handlers-student.js (Location: cashbook-api/handlers-student.js)
 * 💡 Features:
 *   - Refactored with utils.js for DRY Principle & O(1) `generateFyNo`
 *   - 🎓 AUTO-CLONE ON FY CHANGE: Editing a student's FY to a new year (e.g. 2027-2028)
 *     preserves the original 2026-2027 row untouched and auto-enrolls a new row for 2027-2028!
 *   - 🔍 FY-AWARE STUDENT LOOKUP: `lookupStudentById` matches `(student_id, fy)` first with safe fallback
 *   - 🔢 AUTO GAP-CLOSING ON DELETE: Re-numbers subsequent `no` in the same FY when a student is deleted
 * ==============================================================================
 */

import {
  normalizeFyClean,
  getFyShortCode,
  sanitizeFyidStr,
  autoDetectGender,
  generateUniqueId,
  generateFyNo,
  verifyRecordMutationPolicy
} from './utils.js';

/**
 * 💡 Close `no` sequence gaps in `student` table after deleting a row
 */
async function renumberStudentFySequence(db, cleanFy, deletedNo = null) {
  if (!cleanFy) return;
  try {
    const parsedNo = deletedNo ? parseInt(deletedNo, 10) : null;
    if (parsedNo && !isNaN(parsedNo) && parsedNo > 0) {
      await db.prepare(`
        UPDATE student
        SET no = CAST(no AS INTEGER) - 1
        WHERE fy IN (?, ?) AND CAST(no AS INTEGER) > ?
      `).bind(cleanFy, `FY ${cleanFy}`, parsedNo).run();
    } else {
      await db.prepare(`
        WITH ordered AS (
          SELECT id,
                 ROW_NUMBER() OVER (ORDER BY CAST(no AS INTEGER) ASC, id ASC) as calc_no
          FROM student
          WHERE fy IN (?, ?)
        )
        UPDATE student
        SET no = ordered.calc_no
        FROM ordered
        WHERE student.id = ordered.id
          AND student.no IS NOT ordered.calc_no
      `).bind(cleanFy, `FY ${cleanFy}`).run();
    }
  } catch (e) {
    console.warn("[Student] Sequence re-number warning:", e.message);
  }
}

/**
 * 💡 Get Student Data (⚡ Multi-Filter Indexed Query + FTS5 Trigram CROSS JOIN)
 */
export async function getStudentData(db, body) {
  try {
    const activeFy = normalizeFyClean(body.fy);
    const classFilter = String(body.class || body.grade || "").trim();
    const searchVal = String(body.searchVal || "").trim();
    const page = Math.max(1, parseInt(body.page || 1, 10) || 1);
    const limit = Math.max(1, parseInt(body.limit || 5000, 10) || 5000);
    const offset = (page - 1) * limit;

    const baseWhere = [];
    const baseParams = [];

    // 1. Fiscal Year Filter (Normalized `fy = ?` Index Seek)
    if (body.fy && body.fy !== 'all') {
      baseWhere.push(`s.fy = ?`);
      baseParams.push(activeFy);
    }

    // 2. Class / Grade Filter
    if (classFilter && classFilter !== 'all') {
      baseWhere.push(`s.class = ?`);
      baseParams.push(classFilter);
    }

    const selectCols = `s.id, s.student_id, s.no, s.stu_status, s.date, s.fy, s.fyid, s.name, s.fyid_name, s.class, s.category, s.promo, s.status, s.transfer_date, s.gender, s.parents_name, s.phone_no, s.address, s.uniqueid`;

    let cteSql = '';
    let fromSql = 'FROM student s';
    let cteBind = [];
    let whereClauses = [...baseWhere];
    let params = [...baseParams];
    let rawRows = null;

    // 3. Smart Search Query (1-Row Student ID Seek -> FTS5 Trigram CROSS JOIN -> LIKE Fallback)
    if (searchVal) {
      const idOnlyMatch = searchVal.match(/^\s*(?:ID\s*[-:\s]*)?(\d{1,5})\s*$/i);
      let handledByIdSeek = false;

      if (idOnlyMatch && parseInt(idOnlyMatch[1], 10) > 0) {
        const sid = parseInt(idOnlyMatch[1], 10);
        const wId = [...baseWhere, `s.student_id = ?`];
        const pId = [...baseParams, sid];
        const idRes = await db.prepare(`
          SELECT ${selectCols}
          FROM student s
          WHERE ${wId.join(' AND ')}
          ORDER BY s.no DESC, s.id DESC
          LIMIT ? OFFSET ?
        `).bind(...pId, limit, offset).all();

        const foundById = idRes.results || [];
        // Student ID တွေ့ပါက တန်းသုံးမည် (မတွေ့ပါက ဖုန်းနံပါတ်/FYID ဖြစ်နိုင်သဖြင့် FTS5 သို့ ဆက်ရှာမည်)
        if (foundById.length > 0 || offset > 0) {
          rawRows = foundById;
          whereClauses = wId;
          params = pId;
          handledByIdSeek = true;
        }
      }

      if (!handledByIdSeek) {
        let usedStudentFts = false;
        if (Array.from(searchVal).length >= 3) {
          try {
            const ftsMatchExpr = `"${searchVal.replace(/"/g, '""')}"`;
            const ftsCte = `WITH matched AS MATERIALIZED (SELECT rowid FROM student_fts WHERE student_fts MATCH ?)`;
            const ftsFrom = `FROM matched m CROSS JOIN student s ON s.id = m.rowid`;
            const ftsWhereSql = baseWhere.length > 0 ? `WHERE ${baseWhere.join(' AND ')}` : '';

            const ftsRes = await db.prepare(`
              ${ftsCte}
              SELECT ${selectCols}
              ${ftsFrom}
              ${ftsWhereSql}
              ORDER BY s.no DESC, s.id DESC
              LIMIT ? OFFSET ?
            `).bind(ftsMatchExpr, ...baseParams, limit, offset).all();

            rawRows = ftsRes.results || [];
            cteSql = ftsCte;
            fromSql = ftsFrom;
            cteBind = [ftsMatchExpr];
            whereClauses = [...baseWhere];
            params = [...baseParams];
            usedStudentFts = true;
          } catch (ftsErr) {
            // Safe fallback if `student_fts` is not created yet
          }
        }

        if (!usedStudentFts) {
          const p = `%${searchVal}%`;
          whereClauses.push(`(s.name LIKE ? OR s.fyid LIKE ? OR s.fyid_name LIKE ? OR CAST(s.student_id AS TEXT) LIKE ? OR s.class LIKE ? OR s.category LIKE ? OR s.phone_no LIKE ?)`);
          params.push(p, p, p, p, p, p, p);
        }
      }
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    // 🚀 1-Pass Data Fetch (Skip duplicate query if already fetched via ID seek or FTS5)
    if (rawRows === null) {
      const dataQuery = `
        ${cteSql}
        SELECT ${selectCols}
        ${fromSql}
        ${whereSql}
        ORDER BY s.no DESC, s.id DESC
        LIMIT ? OFFSET ?
      `;
      const rowsRes = await db.prepare(dataQuery).bind(...cteBind, ...params, limit, offset).all();
      rawRows = rowsRes.results || [];
    }

    let totalRows = 0;
    let totalActive = 0;
    let totalInactive = 0;

    if (offset === 0 && rawRows.length < limit) {
      // ⚡ All matching rows already fetched in 1 pass -> 0 extra COUNT/SUM query!
      totalRows = rawRows.length;
      rawRows.forEach(r => {
        if (r.status === 'Active') totalActive++;
        else totalInactive++;
      });
    } else {
      const statsRow = await db.prepare(`
        ${cteSql}
        SELECT 
          COUNT(s.id) as totalCount,
          COALESCE(SUM(CASE WHEN s.status = 'Active' THEN 1 ELSE 0 END), 0) as activeCount,
          COALESCE(SUM(CASE WHEN COALESCE(s.status, '') != 'Active' THEN 1 ELSE 0 END), 0) as inactiveCount
        ${fromSql}
        ${whereSql}
      `).bind(...cteBind, ...params).first() || { totalCount: 0, activeCount: 0, inactiveCount: 0 };

      totalRows = statsRow.totalCount || 0;
      totalActive = statsRow.activeCount || 0;
      totalInactive = statsRow.inactiveCount || 0;
    }

    const formattedRows = rawRows.map(row => {
      const transDateVal = row.transfer_date || '';
      const isTransferred = !!transDateVal;
      const finalStatus = isTransferred ? 'Inactive' : (row.status || 'Active');

      return {
        id: parseInt(row.student_id || row.id, 10) || 1,
        no: parseInt(row.no, 10) || parseInt(row.student_id, 10) || 1,
        stuStatus: row.stu_status || 'New Student',
        date: row.date || '',
        fy: normalizeFyClean(row.fy || activeFy),
        studentId: parseInt(row.student_id || row.id, 10) || 1,
        fyid: sanitizeFyidStr(row.fyid || ''),
        name: row.name || '',
        fyidName: row.fyid_name || `[${sanitizeFyidStr(row.fyid)}] ${row.name}`,
        class: row.class || '',
        category: row.category || 'Boarder',
        promo: row.promo || 'Original price',
        status: finalStatus,
        transferDate: transDateVal,
        gender: row.gender || autoDetectGender(row.name),
        parentsName: row.parents_name || '',
        phoneNo: row.phone_no || '',
        address: row.address || '',
        uniqueId: row.uniqueid || `STU_${row.id}`
      };
    });

    return {
      success: true,
      data: formattedRows,
      totalRows: totalRows,
      stats: {
        totalActive,
        totalInactive,
        total: totalRows
      }
    };
  } catch (err) {
    console.error("Error in getStudentData handler:", err);
    return { success: false, message: "ကျောင်းသားစာရင်း ရယူရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}

/**
 * 💡 FY-Aware Student Lookup by ID (Matches requested FY first, then falls back to latest enrollment)
 */
export async function lookupStudentById(db, body) {
  try {
    const studentId = parseInt(body.studentId || body.id, 10);
    if (!studentId || isNaN(studentId)) {
      return { success: false, message: "Student ID မမှန်ကန်ပါ။" };
    }

    const requestedFy = body.fy ? normalizeFyClean(body.fy) : '';
    let row = null;

    // 1. Requested FY ပါလာပါက ၎င်း FY ၏ Row ကို အရင်ဆုံး အတိအကျ ရှာသည်
    if (requestedFy) {
      row = await db.prepare(
        `SELECT student_id, id, fy, name, class, category, promo, status, parents_name, phone_no, address, fyid
         FROM student
         WHERE student_id = ? AND fy IN (?, ?)
         ORDER BY id DESC LIMIT 1`
      ).bind(studentId, requestedFy, `FY ${requestedFy}`).first();
    }

    // 2. သတ်မှတ် FY တွင် မတွေ့ပါက (သို့) FY မပါလာပါက student_id ဖြင့် နောက်ဆုံးမှတ်တမ်းကို ရှာသည်
    if (!row) {
      row = await db.prepare(
        `SELECT student_id, id, fy, name, class, category, promo, status, parents_name, phone_no, address, fyid
         FROM student
         WHERE student_id = ?
         ORDER BY id DESC LIMIT 1`
      ).bind(studentId).first();
    }

    // 3. PK Fallback
    if (!row) {
      row = await db.prepare(
        `SELECT student_id, id, fy, name, class, category, promo, status, parents_name, phone_no, address, fyid
         FROM student
         WHERE id = ?
         ORDER BY id DESC LIMIT 1`
      ).bind(studentId).first();
    }

    if (!row) {
      return { success: false, message: "ကျောင်းသား ရှာမတွေ့ပါ။" };
    }

    const cleanId = row.student_id || row.id;
    const targetFy = requestedFy || normalizeFyClean(row.fy);
    const fyShort = getFyShortCode(targetFy);
    const paddedId = String(cleanId).padStart(4, '0');
    const resolvedFyid = (requestedFy && normalizeFyClean(row.fy) !== requestedFy)
      ? `${fyShort}-STU-${paddedId}`
      : sanitizeFyidStr(row.fyid || `${fyShort}-STU-${paddedId}`);

    return {
      success: true,
      data: {
        id: cleanId,
        studentId: cleanId,
        fy: targetFy, // 🎯 Requested FY အတိုင်း ပြန်ပေးသဖြင့် Frontend Cache (studentsByFyCache[fyVal]) နှင့် 100% ကိုက်ညီမည်
        enrolledFy: normalizeFyClean(row.fy || targetFy),
        name: row.name || '',
        class: row.class || '',
        category: row.category || 'Boarder',
        promo: row.promo || 'Original price',
        status: row.status || 'Active',
        parentsName: row.parents_name || '',
        phoneNo: row.phone_no || '',
        address: row.address || '',
        fyid: resolvedFyid
      }
    };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

export async function saveStudentEntry(db, userSession, body) {
  try {
    const entryDate = body.date || new Date().toISOString().split('T')[0];
    const cleanFy = normalizeFyClean(body.fy, entryDate);
    const fyShort = body.fyShort || getFyShortCode(cleanFy);

    const isPrivilegedAdmin = ['Owner', 'Admin'].includes(userSession?.role || '');
    const isMigration = isPrivilegedAdmin && Boolean(body.isMigration || body.directImport);

    const uniqueid = (isMigration && body.uniqueId)
      ? String(body.uniqueId).trim()
      : generateUniqueId('STU');

    let studentId = parseInt(body.studentId || body.id, 10);
    if (!studentId || isNaN(studentId)) {
      // 🚀 Global Max student_id (နှစ်အလိုက် Permanent ID မထပ်စေရန် စနစ်တစ်ခုလုံး၏ အမြင့်ဆုံး ID+1 ကို ယူသည်)
      const maxRow = await db.prepare("SELECT MAX(student_id) as max_id FROM student").first();
      const currentMax = maxRow && maxRow.max_id ? parseInt(maxRow.max_id, 10) : 0;
      studentId = currentMax + 1;
    }

    const paddedId = String(studentId).padStart(4, '0');
    const fyid = (body.fyid && String(body.fyid).trim())
      ? sanitizeFyidStr(body.fyid)
      : `${fyShort}-STU-${paddedId}`;

    const studentName = String(body.name || '').trim();
    const fyidName = body.fyidName || `[${fyid}] ${studentName}`;
    const detectedGender = body.gender || autoDetectGender(studentName);

    const transferDateVal = body.transferDate || body.transfer_date || '';
    const finalStatus = transferDateVal ? 'Inactive' : (body.status || 'Active');

    // 🛡️ Duplicate Check within the SAME FY (တူညီသော FY နှင့် student_id ရှိပြီးသားဖြစ်ပါက ၂ ကြောင်းထပ်မဝင်ဘဲ Update လုပ်ပေးမည်)
    if (!isMigration) {
      const existingSameFy = await db.prepare(
        `SELECT id, uniqueid, no FROM student WHERE fy IN (?, ?) AND student_id = ? LIMIT 1`
      ).bind(cleanFy, `FY ${cleanFy}`, studentId).first();

      if (existingSameFy) {
        await db.prepare(`
          UPDATE student SET
            stu_status = ?, date = ?, fy = ?, student_id = ?, fyid = ?, name = ?, fyid_name = ?,
            class = ?, category = ?, promo = ?, transfer_date = ?, status = ?, gender = ?,
            parents_name = ?, phone_no = ?, address = ?
          WHERE id = ?
        `).bind(
          body.stuStatus || body.stu_status || 'Old Student', entryDate, cleanFy, studentId, fyid, studentName, fyidName,
          body.class || 'KG Student', body.category || 'Boarder', body.promo || 'Original price',
          transferDateVal, finalStatus, detectedGender,
          body.parentsName || '', body.phoneNo || '', body.address || '',
          existingSameFy.id
        ).run();

        return {
          success: true,
          message: `ကျောင်းသား (ID ${studentId}) ၏ ${cleanFy} စာရင်းအား အောင်မြင်စွာ ပြင်ဆင်သိမ်းဆည်းပြီးပါပြီ။`,
          studentId: studentId,
          fyid: fyid,
          uniqueId: existingSameFy.uniqueid
        };
      }
    }

    const assignedNo = (isMigration && body.no)
      ? parseInt(body.no, 10)
      : (parseInt(body.no, 10) || await generateFyNo(db, 'student', cleanFy));

    const sqlVerb = isMigration ? "INSERT OR REPLACE INTO" : "INSERT INTO";

    const stmt = `
      ${sqlVerb} student (
        no, stu_status, date, fy, student_id, fyid, name, fyid_name,
        class, category, promo, transfer_date, status, gender,
        parents_name, phone_no, address, created_by, created_at, uniqueid
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
    `;

    await db.prepare(stmt).bind(
      assignedNo, body.stuStatus || body.stu_status || 'New Student', entryDate,
      cleanFy, studentId, fyid, studentName, fyidName,
      body.class || 'KG Student', body.category || 'Boarder', body.promo || 'Original price',
      transferDateVal, finalStatus, detectedGender,
      body.parentsName || '', body.phoneNo || '', body.address || '',
      userSession?.name || 'Admin', uniqueid
    ).run();

    return {
      success: true,
      message: "ကျောင်းသားသစ် မှတ်တမ်း အောင်မြင်စွာ သိမ်းဆည်းပြီးပါပြီ။",
      studentId: studentId,
      fyid: fyid,
      uniqueId: uniqueid
    };
  } catch (err) {
    console.error("Error in saveStudentEntry handler:", err);
    return { success: false, message: "ကျောင်းသား မှတ်တမ်း သိမ်းဆည်းရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}

/**
 * 💡 Update Student Entry (🎓 With Auto-Clone on FY Change!)
 * - ဝန်ထမ်းက Edit မှတစ်ဆင့် FY အသစ် (ဥပမာ 2026-2027 -> 2027-2028) သို့ ပြောင်းလိုက်ပါက:
 *   မူလ 2026-2027 Row ကို လုံးဝ မဖျက်/မပြောင်းဘဲ ချန်ထားခဲ့ပြီး၊
 *   2027-2028 အတွက် တူညီသော `student_id` ဖြင့် Row အသစ် အလိုအလျောက် ပွားပေးသည်!
 */
export async function updateStudentEntry(db, userSession, body) {
  try {
    const uniqueid = body.uniqueId || body.uniqueid;
    if (!uniqueid) {
      return { success: false, message: "Unique ID မပါဝင်ပါ။" };
    }

    const existing = await db.prepare(
      "SELECT id, no, stu_status, date, fy, student_id, fyid, name, class, category, promo, created_at, uniqueid FROM student WHERE uniqueid = ?"
    ).bind(uniqueid).first();
    if (!existing) {
      return { success: false, message: "ပြင်ဆင်မည့် ကျောင်းသားမှတ်တမ်း ရှာမတွေ့ပါ။" };
    }

    const recordDate = existing.created_at ? String(existing.created_at).slice(0, 10) : existing.date;
    const policy = verifyRecordMutationPolicy(userSession, recordDate, true);
    if (!policy.allowed) {
      return { success: false, message: policy.message };
    }

    const entryDate = body.date || existing.date || new Date().toISOString().split('T')[0];
    const oldCleanFy = normalizeFyClean(existing.fy);
    const cleanFy = normalizeFyClean(body.fy || existing.fy, entryDate);

    const studentId = parseInt(body.studentId || body.id || existing.student_id || existing.id, 10);
    const paddedId = String(studentId).padStart(4, '0');
    const fyShort = body.fyShort || getFyShortCode(cleanFy);
    const fyid = `${fyShort}-STU-${paddedId}`;
    const studentName = String(body.name || existing.name || '').trim();
    const fyidName = `[${fyid}] ${studentName}`;
    const detectedGender = body.gender || autoDetectGender(studentName);

    const transferDateVal = body.transferDate || body.transfer_date || '';
    const finalStatus = transferDateVal ? 'Inactive' : (body.status || 'Active');

    // =========================================================================
    // 🎓 AUTO-CLONE ON FY CHANGE: မူလနှစ်ကို မထိဘဲ နှစ်သစ်အတွက် Row အသစ် ပွားပေးခြင်း
    // =========================================================================
    if (oldCleanFy && cleanFy && oldCleanFy !== cleanFy) {
      const existingTargetFyRow = await db.prepare(
        `SELECT id, uniqueid, no FROM student WHERE fy IN (?, ?) AND student_id = ? LIMIT 1`
      ).bind(cleanFy, `FY ${cleanFy}`, studentId).first();

      const enrollStatus = (cleanFy > oldCleanFy) ? 'Old Student' : (body.stuStatus || 'Old Student');

      if (existingTargetFyRow) {
        await db.prepare(`
          UPDATE student SET
            stu_status = ?, date = ?, fy = ?, student_id = ?, fyid = ?, name = ?, fyid_name = ?,
            class = ?, category = ?, promo = ?, transfer_date = ?, status = ?, gender = ?,
            parents_name = ?, phone_no = ?, address = ?
          WHERE id = ?
        `).bind(
          enrollStatus, entryDate, cleanFy, studentId, fyid, studentName, fyidName,
          body.class || existing.class || '', body.category || existing.category || 'Boarder',
          body.promo || existing.promo || 'Original price', transferDateVal,
          finalStatus, detectedGender, body.parentsName || '', body.phoneNo || '',
          body.address || '', existingTargetFyRow.id
        ).run();

        return {
          success: true,
          cloned: true,
          studentId,
          fyid,
          uniqueId: existingTargetFyRow.uniqueid,
          message: `မူလ (${oldCleanFy}) စာရင်းကို မပျက်စီးစေဘဲ (${cleanFy}) ပညာသင်နှစ်စာရင်း (${fyid}) အား အောင်မြင်စွာ ပြင်ဆင်သိမ်းဆည်းပြီးပါပြီ။`
        };
      }

      const newNo = await generateFyNo(db, 'student', cleanFy);
      const newUniqueId = generateUniqueId('STU');

      await db.prepare(`
        INSERT INTO student (
          no, stu_status, date, fy, student_id, fyid, name, fyid_name,
          class, category, promo, transfer_date, status, gender,
          parents_name, phone_no, address, created_by, created_at, uniqueid
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
      `).bind(
        newNo, enrollStatus, entryDate, cleanFy, studentId, fyid, studentName, fyidName,
        body.class || existing.class || '', body.category || existing.category || 'Boarder',
        body.promo || existing.promo || 'Original price', transferDateVal, finalStatus, detectedGender,
        body.parentsName || '', body.phoneNo || '', body.address || '',
        userSession?.name || 'Admin', newUniqueId
      ).run();

      return {
        success: true,
        cloned: true,
        studentId,
        fyid,
        uniqueId: newUniqueId,
        message: `မူလ (${oldCleanFy}) စာရင်းကို မူလအတိုင်း ထိန်းသိမ်းထားပြီး၊ (${cleanFy}) ပညာသင်နှစ်အတွက် (${fyid}) အဖြစ် အလိုအလျောက် စာရင်းပွားပေးပြီးပါပြီ။`
      };
    }

    // =========================================================================
    // ✏️ STANDARD IN-PLACE UPDATE (Same FY)
    // =========================================================================
    const stmt = `
      UPDATE student SET
        stu_status = ?, date = ?, fy = ?, student_id = ?, fyid = ?, name = ?, fyid_name = ?,
        class = ?, category = ?, promo = ?, transfer_date = ?, status = ?, gender = ?,
        parents_name = ?, phone_no = ?, address = ?
      WHERE uniqueid = ?
    `;

    await db.prepare(stmt).bind(
      body.stuStatus || existing.stu_status || 'New Student', entryDate, cleanFy, studentId, fyid, studentName, fyidName,
      body.class || '', body.category || '', body.promo || '', transferDateVal,
      finalStatus, detectedGender, body.parentsName || '', body.phoneNo || '',
      body.address || '', uniqueid
    ).run();

    return {
      success: true,
      message: "ကျောင်းသား မှတ်တမ်း အောင်မြင်စွာ ပြင်ဆင်ပြီးပါပြီ။"
    };
  } catch (err) {
    console.error("Error in updateStudentEntry handler:", err);
    return { success: false, message: "ကျောင်းသား မှတ်တမ်း ပြင်ဆင်ရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}

export async function deleteStudentEntry(db, userSession, body) {
  try {
    const uniqueid = body.uniqueId || body.uniqueid;
    if (!uniqueid) {
      return { success: false, message: "Unique ID မပါဝင်ပါ။" };
    }

    const existing = await db.prepare("SELECT no, fy, date, created_at FROM student WHERE uniqueid = ?").bind(uniqueid).first();
    if (!existing) {
      return { success: false, message: "ဖျက်သိမ်းမည့် ကျောင်းသားမှတ်တမ်း ရှာမတွေ့ပါ။" };
    }

    const recordDate = existing.created_at ? String(existing.created_at).slice(0, 10) : existing.date;
    const policy = verifyRecordMutationPolicy(userSession, recordDate, true);
    if (!policy.allowed) {
      return { success: false, message: policy.message };
    }

    const cleanFy = normalizeFyClean(existing.fy);
    const deletedNo = existing.no ? parseInt(existing.no, 10) : null;

    await db.prepare("DELETE FROM student WHERE uniqueid = ?").bind(uniqueid).run();

    // ⚡ ဖျက်လိုက်သော `no` အနောက်မှ ကျောင်းသားများ၏ နံပါတ်စဉ် (`no`) ကွက်လပ်ပြန်ပိတ်ပေးခြင်း
    await renumberStudentFySequence(db, cleanFy, deletedNo);

    return {
      success: true,
      message: "ကျောင်းသား မှတ်တမ်း အောင်မြင်စွာ ဖျက်သိမ်းပြီးပါပြီ။"
    };
  } catch (err) {
    console.error("Error in deleteStudentEntry handler:", err);
    return { success: false, message: "ကျောင်းသား မှတ်တမ်း ဖျက်သိမ်းရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}