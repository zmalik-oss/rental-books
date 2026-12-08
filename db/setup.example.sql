-- Copy to db/setup.sql (git-ignored) and replace every value in CAPITALS with your own.
-- Add or remove rows as needed. Tenants and leases are added later by messaging the bot.

-- Who owns the properties. Each owner gets separate totals. kind: individual, individuals or llc.
INSERT INTO owners (id, code, name, kind) VALUES
  (1, 'OWNER-A', 'OWNER NAME', 'individual');

-- Who uses the bot. Roles: admin (everything), editor (log entries), viewer (ask questions).
INSERT INTO people (id, full_name, display_name, is_user, user_role) VALUES
  (1, 'FIRST PERSON', 'FIRST', 1, 'admin'),
  (2, 'SECOND PERSON', 'SECOND', 1, 'editor');

-- Where money sits. Leave owner_id NULL for a shared bank account, or set it for an owner's own account.
-- Give each person who collects cash a 'cash' row. PAYER is for someone who pays bills with their own money.
INSERT INTO payment_sources (code, name, kind, holder_id, owner_id) VALUES
  ('BANK', 'SHARED BANK ACCOUNT', 'bank', NULL, NULL),
  ('CARD', 'CREDIT CARD', 'credit_card', NULL, NULL),
  ('CASH-FIRST', 'Cash held by FIRST', 'cash', 1, NULL),
  ('CASH-SECOND', 'Cash held by SECOND', 'cash', 2, NULL),
  ('PAYER', 'Paid by SECOND (own money)', 'person', 2, NULL);

-- rented_as: by_room or whole_house. utilities_paid_by: owners or tenant.
-- rental_use_pct: 1.0, or less if the owner lives in part of the house.
INSERT INTO properties (id, code, name, owner_id, rented_as, utilities_paid_by, rental_use_pct) VALUES
  (1, 'AAA', 'FIRST PROPERTY', 1, 'by_room', 'owners', 1.0),
  (2, 'BBB', 'SECOND PROPERTY', 1, 'whole_house', 'tenant', 1.0);

-- One row per room, or one row for a whole house. Asking rent is in cents.
INSERT INTO units (code, property_id, unit_type, asking_rent_c) VALUES
  ('AAA-1', 1, 'room', 0),
  ('AAA-2', 1, 'room', 0),
  ('BBB', 2, 'whole_house', 0);
