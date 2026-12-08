-- Expense categories, mapped to US Schedule E lines. Change them if you file elsewhere.
INSERT INTO categories (code, name, schedule_e_line, deductible) VALUES
  ('ADVERTISING', 'Advertising', '5', 1),
  ('AUTO', 'Auto and travel', '6', 1),
  ('CLEANING', 'Cleaning and maintenance', '7', 1),
  ('COMMISSIONS', 'Commissions', '8', 1),
  ('INSURANCE', 'Insurance', '9', 1),
  ('PROFESSIONAL', 'Legal and other professional fees', '10', 1),
  ('MANAGEMENT', 'Management fees', '11', 1),
  ('MORTGAGE_INT', 'Mortgage interest', '12', 1),
  ('OTHER_INT', 'Other interest', '13', 1),
  ('REPAIRS', 'Repairs', '14', 1),
  ('SUPPLIES', 'Supplies', '15', 1),
  ('TAXES', 'Taxes', '16', 1),
  ('UTILITIES', 'Utilities', '17', 1),
  ('OTHER', 'Other', '19', 1),
  ('IMPROVEMENT', 'Capital improvement', NULL, 0),
  ('PRINCIPAL', 'Mortgage principal', NULL, 0),
  ('PERSONAL', 'Personal (not rental)', NULL, 0);
