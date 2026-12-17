-- ==============================================================================
-- GOLDEN ERP SYSTEM - CLOUDFLARE D1 DATABASE MASTER UNIFIED SCHEMA
-- File: schema.sql (Location: cashbook-api/schema.sql)
-- Architecture: Modular Domain Grouping, Coupled Indexes & High-Performance D1 Quota-Shield
-- ==============================================================================

-- ==============================================================================
-- MODULE 1: AUTHENTICATION, SECURITY & AUDIT TRAIL
-- ==============================================================================

-- 1.1 USERS (PBKDF2 Password Secured)
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'Viewer',
  name TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

-- 1.2 LOGIN ATTEMPTS (Server-Side Brute-Force / Rate-Limiting)
CREATE TABLE IF NOT EXISTS login_attempts (
  username TEXT PRIMARY KEY,
  fail_count INTEGER DEFAULT 0,
  locked_until TEXT,
  last_attempt_at TEXT DEFAULT (datetime('now'))
);

-- 1.3 AUDIT LOGS (Financial Compliance & Tracking)
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT,
  role TEXT,
  action TEXT NOT NULL,
  record_id TEXT,
  detail TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_username ON audit_logs(username);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);


-- ==============================================================================
-- MODULE 2: MAIN FINANCIAL & EXPENSE BOOKS (5 CORE LEDGERS)
-- ==============================================================================

