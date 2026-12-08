// JSON API behind the web dashboard. Every route requires a signed-in user.
import { today } from "../util.js";

const json = (data, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const bad = (msg, status = 400) => json({ error: msg }, status);

const OPEX_EXCLUDE = "('MORTGAGE_INT','OTHER_INT','PRINCIPAL','IMPROVEMENT','PERSONAL')";

function addMonths(dateStr, n) {
  const d = new Date(dateStr + "T12:00:00Z");
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}
function monthsBetween(a, b) { // inclusive month count between two YYYY-MM-DD dates
  return (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + (Number(b.slice(5, 7)) - Number(a.slice(5, 7))) + 1;
}

function range(period, t) {
  if (period === "month") return { from: t.slice(0, 8) + "01", to: t, label: "This month" };
  if (period === "t12") return { from: addMonths(t.slice(0, 8) + "01", -11), to: t, label: "Last 12 months" };
  return { from: t.slice(0, 5) + "01-01", to: t, label: "Year to date" };
}

export async function handleApi(env, request, url, user) {
  const db = env.DB;
  const all = (sql, ...b) => db.prepare(sql).bind(...b).all().then((r) => r.results);
  const one = (sql, ...b) => db.prepare(sql).bind(...b).first();
  const path = url.pathname.replace(/^\/api/, "");
  const owners = await all("SELECT code, name FROM owners ORDER BY id");
  const owner = owners.some((o) => o.code === url.searchParams.get("owner")) ? url.searchParams.get("owner") : "all";
  const t = today();

  if (path === "/me") return json({ name: user.display_name, role: user.user_role, today: t, owners });

  // ------------------------------------------------------------------ dashboard
  if (path === "/dashboard") {
    const period = ["month", "ytd", "t12"].includes(url.searchParams.get("period")) ? url.searchParams.get("period") : "ytd";
    const r = range(period, t);
    const ytd = range("ytd", t);
    const props = await all(
      `SELECT p.id, p.code, p.name, p.rental_use_pct, o.code AS owner_code, o.name AS owner_name, f.*
         FROM properties p JOIN owners o ON o.id = p.owner_id LEFT JOIN property_financials f ON f.property_id = p.id
        WHERE p.status = 'active' AND (? = 'all' OR o.code = ?) ORDER BY p.id`, owner, owner);
    const codes = props.map((p) => p.code);
    const inList = codes.length ? codes.map(() => "?").join(",") : "''";

    const sumBy = async (sql, ...b) => {
      const rows = await all(sql, ...b);
      return Object.fromEntries(rows.map((x) => [x.k, x]));
    };
    const incomeIn = (from, to) => sumBy(
      `SELECT property_code AS k, SUM(amount_c) AS c FROM v_income_lines WHERE income_date BETWEEN ? AND ? AND property_code IN (${inList}) GROUP BY property_code`, from, to, ...codes);
    const expIn = (from, to) => sumBy(
      `SELECT property_code AS k,
              SUM(CASE WHEN deductible = 1 AND is_improvement = 0 AND category_code NOT IN ${OPEX_EXCLUDE} THEN gross_c ELSE 0 END) AS opex,
              SUM(CASE WHEN deductible = 1 AND is_improvement = 0 AND category_code NOT IN ${OPEX_EXCLUDE} THEN rental_share_c ELSE 0 END) AS opex_tax,
              SUM(CASE WHEN category_code = 'MORTGAGE_INT' THEN gross_c ELSE 0 END) AS interest,
              SUM(CASE WHEN category_code = 'PRINCIPAL' THEN gross_c ELSE 0 END) AS principal,
              COUNT(*) AS n
         FROM v_expense_lines WHERE expense_date BETWEEN ? AND ? AND property_code IN (${inList}) GROUP BY property_code`, from, to, ...codes);
    const mortIn = (from, to) => sumBy(
      `SELECT p.code AS k, SUM(mp.interest_c) AS interest, SUM(mp.principal_c) AS principal, SUM(mp.escrow_tax_c + mp.escrow_ins_c + mp.other_c) AS escrow
         FROM mortgage_payments mp JOIN mortgages m ON m.id = mp.mortgage_id JOIN properties p ON p.id = m.property_id
        WHERE mp.voided = 0 AND mp.paid_date BETWEEN ? AND ? AND p.code IN (${inList}) GROUP BY p.code`, from, to, ...codes);
    const billedMonths = (from, to) => sumBy(
      `SELECT pr.code AS k, COUNT(DISTINCT c.period) AS m FROM charges c JOIN leases l ON l.id = c.lease_id JOIN units u ON u.id = l.unit_id
         JOIN properties pr ON pr.id = u.property_id WHERE c.voided = 0 AND c.kind = 'rent' AND c.due_date BETWEEN ? AND ? AND pr.code IN (${inList}) GROUP BY pr.code`, from, to, ...codes);

    const [inc, exp, mort, months, incY, expY, mortY, monthsY] = await Promise.all([
      incomeIn(r.from, r.to), expIn(r.from, r.to), mortIn(r.from, r.to), billedMonths(r.from, r.to),
      incomeIn(ytd.from, ytd.to), expIn(ytd.from, ytd.to), mortIn(ytd.from, ytd.to), billedMonths(ytd.from, ytd.to),
    ]);

    // Per-property figures for a period. Mortgage: logged payments if any, else the monthly payment on file × months.
    const figures = (p, I, E, M, MO) => {
      const e = E[p.code] || {}, m = M[p.code] || {};
      const income = (I[p.code] || {}).c || 0;
      const nMonths = (MO[p.code] || {}).m || 0;
      const opex = (e.opex || 0) + (m.escrow || 0);
      const opexTax = (e.opex_tax || 0) + Math.round((m.escrow || 0) * p.rental_use_pct);
      let interest = (e.interest || 0) + (m.interest || 0);
      let principal = (e.principal || 0) + (m.principal || 0);
      let debtEstimated = false;
      if (!interest && !principal && p.monthly_pi_c && nMonths) {
        // No mortgage payments logged yet: estimate from the monthly payment on file.
        const pi = p.monthly_pi_c * nMonths;
        const rate = (p.interest_rate || 0) / 100 / 12;
        interest = p.loan_balance_c && rate ? Math.min(pi, Math.round(p.loan_balance_c * rate * nMonths)) : 0;
        principal = pi - interest;
        debtEstimated = true;
      }
      const debt = interest + principal;
      const depreciation = p.depreciable_basis_c ? Math.round((p.depreciable_basis_c / 27.5 / 12) * nMonths * p.rental_use_pct) : null;
      return {
        income, opex, opexTax, interest, principal, debt, debtEstimated, depreciation, months: nMonths,
        hasExpenses: Boolean(e.n || m.interest || m.principal),
        noi: income - opex,
        taxNet: income - opexTax - Math.round(interest * p.rental_use_pct) - (depreciation || 0),
      };
    };
    const per = props.map((p) => ({ p, f: figures(p, inc, exp, mort, months), y: figures(p, incY, expY, mortY, monthsY) }));
    const tot = (key, which = "f") => per.reduce((x, r) => x + (r[which][key] || 0), 0);
    // Expenses count as loaded only when every earning property has some this year.
    const earning = per.filter((r) => r.y.income > 0);
    const expensesCoverage = { loaded: earning.filter((r) => r.y.hasExpenses).length, total: earning.length };
    const expensesLoaded = expensesCoverage.total > 0 && expensesCoverage.loaded === expensesCoverage.total;
    const debtKnown = per.filter((r) => r.f.debt > 0).length;
    // A property's mortgage is "known" if payments are logged or its monthly payment / zero loan is on file.
    const debtCoverage = { known: per.filter((r) => r.y.debt > 0 || r.p.monthly_pi_c != null || r.p.loan_balance_c === 0).length, total: per.length };

    // Operations (live)
    const roll = await all(`SELECT * FROM v_rent_roll WHERE (? = 'all' OR owner_code = ?)`, owner, owner);
    const occupied = roll.filter((x) => x.occupancy === "occupied");
    const vacant = roll.filter((x) => x.occupancy === "vacant");
    const rentRoll = occupied.reduce((x, y) => x + (y.rent_c || 0), 0);
    const vacancyCost = vacant.reduce((x, y) => x + (y.rent_c || 0), 0);
    const curPeriod = t.slice(0, 7);
    const coll = await one(
      `SELECT SUM(b.billed) AS billed, SUM(MIN(b.billed, b.paid)) AS paid FROM (
         SELECT l.id, (SELECT COALESCE(SUM(amount_c),0) FROM charges c WHERE c.lease_id = l.id AND c.voided = 0 AND c.period = ? AND c.kind IN ('rent','late_fee')) AS billed,
                (SELECT COALESCE(SUM(amount_c),0) FROM payments y WHERE y.lease_id = l.id AND y.voided = 0 AND substr(y.received_date,1,7) = ?) AS paid
           FROM leases l JOIN units u ON u.id = l.unit_id JOIN properties p ON p.id = u.property_id JOIN owners o ON o.id = p.owner_id
          WHERE l.status IN ('active','month_to_month') AND (? = 'all' OR o.code = ?)) b WHERE b.billed > 0`, curPeriod, curPeriod, owner, owner);
    const owedRows = await all(
      `SELECT l.id AS lease_id, b.balance_c, l.status, u.code AS unit_code, p.code AS property_code, pe.id AS person_id,
              COALESCE(pe.display_name, pe.full_name) AS tenant
         FROM leases l JOIN v_lease_balance b ON b.lease_id = l.id JOIN units u ON u.id = l.unit_id JOIN properties p ON p.id = u.property_id
         JOIN owners o ON o.id = p.owner_id LEFT JOIN lease_tenants lt ON lt.lease_id = l.id AND lt.is_primary = 1 LEFT JOIN people pe ON pe.id = lt.person_id
        WHERE b.balance_c > 0 AND l.status != 'void' AND (? = 'all' OR o.code = ?) ORDER BY b.balance_c DESC`, owner, owner);

    // Investment metrics, annualized from year-to-date
    const ann = per.map(({ p, y }) => {
      const k = y.months ? 12 / y.months : 0;
      return { p, income: y.income * k, opex: y.opex * k, debt: y.debt * k, noi: (y.income - y.opex) * k, months: y.months };
    });
    const withVal = ann.filter((a) => a.p.conservative_value_c);
    const withCash = ann.filter((a) => a.p.cash_invested_c);
    const withDebt = ann.filter((a) => a.debt > 0);
    const sumA = (arr, f) => arr.reduce((x, a) => x + f(a), 0);
    const gpr = (rentRoll + vacancyCost) * 12;
    const valueTotal = sumA(withVal, (a) => a.p.conservative_value_c);
    const loanTotal = sumA(withVal, (a) => a.p.loan_balance_c || 0);
    const invest = {
      propertiesWithValue: withVal.length, propertiesTotal: props.length,
      capRate: withVal.length ? sumA(withVal, (a) => a.noi) / valueTotal : null,
      cashOnCash: withCash.length ? sumA(withCash, (a) => a.noi - a.debt) / sumA(withCash, (a) => a.p.cash_invested_c) : null,
      dscr: withDebt.length ? sumA(withDebt, (a) => a.noi) / sumA(withDebt, (a) => a.debt) : null,
      expenseRatio: expensesLoaded ? sumA(ann, (a) => a.opex) / Math.max(1, sumA(ann, (a) => a.income)) : null,
      equity: withVal.length ? valueTotal - loanTotal : null,
      ltv: withVal.length && valueTotal ? loanTotal / valueTotal : null,
      breakEven: expensesLoaded && gpr ? (sumA(ann, (a) => a.opex) + sumA(ann, (a) => a.debt)) / gpr : null,
      grm: withVal.length && gpr ? valueTotal / gpr : null,
      value: withVal.length ? valueTotal : null,
      projectedRent: rentRoll * 12,
    };

    // Monthly chart: Jan..current month
    const chart = [];
    for (let m = 1; m <= Number(t.slice(5, 7)); m++) {
      const per_ = `${t.slice(0, 4)}-${String(m).padStart(2, "0")}`;
      chart.push({ period: per_, income: 0, out: 0 });
    }
    const ci = await all(`SELECT substr(income_date,1,7) AS m, SUM(amount_c) AS c FROM v_income_lines WHERE tax_year = ? AND property_code IN (${inList}) GROUP BY m`, t.slice(0, 4), ...codes);
    const ce = await all(`SELECT substr(expense_date,1,7) AS m, SUM(CASE WHEN is_improvement = 0 THEN gross_c ELSE 0 END) AS c FROM v_expense_lines WHERE tax_year = ? AND property_code IN (${inList}) GROUP BY m`, t.slice(0, 4), ...codes);
    const cm = await all(`SELECT substr(mp.paid_date,1,7) AS m, SUM(mp.principal_c + mp.interest_c + mp.escrow_tax_c + mp.escrow_ins_c + mp.other_c) AS c
                            FROM mortgage_payments mp JOIN mortgages mo ON mo.id = mp.mortgage_id JOIN properties p ON p.id = mo.property_id
                           WHERE mp.voided = 0 AND substr(mp.paid_date,1,4) = ? AND p.code IN (${inList}) GROUP BY m`, t.slice(0, 4), ...codes);
    for (const c of chart) {
      c.income = (ci.find((x) => x.m === c.period) || {}).c || 0;
      c.out = ((ce.find((x) => x.m === c.period) || {}).c || 0) + ((cm.find((x) => x.m === c.period) || {}).c || 0);
    }

    // Alerts
    const unpaidThisMonth = await all(
      `SELECT u.code AS unit_code, COALESCE(pe.display_name, pe.full_name) AS tenant, pe.id AS person_id, b.balance_c
         FROM leases l JOIN v_lease_balance b ON b.lease_id = l.id JOIN units u ON u.id = l.unit_id JOIN properties p ON p.id = u.property_id
         JOIN owners o ON o.id = p.owner_id LEFT JOIN lease_tenants lt ON lt.lease_id = l.id AND lt.is_primary = 1 LEFT JOIN people pe ON pe.id = lt.person_id
        WHERE l.status IN ('active','month_to_month') AND b.balance_c > 0 AND (? = 'all' OR o.code = ?)
          AND EXISTS (SELECT 1 FROM charges c WHERE c.lease_id = l.id AND c.period = ? AND c.kind = 'rent' AND c.voided = 0)
        ORDER BY b.balance_c DESC`, owner, owner, curPeriod);
    const deposits = roll.filter((x) => x.deposit_outstanding_c > 0);
    const reminders = await all(
      `SELECT r.id, r.title, r.next_due, p.code FROM reminders r LEFT JOIN properties p ON p.id = r.property_id LEFT JOIN owners o ON o.id = p.owner_id
        WHERE r.active = 1 AND r.next_due <= date(?, '+7 days') AND (? = 'all' OR o.code = ? OR r.property_id IS NULL) ORDER BY r.next_due`, t, owner, owner);
    const missing = await one(`SELECT COUNT(DISTINCT e.id) AS n FROM expenses e JOIN expense_splits s ON s.expense_id = e.id JOIN properties p ON p.id = s.property_id
                                 JOIN owners o ON o.id = p.owner_id WHERE e.voided = 0 AND e.receipt_status = 'missing' AND (? = 'all' OR o.code = ?)`, owner, owner);

    return json({
      owner, period, range: r, today: t, expensesLoaded, expensesCoverage, debtKnown, debtCoverage,
      profit: {
        income: tot("income"), opex: tot("opex"), noi: tot("noi"), debt: tot("debt"),
        debtEstimated: per.some((x) => x.f.debtEstimated), cashFlow: tot("noi") - tot("debt"),
        taxNet: tot("taxNet"), depreciationMissing: per.some((x) => x.f.months && x.f.depreciation == null),
      },
      ops: {
        rooms: roll.length, occupied: occupied.length, vacant: vacant.length, vacancyCost,
        billedThisMonth: (coll && coll.billed) || 0, paidThisMonth: (coll && coll.paid) || 0,
        owed: owedRows.reduce((x, y) => x + y.balance_c, 0), avgRent: occupied.length ? rentRoll / occupied.length : 0, rentRoll,
      },
      invest, chart,
      properties: per.map(({ p, y }) => {
        const a = ann.find((x) => x.p.code === p.code);
        const rr = roll.filter((x) => x.property_code === p.code);
        return {
          code: p.code, name: p.name, owner: p.owner_name, rooms: rr.length, occupied: rr.filter((x) => x.occupancy === "occupied").length,
          rentRoll: rr.filter((x) => x.occupancy === "occupied").reduce((s, x) => s + (x.rent_c || 0), 0),
          incomeYtd: y.income, opexYtd: y.opex, noiYtd: y.noi, hasExpenses: y.hasExpenses,
          capRate: p.conservative_value_c && a.months ? a.noi / p.conservative_value_c : null,
          dscr: a.debt > 0 ? a.noi / a.debt : null,
          owed: owedRows.filter((x) => x.property_code === p.code).reduce((s, x) => s + x.balance_c, 0),
          rentalUse: p.rental_use_pct,
          fullCostMonthly: y.months ? Math.round((y.opex + y.debt) / y.months) : null,
        };
      }),
      alerts: {
        unpaid: unpaidThisMonth, deposits: deposits.map((d) => ({ unit_code: d.unit_code, tenant: d.tenant_name, amount: d.deposit_outstanding_c })),
        vacant: vacant.map((v) => ({ unit_code: v.unit_code, asking: v.rent_c })),
        former: owedRows.filter((x) => x.status === "ended"), reminders, missingReceipts: (missing && missing.n) || 0,
      },
    });
  }

  // ------------------------------------------------------------------ properties
  if (path === "/properties") {
    const rows = await all(
      `SELECT p.code, p.name, o.name AS owner, p.rented_as, p.utilities_paid_by, p.rental_use_pct,
              (SELECT COUNT(*) FROM v_rent_roll r WHERE r.property_code = p.code) AS rooms,
              (SELECT COUNT(*) FROM v_rent_roll r WHERE r.property_code = p.code AND r.occupancy = 'occupied') AS occupied,
              (SELECT COALESCE(SUM(rent_c),0) FROM v_rent_roll r WHERE r.property_code = p.code AND r.occupancy = 'occupied') AS rent_roll,
              (SELECT COALESCE(SUM(balance_c),0) FROM v_rent_roll r WHERE r.property_code = p.code AND r.balance_c > 0) AS owed,
              f.conservative_value_c, f.loan_balance_c
         FROM properties p JOIN owners o ON o.id = p.owner_id LEFT JOIN property_financials f ON f.property_id = p.id
        WHERE p.status = 'active' AND (? = 'all' OR o.code = ?) ORDER BY p.id`, owner, owner);
    return json({ properties: rows });
  }

  let m;
  if ((m = path.match(/^\/property\/([A-Za-z0-9-]+)$/))) {
    const p = await one(`SELECT p.*, o.name AS owner FROM properties p JOIN owners o ON o.id = p.owner_id WHERE p.code = ?`, m[1]);
    if (!p) return bad("Not found", 404);
    const fin = (await one("SELECT * FROM property_financials WHERE property_id = ?", p.id)) || {};
    const rooms = await all(`SELECT * FROM v_rent_roll WHERE property_code = ? ORDER BY unit_code`, p.code);
    const history = await all(
      `SELECT l.id, u.code AS unit_code, COALESCE(pe.display_name, pe.full_name) AS tenant, pe.id AS person_id, l.start_date, l.end_date, l.status, l.monthly_rent_c
         FROM leases l JOIN units u ON u.id = l.unit_id LEFT JOIN lease_tenants lt ON lt.lease_id = l.id AND lt.is_primary = 1 LEFT JOIN people pe ON pe.id = lt.person_id
        WHERE u.property_id = ? AND l.status != 'void' ORDER BY u.code, COALESCE(l.start_date, '0000')`, p.id);
    const months = await all(
      `SELECT m, SUM(i) AS income, SUM(e) AS expenses FROM (
         SELECT substr(income_date,1,7) AS m, amount_c AS i, 0 AS e FROM v_income_lines WHERE property_code = ? AND tax_year = ?
         UNION ALL SELECT substr(expense_date,1,7), 0, gross_c FROM v_expense_lines WHERE property_code = ? AND tax_year = ? AND is_improvement = 0)
        GROUP BY m ORDER BY m`, p.code, t.slice(0, 4), p.code, t.slice(0, 4));
    const work = await all(`SELECT w.*, COALESCE(v.display_name, v.full_name) AS vendor FROM work_log w LEFT JOIN people v ON v.id = w.vendor_id
                             WHERE w.property_id = ? AND w.voided = 0 ORDER BY w.work_date DESC LIMIT 50`, p.id);
    const reminders = await all(`SELECT * FROM reminders WHERE property_id = ? AND active = 1 ORDER BY next_due`, p.id);
    const expenses = await all(
      `SELECT e.id, e.expense_date, s.amount_c, e.description, c.name AS category, e.receipt_status, COALESCE(v.display_name, v.full_name) AS vendor
         FROM expense_splits s JOIN expenses e ON e.id = s.expense_id JOIN categories c ON c.id = e.category_id LEFT JOIN people v ON v.id = e.vendor_id
        WHERE s.property_id = ? AND e.voided = 0 ORDER BY e.expense_date DESC LIMIT 50`, p.id);
    return json({ property: p, financials: fin, rooms, history, months, work, reminders, expenses, canEdit: user.user_role === "admin" });
  }

  if ((m = path.match(/^\/property\/([A-Za-z0-9-]+)\/financials$/)) && request.method === "PUT") {
    if (user.user_role !== "admin") return bad("Only admins can change this.", 403);
    const p = await one("SELECT id FROM properties WHERE code = ?", m[1]);
    if (!p) return bad("Not found", 404);
    const b = await request.json().catch(() => ({}));
    const money = (k) => (b[k] === "" || b[k] == null ? null : Math.round(Number(String(b[k]).replace(/[$,\s]/g, "")) * 100));
    const fields = {
      conservative_value_c: money("conservative_value"), value_as_of: b.value_as_of || null,
      purchase_price_c: money("purchase_price"), purchase_date: b.purchase_date || null,
      cash_invested_c: money("cash_invested"), depreciable_basis_c: money("depreciable_basis"),
      loan_balance_c: money("loan_balance"), monthly_pi_c: money("monthly_pi"),
      interest_rate: b.interest_rate === "" || b.interest_rate == null ? null : Number(b.interest_rate),
      lender: b.lender || null, notes: b.notes || null,
    };
    for (const [k, v] of Object.entries(fields)) if (typeof v === "number" && (!isFinite(v) || v < 0)) return bad(`"${k}" isn't a valid number.`);
    const keys = Object.keys(fields);
    await db.prepare(
      `INSERT INTO property_financials(property_id, ${keys.join(", ")}, updated_by, updated_at) VALUES (?, ${keys.map(() => "?").join(", ")}, ?, datetime('now'))
       ON CONFLICT(property_id) DO UPDATE SET ${keys.map((k) => `${k} = excluded.${k}`).join(", ")}, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    ).bind(p.id, ...keys.map((k) => fields[k]), user.id).run();
    await db.prepare("INSERT INTO audit_log(actor_id, action, entity_type, entity_id, after_json, via) VALUES (?, 'update', 'property_financials', ?, ?, 'dashboard')")
      .bind(user.id, p.id, JSON.stringify(fields)).run();
    return json({ ok: true });
  }

  // ------------------------------------------------------------------ tenants
  if (path === "/tenants") {
    const rows = await all(
      `SELECT pe.id, COALESCE(pe.display_name, pe.full_name) AS name, pe.phone, pe.email, l.id AS lease_id, l.status, l.start_date, l.end_date,
              l.monthly_rent_c, u.code AS unit_code, p.code AS property_code, o.code AS owner_code, b.balance_c
         FROM people pe JOIN lease_tenants lt ON lt.person_id = pe.id JOIN leases l ON l.id = lt.lease_id JOIN units u ON u.id = l.unit_id
         JOIN properties p ON p.id = u.property_id JOIN owners o ON o.id = p.owner_id JOIN v_lease_balance b ON b.lease_id = l.id
        WHERE pe.is_tenant = 1 AND l.status != 'void' AND (? = 'all' OR o.code = ?)
        ORDER BY CASE WHEN l.status IN ('active','month_to_month','pending') THEN 0 ELSE 1 END, COALESCE(l.end_date, '9999') DESC`, owner, owner);
    const byPerson = new Map();
    for (const r of rows) {
      const cur = byPerson.get(r.id);
      if (!cur) byPerson.set(r.id, { ...r, total_balance_c: r.balance_c });
      else cur.total_balance_c += r.balance_c;
    }
    return json({ tenants: [...byPerson.values()] });
  }

  if ((m = path.match(/^\/tenant\/(\d+)$/))) {
    const id = Number(m[1]);
    const person = await one("SELECT * FROM people WHERE id = ? AND is_tenant = 1", id);
    if (!person) return bad("Not found", 404);
    const contacts = await all("SELECT * FROM emergency_contacts WHERE person_id = ?", id);
    const leases = await all(
      `SELECT l.*, u.code AS unit_code, p.code AS property_code, p.name AS property_name, b.balance_c, d.deposit_required_c AS dep_req, d.received_c AS dep_rec,
              d.applied_to_rent_c AS dep_applied, d.held_refundable_c AS dep_held, d.forfeited_c AS dep_forfeited, d.kept_c AS dep_kept
         FROM lease_tenants lt JOIN leases l ON l.id = lt.lease_id JOIN units u ON u.id = l.unit_id JOIN properties p ON p.id = u.property_id
         JOIN v_lease_balance b ON b.lease_id = l.id JOIN v_deposit_status d ON d.lease_id = l.id
        WHERE lt.person_id = ? AND l.status != 'void' ORDER BY COALESCE(l.start_date, '0000') DESC`, id);
    const ids = leases.map((l) => l.id);
    const q = ids.map(() => "?").join(",") || "''";
    const ledger = await all(
      `SELECT * FROM (
         SELECT lease_id, due_date AS date, 'Charge' AS type, kind AS detail, description AS note, amount_c AS charge, NULL AS paid, 'C' || id AS ref FROM charges WHERE voided = 0 AND lease_id IN (${q})
         UNION ALL SELECT lease_id, received_date, 'Payment', method, notes, NULL, amount_c, 'P' || id FROM payments WHERE voided = 0 AND lease_id IN (${q})
       ) ORDER BY date, type`, ...ids, ...ids);
    const docs = await all(
      `SELECT id, kind, filename, mime_type, description, uploaded_at FROM documents
        WHERE (entity_type = 'people' AND entity_id = ?) OR (entity_type = 'leases' AND entity_id IN (${q})) ORDER BY uploaded_at DESC`, id, ...ids);
    const notes = await all(`SELECT n.body, n.created_at, COALESCE(a.display_name, a.full_name) AS author FROM notes n LEFT JOIN people a ON a.id = n.author_id
                              WHERE n.entity_type = 'lease' AND n.entity_id IN (${q}) AND n.superseded_by IS NULL ORDER BY n.id DESC`, ...ids);
    return json({ person, contacts, leases, ledger, docs, notes });
  }

  // ------------------------------------------------------------------ money
  if (path === "/ledger" || path === "/ledger.csv") {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("from") || "") ? url.searchParams.get("from") : t.slice(0, 5) + "01-01";
    const to = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("to") || "") ? url.searchParams.get("to") : t;
    const prop = url.searchParams.get("property") || "all";
    const type = ["all", "income", "expense"].includes(url.searchParams.get("type")) ? url.searchParams.get("type") : "all";
    const rows = await all(
      `SELECT * FROM (
         SELECT y.received_date AS date, 'Income' AS type, p.code AS property, o.code AS owner, u.code AS unit, COALESCE(pe.display_name, pe.full_name) AS who,
                'Rent' AS category, COALESCE(y.notes, '') AS description, y.method AS method, y.amount_c AS amount_c, 'P' || y.id AS ref
           FROM payments y JOIN leases l ON l.id = y.lease_id JOIN units u ON u.id = l.unit_id JOIN properties p ON p.id = u.property_id JOIN owners o ON o.id = p.owner_id
           LEFT JOIN lease_tenants lt ON lt.lease_id = l.id AND lt.is_primary = 1 LEFT JOIN people pe ON pe.id = lt.person_id WHERE y.voided = 0
         UNION ALL
         SELECT oi.received_date, 'Income', p.code, o.code, COALESCE(u.code, ''), '', replace(oi.kind, '_', ' '), COALESCE(oi.notes, ''), COALESCE(oi.method, ''), oi.amount_c, 'I' || oi.id
           FROM other_income oi JOIN properties p ON p.id = oi.property_id JOIN owners o ON o.id = p.owner_id LEFT JOIN units u ON u.id = oi.unit_id WHERE oi.voided = 0
         UNION ALL
         SELECT d.event_date, 'Income', p.code, o.code, u.code, COALESCE(pe.display_name, pe.full_name), 'Kept deposit', COALESCE(d.notes, ''), '', d.amount_c, 'D' || d.id
           FROM deposit_events d JOIN leases l ON l.id = d.lease_id JOIN units u ON u.id = l.unit_id JOIN properties p ON p.id = u.property_id JOIN owners o ON o.id = p.owner_id
           LEFT JOIN lease_tenants lt ON lt.lease_id = l.id AND lt.is_primary = 1 LEFT JOIN people pe ON pe.id = lt.person_id
          WHERE d.voided = 0 AND d.kind IN ('forfeited','kept_for_damages')
         UNION ALL
         SELECT e.expense_date, 'Expense', p.code, o.code, COALESCE(u.code, ''), COALESCE(v.display_name, v.full_name, ''), c.name, e.description, ps.name, -s.amount_c, 'E' || e.id
           FROM expense_splits s JOIN expenses e ON e.id = s.expense_id JOIN properties p ON p.id = s.property_id JOIN owners o ON o.id = p.owner_id
           JOIN categories c ON c.id = e.category_id JOIN payment_sources ps ON ps.id = e.paid_with_id LEFT JOIN units u ON u.id = s.unit_id LEFT JOIN people v ON v.id = e.vendor_id
          WHERE e.voided = 0
       ) WHERE date BETWEEN ? AND ? AND (? = 'all' OR owner = ?) AND (? = 'all' OR property = ?) AND (? = 'all' OR lower(type) = ?)
       ORDER BY date DESC, ref DESC`, from, to, owner, owner, prop, prop, type, type);
    if (path === "/ledger.csv") {
      const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
      const csv = ["Date,Type,Property,Owner,Room,Who,Category,Description,Method,Amount,Ref"]
        .concat(rows.map((r) => [r.date, r.type, r.property, r.owner, r.unit, r.who, r.category, r.description, r.method, (r.amount_c / 100).toFixed(2), r.ref].map(esc).join(",")))
        .join("\r\n");
      return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="ledger_${from}_to_${to}.csv"`, "Cache-Control": "no-store" } });
    }
    const income = rows.filter((r) => r.amount_c > 0).reduce((x, r) => x + r.amount_c, 0);
    const expense = rows.filter((r) => r.amount_c < 0).reduce((x, r) => x - r.amount_c, 0);
    return json({ from, to, rows: rows.slice(0, 1000), count: rows.length, income, expense });
  }

  // ------------------------------------------------------------------ reports
  if (path === "/reports/pnl") {
    const year = /^\d{4}$/.test(url.searchParams.get("year") || "") ? url.searchParams.get("year") : t.slice(0, 4);
    const props = await all(
      `SELECT p.id, p.code, p.name, p.rental_use_pct, o.name AS owner, f.depreciable_basis_c FROM properties p JOIN owners o ON o.id = p.owner_id
         LEFT JOIN property_financials f ON f.property_id = p.id WHERE (? = 'all' OR o.code = ?) ORDER BY p.id`, owner, owner);
    const inc = await all(`SELECT property_code, kind, SUM(amount_c) AS c FROM v_income_lines WHERE tax_year = ? GROUP BY property_code, kind`, year);
    const exp = await all(`SELECT property_code, schedule_e_line, category_code, SUM(gross_c) AS gross, SUM(rental_share_c) AS tax
                             FROM v_expense_lines WHERE tax_year = ? AND is_improvement = 0 GROUP BY property_code, category_code`, year);
    const mi = await all(`SELECT p.code, SUM(mp.interest_c) AS interest, SUM(mp.escrow_tax_c) AS tax, SUM(mp.escrow_ins_c) AS ins
                            FROM mortgage_payments mp JOIN mortgages m ON m.id = mp.mortgage_id JOIN properties p ON p.id = m.property_id
                           WHERE mp.voided = 0 AND substr(mp.paid_date,1,4) = ? GROUP BY p.code`, year);
    const cats = await all("SELECT code, name, schedule_e_line FROM categories ORDER BY CAST(schedule_e_line AS INTEGER)");
    const lines = cats.filter((c) => c.schedule_e_line);
    const out = props.map((p) => {
      const rent = inc.filter((x) => x.property_code === p.code).reduce((s, x) => s + x.c, 0);
      const m = mi.find((x) => x.code === p.code) || {};
      const byLine = {};
      for (const c of lines) {
        const e = exp.find((x) => x.property_code === p.code && x.category_code === c.code) || {};
        let gross = e.gross || 0;
        if (c.code === "MORTGAGE_INT") gross += m.interest || 0;
        if (c.code === "TAXES") gross += m.tax || 0;
        if (c.code === "INSURANCE") gross += m.ins || 0;
        byLine[c.code] = { gross, tax: Math.round(gross * (e.gross ? (e.tax || 0) / e.gross : p.rental_use_pct)) };
      }
      const totalGross = Object.values(byLine).reduce((s, x) => s + x.gross, 0);
      const totalTax = Object.values(byLine).reduce((s, x) => s + x.tax, 0);
      const depreciation = p.depreciable_basis_c ? Math.round((p.depreciable_basis_c / 27.5) * p.rental_use_pct) : null;
      return { code: p.code, name: p.name, owner: p.owner, rentalUse: p.rental_use_pct, rent, byLine, totalGross, totalTax, depreciation,
               netCash: rent - totalGross, netTax: rent - totalTax - (depreciation || 0) };
    });
    return json({ year, lines, properties: out });
  }

  // ------------------------------------------------------------------ work & reminders
  if (path === "/work") {
    const work = await all(
      `SELECT w.*, p.code AS property_code, u.code AS unit_code, COALESCE(v.display_name, v.full_name) AS vendor
         FROM work_log w JOIN properties p ON p.id = w.property_id JOIN owners o ON o.id = p.owner_id LEFT JOIN units u ON u.id = w.unit_id LEFT JOIN people v ON v.id = w.vendor_id
        WHERE w.voided = 0 AND (? = 'all' OR o.code = ?) ORDER BY w.work_date DESC LIMIT 200`, owner, owner);
    const reminders = await all(
      `SELECT r.*, p.code AS property_code FROM reminders r LEFT JOIN properties p ON p.id = r.property_id LEFT JOIN owners o ON o.id = p.owner_id
        WHERE r.active = 1 AND (? = 'all' OR o.code = ? OR r.property_id IS NULL) ORDER BY r.next_due`, owner, owner);
    return json({ work, reminders, today: t });
  }

  // ------------------------------------------------------------------ files
  if ((m = path.match(/^\/doc\/(\d+)$/))) {
    const d = await one("SELECT * FROM documents WHERE id = ?", Number(m[1]));
    if (!d) return bad("Not found", 404);
    const obj = await env.DOCS.get(d.storage_key, { type: "arrayBuffer" });
    if (!obj) return bad("File not found in storage", 404);
    const name = (d.filename || `${d.kind}-${d.id}${d.mime_type === "application/pdf" ? ".pdf" : ".jpg"}`).replace(/[^\w.\- ]/g, "_");
    return new Response(obj, { headers: { "content-type": d.mime_type || "application/octet-stream", "Content-Disposition": `inline; filename="${name}"`, "Cache-Control": "private, no-store" } });
  }

  return bad("Unknown endpoint", 404);
}
