/**
 * ==============================================================================
 * GOLDEN ERP SYSTEM - HR PAYROLL & STAFF D1 SQL HANDLER MODULE (ACCOUNTING-LOCKED)
 * File: handlers-payroll-staff.js (Location: cashbook-api/handlers-payroll-staff.js)
 * 💡 Features:
 *   - 🛡️ STRICT FULL-TIME ISOLATION: Only Full Time Salary/Bonus/Fund with valid `staff_fulltime`
 *     ID ever touch `unpaid_bonus` / `unpaid_fund` (Part Time & Non-Staff always 0 & untouched)
 *   - 🎯 EXACT DELTA SYMMETRY: Identical `(dbUnpaidBonus, dbUnpaidFund)` written to BOTH `payroll`
 *     and `staff_fulltime` inside a single atomic `db.batch()` — ZERO Double-Add / Double-Subtract!
 *   - 🛡️ ACCRUED BONUS & FUND PRESERVATION: Dual-lock preservation on Staff Profile Update
 *   - 🚀 Incremental Recalc (`{ fromNo: newNo }`) & Role-Based PII Redaction
 * ==============================================================================
 */

import {
  getCurrentAcademicYear,
  normalizeFyStr,
  generateVoucherNo,
  generateFyNo,
  recalculateLedgerBalances,
  generateUniqueId,
  verifyRecordMutationPolicy
} from './utils.js';