-- 2.1 MAIN BANK BOOK
CREATE TABLE IF NOT EXISTS bank (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  date TEXT NOT NULL,
  category TEXT DEFAULT 'Income',
  description TEXT,
  method TEXT DEFAULT 'Bank',
  debit REAL DEFAULT 0,
  credit REAL DEFAULT 0,
  balances REAL DEFAULT 0,
  transfer TEXT DEFAULT '',
  vr_no TEXT,
  my TEXT,
  fy TEXT DEFAULT 'FY 2026-2027',
  book_name TEXT DEFAULT 'Main Bank Book',
  created_by TEXT DEFAULT 'Admin',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE,
  is_locked INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_bank_fy_date ON bank(fy, date);

-- 2.2 MAIN CASH BOOK
CREATE TABLE IF NOT EXISTS cash (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  date TEXT NOT NULL,
  category TEXT DEFAULT 'Income',
  description TEXT,
  method TEXT DEFAULT 'Cash',
  debit REAL DEFAULT 0,
  credit REAL DEFAULT 0,
  balances REAL DEFAULT 0,
  transfer TEXT DEFAULT '',
  vr_no TEXT,
  my TEXT,
  fy TEXT DEFAULT 'FY 2026-2027',
  book_name TEXT DEFAULT 'Main Cash Book',
  created_by TEXT DEFAULT 'Admin',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE,
  is_locked INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_cash_fy_date ON cash(fy, date);

-- 2.3 OFFICE EXPENSE BOOK
CREATE TABLE IF NOT EXISTS office (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  date TEXT NOT NULL,
  category TEXT DEFAULT 'General',
  description TEXT,
  unit REAL DEFAULT 0,
  unit_price REAL DEFAULT 0,
  method TEXT DEFAULT 'Cash',
  debit REAL DEFAULT 0,
  credit REAL DEFAULT 0,
  balances REAL DEFAULT 0,
  liabilities REAL DEFAULT 0,
  transfer TEXT DEFAULT '',
  vr_no TEXT,
  my TEXT,
  fy TEXT DEFAULT 'FY 2026-2027',
  book_name TEXT DEFAULT 'Office Exp Book',
  created_by TEXT DEFAULT 'Admin',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE,
  is_locked INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_office_fy_date ON office(fy, date);

-- 2.4 KITCHEN EXPENSE BOOK
CREATE TABLE IF NOT EXISTS kitchen (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  date TEXT NOT NULL,
  category TEXT DEFAULT 'General',
  description TEXT,
  method TEXT DEFAULT 'Cash',
  debit REAL DEFAULT 0,
  credit REAL DEFAULT 0,
  balances REAL DEFAULT 0,
  transfer TEXT DEFAULT '',
  vr_no TEXT,
  my TEXT,
  fy TEXT DEFAULT 'FY 2026-2027',
  book_name TEXT DEFAULT 'Kitchen Exp Book',
  created_by TEXT DEFAULT 'Admin',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE,
  is_locked INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_kitchen_fy_date ON kitchen(fy, date);

-- 2.5 HR PAYROLL EXPENSE BOOK
CREATE TABLE IF NOT EXISTS payroll (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  date TEXT NOT NULL,
  category TEXT DEFAULT 'Full Time Salary',
  staff_id TEXT DEFAULT 'Normal', -- 🎯 NEW: Staff ID (e.g. FID 001, PID 002 သို့မဟုတ် Normal)
  description TEXT,
  method TEXT DEFAULT 'Cash',
  debit REAL DEFAULT 0,
  credit REAL DEFAULT 0,
  balances REAL DEFAULT 0,
  unpaid_bonus REAL DEFAULT 0,
  unpaid_fund REAL DEFAULT 0,
  transfer TEXT DEFAULT '',
  vr_no TEXT,
  my TEXT,
  fy TEXT DEFAULT 'FY 2026-2027',
  book_name TEXT DEFAULT 'HR Payroll Exp Book',
  created_by TEXT DEFAULT 'Admin',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE,
  is_locked INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_payroll_fy_date ON payroll(fy, date);
CREATE INDEX IF NOT EXISTS idx_payroll_staff_id ON payroll(staff_id);


-- ==============================================================================
-- MODULE 3: CASHIER SUB-LEDGERS (REGISTER COUNTER BOOKS)
-- ==============================================================================

-- 3.1 CASHIER BANK SUB-BOOK
CREATE TABLE IF NOT EXISTS ca_bank (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  date TEXT NOT NULL,
  responsibility_person TEXT DEFAULT '',
  category TEXT DEFAULT 'Income',
  description TEXT,
  method TEXT DEFAULT 'Bank',
  debit REAL DEFAULT 0,
  credit REAL DEFAULT 0,
  balances REAL DEFAULT 0,
  transfer TEXT DEFAULT '',
  vr_no TEXT,
  my TEXT,
  fy TEXT DEFAULT 'FY 2026-2027',
  book_name TEXT DEFAULT 'Cashier Bank Book',
  created_by TEXT DEFAULT 'Cashier',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE,
  is_locked INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_ca_bank_fy_date ON ca_bank(fy, date);

-- 3.2 CASHIER CASH SUB-BOOK
CREATE TABLE IF NOT EXISTS ca_cash (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  date TEXT NOT NULL,
  responsibility_person TEXT DEFAULT '',
  category TEXT DEFAULT 'Income',
  description TEXT,
  method TEXT DEFAULT 'Cash',
  debit REAL DEFAULT 0,
  credit REAL DEFAULT 0,
  balances REAL DEFAULT 0,
  transfer TEXT DEFAULT '',
  vr_no TEXT,
  my TEXT,
  fy TEXT DEFAULT 'FY 2026-2027',
  book_name TEXT DEFAULT 'Cashier Cash Book',
  created_by TEXT DEFAULT 'Cashier',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE,
  is_locked INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_ca_cash_fy_date ON ca_cash(fy, date);

-- 3.3 CASHIER OFFICE SUB-BOOK
CREATE TABLE IF NOT EXISTS ca_office (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  date TEXT NOT NULL,
  responsibility_person TEXT DEFAULT '',
  category TEXT DEFAULT 'Office Exp',
  description TEXT,
  method TEXT DEFAULT 'Cash',
  debit REAL DEFAULT 0,
  credit REAL DEFAULT 0,
  balances REAL DEFAULT 0,
  transfer TEXT DEFAULT '',
  vr_no TEXT,
  my TEXT,
  fy TEXT DEFAULT 'FY 2026-2027',
  book_name TEXT DEFAULT 'Cashier Office Book',
  created_by TEXT DEFAULT 'Cashier',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE,
  is_locked INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_ca_office_fy_date ON ca_office(fy, date);

-- 3.4 CASHIER KITCHEN SUB-BOOK
CREATE TABLE IF NOT EXISTS ca_kitchen (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  date TEXT NOT NULL,
  responsibility_person TEXT DEFAULT '',
  category TEXT DEFAULT 'Kitchen Exp',
  description TEXT,
  method TEXT DEFAULT 'Cash',
  debit REAL DEFAULT 0,
  credit REAL DEFAULT 0,
  balances REAL DEFAULT 0,
  transfer TEXT DEFAULT '',
  vr_no TEXT,
  my TEXT,
  fy TEXT DEFAULT 'FY 2026-2027',
  book_name TEXT DEFAULT 'Cashier Kitchen Book',
  created_by TEXT DEFAULT 'Cashier',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE,
  is_locked INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_ca_kitchen_fy_date ON ca_kitchen(fy, date);

-- 3.5 CASHIER PAYROLL SUB-BOOK
CREATE TABLE IF NOT EXISTS ca_payroll (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  date TEXT NOT NULL,
  responsibility_person TEXT DEFAULT '',
  category TEXT DEFAULT 'Payroll Exp',
  description TEXT,
  method TEXT DEFAULT 'Cash',
  debit REAL DEFAULT 0,
  credit REAL DEFAULT 0,
  balances REAL DEFAULT 0,
  transfer TEXT DEFAULT '',
  vr_no TEXT,
  my TEXT,
  fy TEXT DEFAULT 'FY 2026-2027',
  book_name TEXT DEFAULT 'Cashier Payroll Book',
  created_by TEXT DEFAULT 'Cashier',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE,
  is_locked INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_ca_payroll_fy_date ON ca_payroll(fy, date);


-- ==============================================================================
-- MODULE 4: STUDENT MASTER & TUITION INCOME
-- ==============================================================================

-- 4.1 STUDENT DIRECTORY (Master Record with NFC Smart Card Tag)
CREATE TABLE IF NOT EXISTS student (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  stu_status TEXT DEFAULT 'New Student',
  date TEXT NOT NULL,
  fy TEXT DEFAULT '2026-2027',
  student_id INTEGER,
  fyid TEXT,
  name TEXT NOT NULL,
  fyid_name TEXT,
  class TEXT,
  category TEXT DEFAULT 'Boarder',
  promo TEXT DEFAULT 'Original price',
  transfer_date TEXT DEFAULT '',
  status TEXT DEFAULT 'Active',
  gender TEXT DEFAULT 'Male',
  nfc_tag_id TEXT, -- 🎯 NFC Smart Card / RFID UID Tag for POS & Canteen
  parents_name TEXT,
  phone_no TEXT,
  address TEXT,
  created_by TEXT DEFAULT 'Admin',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_student_student_id ON student(student_id);
CREATE INDEX IF NOT EXISTS idx_student_fyid ON student(fyid);
CREATE INDEX IF NOT EXISTS idx_student_nfc ON student(nfc_tag_id);
CREATE INDEX IF NOT EXISTS idx_student_fy_status ON student(fy, status);
-- Covering Index for Dashboard Active Demographics (Zero Full-Scan)
CREATE INDEX IF NOT EXISTS idx_student_dash_active ON student(fy, status, transfer_date);

-- 4.2 STUDENT TUITION & REGISTRATION INCOME
CREATE TABLE IF NOT EXISTS income (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  effect_date TEXT,
  date TEXT NOT NULL,
  fy TEXT DEFAULT 'FY 2026-2027',
  student_id INTEGER,
  fyid TEXT,
  fyid_name TEXT,
  class TEXT,
  category TEXT DEFAULT 'Boarder',
  account_name TEXT DEFAULT 'Registration',
  method TEXT DEFAULT 'Cash',
  debit REAL DEFAULT 0,
  credit REAL DEFAULT 0,
  aut_amount REAL DEFAULT 0,
  promo TEXT DEFAULT 'Original price',
  my TEXT,
  vr_no TEXT,
  remark TEXT,
  created_by TEXT DEFAULT 'Admin',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE,
  is_locked INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_income_date ON income(date);
CREATE INDEX IF NOT EXISTS idx_income_fy_date ON income(fy, date);
CREATE INDEX IF NOT EXISTS idx_income_student_id ON income(student_id);

-- 4.3 PROMOTION & TUITION RATE MATRIX
CREATE TABLE IF NOT EXISTS promotion (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  fy TEXT DEFAULT '2026-2027',
  class TEXT,
  category TEXT,
  registration REAL DEFAULT 0,
  original_price REAL DEFAULT 0,
  pro_a REAL DEFAULT 0,
  pro_b REAL DEFAULT 0,
  pro_c REAL DEFAULT 0,
  pro_d REAL DEFAULT 0,
  pro_e REAL DEFAULT 0,
  half_scholar REAL DEFAULT 0,
  full_scholar REAL DEFAULT 0,
  remark TEXT,
  created_by TEXT DEFAULT 'Admin',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_promotion_fy_class_cat ON promotion(fy, class, category);

-- 4.4 UNIFORM INVENTORY LEDGER
CREATE TABLE IF NOT EXISTS uniform_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  product_id TEXT,
  product_name TEXT NOT NULL,
  type TEXT,
  size TEXT,
  opening_stock REAL DEFAULT 0,
  unit_price REAL DEFAULT 0,
  total_amount REAL DEFAULT 0,
  selling_price REAL DEFAULT 0,
  profit_amount REAL DEFAULT 0,
  selling_unit REAL DEFAULT 0,
  current_qty REAL DEFAULT 0,
  total_stock_value REAL DEFAULT 0,
  created_by TEXT DEFAULT 'Admin',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_uniform_product_id ON uniform_ledger(product_id);


-- ==============================================================================
-- MODULE 5: HR, PAYROLL & STAFF DIRECTORY
-- ==============================================================================

-- 5.1 FULL-TIME STAFF MASTER
CREATE TABLE IF NOT EXISTS staff_fulltime (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  join_date TEXT NOT NULL,
  category TEXT DEFAULT 'Full Time',
  staff_id INTEGER,
  name TEXT NOT NULL,
  staff_idname TEXT,
  education TEXT,
  position TEXT,
  salary_grade TEXT DEFAULT 'Non',
  working_days REAL DEFAULT 26,
  basic_amt REAL DEFAULT 0,
  extra_amt REAL DEFAULT 0,
  total_salary REAL DEFAULT 0,
  bonus REAL DEFAULT 0,
  fund REAL DEFAULT 0,
  total_net_amt REAL DEFAULT 0,
  resigned_date TEXT DEFAULT '',
  status TEXT DEFAULT 'Active',
  gender TEXT DEFAULT 'Male',
  nrc_no TEXT,
  bank_account TEXT,
  phone_no TEXT,
  email TEXT,
  fund_date TEXT,
  unpaid_bonus REAL DEFAULT 0,
  unpaid_fund REAL DEFAULT 0,
  created_by TEXT DEFAULT 'Admin',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_staff_ft_staff_id ON staff_fulltime(staff_id);
CREATE INDEX IF NOT EXISTS idx_staff_ft_status ON staff_fulltime(status);
CREATE INDEX IF NOT EXISTS idx_staff_ft_active ON staff_fulltime(status, resigned_date);

-- 5.2 PART-TIME STAFF MASTER
CREATE TABLE IF NOT EXISTS staff_parttime (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  join_date TEXT NOT NULL,
  category TEXT DEFAULT 'Part Time',
  staff_id INTEGER,
  name TEXT NOT NULL,
  staff_idname TEXT,
  education TEXT,
  position TEXT,
  total_salary REAL DEFAULT 0,
  total_net_amt REAL DEFAULT 0,
  resigned_date TEXT DEFAULT '',
  status TEXT DEFAULT 'Active',
  gender TEXT DEFAULT 'Male',
  nrc_no TEXT,
  bank_account TEXT,
  phone_no TEXT,
  email TEXT,
  created_by TEXT DEFAULT 'Admin',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_staff_pt_staff_id ON staff_parttime(staff_id);
CREATE INDEX IF NOT EXISTS idx_staff_pt_active ON staff_parttime(status, resigned_date);

-- 5.3 SALARY GRADE MATRIX
CREATE TABLE IF NOT EXISTS salary_grade_matrix (
  id INTEGER PRIMARY KEY,
  grade_a REAL DEFAULT 0,
  grade_b REAL DEFAULT 0,
  grade_c REAL DEFAULT 0,
  grade_d REAL DEFAULT 0,
  grade_e REAL DEFAULT 0,
  grade_f REAL DEFAULT 0,
  grade_g REAL DEFAULT 0,
  grade_h REAL DEFAULT 0,
  grade_i REAL DEFAULT 0,
  grade_j REAL DEFAULT 0,
  grade_k REAL DEFAULT 0,
  grade_l REAL DEFAULT 0,
  bonus_rate REAL DEFAULT 0,
  fund_rate REAL DEFAULT 0.05,
  updated_at TEXT DEFAULT (datetime('now'))
);


-- ==============================================================================
-- MODULE 6: SPMMS (STUDENT POCKET MONEY & CASH COUNTER LEDGERS)
-- ==============================================================================

-- 6.1 STUDENT MONEY LEDGER (Finance Vault & Student Virtual Wallets)
CREATE TABLE IF NOT EXISTS student_money (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  date TEXT NOT NULL,
  fy TEXT DEFAULT '2026-2027',
  student_id INTEGER, -- 0 / NULL for Internal Finance Transfers
  fyid TEXT,
  fyid_name TEXT,
  class TEXT,
  method TEXT DEFAULT 'Cash',
  debit REAL DEFAULT 0,  -- Student Deposit / Inward Transfer
  credit REAL DEFAULT 0, -- Student Withdraw / Transfer to PM Cashier
  balances REAL DEFAULT 0,
  remark TEXT,
  created_by TEXT DEFAULT 'Admin',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_student_money_fy_date ON student_money(fy, date);
CREATE INDEX IF NOT EXISTS idx_student_money_student_id ON student_money(student_id, date);
CREATE INDEX IF NOT EXISTS idx_sm_fy_student ON student_money(fy, student_id);
-- Performance Indexes for Auto-Recalculate, Max No & Top KPIs
CREATE INDEX IF NOT EXISTS idx_sm_fy_cast_no ON student_money(fy, CAST(no AS INTEGER) DESC);
CREATE INDEX IF NOT EXISTS idx_sm_recalc ON student_money(student_id, fy, date DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_sm_fy_kpi ON student_money(fy, student_id, debit, credit);

-- 6.2 PM CASHIER BOOK (Cash Counter with Responsibility Person)
CREATE TABLE IF NOT EXISTS pm_cashier_book (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  date TEXT NOT NULL,
  responsibility_person TEXT DEFAULT '', -- Cashier 1 / Cashier 2
  category TEXT DEFAULT 'Float Receive',
  description TEXT,
  method TEXT DEFAULT 'Cash',
  debit REAL DEFAULT 0,  -- Float receive from Finance Vault
  credit REAL DEFAULT 0, -- Cash withdrawal disbursed to student
  balances REAL DEFAULT 0,
  vr_no TEXT,
  my TEXT,
  fy TEXT DEFAULT 'FY 2026-2027',
  created_by TEXT DEFAULT 'PM Cashier',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE,
  is_locked INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_pm_cashier_fy_date ON pm_cashier_book(fy, date);
CREATE INDEX IF NOT EXISTS idx_pm_cashier_resp_date ON pm_cashier_book(responsibility_person, date);


-- ==============================================================================
-- MODULE 7: CANTEEN POS CORE, POS CASH BOOK & INVENTORY MANAGEMENT
-- ==============================================================================

-- 7.0 POS CASH BOOK LEDGER
CREATE TABLE IF NOT EXISTS pos_cash_book (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  date TEXT NOT NULL,
  category TEXT DEFAULT 'General',
  description TEXT,
  method TEXT DEFAULT 'Cash' CHECK (method IN ('Cash', 'Bank')),
  debit REAL DEFAULT 0 CHECK (debit >= 0),
  credit REAL DEFAULT 0 CHECK (credit >= 0),
  balances REAL DEFAULT 0,
  ref_no TEXT DEFAULT '',
  surplus_deficit REAL DEFAULT 0, -- Accepts both (+) and (-)
  vr_no TEXT,
  my TEXT,
  fy TEXT DEFAULT 'FY 2026-2027',
  created_by TEXT DEFAULT 'Cashier',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_pos_cb_date ON pos_cash_book(date);
CREATE INDEX IF NOT EXISTS idx_pos_cb_fy_date ON pos_cash_book(fy, date);
CREATE INDEX IF NOT EXISTS idx_pos_cb_method_date ON pos_cash_book(method, date);

-- 7.1 POS ITEMS MASTER (Inventory, Retail & Wholesale Pricing)
CREATE TABLE IF NOT EXISTS pos_items_master (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  barcode TEXT UNIQUE NOT NULL,
  item_name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Snack',
  cost_price REAL NOT NULL DEFAULT 0 CHECK (cost_price >= 0),
  markup_percent REAL NOT NULL DEFAULT 8 CHECK (markup_percent >= 0),
  selling_price REAL NOT NULL DEFAULT 0 CHECK (selling_price >= 0),
  wholesale_markup REAL NOT NULL DEFAULT 5 CHECK (wholesale_markup >= 0),
  wholesale_price REAL NOT NULL DEFAULT 0 CHECK (wholesale_price >= 0),
  current_stock REAL NOT NULL DEFAULT 0,
  surplus_stock REAL NOT NULL DEFAULT 0 CHECK (surplus_stock >= 0),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pos_items_barcode ON pos_items_master(barcode);
CREATE INDEX IF NOT EXISTS idx_pos_items_active ON pos_items_master(is_active);

-- 7.2 POS SUPPLIERS MASTER
CREATE TABLE IF NOT EXISTS pos_suppliers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  supplier_name TEXT UNIQUE NOT NULL,
  shop_name TEXT DEFAULT '',
  contact_person TEXT,
  phone_no TEXT,
  address TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 7.3 POS PURCHASES (Multi-Item Voucher & Historical Pricing)
CREATE TABLE IF NOT EXISTS pos_purchases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_no TEXT UNIQUE NOT NULL,
  voucher_no TEXT,
  ref_no TEXT DEFAULT '',
  date TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'Cash',
  supplier_id INTEGER,
  supplier_name TEXT DEFAULT '',
  shop_name TEXT DEFAULT '',
  phone_no TEXT DEFAULT '',
  address TEXT DEFAULT '',
  category TEXT DEFAULT 'Snack',
  item_barcode TEXT NOT NULL,
  item_name TEXT DEFAULT '',
  qty REAL NOT NULL CHECK (qty > 0),
  cost_price REAL NOT NULL CHECK (cost_price >= 0),
  markup_percent REAL NOT NULL DEFAULT 8,
  selling_price REAL NOT NULL DEFAULT 0 CHECK (selling_price >= 0),
  wholesale_markup REAL NOT NULL DEFAULT 5,
  wholesale_price REAL NOT NULL DEFAULT 0 CHECK (wholesale_price >= 0),
  total_cost REAL NOT NULL CHECK (total_cost >= 0),
  actual_voucher_amount REAL DEFAULT 0,
  surplus_deficit REAL DEFAULT 0,
  remark TEXT,
  created_by TEXT NOT NULL DEFAULT 'Admin',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (supplier_id) REFERENCES pos_suppliers(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_pos_purchases_date ON pos_purchases(date);
CREATE INDEX IF NOT EXISTS idx_pos_purchases_barcode ON pos_purchases(item_barcode);
CREATE INDEX IF NOT EXISTS idx_pos_purchases_voucher ON pos_purchases(voucher_no);


-- ==============================================================================
-- MODULE 8: CANTEEN SALES, INVOICING & SETTLEMENTS
-- ==============================================================================

-- 8.1 POS SALES ORDERS (Single Row High-Speed Transaction Journal)
CREATE TABLE IF NOT EXISTS pos_sales_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_no TEXT UNIQUE NOT NULL,
  date TEXT NOT NULL,                                                 -- YYYY-MM-DD (Strict MMT)
  payment_method TEXT NOT NULL CHECK (payment_method IN ('Cash', 'Student Pocket Money')),
  student_id INTEGER,                                                 -- NULL for Cash, Student ID for Wallet
  total_amount REAL NOT NULL CHECK (total_amount >= 0),
  total_cost REAL NOT NULL CHECK (total_cost >= 0),
  net_profit REAL NOT NULL,
  items_summary TEXT NOT NULL,
  canteen_vr_no TEXT,
  uniqueid TEXT UNIQUE NOT NULL,
  created_by TEXT NOT NULL DEFAULT 'Cashier',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pos_sales_date ON pos_sales_orders(date);
CREATE INDEX IF NOT EXISTS idx_pos_sales_stu_date ON pos_sales_orders(student_id, date);
CREATE INDEX IF NOT EXISTS idx_pos_sales_uniqueid ON pos_sales_orders(uniqueid);
-- Fast Snapshot Index for POS Terminal Sync
CREATE INDEX IF NOT EXISTS idx_pos_orders_snap ON pos_sales_orders(date, payment_method, student_id);

-- 8.2 CANTEEN SALES BOOK (Inter-Department Virtual Receivable Ledger)
CREATE TABLE IF NOT EXISTS canteen_book (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER DEFAULT 1,
  date TEXT NOT NULL,
  category TEXT DEFAULT 'POS Sales',
  description TEXT,
  method TEXT DEFAULT 'Transfer',
  debit REAL DEFAULT 0,  -- Gross POS Daily Sales
  credit REAL DEFAULT 0, -- Evening Cash Settlements from Finance
  balances REAL DEFAULT 0,
  vr_no TEXT,
  my TEXT,
  fy TEXT DEFAULT 'FY 2026-2027',
  created_by TEXT DEFAULT 'System',
  created_at TEXT DEFAULT (datetime('now')),
  uniqueid TEXT UNIQUE,
  is_locked INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_canteen_book_fy_date ON canteen_book(fy, date);

-- 8.3 CANTEEN SETTLEMENTS (Finance to Canteen Inter-Department Payouts)
CREATE TABLE IF NOT EXISTS canteen_settlements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  settlement_no TEXT UNIQUE NOT NULL,                                 -- e.g. SETTLE-20261001-01
  date TEXT NOT NULL,                                                 -- YYYY-MM-DD (Strict MMT)
  settlement_type TEXT NOT NULL DEFAULT 'Evening Cash Out',
  total_sales_amount REAL NOT NULL CHECK (total_sales_amount >= 0),
  pocket_money_share REAL NOT NULL CHECK (pocket_money_share >= 0),
  cash_sales_share REAL NOT NULL CHECK (cash_sales_share >= 0),
  net_payout_amount REAL NOT NULL CHECK (net_payout_amount >= 0),
  handed_over_by TEXT NOT NULL,
  received_by TEXT NOT NULL,
  remark TEXT,
  uniqueid TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_canteen_settle_date ON canteen_settlements(date);
CREATE INDEX IF NOT EXISTS idx_canteen_settle_uid ON canteen_settlements(uniqueid);

-- 8.4 CANTEEN DAY CLOSURES (Daily Register Interlock)
CREATE TABLE IF NOT EXISTS canteen_day_closures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT UNIQUE NOT NULL,                                          -- One closure per business day
  closed_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_by TEXT NOT NULL,
  total_sales REAL NOT NULL DEFAULT 0,
  cash_sales REAL NOT NULL DEFAULT 0,
  wallet_sales REAL NOT NULL DEFAULT 0,
  total_orders INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'CLOSED',
  remark TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_canteen_closure_date ON canteen_day_closures(date);

-- 8.5 DETAILED POS INVOICES & LINE ITEMS (Legacy & Detailed Receipt Tracking)
CREATE TABLE IF NOT EXISTS pos_invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_no TEXT UNIQUE NOT NULL,
  date TEXT NOT NULL,
  student_id INTEGER,
  total_amount REAL DEFAULT 0,
  cashier_name TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pos_invoices_date ON pos_invoices(date);

CREATE TABLE IF NOT EXISTS pos_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_no TEXT NOT NULL,
  item_name TEXT NOT NULL,
  qty INTEGER DEFAULT 1,
  unit_price REAL DEFAULT 0,
  subtotal REAL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_pos_items_inv ON pos_items(invoice_no);


-- ==============================================================================
-- MODULE 9: CANTEEN AUDIT & INVENTORY ADJUSTMENTS
-- ==============================================================================

-- 9.1 POS WASTE RECORDS (Spoilage, Expiry & Damage Tracking)
CREATE TABLE IF NOT EXISTS pos_waste_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  waste_no TEXT UNIQUE NOT NULL,
  date TEXT NOT NULL,
  reason TEXT NOT NULL,
  total_loss_cost REAL NOT NULL CHECK (total_loss_cost >= 0),
  total_items_qty REAL NOT NULL CHECK (total_items_qty > 0),
  items_summary TEXT NOT NULL,
  items_json TEXT,                                                    -- Atomic Rollback Payload
  remark TEXT,
  reported_by TEXT NOT NULL DEFAULT 'Cashier',
  uniqueid TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pos_waste_date ON pos_waste_records(date);
CREATE INDEX IF NOT EXISTS idx_pos_waste_uid ON pos_waste_records(uniqueid);

-- 9.2 POS SURPLUS RECORDS (Found Stock / Stock Overage Records)
CREATE TABLE IF NOT EXISTS pos_surplus_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  surplus_no TEXT UNIQUE NOT NULL,
  date TEXT NOT NULL,
  reason TEXT NOT NULL,
  total_surplus_value REAL NOT NULL CHECK (total_surplus_value >= 0),
  total_items_qty REAL NOT NULL CHECK (total_items_qty > 0),
  items_summary TEXT NOT NULL,
  items_json TEXT,                                                    -- Atomic Rollback Payload
  remark TEXT,
  reported_by TEXT NOT NULL DEFAULT 'Cashier',
  uniqueid TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pos_surplus_date ON pos_surplus_records(date);
CREATE INDEX IF NOT EXISTS idx_pos_surplus_uid ON pos_surplus_records(uniqueid);

-- 9.3 POS SYSTEM CONFIGURATION
CREATE TABLE IF NOT EXISTS pos_settings (
  setting_key TEXT PRIMARY KEY,
  setting_value TEXT NOT NULL,
  description TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);


-- ==============================================================================
-- MODULE 10: CANONICAL SEED DATA (INITIAL SYSTEM DEFAULTS)
-- ==============================================================================

-- Default Salary Grade Matrix Record
INSERT OR IGNORE INTO salary_grade_matrix (
  id, grade_a, grade_b, grade_c, grade_d, grade_e, grade_f, grade_g, grade_h, 
  grade_i, grade_j, grade_k, grade_l, bonus_rate, fund_rate, updated_at
) VALUES (
  1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.05, datetime('now')
);

-- Default Student Daily Spending Cap (10,000 MMK)
INSERT INTO pos_settings (setting_key, setting_value, description)
VALUES (
  'daily_spending_cap', '10000', 'ကျောင်းသားတစ်ဦး တစ်ရက် အများဆုံး မုန့်ဖိုးသုံးစွဲခွင့် ကန့်သတ်ငွေ (MMK)'
) ON CONFLICT(setting_key) DO NOTHING;



-- ==============================================================================
-- DECEMBER 2 UNIFIED MIGRATION: COMPOSITE INDEXES, SUMMARY TABLES & SAFE TRIGGERS
-- ==============================================================================

-- 1. COMPOSITE SORT, PAGINATION, VOUCHER & SEARCH INDEXES (Single Clean Set)
CREATE INDEX IF NOT EXISTS idx_income_fy_no_id       ON income(fy, no DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_income_no_id          ON income(no DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_income_fy_student     ON income(fy, student_id, no DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_income_fy_vrno        ON income(fy, vr_no);
CREATE INDEX IF NOT EXISTS idx_income_fy_fyid        ON income(fy, fyid);
CREATE INDEX IF NOT EXISTS idx_income_date_vrno      ON income(date, vr_no);
CREATE INDEX IF NOT EXISTS idx_income_vrno           ON income(vr_no);
CREATE INDEX IF NOT EXISTS idx_income_fyid           ON income(fyid);

CREATE INDEX IF NOT EXISTS idx_bank_fy_no_id         ON bank(fy, no DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_cash_fy_no_id         ON cash(fy, no DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_office_fy_no_id       ON office(fy, no DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_kitchen_fy_no_id      ON kitchen(fy, no DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_payroll_fy_no_id      ON payroll(fy, no DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_ca_bank_fy_no_id      ON ca_bank(fy, no DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_ca_cash_fy_no_id      ON ca_cash(fy, no DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_ca_office_fy_no_id    ON ca_office(fy, no DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_ca_kitchen_fy_no_id   ON ca_kitchen(fy, no DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_ca_payroll_fy_no_id   ON ca_payroll(fy, no DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_student_fy_no_id      ON student(fy, no DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_sm_fy_no_id           ON student_money(fy, no DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_sm_fy_stu_no_id       ON student_money(fy, student_id, no ASC, id ASC);
CREATE INDEX IF NOT EXISTS idx_sm_fy_stu_no_desc     ON student_money(fy, student_id, no DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_pm_fy_no_id           ON pm_cashier_book(fy, no DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_pm_fy_resp_no_id      ON pm_cashier_book(fy, responsibility_person, no DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_canteen_fy_no_id      ON canteen_book(fy, no DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_bank_date_vrno        ON bank(date, vr_no);
CREATE INDEX IF NOT EXISTS idx_cash_date_vrno        ON cash(date, vr_no);
CREATE INDEX IF NOT EXISTS idx_office_date_vrno      ON office(date, vr_no);
CREATE INDEX IF NOT EXISTS idx_kitchen_date_vrno     ON kitchen(date, vr_no);
CREATE INDEX IF NOT EXISTS idx_payroll_date_vrno     ON payroll(date, vr_no);
CREATE INDEX IF NOT EXISTS idx_ca_bank_date_vrno     ON ca_bank(date, vr_no);
CREATE INDEX IF NOT EXISTS idx_ca_cash_date_vrno     ON ca_cash(date, vr_no);
CREATE INDEX IF NOT EXISTS idx_ca_office_date_vrno   ON ca_office(date, vr_no);
CREATE INDEX IF NOT EXISTS idx_ca_kitchen_date_vrno  ON ca_kitchen(date, vr_no);
CREATE INDEX IF NOT EXISTS idx_ca_payroll_date_vrno  ON ca_payroll(date, vr_no);
CREATE INDEX IF NOT EXISTS idx_pm_date_vrno          ON pm_cashier_book(date, vr_no);
CREATE INDEX IF NOT EXISTS idx_canteen_date_vrno     ON canteen_book(date, vr_no);

-- 2. MATERIALIZED SUMMARY TABLES (Single Canonical Definition)
CREATE TABLE IF NOT EXISTS ledger_meta_stats (
  table_name TEXT NOT NULL,
  fy TEXT NOT NULL,
  total_rows INTEGER NOT NULL DEFAULT 0,
  total_debit REAL NOT NULL DEFAULT 0,
  total_credit REAL NOT NULL DEFAULT 0,
  last_balance REAL NOT NULL DEFAULT 0,
  max_no INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (table_name, fy)
);

CREATE TABLE IF NOT EXISTS student_wallet_balances (
  fy TEXT NOT NULL,
  student_id INTEGER NOT NULL,
  fyid TEXT DEFAULT '',
  fyid_name TEXT DEFAULT '',
  class TEXT DEFAULT '',
  total_deposit REAL NOT NULL DEFAULT 0,
  total_withdraw REAL NOT NULL DEFAULT 0,
  net_balance REAL NOT NULL DEFAULT 0,
  tx_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (fy, student_id)
);
CREATE INDEX IF NOT EXISTS idx_swb_fy_bal ON student_wallet_balances(fy, net_balance DESC, student_id ASC);

-- 3. BACKFILL SUMMARY TABLES
DELETE FROM ledger_meta_stats
WHERE table_name IN ('income', 'student_money', 'pm_cashier_book')
   OR table_name LIKE 'pm_cashier_book:%';

INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
SELECT 'income', fy, COUNT(id), ROUND(COALESCE(SUM(debit), 0), 2), ROUND(COALESCE(SUM(credit), 0), 2), datetime('now')
FROM income
GROUP BY fy;

INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
SELECT
  'student_money',
  fy,
  COUNT(id),
  ROUND(COALESCE(SUM(CASE WHEN COALESCE(student_id, 0) > 0 THEN debit ELSE 0 END), 0), 2),
  ROUND(COALESCE(SUM(CASE WHEN COALESCE(student_id, 0) > 0 THEN credit ELSE 0 END), 0), 2),
  datetime('now')
FROM student_money
GROUP BY fy;

INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
SELECT
  'pm_cashier_book',
  fy,
  COUNT(id),
  ROUND(COALESCE(SUM(debit), 0), 2),
  ROUND(COALESCE(SUM(credit), 0), 2),
  datetime('now')
FROM pm_cashier_book
GROUP BY fy;

INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
SELECT
  'pm_cashier_book:' || COALESCE(responsibility_person, ''),
  fy,
  COUNT(id),
  ROUND(COALESCE(SUM(debit), 0), 2),
  ROUND(COALESCE(SUM(credit), 0), 2),
  datetime('now')
FROM pm_cashier_book
GROUP BY fy, COALESCE(responsibility_person, '');

DELETE FROM student_wallet_balances;
INSERT INTO student_wallet_balances (
  fy, student_id, fyid, fyid_name, class, total_deposit, total_withdraw, net_balance, tx_count, updated_at
)
SELECT
  fy,
  student_id,
  COALESCE(MAX(NULLIF(fyid, '')), ''),
  COALESCE(MAX(NULLIF(fyid_name, '')), ''),
  COALESCE(MAX(NULLIF(class, '')), ''),
  ROUND(COALESCE(SUM(debit), 0), 2),
  ROUND(COALESCE(SUM(credit), 0), 2),
  ROUND(COALESCE(SUM(debit - credit), 0), 2),
  COUNT(id),
  datetime('now')
FROM student_money
WHERE student_id > 0
GROUP BY fy, student_id;

-- ==============================================================================
-- 4. AUTO-SYNC TRIGGERS (Strict WHEN Guards — Zero Trigger Fire on `no`/`balances` Recalc)
-- ==============================================================================

-- 4A. income -> ledger_meta_stats
DROP TRIGGER IF EXISTS trg_income_stats_ins;
CREATE TRIGGER trg_income_stats_ins AFTER INSERT ON income
BEGIN
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
  VALUES ('income', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET
    total_rows   = total_rows + 1,
    total_debit  = ROUND(total_debit + COALESCE(NEW.debit, 0), 2),
    total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2),
    updated_at   = datetime('now');
END;

DROP TRIGGER IF EXISTS trg_income_stats_del;
CREATE TRIGGER trg_income_stats_del AFTER DELETE ON income
BEGIN
  UPDATE ledger_meta_stats
  SET total_rows   = MAX(0, total_rows - 1),
      total_debit  = ROUND(total_debit - COALESCE(OLD.debit, 0), 2),
      total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2),
      updated_at   = datetime('now')
  WHERE table_name = 'income' AND fy = OLD.fy;
END;

DROP TRIGGER IF EXISTS trg_income_stats_upd_same_fy;
CREATE TRIGGER trg_income_stats_upd_same_fy AFTER UPDATE OF debit, credit ON income
WHEN OLD.fy IS NEW.fy
 AND (COALESCE(OLD.debit, 0) != COALESCE(NEW.debit, 0) OR COALESCE(OLD.credit, 0) != COALESCE(NEW.credit, 0))
BEGIN
  UPDATE ledger_meta_stats
  SET total_debit  = ROUND(total_debit - COALESCE(OLD.debit, 0) + COALESCE(NEW.debit, 0), 2),
      total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0) + COALESCE(NEW.credit, 0), 2),
      updated_at   = datetime('now')
  WHERE table_name = 'income' AND fy = NEW.fy;
END;

DROP TRIGGER IF EXISTS trg_income_stats_upd_diff_fy;
CREATE TRIGGER trg_income_stats_upd_diff_fy AFTER UPDATE OF fy, debit, credit ON income
WHEN OLD.fy IS NOT NEW.fy
BEGIN
  UPDATE ledger_meta_stats
  SET total_rows   = MAX(0, total_rows - 1),
      total_debit  = ROUND(total_debit - COALESCE(OLD.debit, 0), 2),
      total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2),
      updated_at   = datetime('now')
  WHERE table_name = 'income' AND fy = OLD.fy;

  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
  VALUES ('income', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET
    total_rows   = total_rows + 1,
    total_debit  = ROUND(total_debit + COALESCE(NEW.debit, 0), 2),
    total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2),
    updated_at   = datetime('now');
END;

-- 4B. student_money -> student_wallet_balances
DROP TRIGGER IF EXISTS trg_swb_ins;
CREATE TRIGGER trg_swb_ins AFTER INSERT ON student_money
WHEN COALESCE(NEW.student_id, 0) > 0
BEGIN
  INSERT INTO student_wallet_balances (
    fy, student_id, fyid, fyid_name, class, total_deposit, total_withdraw, net_balance, tx_count, updated_at
  ) VALUES (
    NEW.fy, NEW.student_id, COALESCE(NEW.fyid, ''), COALESCE(NEW.fyid_name, ''), COALESCE(NEW.class, ''),
    ROUND(COALESCE(NEW.debit, 0), 2),
    ROUND(COALESCE(NEW.credit, 0), 2),
    ROUND(COALESCE(NEW.debit, 0) - COALESCE(NEW.credit, 0), 2),
    1,
    datetime('now')
  )
  ON CONFLICT(fy, student_id) DO UPDATE SET
    fyid           = CASE WHEN COALESCE(NEW.fyid, '') != '' THEN NEW.fyid ELSE fyid END,
    fyid_name      = CASE WHEN COALESCE(NEW.fyid_name, '') != '' THEN NEW.fyid_name ELSE fyid_name END,
    class          = CASE WHEN COALESCE(NEW.class, '') != '' THEN NEW.class ELSE class END,
    total_deposit  = ROUND(total_deposit + COALESCE(NEW.debit, 0), 2),
    total_withdraw = ROUND(total_withdraw + COALESCE(NEW.credit, 0), 2),
    net_balance    = ROUND(net_balance + COALESCE(NEW.debit, 0) - COALESCE(NEW.credit, 0), 2),
    tx_count       = tx_count + 1,
    updated_at     = datetime('now');
END;

DROP TRIGGER IF EXISTS trg_swb_del;
CREATE TRIGGER trg_swb_del AFTER DELETE ON student_money
WHEN COALESCE(OLD.student_id, 0) > 0
BEGIN
  UPDATE student_wallet_balances
  SET total_deposit  = ROUND(total_deposit - COALESCE(OLD.debit, 0), 2),
      total_withdraw = ROUND(total_withdraw - COALESCE(OLD.credit, 0), 2),
      net_balance    = ROUND(net_balance - COALESCE(OLD.debit, 0) + COALESCE(OLD.credit, 0), 2),
      tx_count       = MAX(0, tx_count - 1),
      updated_at     = datetime('now')
  WHERE fy = OLD.fy AND student_id = OLD.student_id;

  DELETE FROM student_wallet_balances
  WHERE fy = OLD.fy AND student_id = OLD.student_id AND tx_count <= 0;
END;

DROP TRIGGER IF EXISTS trg_swb_upd_same;
CREATE TRIGGER trg_swb_upd_same AFTER UPDATE OF debit, credit, fyid, fyid_name, class ON student_money
WHEN OLD.fy IS NEW.fy
 AND OLD.student_id IS NEW.student_id
 AND COALESCE(NEW.student_id, 0) > 0
 AND (
      COALESCE(OLD.debit, 0) != COALESCE(NEW.debit, 0)
   OR COALESCE(OLD.credit, 0) != COALESCE(NEW.credit, 0)
   OR COALESCE(OLD.fyid, '') != COALESCE(NEW.fyid, '')
   OR COALESCE(OLD.fyid_name, '') != COALESCE(NEW.fyid_name, '')
   OR COALESCE(OLD.class, '') != COALESCE(NEW.class, '')
 )
BEGIN
  UPDATE student_wallet_balances
  SET fyid           = CASE WHEN COALESCE(NEW.fyid, '') != '' THEN NEW.fyid ELSE fyid END,
      fyid_name      = CASE WHEN COALESCE(NEW.fyid_name, '') != '' THEN NEW.fyid_name ELSE fyid_name END,
      class          = CASE WHEN COALESCE(NEW.class, '') != '' THEN NEW.class ELSE class END,
      total_deposit  = ROUND(total_deposit - COALESCE(OLD.debit, 0) + COALESCE(NEW.debit, 0), 2),
      total_withdraw = ROUND(total_withdraw - COALESCE(OLD.credit, 0) + COALESCE(NEW.credit, 0), 2),
      net_balance    = ROUND(net_balance - COALESCE(OLD.debit, 0) + COALESCE(OLD.credit, 0) + COALESCE(NEW.debit, 0) - COALESCE(NEW.credit, 0), 2),
      updated_at     = datetime('now')
  WHERE fy = NEW.fy AND student_id = NEW.student_id;
END;

DROP TRIGGER IF EXISTS trg_swb_upd_move;
CREATE TRIGGER trg_swb_upd_move AFTER UPDATE OF fy, student_id, debit, credit ON student_money
WHEN (OLD.fy IS NOT NEW.fy OR OLD.student_id IS NOT NEW.student_id)
 AND (COALESCE(OLD.student_id, 0) > 0 OR COALESCE(NEW.student_id, 0) > 0)
BEGIN
  UPDATE student_wallet_balances
  SET total_deposit  = ROUND(total_deposit - COALESCE(OLD.debit, 0), 2),
      total_withdraw = ROUND(total_withdraw - COALESCE(OLD.credit, 0), 2),
      net_balance    = ROUND(net_balance - COALESCE(OLD.debit, 0) + COALESCE(OLD.credit, 0), 2),
      tx_count       = MAX(0, tx_count - 1),
      updated_at     = datetime('now')
  WHERE COALESCE(OLD.student_id, 0) > 0 AND fy = OLD.fy AND student_id = OLD.student_id;

  DELETE FROM student_wallet_balances
  WHERE COALESCE(OLD.student_id, 0) > 0 AND fy = OLD.fy AND student_id = OLD.student_id AND tx_count <= 0;

  INSERT INTO student_wallet_balances (
    fy, student_id, fyid, fyid_name, class, total_deposit, total_withdraw, net_balance, tx_count, updated_at
  )
  SELECT
    NEW.fy, NEW.student_id, COALESCE(NEW.fyid, ''), COALESCE(NEW.fyid_name, ''), COALESCE(NEW.class, ''),
    ROUND(COALESCE(NEW.debit, 0), 2),
    ROUND(COALESCE(NEW.credit, 0), 2),
    ROUND(COALESCE(NEW.debit, 0) - COALESCE(NEW.credit, 0), 2),
    1,
    datetime('now')
  WHERE COALESCE(NEW.student_id, 0) > 0
  ON CONFLICT(fy, student_id) DO UPDATE SET
    fyid           = CASE WHEN COALESCE(NEW.fyid, '') != '' THEN NEW.fyid ELSE fyid END,
    fyid_name      = CASE WHEN COALESCE(NEW.fyid_name, '') != '' THEN NEW.fyid_name ELSE fyid_name END,
    class          = CASE WHEN COALESCE(NEW.class, '') != '' THEN NEW.class ELSE class END,
    total_deposit  = ROUND(total_deposit + COALESCE(NEW.debit, 0), 2),
    total_withdraw = ROUND(total_withdraw + COALESCE(NEW.credit, 0), 2),
    net_balance    = ROUND(net_balance + COALESCE(NEW.debit, 0) - COALESCE(NEW.credit, 0), 2),
    tx_count       = tx_count + 1,
    updated_at     = datetime('now');
END;

-- 4C. student_money -> ledger_meta_stats (With Strict WHEN Guard!)
DROP TRIGGER IF EXISTS trg_sm_meta_ins;
CREATE TRIGGER trg_sm_meta_ins AFTER INSERT ON student_money
BEGIN
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
  VALUES (
    'student_money',
    NEW.fy,
    1,
    CASE WHEN COALESCE(NEW.student_id, 0) > 0 THEN COALESCE(NEW.debit, 0) ELSE 0 END,
    CASE WHEN COALESCE(NEW.student_id, 0) > 0 THEN COALESCE(NEW.credit, 0) ELSE 0 END,
    datetime('now')
  )
  ON CONFLICT(table_name, fy) DO UPDATE SET
    total_rows   = total_rows + 1,
    total_debit  = ROUND(total_debit + CASE WHEN COALESCE(NEW.student_id, 0) > 0 THEN COALESCE(NEW.debit, 0) ELSE 0 END, 2),
    total_credit = ROUND(total_credit + CASE WHEN COALESCE(NEW.student_id, 0) > 0 THEN COALESCE(NEW.credit, 0) ELSE 0 END, 2),
    updated_at   = datetime('now');
END;

DROP TRIGGER IF EXISTS trg_sm_meta_del;
CREATE TRIGGER trg_sm_meta_del AFTER DELETE ON student_money
BEGIN
  UPDATE ledger_meta_stats
  SET total_rows   = MAX(0, total_rows - 1),
      total_debit  = ROUND(total_debit - CASE WHEN COALESCE(OLD.student_id, 0) > 0 THEN COALESCE(OLD.debit, 0) ELSE 0 END, 2),
      total_credit = ROUND(total_credit - CASE WHEN COALESCE(OLD.student_id, 0) > 0 THEN COALESCE(OLD.credit, 0) ELSE 0 END, 2),
      updated_at   = datetime('now')
  WHERE table_name = 'student_money' AND fy = OLD.fy;
END;

DROP TRIGGER IF EXISTS trg_sm_meta_upd;
CREATE TRIGGER trg_sm_meta_upd AFTER UPDATE OF fy, student_id, debit, credit ON student_money
WHEN OLD.fy IS NOT NEW.fy
  OR COALESCE(OLD.student_id, 0) != COALESCE(NEW.student_id, 0)
  OR COALESCE(OLD.debit, 0) != COALESCE(NEW.debit, 0)
  OR COALESCE(OLD.credit, 0) != COALESCE(NEW.credit, 0)
BEGIN
  UPDATE ledger_meta_stats
  SET total_rows   = MAX(0, total_rows - 1),
      total_debit  = ROUND(total_debit - CASE WHEN COALESCE(OLD.student_id, 0) > 0 THEN COALESCE(OLD.debit, 0) ELSE 0 END, 2),
      total_credit = ROUND(total_credit - CASE WHEN COALESCE(OLD.student_id, 0) > 0 THEN COALESCE(OLD.credit, 0) ELSE 0 END, 2),
      updated_at   = datetime('now')
  WHERE table_name = 'student_money' AND fy = OLD.fy;

  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
  VALUES (
    'student_money',
    NEW.fy,
    1,
    CASE WHEN COALESCE(NEW.student_id, 0) > 0 THEN COALESCE(NEW.debit, 0) ELSE 0 END,
    CASE WHEN COALESCE(NEW.student_id, 0) > 0 THEN COALESCE(NEW.credit, 0) ELSE 0 END,
    datetime('now')
  )
  ON CONFLICT(table_name, fy) DO UPDATE SET
    total_rows   = total_rows + 1,
    total_debit  = ROUND(total_debit + CASE WHEN COALESCE(NEW.student_id, 0) > 0 THEN COALESCE(NEW.debit, 0) ELSE 0 END, 2),
    total_credit = ROUND(total_credit + CASE WHEN COALESCE(NEW.student_id, 0) > 0 THEN COALESCE(NEW.credit, 0) ELSE 0 END, 2),
    updated_at   = datetime('now');
END;

-- 4D. pm_cashier_book -> ledger_meta_stats (With Strict WHEN Guard!)
DROP TRIGGER IF EXISTS trg_pm_meta_ins;
CREATE TRIGGER trg_pm_meta_ins AFTER INSERT ON pm_cashier_book
BEGIN
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
  VALUES ('pm_cashier_book', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET
    total_rows   = total_rows + 1,
    total_debit  = ROUND(total_debit + COALESCE(NEW.debit, 0), 2),
    total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2),
    updated_at   = datetime('now');

  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
  VALUES ('pm_cashier_book:' || COALESCE(NEW.responsibility_person, ''), NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET
    total_rows   = total_rows + 1,
    total_debit  = ROUND(total_debit + COALESCE(NEW.debit, 0), 2),
    total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2),
    updated_at   = datetime('now');
END;

DROP TRIGGER IF EXISTS trg_pm_meta_del;
CREATE TRIGGER trg_pm_meta_del AFTER DELETE ON pm_cashier_book
BEGIN
  UPDATE ledger_meta_stats
  SET total_rows   = MAX(0, total_rows - 1),
      total_debit  = ROUND(total_debit - COALESCE(OLD.debit, 0), 2),
      total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2),
      updated_at   = datetime('now')
  WHERE table_name = 'pm_cashier_book' AND fy = OLD.fy;

  UPDATE ledger_meta_stats
  SET total_rows   = MAX(0, total_rows - 1),
      total_debit  = ROUND(total_debit - COALESCE(OLD.debit, 0), 2),
      total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2),
      updated_at   = datetime('now')
  WHERE table_name = 'pm_cashier_book:' || COALESCE(OLD.responsibility_person, '') AND fy = OLD.fy;
END;

DROP TRIGGER IF EXISTS trg_pm_meta_upd;
CREATE TRIGGER trg_pm_meta_upd AFTER UPDATE OF fy, responsibility_person, debit, credit ON pm_cashier_book
WHEN OLD.fy IS NOT NEW.fy
  OR COALESCE(OLD.responsibility_person, '') != COALESCE(NEW.responsibility_person, '')
  OR COALESCE(OLD.debit, 0) != COALESCE(NEW.debit, 0)
  OR COALESCE(OLD.credit, 0) != COALESCE(NEW.credit, 0)
BEGIN
  UPDATE ledger_meta_stats
  SET total_rows   = MAX(0, total_rows - 1),
      total_debit  = ROUND(total_debit - COALESCE(OLD.debit, 0), 2),
      total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2),
      updated_at   = datetime('now')
  WHERE table_name = 'pm_cashier_book' AND fy = OLD.fy;

  UPDATE ledger_meta_stats
  SET total_rows   = MAX(0, total_rows - 1),
      total_debit  = ROUND(total_debit - COALESCE(OLD.debit, 0), 2),
      total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2),
      updated_at   = datetime('now')
  WHERE table_name = 'pm_cashier_book:' || COALESCE(OLD.responsibility_person, '') AND fy = OLD.fy;

  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
  VALUES ('pm_cashier_book', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET
    total_rows   = total_rows + 1,
    total_debit  = ROUND(total_debit + COALESCE(NEW.debit, 0), 2),
    total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2),
    updated_at   = datetime('now');

  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
  VALUES ('pm_cashier_book:' || COALESCE(NEW.responsibility_person, ''), NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET
    total_rows   = total_rows + 1,
    total_debit  = ROUND(total_debit + COALESCE(NEW.debit, 0), 2),
    total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2),
    updated_at   = datetime('now');
END;

-- ==============================================================================
-- WAVE 2: BACKFILL & AUTO-SYNC TRIGGERS FOR REMAINING 10 LEDGER TABLES
-- (bank, cash, office, kitchen, payroll, ca_bank, ca_cash, ca_office, ca_kitchen, ca_payroll)
-- ==============================================================================

DELETE FROM ledger_meta_stats
WHERE table_name IN (
  'bank', 'cash', 'office', 'kitchen', 'payroll',
  'ca_bank', 'ca_cash', 'ca_office', 'ca_kitchen', 'ca_payroll'
);

INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
SELECT 'bank', fy, COUNT(id), ROUND(COALESCE(SUM(debit), 0), 2), ROUND(COALESCE(SUM(credit), 0), 2), datetime('now') FROM bank GROUP BY fy
UNION ALL
SELECT 'cash', fy, COUNT(id), ROUND(COALESCE(SUM(debit), 0), 2), ROUND(COALESCE(SUM(credit), 0), 2), datetime('now') FROM cash GROUP BY fy
UNION ALL
SELECT 'office', fy, COUNT(id), ROUND(COALESCE(SUM(debit), 0), 2), ROUND(COALESCE(SUM(credit), 0), 2), datetime('now') FROM office GROUP BY fy
UNION ALL
SELECT 'kitchen', fy, COUNT(id), ROUND(COALESCE(SUM(debit), 0), 2), ROUND(COALESCE(SUM(credit), 0), 2), datetime('now') FROM kitchen GROUP BY fy
UNION ALL
SELECT 'payroll', fy, COUNT(id), ROUND(COALESCE(SUM(debit), 0), 2), ROUND(COALESCE(SUM(credit), 0), 2), datetime('now') FROM payroll GROUP BY fy
UNION ALL
SELECT 'ca_bank', fy, COUNT(id), ROUND(COALESCE(SUM(debit), 0), 2), ROUND(COALESCE(SUM(credit), 0), 2), datetime('now') FROM ca_bank GROUP BY fy
UNION ALL
SELECT 'ca_cash', fy, COUNT(id), ROUND(COALESCE(SUM(debit), 0), 2), ROUND(COALESCE(SUM(credit), 0), 2), datetime('now') FROM ca_cash GROUP BY fy
UNION ALL
SELECT 'ca_office', fy, COUNT(id), ROUND(COALESCE(SUM(debit), 0), 2), ROUND(COALESCE(SUM(credit), 0), 2), datetime('now') FROM ca_office GROUP BY fy
UNION ALL
SELECT 'ca_kitchen', fy, COUNT(id), ROUND(COALESCE(SUM(debit), 0), 2), ROUND(COALESCE(SUM(credit), 0), 2), datetime('now') FROM ca_kitchen GROUP BY fy
UNION ALL
SELECT 'ca_payroll', fy, COUNT(id), ROUND(COALESCE(SUM(debit), 0), 2), ROUND(COALESCE(SUM(credit), 0), 2), datetime('now') FROM ca_payroll GROUP BY fy;

-- 1. BANK TRIGGERS
DROP TRIGGER IF EXISTS trg_bank_meta_ins;
CREATE TRIGGER trg_bank_meta_ins AFTER INSERT ON bank BEGIN
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
  VALUES ('bank', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET
    total_rows = total_rows + 1,
    total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2),
    total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2),
    updated_at = datetime('now');
END;
DROP TRIGGER IF EXISTS trg_bank_meta_del;
CREATE TRIGGER trg_bank_meta_del AFTER DELETE ON bank BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'bank' AND fy = OLD.fy;
END;
DROP TRIGGER IF EXISTS trg_bank_meta_upd_same;
CREATE TRIGGER trg_bank_meta_upd_same AFTER UPDATE OF debit, credit ON bank
WHEN OLD.fy IS NEW.fy AND (COALESCE(OLD.debit, 0) != COALESCE(NEW.debit, 0) OR COALESCE(OLD.credit, 0) != COALESCE(NEW.credit, 0)) BEGIN
  UPDATE ledger_meta_stats SET total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0) + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0) + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'bank' AND fy = NEW.fy;
END;
DROP TRIGGER IF EXISTS trg_bank_meta_upd_diff;
CREATE TRIGGER trg_bank_meta_upd_diff AFTER UPDATE OF fy, debit, credit ON bank WHEN OLD.fy IS NOT NEW.fy BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'bank' AND fy = OLD.fy;
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at) VALUES ('bank', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET total_rows = total_rows + 1, total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now');
END;

-- 2. CASH TRIGGERS
DROP TRIGGER IF EXISTS trg_cash_meta_ins;
CREATE TRIGGER trg_cash_meta_ins AFTER INSERT ON cash BEGIN
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
  VALUES ('cash', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET total_rows = total_rows + 1, total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now');
END;
DROP TRIGGER IF EXISTS trg_cash_meta_del;
CREATE TRIGGER trg_cash_meta_del AFTER DELETE ON cash BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'cash' AND fy = OLD.fy;
END;
DROP TRIGGER IF EXISTS trg_cash_meta_upd_same;
CREATE TRIGGER trg_cash_meta_upd_same AFTER UPDATE OF debit, credit ON cash
WHEN OLD.fy IS NEW.fy AND (COALESCE(OLD.debit, 0) != COALESCE(NEW.debit, 0) OR COALESCE(OLD.credit, 0) != COALESCE(NEW.credit, 0)) BEGIN
  UPDATE ledger_meta_stats SET total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0) + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0) + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'cash' AND fy = NEW.fy;
END;
DROP TRIGGER IF EXISTS trg_cash_meta_upd_diff;
CREATE TRIGGER trg_cash_meta_upd_diff AFTER UPDATE OF fy, debit, credit ON cash WHEN OLD.fy IS NOT NEW.fy BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'cash' AND fy = OLD.fy;
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at) VALUES ('cash', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET total_rows = total_rows + 1, total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now');
END;

-- 3. OFFICE TRIGGERS
DROP TRIGGER IF EXISTS trg_office_meta_ins;
CREATE TRIGGER trg_office_meta_ins AFTER INSERT ON office BEGIN
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
  VALUES ('office', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET total_rows = total_rows + 1, total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now');
END;
DROP TRIGGER IF EXISTS trg_office_meta_del;
CREATE TRIGGER trg_office_meta_del AFTER DELETE ON office BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'office' AND fy = OLD.fy;
END;
DROP TRIGGER IF EXISTS trg_office_meta_upd_same;
CREATE TRIGGER trg_office_meta_upd_same AFTER UPDATE OF debit, credit ON office
WHEN OLD.fy IS NEW.fy AND (COALESCE(OLD.debit, 0) != COALESCE(NEW.debit, 0) OR COALESCE(OLD.credit, 0) != COALESCE(NEW.credit, 0)) BEGIN
  UPDATE ledger_meta_stats SET total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0) + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0) + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'office' AND fy = NEW.fy;
END;
DROP TRIGGER IF EXISTS trg_office_meta_upd_diff;
CREATE TRIGGER trg_office_meta_upd_diff AFTER UPDATE OF fy, debit, credit ON office WHEN OLD.fy IS NOT NEW.fy BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'office' AND fy = OLD.fy;
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at) VALUES ('office', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET total_rows = total_rows + 1, total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now');
END;

-- 4. KITCHEN TRIGGERS
DROP TRIGGER IF EXISTS trg_kitchen_meta_ins;
CREATE TRIGGER trg_kitchen_meta_ins AFTER INSERT ON kitchen BEGIN
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
  VALUES ('kitchen', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET total_rows = total_rows + 1, total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now');
END;
DROP TRIGGER IF EXISTS trg_kitchen_meta_del;
CREATE TRIGGER trg_kitchen_meta_del AFTER DELETE ON kitchen BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'kitchen' AND fy = OLD.fy;
END;
DROP TRIGGER IF EXISTS trg_kitchen_meta_upd_same;
CREATE TRIGGER trg_kitchen_meta_upd_same AFTER UPDATE OF debit, credit ON kitchen
WHEN OLD.fy IS NEW.fy AND (COALESCE(OLD.debit, 0) != COALESCE(NEW.debit, 0) OR COALESCE(OLD.credit, 0) != COALESCE(NEW.credit, 0)) BEGIN
  UPDATE ledger_meta_stats SET total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0) + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0) + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'kitchen' AND fy = NEW.fy;
END;
DROP TRIGGER IF EXISTS trg_kitchen_meta_upd_diff;
CREATE TRIGGER trg_kitchen_meta_upd_diff AFTER UPDATE OF fy, debit, credit ON kitchen WHEN OLD.fy IS NOT NEW.fy BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'kitchen' AND fy = OLD.fy;
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at) VALUES ('kitchen', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET total_rows = total_rows + 1, total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now');
END;

-- 5. PAYROLL TRIGGERS
DROP TRIGGER IF EXISTS trg_payroll_meta_ins;
CREATE TRIGGER trg_payroll_meta_ins AFTER INSERT ON payroll BEGIN
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
  VALUES ('payroll', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET total_rows = total_rows + 1, total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now');
END;
DROP TRIGGER IF EXISTS trg_payroll_meta_del;
CREATE TRIGGER trg_payroll_meta_del AFTER DELETE ON payroll BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'payroll' AND fy = OLD.fy;
END;
DROP TRIGGER IF EXISTS trg_payroll_meta_upd_same;
CREATE TRIGGER trg_payroll_meta_upd_same AFTER UPDATE OF debit, credit ON payroll
WHEN OLD.fy IS NEW.fy AND (COALESCE(OLD.debit, 0) != COALESCE(NEW.debit, 0) OR COALESCE(OLD.credit, 0) != COALESCE(NEW.credit, 0)) BEGIN
  UPDATE ledger_meta_stats SET total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0) + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0) + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'payroll' AND fy = NEW.fy;
END;
DROP TRIGGER IF EXISTS trg_payroll_meta_upd_diff;
CREATE TRIGGER trg_payroll_meta_upd_diff AFTER UPDATE OF fy, debit, credit ON payroll WHEN OLD.fy IS NOT NEW.fy BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'payroll' AND fy = OLD.fy;
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at) VALUES ('payroll', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET total_rows = total_rows + 1, total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now');
END;

-- 6. CA_BANK TRIGGERS
DROP TRIGGER IF EXISTS trg_ca_bank_meta_ins;
CREATE TRIGGER trg_ca_bank_meta_ins AFTER INSERT ON ca_bank BEGIN
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
  VALUES ('ca_bank', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET total_rows = total_rows + 1, total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now');
END;
DROP TRIGGER IF EXISTS trg_ca_bank_meta_del;
CREATE TRIGGER trg_ca_bank_meta_del AFTER DELETE ON ca_bank BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'ca_bank' AND fy = OLD.fy;
END;
DROP TRIGGER IF EXISTS trg_ca_bank_meta_upd_same;
CREATE TRIGGER trg_ca_bank_meta_upd_same AFTER UPDATE OF debit, credit ON ca_bank
WHEN OLD.fy IS NEW.fy AND (COALESCE(OLD.debit, 0) != COALESCE(NEW.debit, 0) OR COALESCE(OLD.credit, 0) != COALESCE(NEW.credit, 0)) BEGIN
  UPDATE ledger_meta_stats SET total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0) + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0) + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'ca_bank' AND fy = NEW.fy;
END;
DROP TRIGGER IF EXISTS trg_ca_bank_meta_upd_diff;
CREATE TRIGGER trg_ca_bank_meta_upd_diff AFTER UPDATE OF fy, debit, credit ON ca_bank WHEN OLD.fy IS NOT NEW.fy BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'ca_bank' AND fy = OLD.fy;
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at) VALUES ('ca_bank', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET total_rows = total_rows + 1, total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now');
END;

-- 7. CA_CASH TRIGGERS
DROP TRIGGER IF EXISTS trg_ca_cash_meta_ins;
CREATE TRIGGER trg_ca_cash_meta_ins AFTER INSERT ON ca_cash BEGIN
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
  VALUES ('ca_cash', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET total_rows = total_rows + 1, total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now');
END;
DROP TRIGGER IF EXISTS trg_ca_cash_meta_del;
CREATE TRIGGER trg_ca_cash_meta_del AFTER DELETE ON ca_cash BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'ca_cash' AND fy = OLD.fy;
END;
DROP TRIGGER IF EXISTS trg_ca_cash_meta_upd_same;
CREATE TRIGGER trg_ca_cash_meta_upd_same AFTER UPDATE OF debit, credit ON ca_cash
WHEN OLD.fy IS NEW.fy AND (COALESCE(OLD.debit, 0) != COALESCE(NEW.debit, 0) OR COALESCE(OLD.credit, 0) != COALESCE(NEW.credit, 0)) BEGIN
  UPDATE ledger_meta_stats SET total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0) + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0) + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'ca_cash' AND fy = NEW.fy;
END;
DROP TRIGGER IF EXISTS trg_ca_cash_meta_upd_diff;
CREATE TRIGGER trg_ca_cash_meta_upd_diff AFTER UPDATE OF fy, debit, credit ON ca_cash WHEN OLD.fy IS NOT NEW.fy BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'ca_cash' AND fy = OLD.fy;
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at) VALUES ('ca_cash', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET total_rows = total_rows + 1, total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now');
END;

-- 8. CA_OFFICE TRIGGERS
DROP TRIGGER IF EXISTS trg_ca_office_meta_ins;
CREATE TRIGGER trg_ca_office_meta_ins AFTER INSERT ON ca_office BEGIN
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
  VALUES ('ca_office', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET total_rows = total_rows + 1, total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now');
END;
DROP TRIGGER IF EXISTS trg_ca_office_meta_del;
CREATE TRIGGER trg_ca_office_meta_del AFTER DELETE ON ca_office BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'ca_office' AND fy = OLD.fy;
END;
DROP TRIGGER IF EXISTS trg_ca_office_meta_upd_same;
CREATE TRIGGER trg_ca_office_meta_upd_same AFTER UPDATE OF debit, credit ON ca_office
WHEN OLD.fy IS NEW.fy AND (COALESCE(OLD.debit, 0) != COALESCE(NEW.debit, 0) OR COALESCE(OLD.credit, 0) != COALESCE(NEW.credit, 0)) BEGIN
  UPDATE ledger_meta_stats SET total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0) + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0) + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'ca_office' AND fy = NEW.fy;
END;
DROP TRIGGER IF EXISTS trg_ca_office_meta_upd_diff;
CREATE TRIGGER trg_ca_office_meta_upd_diff AFTER UPDATE OF fy, debit, credit ON ca_office WHEN OLD.fy IS NOT NEW.fy BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'ca_office' AND fy = OLD.fy;
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at) VALUES ('ca_office', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET total_rows = total_rows + 1, total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now');
END;

-- 9. CA_KITCHEN TRIGGERS
DROP TRIGGER IF EXISTS trg_ca_kitchen_meta_ins;
CREATE TRIGGER trg_ca_kitchen_meta_ins AFTER INSERT ON ca_kitchen BEGIN
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
  VALUES ('ca_kitchen', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET total_rows = total_rows + 1, total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now');
END;
DROP TRIGGER IF EXISTS trg_ca_kitchen_meta_del;
CREATE TRIGGER trg_ca_kitchen_meta_del AFTER DELETE ON ca_kitchen BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'ca_kitchen' AND fy = OLD.fy;
END;
DROP TRIGGER IF EXISTS trg_ca_kitchen_meta_upd_same;
CREATE TRIGGER trg_ca_kitchen_meta_upd_same AFTER UPDATE OF debit, credit ON ca_kitchen
WHEN OLD.fy IS NEW.fy AND (COALESCE(OLD.debit, 0) != COALESCE(NEW.debit, 0) OR COALESCE(OLD.credit, 0) != COALESCE(NEW.credit, 0)) BEGIN
  UPDATE ledger_meta_stats SET total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0) + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0) + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'ca_kitchen' AND fy = NEW.fy;
END;
DROP TRIGGER IF EXISTS trg_ca_kitchen_meta_upd_diff;
CREATE TRIGGER trg_ca_kitchen_meta_upd_diff AFTER UPDATE OF fy, debit, credit ON ca_kitchen WHEN OLD.fy IS NOT NEW.fy BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'ca_kitchen' AND fy = OLD.fy;
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at) VALUES ('ca_kitchen', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET total_rows = total_rows + 1, total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now');
END;

-- 10. CA_PAYROLL TRIGGERS
DROP TRIGGER IF EXISTS trg_ca_payroll_meta_ins;
CREATE TRIGGER trg_ca_payroll_meta_ins AFTER INSERT ON ca_payroll BEGIN
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at)
  VALUES ('ca_payroll', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET total_rows = total_rows + 1, total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now');
END;
DROP TRIGGER IF EXISTS trg_ca_payroll_meta_del;
CREATE TRIGGER trg_ca_payroll_meta_del AFTER DELETE ON ca_payroll BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'ca_payroll' AND fy = OLD.fy;
END;
DROP TRIGGER IF EXISTS trg_ca_payroll_meta_upd_same;
CREATE TRIGGER trg_ca_payroll_meta_upd_same AFTER UPDATE OF debit, credit ON ca_payroll
WHEN OLD.fy IS NEW.fy AND (COALESCE(OLD.debit, 0) != COALESCE(NEW.debit, 0) OR COALESCE(OLD.credit, 0) != COALESCE(NEW.credit, 0)) BEGIN
  UPDATE ledger_meta_stats SET total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0) + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0) + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'ca_payroll' AND fy = NEW.fy;
END;
DROP TRIGGER IF EXISTS trg_ca_payroll_meta_upd_diff;
CREATE TRIGGER trg_ca_payroll_meta_upd_diff AFTER UPDATE OF fy, debit, credit ON ca_payroll WHEN OLD.fy IS NOT NEW.fy BEGIN
  UPDATE ledger_meta_stats SET total_rows = MAX(0, total_rows - 1), total_debit = ROUND(total_debit - COALESCE(OLD.debit, 0), 2), total_credit = ROUND(total_credit - COALESCE(OLD.credit, 0), 2), updated_at = datetime('now') WHERE table_name = 'ca_payroll' AND fy = OLD.fy;
  INSERT INTO ledger_meta_stats (table_name, fy, total_rows, total_debit, total_credit, updated_at) VALUES ('ca_payroll', NEW.fy, 1, COALESCE(NEW.debit, 0), COALESCE(NEW.credit, 0), datetime('now'))
  ON CONFLICT(table_name, fy) DO UPDATE SET total_rows = total_rows + 1, total_debit = ROUND(total_debit + COALESCE(NEW.debit, 0), 2), total_credit = ROUND(total_credit + COALESCE(NEW.credit, 0), 2), updated_at = datetime('now');
END;

-- 1. Create Standalone Crash-Proof FTS5 Trigram Table (Supports Myanmar & English Substring LIKE!)
CREATE VIRTUAL TABLE IF NOT EXISTS income_fts USING fts5(
  search_text,
  tokenize='trigram'
);

-- 2. Backfill existing `income` rows
DELETE FROM income_fts;
INSERT INTO income_fts (rowid, search_text)
SELECT
  id,
  COALESCE(fyid_name, '') || ' ' ||
  COALESCE(fyid, '') || ' ' ||
  COALESCE(CAST(student_id AS TEXT), '') || ' ' ||
  COALESCE(account_name, '') || ' ' ||
  COALESCE(category, '') || ' ' ||
  COALESCE(class, '') || ' ' ||
  COALESCE(vr_no, '') || ' ' ||
  COALESCE(remark, '')
FROM income;

-- 3. Auto-Sync Triggers (Zero Trigger Fire when only `no` is updated!)
DROP TRIGGER IF EXISTS trg_income_fts_ins;
CREATE TRIGGER trg_income_fts_ins AFTER INSERT ON income
BEGIN
  INSERT INTO income_fts (rowid, search_text)
  VALUES (
    NEW.id,
    COALESCE(NEW.fyid_name, '') || ' ' || COALESCE(NEW.fyid, '') || ' ' ||
    COALESCE(CAST(NEW.student_id AS TEXT), '') || ' ' || COALESCE(NEW.account_name, '') || ' ' ||
    COALESCE(NEW.category, '') || ' ' || COALESCE(NEW.class, '') || ' ' ||
    COALESCE(NEW.vr_no, '') || ' ' || COALESCE(NEW.remark, '')
  );
END;

DROP TRIGGER IF EXISTS trg_income_fts_del;
CREATE TRIGGER trg_income_fts_del AFTER DELETE ON income
BEGIN
  DELETE FROM income_fts WHERE rowid = OLD.id;
END;

DROP TRIGGER IF EXISTS trg_income_fts_upd;
CREATE TRIGGER trg_income_fts_upd AFTER UPDATE OF student_id, fyid, fyid_name, class, category, account_name, vr_no, remark ON income
BEGIN
  DELETE FROM income_fts WHERE rowid = OLD.id;
  INSERT INTO income_fts (rowid, search_text)
  VALUES (
    NEW.id,
    COALESCE(NEW.fyid_name, '') || ' ' || COALESCE(NEW.fyid, '') || ' ' ||
    COALESCE(CAST(NEW.student_id AS TEXT), '') || ' ' || COALESCE(NEW.account_name, '') || ' ' ||
    COALESCE(NEW.category, '') || ' ' || COALESCE(NEW.class, '') || ' ' ||
    COALESCE(NEW.vr_no, '') || ' ' || COALESCE(NEW.remark, '')
  );
END;

-- 1. All-FY Student Sort Index (Eliminates Temp B-Tree Sort: Read/Ret 2 -> 1)
CREATE INDEX IF NOT EXISTS idx_student_no_id ON student(no DESC, id DESC);

-- ==============================================================================
-- 2. STUDENT FTS5 TRIGRAM (Supports Myanmar & English Substring Search)
-- ==============================================================================
CREATE VIRTUAL TABLE IF NOT EXISTS student_fts USING fts5(
  search_text,
  tokenize='trigram'
);

DELETE FROM student_fts;
INSERT INTO student_fts (rowid, search_text)
SELECT
  id,
  COALESCE(name, '') || ' ' ||
  COALESCE(fyid, '') || ' ' ||
  COALESCE(fyid_name, '') || ' ' ||
  COALESCE(CAST(student_id AS TEXT), '') || ' ' ||
  COALESCE(class, '') || ' ' ||
  COALESCE(category, '') || ' ' ||
  COALESCE(phone_no, '')
FROM student;

DROP TRIGGER IF EXISTS trg_student_fts_ins;
CREATE TRIGGER trg_student_fts_ins AFTER INSERT ON student
BEGIN
  INSERT INTO student_fts (rowid, search_text)
  VALUES (
    NEW.id,
    COALESCE(NEW.name, '') || ' ' || COALESCE(NEW.fyid, '') || ' ' ||
    COALESCE(NEW.fyid_name, '') || ' ' || COALESCE(CAST(NEW.student_id AS TEXT), '') || ' ' ||
    COALESCE(NEW.class, '') || ' ' || COALESCE(NEW.category, '') || ' ' || COALESCE(NEW.phone_no, '')
  );
END;

DROP TRIGGER IF EXISTS trg_student_fts_del;
CREATE TRIGGER trg_student_fts_del AFTER DELETE ON student
BEGIN
  DELETE FROM student_fts WHERE rowid = OLD.id;
END;

DROP TRIGGER IF EXISTS trg_student_fts_upd;
CREATE TRIGGER trg_student_fts_upd AFTER UPDATE OF student_id, fyid, name, fyid_name, class, category, phone_no ON student
BEGIN
  DELETE FROM student_fts WHERE rowid = OLD.id;
  INSERT INTO student_fts (rowid, search_text)
  VALUES (
    NEW.id,
    COALESCE(NEW.name, '') || ' ' || COALESCE(NEW.fyid, '') || ' ' ||
    COALESCE(NEW.fyid_name, '') || ' ' || COALESCE(CAST(NEW.student_id AS TEXT), '') || ' ' ||
    COALESCE(NEW.class, '') || ' ' || COALESCE(NEW.category, '') || ' ' || COALESCE(NEW.phone_no, '')
  );
END;

-- ==============================================================================
-- 3. STUDENT MONEY FTS5 TRIGRAM (3,470+ rows -> ~30 rows per search!)
-- ==============================================================================
CREATE VIRTUAL TABLE IF NOT EXISTS student_money_fts USING fts5(
  search_text,
  tokenize='trigram'
);

DELETE FROM student_money_fts;
INSERT INTO student_money_fts (rowid, search_text)
SELECT
  id,
  COALESCE(fyid_name, '') || ' ' ||
  COALESCE(fyid, '') || ' ' ||
  COALESCE(CAST(student_id AS TEXT), '') || ' ' ||
  COALESCE(class, '') || ' ' ||
  COALESCE(remark, '')
FROM student_money;

DROP TRIGGER IF EXISTS trg_sm_fts_ins;
CREATE TRIGGER trg_sm_fts_ins AFTER INSERT ON student_money
BEGIN
  INSERT INTO student_money_fts (rowid, search_text)
  VALUES (
    NEW.id,
    COALESCE(NEW.fyid_name, '') || ' ' || COALESCE(NEW.fyid, '') || ' ' ||
    COALESCE(CAST(NEW.student_id AS TEXT), '') || ' ' || COALESCE(NEW.class, '') || ' ' ||
    COALESCE(NEW.remark, '')
  );
END;

DROP TRIGGER IF EXISTS trg_sm_fts_del;
CREATE TRIGGER trg_sm_fts_del AFTER DELETE ON student_money
BEGIN
  DELETE FROM student_money_fts WHERE rowid = OLD.id;
END;

DROP TRIGGER IF EXISTS trg_sm_fts_upd;
CREATE TRIGGER trg_sm_fts_upd AFTER UPDATE OF student_id, fyid, fyid_name, class, remark ON student_money
BEGIN
  DELETE FROM student_money_fts WHERE rowid = OLD.id;
  INSERT INTO student_money_fts (rowid, search_text)
  VALUES (
    NEW.id,
    COALESCE(NEW.fyid_name, '') || ' ' || COALESCE(NEW.fyid, '') || ' ' ||
    COALESCE(CAST(NEW.student_id AS TEXT), '') || ' ' || COALESCE(NEW.class, '') || ' ' ||
    COALESCE(NEW.remark, '')
  );
END;

CREATE INDEX IF NOT EXISTS idx_pm_fy_date_resp_cov
ON pm_cashier_book(fy, date, responsibility_person, debit, credit);