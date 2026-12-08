-- =====================================================================
-- Rental Books — database schema
-- Target: Cloudflare D1 (SQLite). Also runs on any SQLite 3.38+.
--
-- Design rules
--  * Every record has a permanent integer id. Codes and names are labels
--    and can be renamed without touching history.
--  * Balances are never stored; they are calculated in the views at the
--    bottom of this file from charges, payments and events.
--  * Nothing is assumed paid. A deposit counts only when a deposit event
--    is logged.
--  * Records are voided, not deleted, so the audit trail stays complete.
--  * Money is stored in cents (INTEGER) to avoid rounding errors.
-- =====================================================================

-- (Foreign keys are always enforced on D1; enable them yourself in local SQLite.)

CREATE TABLE schema_version (
  version     INTEGER NOT NULL,
  applied_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  note        TEXT
);

-- ---------------------------------------------------------------------
-- WHO AND WHAT
-- ---------------------------------------------------------------------

-- Ownership groups. Each one gets its own books and tax totals.
CREATE TABLE owners (
  id          INTEGER PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,             -- short label, e.g. OWNER-A
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('individuals','individual','llc')),
  tax_return  TEXT,                              -- e.g. 'Schedule E (joint return)', 'Form 1065'
  notes       TEXT
);

-- Tenants, vendors, and the people who use the system.
CREATE TABLE people (
  id            INTEGER PRIMARY KEY,
  full_name     TEXT NOT NULL,
  display_name  TEXT,                            -- what you call them in chat
  phone         TEXT,
  email         TEXT,
  is_tenant     INTEGER NOT NULL DEFAULT 0,
  is_vendor     INTEGER NOT NULL DEFAULT 0,
  is_user       INTEGER NOT NULL DEFAULT 0,      -- can use the bot / dashboard
  user_role     TEXT CHECK (user_role IN ('admin','editor','viewer')),
  telegram_id   TEXT UNIQUE,                     -- filled in when they join the group
  w9_on_file    INTEGER NOT NULL DEFAULT 0,      -- vendors only
  active        INTEGER NOT NULL DEFAULT 1,
  notes         TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE properties (
  id                 INTEGER PRIMARY KEY,
  code               TEXT NOT NULL UNIQUE,       -- ELM, BIR, CED ...
  name               TEXT NOT NULL,              -- 12 Elm Street
  address            TEXT,
  owner_id           INTEGER NOT NULL REFERENCES owners(id),
  rented_as          TEXT NOT NULL CHECK (rented_as IN ('by_room','whole_house')),
  utilities_paid_by  TEXT NOT NULL CHECK (utilities_paid_by IN ('owners','tenant')),
  rental_use_pct     REAL NOT NULL DEFAULT 1.0,  -- 0.5 = half the house is rented
  rental_use_basis   TEXT,                       -- how the % was set
  purchase_date      TEXT,
  purchase_price_c   INTEGER,                    -- cents
  land_value_c       INTEGER,                    -- not depreciable
  building_value_c   INTEGER,                    -- depreciable basis
  placed_in_service  TEXT,                       -- first date available for rent
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','sold','inactive')),
  notes              TEXT
);

CREATE TABLE units (
  id              INTEGER PRIMARY KEY,
  code            TEXT NOT NULL UNIQUE,          -- ELM-1, BIR-BSMT, JUN
  property_id     INTEGER NOT NULL REFERENCES properties(id),
  unit_type       TEXT NOT NULL CHECK (unit_type IN ('room','master','basement','garage','whole_house','other')),
  friendly_name   TEXT,                          -- 'upstairs front'
  asking_rent_c   INTEGER,                       -- current asking rent when vacant
  active          INTEGER NOT NULL DEFAULT 1,    -- 0 = retired (merged, converted)
  notes           TEXT
);

-- Extra names for anything: '48' and 'Birch' for BIR, nicknames for people.
CREATE TABLE aliases (
  id           INTEGER PRIMARY KEY,
  entity_type  TEXT NOT NULL CHECK (entity_type IN ('property','unit','person')),
  entity_id    INTEGER NOT NULL,
  alias        TEXT NOT NULL COLLATE NOCASE,
  UNIQUE (entity_type, alias)
);

-- ---------------------------------------------------------------------
-- LEASING
-- ---------------------------------------------------------------------

CREATE TABLE leases (
  id                 INTEGER PRIMARY KEY,
  unit_id            INTEGER NOT NULL REFERENCES units(id),
  signed_date        TEXT,
  start_date         TEXT,                       -- NULL until confirmed from the signed lease
  first_term_end     TEXT,                       -- after this it runs month-to-month
  end_date           TEXT,                       -- move-out date
  monthly_rent_c     INTEGER,                    -- NULL = not yet known (never guessed)
  due_day            INTEGER NOT NULL DEFAULT 1,
  grace_days         INTEGER NOT NULL DEFAULT 5, -- late after the 5th
  late_fee_pct       REAL NOT NULL DEFAULT 0.10, -- of rent or balance, whichever is less
  late_fee_in_lease  INTEGER NOT NULL DEFAULT 1,
  deposit_required_c INTEGER,                    -- NULL = unknown; 0 = none required
  first_month_c      INTEGER,                    -- agreed first month if not the full rent
  status             TEXT NOT NULL DEFAULT 'active'
                     CHECK (status IN ('pending','active','month_to_month','ended','void')),
  data_source        TEXT,                       -- 'scanned lease', ...
  notes              TEXT,
  created_at         TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Supports more than one person on a lease.
CREATE TABLE lease_tenants (
  lease_id   INTEGER NOT NULL REFERENCES leases(id),
  person_id  INTEGER NOT NULL REFERENCES people(id),
  is_primary INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (lease_id, person_id)
);

-- What a tenant owes. Rent charges are created on the 1st by the bot.
CREATE TABLE charges (
  id           INTEGER PRIMARY KEY,
  lease_id     INTEGER NOT NULL REFERENCES leases(id),
  kind         TEXT NOT NULL CHECK (kind IN ('rent','late_fee','opening_balance','utility','damage','other')),
  period       TEXT,                             -- 'YYYY-MM' the charge covers
  due_date     TEXT NOT NULL,
  amount_c     INTEGER NOT NULL,
  description  TEXT,
  voided       INTEGER NOT NULL DEFAULT 0,
  created_by   INTEGER REFERENCES people(id),
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Money received from a tenant toward their charges.
CREATE TABLE payments (
  id              INTEGER PRIMARY KEY,
  lease_id        INTEGER NOT NULL REFERENCES leases(id),
  received_date   TEXT NOT NULL,
  amount_c        INTEGER NOT NULL,
  method          TEXT NOT NULL CHECK (method IN ('cash','zelle','check','deposit_applied','other')),
  source_id       INTEGER REFERENCES payment_sources(id), -- where the money landed (cash held by X, WF joint)
  collected_by    INTEGER REFERENCES people(id),
  for_period      TEXT,                          -- 'YYYY-MM' if the tenant said which month
  notes           TEXT,
  source_message  TEXT,                          -- original chat text
  voided          INTEGER NOT NULL DEFAULT 0,
  logged_by       INTEGER REFERENCES people(id),
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Every deposit movement. Status is calculated, never assumed.
CREATE TABLE deposit_events (
  id           INTEGER PRIMARY KEY,
  lease_id     INTEGER NOT NULL REFERENCES leases(id),
  event_date   TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('received','applied_to_rent','returned','kept_for_damages','forfeited')),
  amount_c     INTEGER NOT NULL,
  source_id    INTEGER REFERENCES payment_sources(id),
  payment_id   INTEGER REFERENCES payments(id),  -- set when applied_to_rent creates a payment
  notes        TEXT,
  voided       INTEGER NOT NULL DEFAULT 0,
  logged_by    INTEGER REFERENCES people(id),
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Income not tied to a lease: forfeited applicant deposits, application fees, laundry, etc.
CREATE TABLE other_income (
  id           INTEGER PRIMARY KEY,
  received_date TEXT NOT NULL,
  property_id  INTEGER NOT NULL REFERENCES properties(id),
  unit_id      INTEGER REFERENCES units(id),
  person_id    INTEGER REFERENCES people(id),
  kind         TEXT NOT NULL CHECK (kind IN ('forfeited_deposit','application_fee','laundry','parking','pet_fee','other')),
  amount_c     INTEGER NOT NULL,
  method       TEXT CHECK (method IN ('cash','zelle','check','other')),
  source_id    INTEGER REFERENCES payment_sources(id),
  notes        TEXT,
  voided       INTEGER NOT NULL DEFAULT 0,
  logged_by    INTEGER REFERENCES people(id),
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------------------------------------------------------------------
-- MONEY OUT
-- ---------------------------------------------------------------------

-- Where money sits or comes from: bank accounts, cards, each person's cash, a person paying out of pocket.
CREATE TABLE payment_sources (
  id              INTEGER PRIMARY KEY,
  code            TEXT NOT NULL UNIQUE,          -- BANK, CARD, CASH-ALEX, PAYER
  name            TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('bank','credit_card','cash','person')),
  holder_id       INTEGER REFERENCES people(id),
  owner_id        INTEGER REFERENCES owners(id), -- set for dedicated accounts (e.g. LLC account)
  mixed_personal  INTEGER NOT NULL DEFAULT 0,    -- 1 = also used for personal spending
  active          INTEGER NOT NULL DEFAULT 1,
  notes           TEXT
);

-- Tax categories, mapped to Schedule E lines where they apply.
CREATE TABLE categories (
  id               INTEGER PRIMARY KEY,
  code             TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  schedule_e_line  TEXT,                         -- '14' = Repairs; NULL = not deductible / not an expense
  deductible       INTEGER NOT NULL DEFAULT 1,
  notes            TEXT
);

CREATE TABLE projects (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL,                    -- 'Elm bathroom 2027'
  property_id  INTEGER REFERENCES properties(id),
  kind         TEXT NOT NULL DEFAULT 'repair' CHECK (kind IN ('repair','improvement')),
  start_date   TEXT,
  end_date     TEXT,
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  notes        TEXT
);

CREATE TABLE expenses (
  id              INTEGER PRIMARY KEY,
  expense_date    TEXT NOT NULL,
  amount_c        INTEGER NOT NULL,               -- total; split across properties below
  vendor_id       INTEGER REFERENCES people(id),
  category_id     INTEGER NOT NULL REFERENCES categories(id),
  paid_with_id    INTEGER NOT NULL REFERENCES payment_sources(id),
  project_id      INTEGER REFERENCES projects(id),
  is_improvement  INTEGER NOT NULL DEFAULT 0,     -- 1 = capitalize and depreciate, not expense
  description     TEXT NOT NULL,
  receipt_status  TEXT NOT NULL DEFAULT 'missing' CHECK (receipt_status IN ('attached','missing','not_needed')),
  source_message  TEXT,
  voided          INTEGER NOT NULL DEFAULT 0,
  logged_by       INTEGER REFERENCES people(id),
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One expense across several properties (a hardware store run for three houses).
-- Splits must add up to the expense total; the app checks this.
CREATE TABLE expense_splits (
  id          INTEGER PRIMARY KEY,
  expense_id  INTEGER NOT NULL REFERENCES expenses(id),
  property_id INTEGER NOT NULL REFERENCES properties(id),
  unit_id     INTEGER REFERENCES units(id),
  amount_c    INTEGER NOT NULL
);

-- Moving money between sources: cash deposited, reimbursing someone,
-- paying a card from a bank account.
CREATE TABLE transfers (
  id            INTEGER PRIMARY KEY,
  transfer_date TEXT NOT NULL,
  from_id       INTEGER NOT NULL REFERENCES payment_sources(id),
  to_id         INTEGER NOT NULL REFERENCES payment_sources(id),
  amount_c      INTEGER NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'transfer' CHECK (kind IN ('transfer','reimbursement','card_payment','cash_deposit')),
  notes         TEXT,
  voided        INTEGER NOT NULL DEFAULT 0,
  logged_by     INTEGER REFERENCES people(id),
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE mortgages (
  id                 INTEGER PRIMARY KEY,
  property_id        INTEGER NOT NULL REFERENCES properties(id),
  lender             TEXT,
  loan_last4         TEXT,                        -- last 4 only
  monthly_payment_c  INTEGER,
  escrows_tax        INTEGER NOT NULL DEFAULT 0,
  escrows_insurance  INTEGER NOT NULL DEFAULT 0,
  start_date         TEXT,
  active             INTEGER NOT NULL DEFAULT 1,
  notes              TEXT
);

-- Each payment split into its parts: only interest + escrowed tax/insurance are deductible.
CREATE TABLE mortgage_payments (
  id            INTEGER PRIMARY KEY,
  mortgage_id   INTEGER NOT NULL REFERENCES mortgages(id),
  paid_date     TEXT NOT NULL,
  principal_c   INTEGER NOT NULL DEFAULT 0,
  interest_c    INTEGER NOT NULL DEFAULT 0,
  escrow_tax_c  INTEGER NOT NULL DEFAULT 0,
  escrow_ins_c  INTEGER NOT NULL DEFAULT 0,
  other_c       INTEGER NOT NULL DEFAULT 0,       -- PMI, fees
  paid_with_id  INTEGER REFERENCES payment_sources(id),
  notes         TEXT,
  voided        INTEGER NOT NULL DEFAULT 0,
  logged_by     INTEGER REFERENCES people(id),
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------------------------------------------------------------------
-- TAX AND RECORDS
-- ---------------------------------------------------------------------

-- Buildings and improvements being depreciated.
CREATE TABLE assets (
  id                 INTEGER PRIMARY KEY,
  property_id        INTEGER NOT NULL REFERENCES properties(id),
  project_id         INTEGER REFERENCES projects(id),
  description        TEXT NOT NULL,                -- 'Building', 'Roof 2027'
  placed_in_service  TEXT,
  cost_basis_c       INTEGER,
  recovery_years     REAL NOT NULL DEFAULT 27.5,
  method             TEXT NOT NULL DEFAULT 'SL-MM',  -- straight line, mid-month
  disposed_date      TEXT,
  notes              TEXT
);

CREATE TABLE vehicles (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,                       -- 'Truck 1'
  owner_id    INTEGER REFERENCES people(id),       -- titled to
  description TEXT,
  active      INTEGER NOT NULL DEFAULT 1
);

-- Monthly odometer readings (bot asks on the 1st).
CREATE TABLE mileage_readings (
  id             INTEGER PRIMARY KEY,
  vehicle_id     INTEGER NOT NULL REFERENCES vehicles(id),
  period         TEXT NOT NULL,                    -- 'YYYY-MM'
  odometer_start INTEGER,
  odometer_end   INTEGER,
  logged_by      INTEGER REFERENCES people(id),
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (vehicle_id, period)
);

-- Which properties the miles went to, so they can be split by owner.
CREATE TABLE trips (
  id          INTEGER PRIMARY KEY,
  vehicle_id  INTEGER NOT NULL REFERENCES vehicles(id),
  trip_date   TEXT NOT NULL,
  property_id INTEGER REFERENCES properties(id),
  miles       REAL,
  purpose     TEXT,
  logged_by   INTEGER REFERENCES people(id),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Notes thread on any record. Corrections add a new note that supersedes the old one.
CREATE TABLE notes (
  id             INTEGER PRIMARY KEY,
  entity_type    TEXT NOT NULL,
  entity_id      INTEGER NOT NULL,
  body           TEXT NOT NULL,
  author_id      INTEGER REFERENCES people(id),
  superseded_by  INTEGER REFERENCES notes(id),
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Every add / edit / void, written by the app with the acting user.
CREATE TABLE audit_log (
  id           INTEGER PRIMARY KEY,
  at           TEXT NOT NULL DEFAULT (datetime('now')),
  actor_id     INTEGER REFERENCES people(id),
  action       TEXT NOT NULL CHECK (action IN ('create','update','void','restore')),
  entity_type  TEXT NOT NULL,
  entity_id    INTEGER NOT NULL,
  before_json  TEXT,
  after_json   TEXT,
  via          TEXT                                -- 'bot','dashboard','import'
);

-- ---------------------------------------------------------------------
-- INDEXES
-- ---------------------------------------------------------------------
CREATE INDEX ix_units_property     ON units(property_id);
CREATE INDEX ix_leases_unit        ON leases(unit_id, status);
CREATE INDEX ix_charges_lease      ON charges(lease_id, period);
CREATE INDEX ix_payments_lease     ON payments(lease_id, received_date);
CREATE INDEX ix_deposits_lease     ON deposit_events(lease_id);
CREATE INDEX ix_expenses_date      ON expenses(expense_date);
CREATE INDEX ix_splits_property    ON expense_splits(property_id);
CREATE INDEX ix_notes_entity       ON notes(entity_type, entity_id);
CREATE INDEX ix_audit_entity       ON audit_log(entity_type, entity_id);

-- =====================================================================
-- VIEWS — everything below is calculated, never typed in
-- =====================================================================

-- Current (non-ended) lease per unit with its primary tenant.
CREATE VIEW v_current_leases AS
SELECT l.*, u.code AS unit_code, p.code AS property_code,
       pe.id AS tenant_id, COALESCE(pe.display_name, pe.full_name) AS tenant_name
FROM leases l
JOIN units u        ON u.id = l.unit_id
JOIN properties p   ON p.id = u.property_id
LEFT JOIN lease_tenants lt ON lt.lease_id = l.id AND lt.is_primary = 1
LEFT JOIN people pe        ON pe.id = lt.person_id
WHERE l.status IN ('pending','active','month_to_month');

-- Balance per lease = charges - payments.
CREATE VIEW v_lease_balance AS
SELECT l.id AS lease_id,
       COALESCE((SELECT SUM(amount_c) FROM charges  c WHERE c.lease_id = l.id AND c.voided = 0),0) AS charged_c,
       COALESCE((SELECT SUM(amount_c) FROM payments y WHERE y.lease_id = l.id AND y.voided = 0),0) AS paid_c,
       COALESCE((SELECT SUM(amount_c) FROM charges  c WHERE c.lease_id = l.id AND c.voided = 0),0)
     - COALESCE((SELECT SUM(amount_c) FROM payments y WHERE y.lease_id = l.id AND y.voided = 0),0) AS balance_c
FROM leases l;

-- Deposit status per lease. Outstanding is shown until a 'received' event is logged.
CREATE VIEW v_deposit_status AS
SELECT l.id AS lease_id,
       l.deposit_required_c,
       COALESCE(SUM(CASE WHEN d.kind='received'         THEN d.amount_c END),0) AS received_c,
       COALESCE(SUM(CASE WHEN d.kind='applied_to_rent'  THEN d.amount_c END),0) AS applied_to_rent_c,
       COALESCE(SUM(CASE WHEN d.kind='returned'         THEN d.amount_c END),0) AS returned_c,
       COALESCE(SUM(CASE WHEN d.kind='kept_for_damages' THEN d.amount_c END),0) AS kept_c,
       COALESCE(SUM(CASE WHEN d.kind='forfeited'        THEN d.amount_c END),0) AS forfeited_c,
       COALESCE(SUM(CASE WHEN d.kind='received' THEN d.amount_c ELSE -d.amount_c END),0) AS held_refundable_c,
       CASE WHEN l.deposit_required_c IS NULL THEN NULL
            ELSE l.deposit_required_c - COALESCE(SUM(CASE WHEN d.kind='received' THEN d.amount_c END),0)
       END AS outstanding_c
FROM leases l
LEFT JOIN deposit_events d ON d.lease_id = l.id AND d.voided = 0
GROUP BY l.id;

-- Rent roll: every active unit, who is in it, rent, balance, deposit status.
CREATE VIEW v_rent_roll AS
SELECT o.code AS owner_code, p.code AS property_code, p.name AS property_name,
       u.id AS unit_id, u.code AS unit_code, u.unit_type,
       cl.id AS lease_id, cl.tenant_name, cl.status AS lease_status,
       cl.start_date, cl.first_term_end,
       COALESCE(cl.monthly_rent_c, u.asking_rent_c) AS rent_c,
       CASE WHEN cl.id IS NULL THEN 'vacant'
            WHEN cl.status = 'pending' THEN 'pending'
            ELSE 'occupied' END AS occupancy,
       CASE WHEN cl.id IS NOT NULL AND cl.monthly_rent_c IS NULL THEN 1 ELSE 0 END AS rent_unknown,
       COALESCE(b.balance_c,0) AS balance_c,
       ds.deposit_required_c, ds.received_c AS deposit_received_c, ds.outstanding_c AS deposit_outstanding_c
FROM units u
JOIN properties p ON p.id = u.property_id
JOIN owners o     ON o.id = p.owner_id
LEFT JOIN v_current_leases cl ON cl.unit_id = u.id
LEFT JOIN v_lease_balance b   ON b.lease_id = cl.id
LEFT JOIN v_deposit_status ds ON ds.lease_id = cl.id
WHERE u.active = 1;

-- Name lookup for the bot: 'Jordan's room', 'ELM-1', 'Elm 1', '48' all resolve.
CREATE VIEW v_unit_lookup AS
SELECT u.id AS unit_id, u.code AS label, 'code' AS how FROM units u WHERE u.active = 1
UNION ALL
SELECT u.id, u.friendly_name, 'friendly_name' FROM units u WHERE u.active = 1 AND u.friendly_name IS NOT NULL
UNION ALL
SELECT a.entity_id, a.alias, 'alias' FROM aliases a WHERE a.entity_type = 'unit'
UNION ALL
SELECT cl.unit_id, cl.tenant_name, 'current_tenant' FROM v_current_leases cl WHERE cl.tenant_name IS NOT NULL;

CREATE VIEW v_property_lookup AS
SELECT id AS property_id, code AS label, 'code' AS how FROM properties
UNION ALL SELECT id, name, 'name' FROM properties
UNION ALL SELECT entity_id, alias, 'alias' FROM aliases WHERE entity_type = 'property';

-- Cash each person is holding: cash collected - cash spent - cash handed off.
CREATE VIEW v_cash_on_hand AS
SELECT s.id AS source_id, s.code, s.name,
       COALESCE((SELECT SUM(amount_c) FROM payments     WHERE source_id = s.id AND voided = 0),0)
     + COALESCE((SELECT SUM(amount_c) FROM other_income WHERE source_id = s.id AND voided = 0),0)
     + COALESCE((SELECT SUM(amount_c) FROM deposit_events WHERE source_id = s.id AND kind='received' AND voided = 0),0)
     + COALESCE((SELECT SUM(amount_c) FROM transfers    WHERE to_id     = s.id AND voided = 0),0)
     - COALESCE((SELECT SUM(amount_c) FROM transfers    WHERE from_id   = s.id AND voided = 0),0)
     - COALESCE((SELECT SUM(amount_c) FROM expenses     WHERE paid_with_id = s.id AND voided = 0),0)
       AS on_hand_c
FROM payment_sources s
WHERE s.kind = 'cash';

-- What the PAYER has paid out of pocket vs. what has been reimbursed.
CREATE VIEW v_payer_balance AS
SELECT s.id AS source_id,
       COALESCE((SELECT SUM(amount_c) FROM expenses WHERE paid_with_id = s.id AND voided = 0),0)
     + COALESCE((SELECT SUM(principal_c+interest_c+escrow_tax_c+escrow_ins_c+other_c)
                 FROM mortgage_payments WHERE paid_with_id = s.id AND voided = 0),0) AS paid_out_c,
       COALESCE((SELECT SUM(amount_c) FROM transfers WHERE to_id = s.id AND voided = 0),0) AS reimbursed_c,
       COALESCE((SELECT SUM(amount_c) FROM expenses WHERE paid_with_id = s.id AND voided = 0),0)
     + COALESCE((SELECT SUM(principal_c+interest_c+escrow_tax_c+escrow_ins_c+other_c)
                 FROM mortgage_payments WHERE paid_with_id = s.id AND voided = 0),0)
     - COALESCE((SELECT SUM(amount_c) FROM transfers WHERE to_id = s.id AND voided = 0),0) AS owed_to_payer_c
FROM payment_sources s WHERE s.code = 'PAYER';

-- Expense lines per property with the rental-use % applied .
CREATE VIEW v_expense_lines AS
SELECT e.id AS expense_id, e.expense_date, substr(e.expense_date,1,4) AS tax_year,
       p.id AS property_id, p.code AS property_code, o.code AS owner_code,
       c.code AS category_code, c.schedule_e_line, c.deductible, e.is_improvement,
       s.amount_c AS gross_c,
       CAST(ROUND(s.amount_c * p.rental_use_pct) AS INTEGER) AS rental_share_c,
       e.description, e.receipt_status
FROM expenses e
JOIN expense_splits s ON s.expense_id = e.id
JOIN properties p     ON p.id = s.property_id
JOIN owners o         ON o.id = p.owner_id
JOIN categories c     ON c.id = e.category_id
WHERE e.voided = 0;

-- Rental income lines (rent, applied deposits, late fees paid, other income, kept deposits).
CREATE VIEW v_income_lines AS
SELECT y.received_date AS income_date, substr(y.received_date,1,4) AS tax_year,
       p.code AS property_code, o.code AS owner_code, 'rent' AS kind, y.amount_c
FROM payments y JOIN leases l ON l.id = y.lease_id JOIN units u ON u.id = l.unit_id
JOIN properties p ON p.id = u.property_id JOIN owners o ON o.id = p.owner_id
WHERE y.voided = 0
UNION ALL
SELECT oi.received_date, substr(oi.received_date,1,4), p.code, o.code, oi.kind, oi.amount_c
FROM other_income oi JOIN properties p ON p.id = oi.property_id JOIN owners o ON o.id = p.owner_id
WHERE oi.voided = 0
UNION ALL
SELECT d.event_date, substr(d.event_date,1,4), p.code, o.code, d.kind, d.amount_c
FROM deposit_events d JOIN leases l ON l.id = d.lease_id JOIN units u ON u.id = l.unit_id
JOIN properties p ON p.id = u.property_id JOIN owners o ON o.id = p.owner_id
WHERE d.voided = 0 AND d.kind IN ('kept_for_damages','forfeited');
-- Note: 'applied_to_rent' is counted through the payment it creates (method 'deposit_applied').

-- Expenses still missing a receipt.
CREATE VIEW v_missing_receipts AS
SELECT e.id, e.expense_date, e.amount_c, e.description, pe.full_name AS logged_by
FROM expenses e LEFT JOIN people pe ON pe.id = e.logged_by
WHERE e.voided = 0 AND e.receipt_status = 'missing';
-- Tables the Telegram bot uses to run (not bookkeeping data).

CREATE TABLE IF NOT EXISTS bot_config (
  key    TEXT PRIMARY KEY,
  value  TEXT
);

-- Telegram can resend the same update; this stops double-logging.
CREATE TABLE IF NOT EXISTS processed_updates (
  update_id  INTEGER PRIMARY KEY,
  at         TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Proposed entries waiting for a ✅ tap.
CREATE TABLE IF NOT EXISTS pending_actions (
  id          INTEGER PRIMARY KEY,
  chat_id     TEXT NOT NULL,
  person_id   INTEGER REFERENCES people(id),
  payload     TEXT NOT NULL,          -- JSON list of validated operations
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','saved','cancelled','failed')),
  result      TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Recent conversation, so the bot can follow up on its own questions.
CREATE TABLE IF NOT EXISTS chat_log (
  id         INTEGER PRIMARY KEY,
  chat_id    TEXT NOT NULL,
  speaker    TEXT NOT NULL,
  text       TEXT NOT NULL,
  at         TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_chat_log ON chat_log(chat_id, id);
-- Tenant contact details, emergency contacts, ID/document kinds,
-- property work log, and recurring reminders.

-- Tenant contact details (phone and email already exist on people)
ALTER TABLE people ADD COLUMN alt_phone TEXT;
ALTER TABLE people ADD COLUMN mailing_address TEXT;
ALTER TABLE people ADD COLUMN preferred_contact TEXT;

CREATE TABLE emergency_contacts (
  id            INTEGER PRIMARY KEY,
  person_id     INTEGER NOT NULL REFERENCES people(id),
  name          TEXT NOT NULL,
  relationship  TEXT,
  phone         TEXT,
  email         TEXT,
  notes         TEXT,
  created_by    INTEGER REFERENCES people(id),
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ix_emergency_person ON emergency_contacts(person_id);

-- Any file attached to any record. The file itself lives in object storage (KV).
CREATE TABLE documents (
  id           INTEGER PRIMARY KEY,
  entity_type  TEXT NOT NULL,
  entity_id    INTEGER NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('lease','receipt','closing_statement','w9','form_1098','insurance','invoice','photo',
                                             'id_document','application','work_photo','other')),
  storage_key  TEXT NOT NULL,
  filename     TEXT,
  mime_type    TEXT,
  description  TEXT,
  uploaded_by  INTEGER REFERENCES people(id),
  uploaded_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ix_docs_entity ON documents(entity_type, entity_id);

-- Recurring (or one-time) reminders, e.g. "change HVAC filters every 3 months".
CREATE TABLE reminders (
  id           INTEGER PRIMARY KEY,
  title        TEXT NOT NULL,
  details      TEXT,
  property_id  INTEGER REFERENCES properties(id),   -- NULL = not tied to one property
  unit_id      INTEGER REFERENCES units(id),
  every_n      INTEGER,                             -- NULL = one-time
  every_unit   TEXT CHECK (every_unit IN ('day','week','month','year')),
  next_due     TEXT NOT NULL,                       -- YYYY-MM-DD
  last_done    TEXT,
  active       INTEGER NOT NULL DEFAULT 1,
  created_by   INTEGER REFERENCES people(id),
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ix_reminders_due ON reminders(active, next_due);

-- Work done on a property: AC service, plumbing, inspections, filter changes.
CREATE TABLE work_log (
  id           INTEGER PRIMARY KEY,
  property_id  INTEGER NOT NULL REFERENCES properties(id),
  unit_id      INTEGER REFERENCES units(id),
  work_date    TEXT NOT NULL,
  category     TEXT NOT NULL CHECK (category IN ('hvac','plumbing','electrical','appliance','roof','pest','cleaning',
                                                 'landscaping','inspection','painting','flooring','general','other')),
  description  TEXT NOT NULL,
  vendor_id    INTEGER REFERENCES people(id),
  cost_c       INTEGER,
  expense_id   INTEGER REFERENCES expenses(id),
  reminder_id  INTEGER REFERENCES reminders(id),
  voided       INTEGER NOT NULL DEFAULT 0,
  logged_by    INTEGER REFERENCES people(id),
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ix_work_property ON work_log(property_id, work_date);

-- Web dashboard sign-in and property financials.

CREATE TABLE login_tokens (
  token_hash  TEXT PRIMARY KEY,
  person_id   INTEGER NOT NULL REFERENCES people(id),
  expires_at  TEXT NOT NULL,
  used_at     TEXT
);

CREATE TABLE sessions (
  token_hash   TEXT PRIMARY KEY,
  person_id    INTEGER NOT NULL REFERENCES people(id),
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at   TEXT NOT NULL,
  last_seen_at TEXT
);

-- Numbers the investment metrics need. Entered on each property's page.
CREATE TABLE property_financials (
  property_id          INTEGER PRIMARY KEY REFERENCES properties(id),
  conservative_value_c INTEGER,   -- what it would sell or cash-out refi for
  value_as_of          TEXT,
  purchase_price_c     INTEGER,
  purchase_date        TEXT,
  cash_invested_c      INTEGER,   -- down payment + closing costs + rehab
  depreciable_basis_c  INTEGER,   -- building value (not land) + improvements
  loan_balance_c       INTEGER,
  monthly_pi_c         INTEGER,   -- monthly principal + interest
  interest_rate        REAL,      -- e.g. 6.5 for 6.5%
  lender               TEXT,
  notes                TEXT,
  updated_by           INTEGER REFERENCES people(id),
  updated_at           TEXT
);

-- Multi-page uploads (Telegram albums) and replacing outdated proposals.

-- Each file of a multi-photo / multi-file message, collected before the bot reads them together.
CREATE TABLE media_group_items (
  id          INTEGER PRIMARY KEY,
  group_id    TEXT NOT NULL,
  chat_id     TEXT NOT NULL,
  person_id   INTEGER REFERENCES people(id),
  message_id  INTEGER,
  file_key    TEXT NOT NULL,
  mime_type   TEXT,
  filename    TEXT,
  caption     TEXT,
  at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ix_media_group ON media_group_items(group_id);

-- Which Telegram message shows a proposal, so a newer proposal can retire it.
ALTER TABLE pending_actions ADD COLUMN message_id INTEGER;


INSERT INTO schema_version(version, note) VALUES (6, 'Full schema');