function calculateFundDate(joinDateStr) {
  if (!joinDateStr) return '';
  const d = new Date(joinDateStr);
  if (isNaN(d.getTime())) return '';
  d.setFullYear(d.getFullYear() + 3);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export async function getStaffData(db, body, userSession) {
  try {
    const normRole = String(userSession?.role || 'Viewer').trim().toLowerCase().replace(/[\s_-]/g, '');
    if (!['owner', 'viewer', 'admin', 'finance', 'hr', 'hrstaff'].includes(normRole)) {
      return { success: false, message: "Staff စာရင်း ကြည့်ရှုခွင့် မရှိပါ။" };
    }

    const isPartTime = String(body.category || '').toLowerCase().includes('part');
    const table = isPartTime ? 'staff_parttime' : 'staff_fulltime';
    const searchVal = String(body.searchVal || '').trim();
    const fromJoinDate = String(body.fromDate || body.fromJoinDate || '').trim();
    const toJoinDate = String(body.toDate || body.toJoinDate || '').trim();

    let whereClauses = [];
    let params = [];

    if (searchVal) {
      whereClauses.push(`(name LIKE ? OR staff_idname LIKE ? OR CAST(staff_id AS TEXT) LIKE ? OR position LIKE ?)`);
      const p = `%${searchVal}%`;
      params.push(p, p, p, p);
    }
    if (fromJoinDate) {
      whereClauses.push(`(join_date >= ?)`);
      params.push(fromJoinDate);
    }
    if (toJoinDate) {
      whereClauses.push(`(join_date <= ?)`);
      params.push(toJoinDate);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const countRow = await db.prepare(`SELECT COUNT(id) as count FROM ${table} ${whereSql}`).bind(...params).first();
    const totalRows = countRow ? countRow.count : 0;

    let dataQuery = '';
    if (isPartTime) {
      dataQuery = `
        SELECT id, no, join_date, category, staff_id, name, staff_idname, education, position, 
               total_salary, total_net_amt, resigned_date, status, gender, nrc_no, bank_account, phone_no, email, uniqueid 
        FROM ${table} 
        ${whereSql} 
        ORDER BY id DESC LIMIT 1000
      `;
    } else {
      dataQuery = `
        SELECT id, no, join_date, category, staff_id, name, staff_idname, education, position, 
               salary_grade, working_days, basic_amt, extra_amt, total_salary, bonus, fund, total_net_amt, 
               resigned_date, status, gender, nrc_no, bank_account, phone_no, email, fund_date, unpaid_bonus, unpaid_fund, uniqueid 
        FROM ${table} 
        ${whereSql} 
        ORDER BY id DESC LIMIT 1000
      `;
    }

    const rows = await db.prepare(dataQuery).bind(...params).all();
    const rawStaffList = rows.results || [];

    const role = userSession?.role || 'Viewer';
    const canSeeSensitive = ['Owner', 'Admin', 'Finance', 'HR', 'HR Staff', 'HRStaff'].includes(role);

    let activeCount = 0;
    let maleCount = 0;
    let femaleCount = 0;
    let totalNetAmt = 0;

    const staffList = rawStaffList.map(item => {
      const resignedDate = item.resigned_date || item.resignedDate || '';
      const isInactive = (item.status || '').toLowerCase() === 'inactive' || !!resignedDate;
      const finalStatus = isInactive ? 'Inactive' : 'Active';

      if (!isInactive) {
        activeCount++;
        const rowNet = isPartTime
          ? Number(item.total_salary ?? item.totalSalary ?? 0)
          : Number(item.total_net_amt ?? item.totalNetAmt ?? item.total_salary ?? item.totalSalary ?? 0);
        totalNetAmt += rowNet;

        const gender = (item.gender || 'Male').toLowerCase();
        if (gender === 'male' || gender === 'ကျား' || gender.startsWith('mal')) maleCount++;
        else if (gender === 'female' || gender === 'မ' || gender.startsWith('fem')) femaleCount++;
      }

      if (!canSeeSensitive) {
        return {
          id: item.id, no: item.no, joinDate: item.join_date || item.joinDate || '',
          category: item.category || '', staffId: item.staff_id || item.staffId || '',
          name: item.name || '', staffIdName: item.staff_idname || item.staffIdName || '',
          education: item.education || '', position: item.position || '',
          status: finalStatus, gender: item.gender || 'Male',
          phoneNo: item.phone_no || item.phoneNo || '', email: item.email || '',
          salaryGrade: '***', workingDays: 0, basicAmt: 0, extraAmt: 0, totalSalary: 0,
          bonus: 0, fund: 0, totalNetAmt: 0, resignedDate, nrcNo: '***', bankAccount: '***',
          fundDate: '', unpaidBonus: 0, unpaidFund: 0, uniqueId: '***'
        };
      }

      return {
        id: item.id, no: item.no, joinDate: item.join_date || item.joinDate || '',
        category: item.category || '', staffId: item.staff_id || item.staffId || '',
        name: item.name || '', staffIdName: item.staff_idname || item.staffIdName || '',
        education: item.education || '', position: item.position || '',
        salaryGrade: item.salary_grade || item.salaryGrade || '',
        workingDays: parseFloat(item.working_days !== undefined ? item.working_days : (item.workingDays || 26)),
        basicAmt: parseFloat(item.basic_amt !== undefined ? item.basic_amt : (item.basicAmt || 0)),
        extraAmt: parseFloat(item.extra_amt !== undefined ? item.extra_amt : (item.extraAmt || 0)),
        totalSalary: parseFloat(item.total_salary !== undefined ? item.total_salary : (item.totalSalary || 0)),
        bonus: parseFloat(item.bonus || 0),
        fund: parseFloat(item.fund || 0),
        totalNetAmt: parseFloat(item.total_net_amt !== undefined ? item.total_net_amt : (item.totalNetAmt || 0)),
        resignedDate, status: finalStatus, gender: item.gender || 'Male',
        nrcNo: item.nrc_no || item.nrcNo || '', bankAccount: item.bank_account || item.bankAccount || '',
        phoneNo: item.phone_no || item.phoneNo || '', email: item.email || '',
        fundDate: item.fund_date || item.fundDate || '',
        unpaidBonus: parseFloat(item.unpaid_bonus !== undefined ? item.unpaid_bonus : (item.unpaidBonus || 0)),
        unpaidFund: parseFloat(item.unpaid_fund !== undefined ? item.unpaid_fund : (item.unpaidFund || 0)),
        uniqueId: item.uniqueid || item.uniqueId || `STF_${item.id}`
      };
    });

    return {
      success: true,
      data: staffList,
      totalRows,
      stats: { activeCount, totalNetAmt: canSeeSensitive ? totalNetAmt : 0, maleCount, femaleCount }
    };
  } catch (err) {
    console.error("Error in getStaffData handler:", err);
    return { success: false, message: "Staff စာရင်း ရယူရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}

export async function saveStaffEntry(db, userSession, body) {
  try {
    const isPartTime = String(body.category || '').toLowerCase().includes('part');
    const table = isPartTime ? 'staff_parttime' : 'staff_fulltime';
    const prefix = isPartTime ? 'PID' : 'FID';

    const isPrivilegedAdmin = ['Owner', 'Admin'].includes(userSession?.role || '');
    const isMigration = isPrivilegedAdmin && Boolean(body.isMigration || body.directImport);

    const uniqueid = body.uniqueId ? String(body.uniqueId).trim() : generateUniqueId('STF');

    const existingCheck = await db.prepare(`SELECT id, staff_id FROM ${table} WHERE uniqueid = ?`).bind(uniqueid).first();
    if (existingCheck && !body.isUpdate && !isMigration) {
      return {
        success: true,
        message: "ဤဝန်ထမ်းမှတ်တမ်းသည် D1 Database ထဲတွင် ရှိနှင့်ပြီးသား ဖြစ်ပါသည်။ (Duplicate Prevented)",
        staffId: existingCheck.staff_id,
        uniqueId: uniqueid
      };
    }

    let staffIdNum = parseInt(body.staffId || body.id, 10);
    if (!staffIdNum || isNaN(staffIdNum)) {
      const maxRow = await db.prepare(`SELECT MAX(CAST(staff_id AS INTEGER)) as max_id FROM ${table}`).first();
      const currentMax = maxRow && maxRow.max_id ? parseInt(maxRow.max_id, 10) : 0;
      staffIdNum = currentMax + 1;
    }

    const paddedId = String(staffIdNum).padStart(3, '0');
    const staffName = body.name || '';
    const staffIdName = `${prefix} ${paddedId} ${staffName}`;

    const joinDateVal = body.joinDate || new Date().toISOString().split('T')[0];
    const computedFundDate = body.fundDate || calculateFundDate(joinDateVal);
    const resignedDateVal = body.resignedDate || body.resigned_date || '';
    const computedStatus = resignedDateVal.trim() ? 'Inactive' : (body.status || 'Active');

    const assignedNo = (isMigration && body.no) ? parseInt(body.no, 10) : staffIdNum;
    const sqlInsertVerb = isMigration ? "INSERT OR REPLACE INTO" : "INSERT INTO";

    if (isPartTime) {
      await db.prepare(`${sqlInsertVerb} staff_parttime (
        no, join_date, category, staff_id, name, staff_idname, education, position,
        total_salary, total_net_amt, resigned_date, status, gender, nrc_no,
        bank_account, phone_no, email, created_by, created_at, uniqueid
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)`).bind(
        assignedNo, joinDateVal, 'Part Time', staffIdNum, staffName, staffIdName,
        body.education || '', body.position || '', parseFloat(body.totalSalary || 0), parseFloat(body.totalNetAmt || 0),
        resignedDateVal, computedStatus, body.gender || 'Male', body.nrcNo || '', body.bankAccount || '',
        body.phoneNo || '', body.email || '', userSession?.name || 'Admin', uniqueid
      ).run();
    } else {
      await db.prepare(`${sqlInsertVerb} staff_fulltime (
        no, join_date, category, staff_id, name, staff_idname, education, position,
        salary_grade, working_days, basic_amt, extra_amt, total_salary, bonus, fund,
        total_net_amt, resigned_date, status, gender, nrc_no, bank_account, phone_no,
        email, fund_date, unpaid_bonus, unpaid_fund, created_by, created_at, uniqueid
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)`).bind(
        assignedNo, joinDateVal, 'Full Time', staffIdNum, staffName, staffIdName,
        body.education || '', body.position || '', body.salaryGrade || '', parseFloat(body.workingDays || 26),
        parseFloat(body.basicAmt || 0), parseFloat(body.extraAmt || 0), parseFloat(body.totalSalary || 0),
        parseFloat(body.bonus || 0), parseFloat(body.fund || 0), parseFloat(body.totalNetAmt || 0),
        resignedDateVal, computedStatus, body.gender || 'Male', body.nrcNo || '', body.bankAccount || '',
        body.phoneNo || '', body.email || '', computedFundDate, parseFloat(body.unpaidBonus || 0), parseFloat(body.unpaidFund || 0),
        userSession?.name || 'Admin', uniqueid
      ).run();
    }

    return {
      success: true,
      message: "ဝန်ထမ်း မှတ်တမ်းသစ် အောင်မြင်စွာ သိမ်းဆည်းပြီးပါပြီ။",
      staffId: staffIdNum,
      staffIdName,
      uniqueId: uniqueid
    };
  } catch (err) {
    console.error("Error in saveStaffEntry handler:", err);
    return { success: false, message: "ဝန်ထမ်း မှတ်တမ်း သိမ်းဆည်းရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}

export async function updateStaffEntry(db, userSession, body) {
  try {
    const normRole = String(userSession?.role || 'Viewer').trim().toLowerCase().replace(/[\s_-]/g, '');
    if (!['admin', 'finance', 'hr', 'hrstaff'].includes(normRole)) {
      return { success: false, message: "ဝန်ထမ်းမှတ်တမ်း ပြင်ဆင်ခွင့် မရှိပါ။" };
    }

    const uniqueid = body.uniqueId || body.uniqueid;
    if (!uniqueid) return { success: false, message: "Unique ID မပါဝင်ပါ။" };

    const isPartTime = String(body.category || '').toLowerCase().includes('part');
    const prefix = isPartTime ? 'PID' : 'FID';

    let existing;
    if (isPartTime) {
      existing = await db.prepare(`SELECT id, staff_id, join_date, created_at FROM staff_parttime WHERE uniqueid = ?`).bind(uniqueid).first();
    } else {
      existing = await db.prepare(`SELECT id, staff_id, bonus, fund, unpaid_bonus, unpaid_fund, join_date, created_at FROM staff_fulltime WHERE uniqueid = ?`).bind(uniqueid).first();
    }

    if (!existing) return { success: false, message: "ပြင်ဆင်မည့် ဝန်ထမ်းမှတ်တမ်း ရှာမတွေ့ပါ။" };

    const recordDate = existing.created_at ? String(existing.created_at).slice(0, 10) : (existing.join_date || null);
    const policy = verifyRecordMutationPolicy(userSession, recordDate, true);
    if (!policy.allowed) return { success: false, message: policy.message };

    const staffIdNum = parseInt(body.staffId || body.id, 10) || existing.staff_id || 1;
    const paddedId = String(staffIdNum).padStart(3, '0');
    const staffName = body.name || '';
    const staffIdName = `${prefix} ${paddedId} ${staffName}`;

    const joinDateVal = body.joinDate || new Date().toISOString().split('T')[0];
    const computedFundDate = body.fundDate || calculateFundDate(joinDateVal);
    const resignedDateVal = body.resignedDate || body.resigned_date || '';
    const computedStatus = resignedDateVal.trim() ? 'Inactive' : (body.status || 'Active');

    if (isPartTime) {
      await db.prepare(`UPDATE staff_parttime SET
        join_date = ?, category = ?, staff_id = ?, name = ?, staff_idname = ?,
        education = ?, position = ?, total_salary = ?, total_net_amt = ?,
        resigned_date = ?, status = ?, gender = ?, nrc_no = ?, bank_account = ?,
        phone_no = ?, email = ?
        WHERE uniqueid = ?`).bind(
        joinDateVal, 'Part Time', staffIdNum, staffName, staffIdName,
        body.education || '', body.position || '', parseFloat(body.totalSalary || 0), parseFloat(body.totalNetAmt || 0),
        resignedDateVal, computedStatus, body.gender || 'Male', body.nrcNo || '', body.bankAccount || '',
        body.phoneNo || '', body.email || '', uniqueid
      ).run();
    } else {
      // 🛡️ Preserve Accrued Unpaid Bonus & Fund strictly from DB (Never wiped on Staff Profile Edit!)
      const finalUnpaidBonus = parseFloat(existing.unpaid_bonus || 0);
      const finalUnpaidFund = parseFloat(existing.unpaid_fund || 0);

      let finalBonus = parseFloat(body.bonus || 0);
      if (finalBonus === 0 && parseFloat(existing.bonus || 0) > 0 && !resignedDateVal) {
        finalBonus = parseFloat(existing.bonus || 0);
      }

      let finalFund = parseFloat(body.fund || 0);
      if (finalFund === 0 && parseFloat(existing.fund || 0) > 0 && !resignedDateVal) {
        finalFund = parseFloat(existing.fund || 0);
      }

      await db.prepare(`UPDATE staff_fulltime SET
        join_date = ?, category = ?, staff_id = ?, name = ?, staff_idname = ?,
        education = ?, position = ?, salary_grade = ?, working_days = ?,
        basic_amt = ?, extra_amt = ?, total_salary = ?, bonus = ?, fund = ?,
        total_net_amt = ?, resigned_date = ?, status = ?, gender = ?, nrc_no = ?,
        bank_account = ?, phone_no = ?, email = ?, fund_date = ?, unpaid_bonus = ?, unpaid_fund = ?
        WHERE uniqueid = ?`).bind(
        joinDateVal, 'Full Time', staffIdNum, staffName, staffIdName,
        body.education || '', body.position || '', body.salaryGrade || '', parseFloat(body.workingDays || 26),
        parseFloat(body.basicAmt || 0), parseFloat(body.extraAmt || 0), parseFloat(body.totalSalary || 0),
        finalBonus, finalFund, parseFloat(body.totalNetAmt || 0),
        resignedDateVal, computedStatus, body.gender || 'Male', body.nrcNo || '', body.bankAccount || '',
        body.phoneNo || '', body.email || '', computedFundDate, finalUnpaidBonus, finalUnpaidFund,
        uniqueid
      ).run();
    }

    return { success: true, message: "ဝန်ထမ်း မှတ်တမ်း အောင်မြင်စွာ ပြင်ဆင်ပြီးပါပြီ။" };
  } catch (err) {
    console.error("Error in updateStaffEntry handler:", err);
    return { success: false, message: "ဝန်ထမ်း မှတ်တမ်း ပြင်ဆင်ရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}

export async function deleteStaffEntry(db, userSession, body) {
  try {
    const normRole = String(userSession?.role || 'Viewer').trim().toLowerCase().replace(/[\s_-]/g, '');
    if (!['admin', 'finance', 'hr', 'hrstaff'].includes(normRole)) {
      return { success: false, message: "ဝန်ထမ်းမှတ်တမ်း ဖျက်သိမ်းခွင့် မရှိပါ။" };
    }

    const uniqueid = body.uniqueId || body.uniqueid;
    if (!uniqueid) return { success: false, message: "Unique ID မပါဝင်ပါ။" };

    const isPartTime = String(body.category || '').toLowerCase().includes('part');
    const table = isPartTime ? 'staff_parttime' : 'staff_fulltime';

    const existing = await db.prepare(`SELECT id, join_date, created_at FROM ${table} WHERE uniqueid = ?`).bind(uniqueid).first();
    if (!existing) return { success: false, message: "ဖျက်သိမ်းမည့် ဝန်ထမ်းမှတ်တမ်း ရှာမတွေ့ပါ။" };

    const recordDate = existing.created_at ? String(existing.created_at).slice(0, 10) : existing.join_date;
    const policy = verifyRecordMutationPolicy(userSession, recordDate, true);
    if (!policy.allowed) return { success: false, message: policy.message };

    await db.prepare(`DELETE FROM ${table} WHERE uniqueid = ?`).bind(uniqueid).run();
    return { success: true, message: "ဝန်ထမ်း မှတ်တမ်း အောင်မြင်စွာ ဖျက်သိမ်းပြီးပါပြီ။" };
  } catch (err) {
    console.error("Error in deleteStaffEntry handler:", err);
    return { success: false, message: "ဝန်ထမ်း မှတ်တမ်း ဖျက်သိမ်းရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}

const PAYROLL_TRANSFER_MAP = {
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
  "kitchen expense book": "kitchen"
};

function resolvePayrollTransferTarget(rawBook) {
  if (!rawBook) return null;
  return PAYROLL_TRANSFER_MAP[String(rawBook).trim().toLowerCase()] || null;
}

async function createPayrollLinkedTransferStmt(db, body, sourceDebit, sourceCredit, targetTable, entryDate, fy, createdBy, transferUid) {
  const targetDebit = sourceCredit;
  const targetCredit = sourceDebit;
  const prefixMap = { bank: 'BNK', cash: 'CAH', office: 'OFF', kitchen: 'KIT' };
  const titleMap = {
    bank: 'Main Bank Book',
    cash: 'Main Cash Book',
    office: 'Office Exp Book',
    kitchen: 'Kitchen Exp Book'
  };
  const targetVrNo = await generateVoucherNo(db, targetTable, prefixMap[targetTable] || 'BCK', entryDate);
  const targetNo = await generateFyNo(db, targetTable, fy);
  const targetDesc = `[Transfer from HR Payroll Exp Book] ${body.description || ''}`.trim();
  const targetMethod = body.method || (targetTable === 'bank' ? 'Bank' : 'Cash');

  const dObj = new Date(entryDate);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const targetMy = !isNaN(dObj.getTime()) ? `${months[dObj.getMonth()]}-${dObj.getFullYear()}` : '';

  const stmt = (targetTable === 'office')
    ? db.prepare(`
        INSERT INTO office (
          no, date, category, description, unit, unit_price, method, debit, credit, balances, liabilities, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid, is_locked
        ) VALUES (?, ?, 'Transfer', ?, 0, 0, ?, ?, ?, 0, 0, 'HR Payroll Exp Book', ?, ?, ?, ?, ?, datetime('now'), ?, 1)
      `).bind(targetNo, entryDate, targetDesc, targetMethod, targetDebit, targetCredit, targetVrNo, targetMy, fy, titleMap[targetTable], createdBy, transferUid)
    : db.prepare(`
        INSERT INTO ${targetTable} (
          no, date, category, description, method, debit, credit, balances, transfer, vr_no, my, fy, book_name, created_by, created_at, uniqueid, is_locked
        ) VALUES (?, ?, 'Transfer', ?, ?, ?, ?, 0, 'HR Payroll Exp Book', ?, ?, ?, ?, ?, datetime('now'), ?, 1)
      `).bind(targetNo, entryDate, targetDesc, targetMethod, targetDebit, targetCredit, targetVrNo, targetMy, fy, titleMap[targetTable], createdBy, transferUid);

  return { stmt, targetNo };
}

/**
 * 💡 Save HR Payroll Entry (Strict Full-Time-Only Bonus/Fund + 100% Exact Symmetry Atomic Batch)
 */
export async function saveHrPayrollForm(db, userSession, body) {
  try {
    const isPrivilegedAdmin = ['Owner', 'Admin'].includes(userSession?.role || '');
    const isMigration = isPrivilegedAdmin && Boolean(body.isMigration || body.directImport);

    const uniqueid = body.uniqueId
      ? String(body.uniqueId).trim()
      : generateUniqueId('SAL');

    // 🛡️ IDEMPOTENCY GUARD: Offline retry / Double-click ကြောင့် Double-Add လုံးဝ မဖြစ်စေရန်
    const existingCheck = await db.prepare("SELECT id, vr_no FROM payroll WHERE uniqueid = ?").bind(uniqueid).first();
    if (existingCheck && !body.isUpdate && !isMigration) {
      return {
        success: true,
        message: "ဤ HR Payroll စာရင်းသည် D1 Database ထဲတွင် ရှိနှင့်ပြီးသား ဖြစ်ပါသည်။ (Duplicate Prevented)",
        uniqueId: uniqueid,
        vrNo: existingCheck.vr_no || body.vrNo || ''
      };
    }

    const dateStr = body.date || new Date().toISOString().split('T')[0];
    const category = String(body.category || 'Full Time Salary').trim();
    const rawStaffId = String(body.staffId || '').trim();
    const isNonStaffCategory = ['Bank Interest', 'Other', 'Opening', 'Closing', 'Transfer'].includes(category);

    const catLower = category.toLowerCase();
    const isPartTimeCat = catLower.includes('part time');
    const isFullTimeCat = catLower.includes('full time') && !isPartTimeCat;

    // 🛡️ Part Time Bonus / Fund လုံးဝ ခွင့်မပြုပါ
    if (!isMigration && isPartTimeCat && (catLower.includes('bonus') || catLower.includes('fund'))) {
      return {
        success: false,
        message: "Part Time ဝန်ထမ်းများအတွက် Bonus / Fund ခံစားခွင့် မရှိပါ။"
      };
    }

    // 🎯 STAFF ID & NORMAL TRANSACTION ROUTING
    let dbStaffId = 'Normal';
    let targetStaffId = null;

    if (!isNonStaffCategory && rawStaffId && rawStaffId.toLowerCase() !== 'normal') {
      const numMatch = rawStaffId.match(/\d+/);
      targetStaffId = numMatch ? parseInt(numMatch[0], 10) : null;
      const prefix = isPartTimeCat ? 'PID' : 'FID';
      if (targetStaffId && targetStaffId > 0) {
        dbStaffId = `${prefix} ${String(targetStaffId).padStart(3, '0')}`;
      } else {
        targetStaffId = null;
        dbStaffId = 'Normal';
      }
    }

    // 🛡️ STEP 1: Staff List (`staff_fulltime` / `staff_parttime`) မှ Matrix နှင့် Unpaid Balance များ ဆွဲယူစစ်ဆေးခြင်း
    let fullTimeStaffRow = null;
    let partTimeStaffRow = null;

    if (isFullTimeCat && !isNonStaffCategory) {
      if (targetStaffId && targetStaffId > 0) {
        fullTimeStaffRow = await db.prepare(
          "SELECT id, staff_id, total_salary, unpaid_bonus, unpaid_fund, bonus, fund FROM staff_fulltime WHERE staff_id = ? LIMIT 1"
        ).bind(targetStaffId).first();
      }
      if (!isMigration && !fullTimeStaffRow) {
        return {
          success: false,
          message: `Full Time ဝန်ထမ်း (ID ${targetStaffId || rawStaffId || '-'}) ကို Staff List တွင် ရှာမတွေ့ပါ။ မှန်ကန်သော Full Time Staff ID ထည့်သွင်းပါ။`
        };
      }
    } else if (isPartTimeCat && !isNonStaffCategory) {
      if (targetStaffId && targetStaffId > 0) {
        partTimeStaffRow = await db.prepare(
          "SELECT id, staff_id, total_salary FROM staff_parttime WHERE staff_id = ? LIMIT 1"
        ).bind(targetStaffId).first();
      }
      if (!isMigration && !partTimeStaffRow) {
        return {
          success: false,
          message: `Part Time ဝန်ထမ်း (ID ${targetStaffId || rawStaffId || '-'}) ကို Staff List တွင် ရှာမတွေ့ပါ။ မှန်ကန်သော Part Time Staff ID ထည့်သွင်းပါ။`
        };
      }
    }

    let debitVal = Math.round((parseFloat(body.debit || 0) || 0) * 100) / 100;
    let creditVal = Math.round((parseFloat(body.credit || 0) || 0) * 100) / 100;

    if (!isMigration && category === 'Bank Interest' && creditVal > 0) {
      return {
        success: false,
        message: "Bank Interest အတွက် Debit (ရရှိငွေ) သာ ထည့်သွင်းခွင့်ပြုပါသည်။"
      };
    }

    // 🛡️ STEP 2: SERVER-SIDE STRICT LOCKED CREDIT + FULL-TIME-ONLY BONUS/FUND (Single Source of Truth)
    let dbUnpaidBonus = 0;
    let dbUnpaidFund = 0;

    if (!isMigration && isFullTimeCat && !isNonStaffCategory && fullTimeStaffRow) {
      if (catLower.includes('salary')) {
        // 🔒 Staff List Matrix (`total_salary`, `bonus`, `fund`) အတိုင်းသာ အသေသိမ်းသည်
        creditVal = Math.round(Math.max(0, parseFloat(fullTimeStaffRow.total_salary || 0)) * 100) / 100;
        dbUnpaidBonus = Math.round(Math.max(0, parseFloat(fullTimeStaffRow.bonus || 0)) * 100) / 100;
        dbUnpaidFund = Math.round(Math.max(0, parseFloat(fullTimeStaffRow.fund || 0)) * 100) / 100;
        if (creditVal <= 0) {
          return {
            success: false,
            message: "ဤ Full Time ဝန်ထမ်း၏ Staff List လစာ (Total Salary) သည် 0 MMK ဖြစ်နေသဖြင့် လစာထုတ်ပေး၍ မရပါ။"
          };
        }
      } else if (catLower.includes('bonus')) {
        // 🔒 Staff List ရှိ `unpaid_bonus` အတိအကျသာ အသေထုတ်ပေးသည်
        const exactUnpaidBonus = Math.round(Math.max(0, parseFloat(fullTimeStaffRow.unpaid_bonus || 0)) * 100) / 100;
        if (exactUnpaidBonus <= 0) {
          return {
            success: false,
            message: "ဤဝန်ထမ်းတွင် ထုတ်ပေးရန် Unpaid Bonus လက်ကျန် (0 MMK) မရှိပါ။"
          };
        }
        creditVal = exactUnpaidBonus;
        dbUnpaidBonus = -exactUnpaidBonus;
        dbUnpaidFund = 0;
      } else if (catLower.includes('fund')) {
        // 🔒 Staff List ရှိ `unpaid_fund` အတိအကျသာ အသေထုတ်ပေးသည်
        const exactUnpaidFund = Math.round(Math.max(0, parseFloat(fullTimeStaffRow.unpaid_fund || 0)) * 100) / 100;
        if (exactUnpaidFund <= 0) {
          return {
            success: false,
            message: "ဤဝန်ထမ်းတွင် ထုတ်ပေးရန် Unpaid Fund လက်ကျန် (0 MMK) မရှိပါ။"
          };
        }
        creditVal = exactUnpaidFund;
        dbUnpaidBonus = 0;
        dbUnpaidFund = -exactUnpaidFund;
      }
    } else if (!isMigration && isPartTimeCat && !isNonStaffCategory && partTimeStaffRow) {
      // 🔒 Part Time Salary: Staff List `total_salary` အတိုင်းသာ အသေ (Bonus/Fund = 0)
      creditVal = Math.round(Math.max(0, parseFloat(partTimeStaffRow.total_salary || 0)) * 100) / 100;
      dbUnpaidBonus = 0;
      dbUnpaidFund = 0;
      if (creditVal <= 0) {
        return {
          success: false,
          message: "ဤ Part Time ဝန်ထမ်း၏ Staff List လစာ (Total Salary) သည် 0 MMK ဖြစ်နေသဖြင့် လစာထုတ်ပေး၍ မရပါ။"
        };
      }
    } else if (isMigration && isFullTimeCat && !isNonStaffCategory && targetStaffId) {
      // Historical Migration Direct Import
      if (catLower.includes('salary')) {
        dbUnpaidBonus = Math.round(Math.abs(parseFloat(body.unpaidBonus || 0)) * 100) / 100;
        dbUnpaidFund = Math.round(Math.abs(parseFloat(body.unpaidFund || 0)) * 100) / 100;
      } else if (catLower.includes('bonus')) {
        dbUnpaidBonus = creditVal > 0 ? -Math.abs(creditVal) : 0;
      } else if (catLower.includes('fund')) {
        dbUnpaidFund = creditVal > 0 ? -Math.abs(creditVal) : 0;
      }
    }

    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const dObj = new Date(dateStr);
    const now = new Date(Date.now() + (6.5 * 3600 * 1000));
    const fallbackMY = `${months[now.getMonth()]}-${String(now.getFullYear()).slice(-2)}`;
    const myVal = !isNaN(dObj.getTime()) ? `${months[dObj.getMonth()]}-${String(dObj.getFullYear()).slice(-2)}` : fallbackMY;

    const fy = normalizeFyStr(body.fy, dateStr);
    const isTempVr = !body.vrNo || body.isOfflineTempVr || String(body.vrNo).startsWith('TEMP-') || String(body.vrNo).startsWith('OFF-');
    const vrNoVal = (!isTempVr && body.vrNo)
      ? body.vrNo
      : await generateVoucherNo(db, 'payroll', 'SAL', dateStr);
    const newNo = (isMigration && body.no) ? parseInt(body.no, 10) : await generateFyNo(db, 'payroll', fy);

    const sqlVerb = isMigration ? "INSERT OR REPLACE INTO" : "INSERT INTO";
    const batchStatements = [
      db.prepare(`${sqlVerb} payroll (
        no, date, category, staff_id, description, method, debit, credit, balances,
        unpaid_bonus, unpaid_fund, transfer, vr_no, my, fy, book_name,
        created_by, created_at, uniqueid
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)`).bind(
        newNo, dateStr, category, dbStaffId, body.description || '', body.method || 'Cash',
        debitVal, creditVal, dbUnpaidBonus, dbUnpaidFund,
        body.transfer || '', vrNoVal, myVal, fy,
        'HR Payroll Exp Book', userSession?.name || 'Admin', uniqueid
      )
    ];

    // 🛡️ STEP 3: EXACT ATOMIC DELTA ON `staff_fulltime` (Identical values to `payroll` row!)
    if (!isMigration && isFullTimeCat && !isNonStaffCategory && fullTimeStaffRow && (dbUnpaidBonus !== 0 || dbUnpaidFund !== 0)) {
      batchStatements.push(
        db.prepare(`
          UPDATE staff_fulltime
          SET unpaid_bonus = MAX(0, ROUND(COALESCE(unpaid_bonus, 0) + ?, 2)),
              unpaid_fund  = MAX(0, ROUND(COALESCE(unpaid_fund, 0) + ?, 2))
          WHERE id = ?
        `).bind(dbUnpaidBonus, dbUnpaidFund, fullTimeStaffRow.id)
      );
    }

    // 🎯 FIX (Bug 2): Auto-post Payroll Transfer (`TRANS_${uniqueid}`) to Bank/Cash/Office/Kitchen
    const isPayrollTransfer = !isMigration && (category === 'Transfer') && Boolean(String(body.transfer || '').trim());
    const transferTargetTable = isPayrollTransfer ? resolvePayrollTransferTarget(body.transfer) : null;
    let transferInsertedNo = null;

    if (transferTargetTable) {
      const transferUid = `TRANS_${uniqueid}`;
      const built = await createPayrollLinkedTransferStmt(
        db, body, debitVal, creditVal, transferTargetTable, dateStr, fy, userSession?.name || 'Admin', transferUid
      );
      batchStatements.push(built.stmt);
      transferInsertedNo = built.targetNo;
    }

    await db.batch(batchStatements);

    // ⚡ Incremental Recalc (`no` နှင့် `balances` အတိအကျ ပြန်တွက်ပေးခြင်း)
    await recalculateLedgerBalances(db, 'payroll', fy, dateStr, { fromNo: newNo });
    if (transferTargetTable && transferInsertedNo) {
      await recalculateLedgerBalances(db, transferTargetTable, fy, dateStr, { fromNo: transferInsertedNo });
    }

    return {
      success: true,
      message: "HR Payroll စာရင်းသစ် အောင်မြင်စွာ သိမ်းဆည်းပြီး ဝန်ထမ်း Balance အား Update ပြုလုပ်ပြီးပါပြီ။",
      uniqueId: uniqueid,
      vrNo: vrNoVal
    };
  } catch (err) {
    console.error("Error in saveHrPayrollForm handler:", err);
    return { success: false, message: "HR Payroll သိမ်းဆည်းရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}

export async function getPayrollSettings(db, body) {
  try {
    let matrix = await db.prepare("SELECT id, grade_a, grade_b, grade_c, grade_d, grade_e, grade_f, grade_g, grade_h, grade_i, grade_j, grade_k, grade_l, bonus_rate, fund_rate FROM salary_grade_matrix WHERE id = 1").first();

    if (!matrix) {
      await db.prepare(`INSERT OR IGNORE INTO salary_grade_matrix (
        id, grade_a, grade_b, grade_c, grade_d, grade_e, grade_f, grade_g, grade_h, grade_i, grade_j, grade_k, grade_l, bonus_rate, fund_rate, updated_at
      ) VALUES (1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.05, datetime('now'))`).run();

      matrix = await db.prepare("SELECT id, grade_a, grade_b, grade_c, grade_d, grade_e, grade_f, grade_g, grade_h, grade_i, grade_j, grade_k, grade_l, bonus_rate, fund_rate FROM salary_grade_matrix WHERE id = 1").first();
    }

    return { success: true, data: matrix || {} };
  } catch (err) {
    console.error("Error in getPayrollSettings handler:", err);
    return { success: false, message: "Salary Grade Matrix ရယူ၍ မရပါ: " + err.message };
  }
}

export async function updatePayrollSettings(db, userSession, body) {
  try {
    const existing = await db.prepare("SELECT id FROM salary_grade_matrix WHERE id = 1").first();

    if (existing) {
      await db.prepare(`UPDATE salary_grade_matrix SET 
        grade_a = ?, grade_b = ?, grade_c = ?, grade_d = ?, grade_e = ?, grade_f = ?, 
        grade_g = ?, grade_h = ?, grade_i = ?, grade_j = ?, grade_k = ?, grade_l = ?, 
        bonus_rate = ?, fund_rate = ?, updated_at = datetime('now') WHERE id = 1`).bind(
        parseFloat(body.gradeA || body['grade-A'] || 0), parseFloat(body.gradeB || body['grade-B'] || 0),
        parseFloat(body.gradeC || body['grade-C'] || 0), parseFloat(body.gradeD || body['grade-D'] || 0),
        parseFloat(body.gradeE || body['grade-E'] || 0), parseFloat(body.gradeF || body['grade-F'] || 0),
        parseFloat(body.gradeG || body['grade-G'] || 0), parseFloat(body.gradeH || body['grade-H'] || 0),
        parseFloat(body.gradeI || body['grade-I'] || 0), parseFloat(body.gradeJ || body['grade-J'] || 0),
        parseFloat(body.gradeK || body['grade-K'] || 0), parseFloat(body.gradeL || body['grade-L'] || 0),
        parseFloat(body.bonusRate || body.bonus || 0), parseFloat(body.fundRate || body.fund || 0.05)
      ).run();
    } else {
      await db.prepare(`INSERT INTO salary_grade_matrix (
        id, grade_a, grade_b, grade_c, grade_d, grade_e, grade_f, grade_g, grade_h, grade_i, grade_j, grade_k, grade_l, 
        bonus_rate, fund_rate, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`).bind(
        parseFloat(body.gradeA || body['grade-A'] || 0), parseFloat(body.gradeB || body['grade-B'] || 0),
        parseFloat(body.gradeC || body['grade-C'] || 0), parseFloat(body.gradeD || body['grade-D'] || 0),
        parseFloat(body.gradeE || body['grade-E'] || 0), parseFloat(body.gradeF || body['grade-F'] || 0),
        parseFloat(body.gradeG || body['grade-G'] || 0), parseFloat(body.gradeH || body['grade-H'] || 0),
        parseFloat(body.gradeI || body['grade-I'] || 0), parseFloat(body.gradeJ || body['grade-J'] || 0),
        parseFloat(body.gradeK || body['grade-K'] || 0), parseFloat(body.gradeL || body['grade-L'] || 0),
        parseFloat(body.bonusRate || body.bonus || 0), parseFloat(body.fundRate || body.fund || 0.05)
      ).run();
    }

    return { success: true, message: "Salary Grade Matrix နှုန်းထားများကို Cloudflare D1 Database ထဲသို့ အောင်မြင်စွာ သိမ်းဆည်းပြီးပါပြီ။" };
  } catch (err) {
    console.error("Error in updatePayrollSettings handler:", err);
    return { success: false, message: "Salary Grade Matrix သိမ်းဆည်းရာတွင် အမှားအယွင်း ဖြစ်ပေါ်ပါသည်: " + err.message };
  }
}