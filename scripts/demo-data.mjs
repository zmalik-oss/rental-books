// Builds a fictional portfolio: every person, address, amount and loan below is made up.
// Same output for the same date, so tests and screenshots are repeatable.
import { today } from "../src/util.js";

function rng(seed) {
  return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
}
const q = (v) => (v && v.raw ? v.raw : v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const pad = (n) => String(n).padStart(2, "0");

export function demoSql(asOf = today()) {
  const r = rng(42);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const between = (a, b) => Math.round(a + r() * (b - a));
  const out = [];
  const ids = {};
  const ins = (table, row) => {
    if (!("id" in row) && table !== "lease_tenants" && table !== "property_financials") row = { id: (ids[table] = (ids[table] || 0) + 1), ...row };
    else if (row.id) ids[table] = Math.max(ids[table] || 0, row.id);
    out.push(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.values(row).map(q).join(", ")});`);
    return row.id;
  };

  ins("owners", { code: "OWNER-A", name: "Alex", kind: "individual", tax_return: "Schedule E" });
  ins("owners", { code: "OWNER-B", name: "Sam", kind: "individual", tax_return: "Schedule E" });
  ins("owners", { code: "LLC", name: "Juniper LLC", kind: "llc", tax_return: "Form 1065" });
  for (const [n, role] of [["Alex", "admin"], ["Sam", "admin"], ["Pat", "editor"]]) ins("people", { full_name: n, display_name: n, is_user: 1, user_role: role });
  const src = {};
  for (const [code, name, kind, holder, owner] of [
    ["BANK", "Shared bank account", "bank", null, null], ["CARD", "Hardware store card", "credit_card", null, null],
    ["CASH-ALEX", "Cash held by Alex", "cash", 1, null], ["CASH-SAM", "Cash held by Sam", "cash", 2, null], ["CASH-PAT", "Cash held by Pat", "cash", 3, null],
    ["PAYER", "Paid by Pat (own money)", "person", 3, null], ["LLC-BANK", "Juniper LLC account", "bank", null, 3],
  ]) src[code] = ins("payment_sources", { code, name, kind, holder_id: holder, owner_id: owner });
  const cat = new Proxy({}, { get: (_, code) => ({ raw: `(SELECT id FROM categories WHERE code = '${code}')` }) });
  ins("vehicles", { name: "Truck 1", owner_id: 1 });
  const vendors = ["Acme HVAC", "Example Plumbing", "Sample Electric"].map((n) => ins("people", { full_name: n, display_name: n, is_vendor: 1 }));

  // code, name, owner, rooms, rent range, value, loan, P&I, cash in, rental share
  const houses = [
    ["MPL", "7 Maple Lane", 1, 3, [900, 1000], 400000, 250000, 1660, 70000, 0.5],
    ["ELM", "12 Elm Street", 1, 5, [700, 850], 380000, 240000, 1595, 80000, 1],
    ["BIR", "48 Birch Road", 2, 6, [650, 800], 420000, 290000, 1925, 85000, 1],
    ["CED", "30 Cedar Court", 1, 4, [750, 900], 350000, 230000, 1530, 72000, 1],
    ["JUN", "5 Juniper Way", 3, 1, [2400, 2400], 330000, 180000, 1200, 90000, 1],
  ];
  const names = ["Jordan Vale", "Riley Stone", "Taylor Reed", "Morgan Fields", "Robin Brook", "Devon Marsh", "Avery Lake", "Quinn Harbor", "Rowan Hill", "Skyler Frost",
    "Emerson Dale", "Ellis Shore", "Harper Glen", "Reese Meadow", "Parker Cove", "Drew Summit", "Blake Canyon", "Hayden Ridge"];
  const year = Number(asOf.slice(0, 4)), month = Number(asOf.slice(5, 7));
  const periods = [];
  for (let k = 11; k >= 0; k--) { const d = new Date(Date.UTC(year, month - 1 - k, 1)); periods.push(`${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`); }
  let person = 0;
  houses.forEach(([code, name, owner, rooms, [lo, hi], value, loan, pi, cash, share], h) => {
    const whole = rooms === 1;
    const pid = ins("properties", { code, name, address: `${name}, Exampleville`, owner_id: owner, rented_as: whole ? "whole_house" : "by_room",
      utilities_paid_by: whole ? "tenant" : "owners", rental_use_pct: share, rental_use_basis: share < 1 ? "Owners live upstairs" : null });
    ins("aliases", { entity_type: "property", entity_id: pid, alias: name.split(" ")[1] });
    ins("property_financials", { property_id: pid, conservative_value_c: value * 100, value_as_of: asOf, purchase_price_c: Math.round(value * 0.85) * 100,
      cash_invested_c: cash * 100, depreciable_basis_c: Math.round(value * 0.68) * 100, loan_balance_c: loan * 100, monthly_pi_c: pi * 100, interest_rate: 6.5, lender: "Example Bank" });
    const mort = ins("mortgages", { property_id: pid, lender: "Example Bank", monthly_payment_c: pi * 100, active: 1 });
    let owed = loan * 100;
    for (const p of periods) {
      if (`${p}-01` > asOf) continue;
      const interest = Math.round((owed * 0.065) / 12);
      ins("mortgage_payments", { mortgage_id: mort, paid_date: `${p}-01`, interest_c: interest, principal_c: pi * 100 - interest, paid_with_id: src[owner === 3 ? "LLC-BANK" : "BANK"] });
      owed -= pi * 100 - interest;
    }
    for (let n = 1; n <= rooms; n++) {
      const rent = Math.round(between(lo, hi) / 25) * 25 * 100;
      const unit = ins("units", { code: whole ? code : `${code}-${n}`, property_id: pid, unit_type: whole ? "whole_house" : n === 1 ? "master" : "room", asking_rent_c: rent });
      if (code === "BIR" && n === 6) continue; // vacant
      const who = names[person++];
      const pe = ins("people", { full_name: who, display_name: who.split(" ")[0], is_tenant: 1, phone: `555-01${pad(person)}`, email: `${who.split(" ")[0].toLowerCase()}@example.com` });
      const start = `${periods[0]}-01`;
      const lease = ins("leases", { unit_id: unit, signed_date: start, start_date: start, monthly_rent_c: rent, deposit_required_c: rent, status: "active", data_source: "demo" });
      ins("lease_tenants", { lease_id: lease, person_id: pe, is_primary: 1 });
      const bank = owner === 3 ? "LLC-BANK" : "BANK";
      if (person !== 9) ins("deposit_events", { lease_id: lease, event_date: start, kind: "received", amount_c: rent, source_id: src[bank] });
      for (const p of periods) {
        if (`${p}-01` > asOf) continue;
        ins("charges", { lease_id: lease, kind: "rent", period: p, due_date: `${p}-01`, amount_c: rent, description: `Rent ${p}` });
        const current = p === asOf.slice(0, 7);
        if (current && (person === 4 || person === 11)) continue; // not paid yet
        const cashPay = r() < 0.35 && owner !== 3;
        const day = `${p}-${pad(between(1, 5))}`;
        const collector = pick([1, 2]);
        ins("payments", { lease_id: lease, received_date: day > asOf ? asOf : day, amount_c: current && person === 7 ? rent / 2 : rent, method: cashPay ? "cash" : "zelle",
          source_id: cashPay ? src[collector === 1 ? "CASH-ALEX" : "CASH-SAM"] : src[bank], collected_by: collector, for_period: p, logged_by: collector });
      }
    }
    const spend = (date, dollars, category, description, paid, opts = {}) => {
      if (date > asOf) return null;
      const e = ins("expenses", { expense_date: date, amount_c: dollars * 100, vendor_id: opts.vendor || null, category_id: cat[category], paid_with_id: src[paid],
        is_improvement: category === "IMPROVEMENT" ? 1 : 0, description, receipt_status: opts.receipt || "attached", logged_by: 1 });
      ins("expense_splits", { expense_id: e, property_id: pid, amount_c: dollars * 100 });
      return e;
    };
    for (const p of periods) {
      const acct = owner === 3 ? "LLC-BANK" : "BANK";
      if (!whole) { spend(`${p}-04`, between(170, 320), "UTILITIES", "Electric", "PAYER"); spend(`${p}-05`, between(80, 140), "UTILITIES", "Water and sewer", acct); }
      spend(`${p}-03`, 115 + h * 8, "INSURANCE", "Landlord policy", acct);
      spend(`${p}-03`, 230 + h * 15, "TAXES", "Property tax", acct);
      if (r() < 0.5) spend(`${p}-${pad(between(1, 27))}`, between(40, 420), pick(["REPAIRS", "SUPPLIES", "CLEANING"]), pick(["Faucet replacement", "Paint and patch", "Lawn care", "Door lock"]), "CARD", { receipt: r() < 0.12 ? "missing" : "attached" });
    }
    const hv = spend(`${periods[6]}-12`, 180, "REPAIRS", "AC service", "CARD", { vendor: vendors[0] });
    ins("work_log", { property_id: pid, work_date: `${periods[6]}-12`, category: "hvac", description: "AC serviced, no issues", vendor_id: vendors[0], cost_c: 18000, expense_id: hv, logged_by: 1 });
    const due = new Date(Date.parse(asOf + "T12:00:00Z") + (3 + h * 12) * 86400000).toISOString().slice(0, 10);
    ins("reminders", { title: "Change HVAC filters", property_id: pid, every_n: 3, every_unit: "month", next_due: due, created_by: 1 });
  });
  for (const p of periods.slice(0, 11)) ins("transfers", { transfer_date: `${p}-20`, from_id: src["CASH-ALEX"], to_id: src.PAYER, amount_c: 80000, kind: "reimbursement", logged_by: 1 });
  return out.join("\n") + "\n";
}
