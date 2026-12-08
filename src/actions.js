// Validates Claude's tool calls into concrete operations (plan), then writes them (execute).
// Nothing is written until a person taps ✅.
import { cents, money, isDate, isPeriod, today, monthName, norm } from "./util.js";
import { planProperty, executeProperty } from "./property.js";
import { saveFiles } from "./files.js";
import { LATE_FEE_RATE, DEPOSIT_RETURN_NOTE } from "./config.js";

export const REF_TABLES = {
  P: "payments", D: "deposit_events", E: "expenses", T: "transfers", I: "other_income",
  C: "charges", L: "leases", N: "notes", M: "mileage_readings", R: "reminders", W: "work_log",
};

export function parseRef(ref) {
  const m = String(ref || "").trim().toUpperCase().match(/^#?([PDETICLNMRW])\s*-?\s*(\d+)$/);
  return m ? { prefix: m[1], table: REF_TABLES[m[1]], id: Number(m[2]) } : null;
}

const fail = (error) => ({ error });

function moneySource(ctx, { method, collectorId, property }) {
  if (method === "cash") {
    const s = ctx.cashSourceFor(collectorId);
    return s ? { source: s } : fail("I don't have a cash drawer for that person.");
  }
  const bank = ctx.bankFor(property);
  return bank ? { source: bank } : fail("There is no bank account on file for that property.");
}

function unitLease(ctx, ref, batch = []) {
  const r = ctx.unit(ref);
  if (r.error) {
    // A room whose new lease is in this same message ("X moved into CED-4 and paid $450").
    const name = norm(ref);
    const k = batch.findIndex((o) => o.t === "new_lease" && name && norm(o.tenant_name).includes(name.split(" ")[0]));
    if (k < 0) return r;
    const unit = ctx.unitById.get(batch[k].unit_id);
    return { unit, lease: { id: null, tenant_name: batch[k].tenant_name }, lease_ref: k, property: ctx.propById.get(unit.property_id) };
  }
  let lease = r.lease || ctx.currentLease(r.unit.id), lease_ref;
  if (!lease) {
    const k = batch.findIndex((o) => o.t === "new_lease" && o.unit_id === r.unit.id);
    if (k >= 0) { lease = { id: null, tenant_name: batch[k].tenant_name }; lease_ref = k; }
  }
  const property = ctx.propById.get(r.unit.property_id);
  return { unit: r.unit, lease, lease_ref, property };
}

// Rent from the lease start up to this month, for leases entered after that month's billing ran.
// House rule: no proration. The first month is the full rent unless a different amount was given.
export function startCharges(rent_c, start, todayStr, first_c = null) {
  if (!rent_c || !isDate(start) || start > todayStr) return [];
  const out = [];
  let p = start.slice(0, 7);
  const end = todayStr.slice(0, 7);
  while (p <= end && out.length < 3) {
    const [y, m] = p.split("-").map(Number);
    const isFirst = p === start.slice(0, 7);
    const custom = isFirst && first_c != null && first_c !== rent_c;
    out.push({ period: p, due: isFirst ? start : `${p}-01`, amount_c: custom ? first_c : rent_c,
      description: custom ? `First month ${monthName(p).split(" ")[0]} (agreed amount; lease starts ${start})` : `Rent ${p}` });
    p = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  }
  return out;
}

export async function billFromStart(env, leaseId, first_c = null) {
  const l = await env.DB.prepare("SELECT id, monthly_rent_c, start_date, status, first_month_c FROM leases WHERE id = ?").bind(leaseId).first();
  if (!l || !["active", "month_to_month"].includes(l.status)) return [];
  const made = [];
  // An agreed first-month amount is kept on the lease, so a lease that starts later still bills it.
  for (const c of startCharges(l.monthly_rent_c, l.start_date, today(), first_c ?? l.first_month_c)) {
    const has = await env.DB.prepare("SELECT 1 FROM charges WHERE lease_id = ? AND kind = 'rent' AND period = ? AND voided = 0").bind(l.id, c.period).first();
    if (has) continue;
    await env.DB.prepare("INSERT INTO charges(lease_id, kind, period, due_date, amount_c, description) VALUES (?, 'rent', ?, ?, ?, ?)")
      .bind(l.id, c.period, c.due, c.amount_c, c.description).run();
    made.push(c);
  }
  return made;
}

// The earliest month whose charges aren't covered yet, paying oldest first. null if nothing is owed.
export async function oldestUnpaidPeriod(env, leaseId) {
  const paid = await env.DB.prepare("SELECT COALESCE(SUM(amount_c), 0) AS s FROM payments WHERE lease_id = ? AND voided = 0").bind(leaseId).first();
  const ch = await env.DB.prepare("SELECT period, due_date, amount_c FROM charges WHERE lease_id = ? AND voided = 0 ORDER BY due_date, id").bind(leaseId).all();
  let left = paid.s;
  for (const c of ch.results) {
    if (left >= c.amount_c) { left -= c.amount_c; continue; }
    return c.period || (c.due_date || "").slice(0, 7) || null;
  }
  return null;
}

const who = (ctx, unit, lease) => `${lease ? lease.tenant_name : "vacant"} (${unit.code})`;

export async function plan(env, ctx, call, { speaker, file, batch = [] }) {
  const i = call.input;
  const t = today();
  const date = (d) => (isDate(d) ? d : t);
  const amt = (v, label = "amount") => {
    const c = cents(v);
    return c && c > 0 ? c : null;
  };

  switch (call.name) {
    case "record_payment": {
      let r = unitLease(ctx, i.unit, batch);
      if (r.error) {
        // Former tenant paying off a balance (e.g. "Jamie paid 100").
        const f = await env.DB.prepare(
          `SELECT l.id, l.unit_id, COALESCE(pe.display_name, pe.full_name) AS tenant_name, pe.id AS tenant_id, l.monthly_rent_c
             FROM leases l JOIN v_lease_balance b ON b.lease_id = l.id
             JOIN lease_tenants lt ON lt.lease_id = l.id AND lt.is_primary = 1 JOIN people pe ON pe.id = lt.person_id
            WHERE l.status = 'ended' AND b.balance_c > 0 AND (lower(pe.full_name) = lower(?) OR lower(pe.display_name) = lower(?)
              OR pe.id IN (SELECT entity_id FROM aliases WHERE entity_type = 'person' AND alias = ? COLLATE NOCASE))`
        ).bind(i.unit, i.unit, i.unit).all();
        if (f.results.length !== 1) return fail(r.error);
        const u = ctx.unitById.get(f.results[0].unit_id) || { code: "former room", property_id: null };
        r = { unit: u, lease: f.results[0], property: ctx.propById.get(u.property_id) };
      }
      if (!r.lease) return fail(`${r.unit.code} has no current lease. Set up the lease first.`);
      const a = amt(i.amount);
      if (!a) return fail("What was the amount?");
      const collector = (i.collected_by && ctx.user(i.collected_by)) || speaker;
      const s = moneySource(ctx, { method: i.method, collectorId: collector.id, property: r.property });
      if (s.error) return fail(s.error);
      // Rent goes to the oldest unpaid month unless they said otherwise.
      const oldest = r.lease.id ? await oldestUnpaidPeriod(env, r.lease.id) : null;
      const per = isPeriod(i.for_period) ? i.for_period : oldest;
      // Part of it is a late fee: bill the fee too if it was never billed.
      const fee = amt(i.late_fee_included);
      let feeCharge = null, feeLine = "";
      if (fee) {
        if (fee >= a) return fail("The late fee can't be the whole payment. How much was rent and how much was the fee?");
        const feePer = isPeriod(i.late_fee_for) ? i.late_fee_for : per || today().slice(0, 7);
        const billed = r.lease.id ? await env.DB.prepare("SELECT id, amount_c FROM charges WHERE lease_id = ? AND kind = 'late_fee' AND period = ? AND voided = 0").bind(r.lease.id, feePer).first() : null;
        if (!billed) feeCharge = { kind: "late_fee", period: feePer, due: `${feePer}-06`, amount_c: fee, description: `Late fee ${monthName(feePer)} (paid with this payment)` };
        feeLine = `\n   Includes ${money(fee)} late fee for ${monthName(feePer)}${billed ? "" : " — billing that fee now (it wasn't billed yet)"}; ${money(a - fee)} goes to rent`;
      }
      // Same tenant, same method, within 5 days: probably the same payment reported twice.
      const near = await env.DB.prepare(
        `SELECT id, received_date, amount_c, method FROM payments
          WHERE lease_id = ? AND voided = 0 AND method = ? AND abs(julianday(received_date) - julianday(?)) <= 5
          ORDER BY id DESC LIMIT 3`).bind(r.lease.id, i.method, date(i.date)).all();
      let warn = "";
      if (r.lease.id && near.results.length)
        warn = `\n   ⚠️ Already recorded: ${near.results.map((p) => `P${p.id} ${money(p.amount_c)} ${p.method} on ${p.received_date}`).join("; ")}. ` +
          `If this is the same payment, tap Cancel (and say "void P${near.results[0].id}" if that one was wrong).`;
      return {
        op: { t: "payment", lease_id: r.lease.id, lease_ref: r.lease_ref, date: date(i.date), amount_c: a, method: i.method, source_id: s.source.id, collected_by: collector.id, for_period: per,
              notes: [fee ? `Includes ${money(fee)} late fee` : null, i.note].filter(Boolean).join(". ") || null, fee_charge: feeCharge },
        label: `💵 ${who(ctx, r.unit, r.lease)} paid ${money(a)} ${i.method}${per ? ` for ${monthName(per)}${!isPeriod(i.for_period) && per ? " (oldest unpaid)" : ""}` : ""} on ${date(i.date)}${i.method === "cash" ? ` (cash held by ${collector.display_name})` : ` → ${s.source.name}`}${feeLine}${warn}`,
      };
    }

    case "record_deposit": {
      const r = unitLease(ctx, i.unit, batch);
      if (r.error) return fail(r.error);
      if (!r.lease) return fail(`${r.unit.code} has no current lease.`);
      const a = amt(i.amount);
      if (!a) return fail("What was the deposit amount?");
      const status = r.lease.id ? await env.DB.prepare("SELECT * FROM v_deposit_status WHERE lease_id = ?").bind(r.lease.id).first()
        : { deposit_required_c: batch[r.lease_ref].deposit_c, received_c: 0 };
      const op = { t: "deposit", lease_id: r.lease.id, lease_ref: r.lease_ref, date: date(i.date), kind: i.kind, amount_c: a, notes: i.note || null, source_id: null };
      let label;
      if (i.kind === "received") {
        const collector = (i.collected_by && ctx.user(i.collected_by)) || speaker;
        const s = moneySource(ctx, { method: i.method || "zelle", collectorId: collector.id, property: r.property });
        if (s.error) return fail(s.error);
        op.source_id = s.source.id;
        label = `🔐 Deposit received from ${who(ctx, r.unit, r.lease)}: ${money(a)} ${i.method || ""} on ${op.date}`;
        if (status && status.deposit_required_c != null && status.received_c + a > status.deposit_required_c)
          label += `\n   ⚠️ More than the ${money(status.deposit_required_c)} required on the lease.`;
      } else {
        const held = status ? status.held_refundable_c : 0;
        if (a > held)
          return fail(
            `Only ${money(held)} of ${r.lease.tenant_name}'s deposit is on record as received. If they paid it before, tell me first, e.g. "${r.lease.tenant_name}'s deposit of $800 was received on June 1".`
          );
        if (i.kind === "applied_to_rent") {
          op.apply_period = isPeriod(i.apply_to_period) ? i.apply_to_period : t.slice(0, 7);
          label = `🔐 Apply ${money(a)} of ${who(ctx, r.unit, r.lease)}'s deposit to ${monthName(op.apply_period)} rent — becomes NON-refundable`;
        } else {
          const words = { returned: "returned to tenant", kept_for_damages: "kept for damages (income)", forfeited: "forfeited (income)" };
          label = `🔐 Deposit ${money(a)} ${words[i.kind]} — ${who(ctx, r.unit, r.lease)}`;
        }
      }
      return { op, label };
    }

    case "record_expense": {
      const cat = ctx.category(i.is_improvement ? "IMPROVEMENT" : i.category);
      if (!cat) return fail(`Unknown category "${i.category}".`);
      const src = ctx.source(i.paid_with);
      if (!src) return fail(`What was it paid with? (${ctx.sources.map((s) => s.code).join(", ")})`);
      const total = amt(i.total);
      if (!total) return fail("What was the total?");
      const splits = [];
      for (const s of i.splits || []) {
        const p = ctx.property(s.property);
        if (!p) return fail(`I don't know the property "${s.property}".`);
        let unitId = null;
        if (s.unit) {
          const u = ctx.unit(s.unit);
          if (!u.error) unitId = u.unit.id;
        }
        splits.push({ property_id: p.id, code: p.code, pct: p.rental_use_pct, unit_id: unitId, amount_c: cents(s.amount) });
      }
      if (!splits.length) return fail("Which property was this for?");
      const sum = splits.reduce((x, s) => x + s.amount_c, 0);
      if (sum !== total) return fail(`The split adds up to ${money(sum)} but the total is ${money(total)}. How should it be split?`);
      const attach = Boolean(i.use_attached_file && file);
      const splitTxt = splits.length > 1 ? splits.map((s) => `${s.code} ${money(s.amount_c)}`).join(", ") : splits[0].code;
      const partial = splits.filter((s) => s.pct < 1).map((s) => `${s.code} counts ${Math.round(s.pct * 100)}% as rental`);
      return {
        op: {
          t: "expense", date: date(i.date), amount_c: total, vendor: i.vendor || null, category_id: cat.id, paid_with_id: src.id,
          project: i.project || null, is_improvement: i.is_improvement ? 1 : 0, description: i.description, splits, attach,
        },
        label:
          `🧾 ${money(total)} ${i.vendor ? "at " + i.vendor + " " : ""}— ${i.description}\n   ${splitTxt} · ${cat.name} · paid with ${src.name} · ${date(i.date)}` +
          (i.project ? `\n   Project: ${i.project}` : "") +
          (partial.length ? `\n   (${partial.join("; ")})` : "") +
          (attach ? "\n   📎 receipt attached" : "\n   ⚠️ no receipt yet"),
      };
    }

    case "record_transfer": {
      const from = ctx.source(i.from), to = ctx.source(i.to);
      if (!from || !to) return fail("Which accounts or people did the money move between?");
      const a = amt(i.amount);
      if (!a) return fail("What was the amount?");
      return {
        op: { t: "transfer", date: date(i.date), from_id: from.id, to_id: to.id, amount_c: a, kind: i.kind, notes: i.note || null },
        label: `🔁 ${money(a)} from ${from.name} → ${to.name} (${i.kind.replace("_", " ")}) on ${date(i.date)}`,
      };
    }

    case "other_income": {
      const p = ctx.property(i.property);
      if (!p) return fail(`I don't know the property "${i.property}".`);
      const a = amt(i.amount);
      if (!a) return fail("What was the amount?");
      let unitId = null;
      if (i.unit) { const u = ctx.unit(i.unit); if (!u.error) unitId = u.unit.id; }
      const collector = (i.collected_by && ctx.user(i.collected_by)) || speaker;
      const s = i.method ? moneySource(ctx, { method: i.method, collectorId: collector.id, property: p }) : { source: null };
      if (s.error) return fail(s.error);
      return {
        op: { t: "other_income", date: date(i.date), property_id: p.id, unit_id: unitId, kind: i.kind, amount_c: a, method: i.method || null, source_id: s.source ? s.source.id : null, notes: i.note || null },
        label: `➕ Other income at ${p.code}: ${money(a)} ${i.kind.replace(/_/g, " ")}${i.method ? " " + i.method : ""} on ${date(i.date)}`,
      };
    }

    case "new_lease": {
      const r = ctx.unit(i.unit);
      if (r.error) return fail(r.error);
      const status = i.status === "pending" ? "pending" : "active";
      const first = (n) => norm(n).split(" ")[0];
      const same = ctx.leasesForUnit(r.unit.id).find((l) => l.tenant_name && (norm(l.tenant_name) === norm(i.tenant_name) || first(l.tenant_name) === first(i.tenant_name)));
      if (same)
        return fail(`${same.tenant_name} already has a lease on ${r.unit.code} (L${same.id}). To add the signed copy or fix details, say e.g. "this is ${same.tenant_name}'s lease" with the file — I won't create a second one.`);
      const upcoming = ctx.leasesForUnit(r.unit.id).find((l) => l.status === "pending");
      if (upcoming)
        return fail(`${r.unit.code} already has an upcoming lease for ${upcoming.tenant_name} (L${upcoming.id}). If that's the same person, it's already set up; otherwise cancel that one first.`);
      const existing = ctx.leasesForUnit(r.unit.id).filter((l) => l.status !== "pending");
      if (status === "active" && existing.length)
        return fail(`${r.unit.code} still has ${existing[0].tenant_name} on an active lease. End that lease first, or mark this one pending.`);
      const rent = amt(i.monthly_rent);
      if (!rent) return fail("What is the monthly rent?");
      const start = isDate(i.start_date) ? i.start_date : null;
      let termEnd = isDate(i.first_term_end) ? i.first_term_end : null;
      if (!termEnd && start) {
        const d = new Date(start + "T12:00:00Z");
        d.setUTCFullYear(d.getUTCFullYear() + 1);
        d.setUTCDate(d.getUTCDate() - 1);
        termEnd = d.toISOString().slice(0, 10);
      }
      // House rule: the deposit is one month's rent unless the lease or message says otherwise.
      const depGiven = !(i.deposit_required === undefined || i.deposit_required === null || i.deposit_required === "");
      const dep = depGiven ? cents(i.deposit_required) : rent || null;
      const attach = Boolean(i.use_attached_file && file);
      const firstMonth = i.first_month_rent === undefined || i.first_month_rent === null || i.first_month_rent === "" ? null : cents(i.first_month_rent);
      return {
        op: { t: "new_lease", first_c: firstMonth, unit_id: r.unit.id, tenant_name: i.tenant_name.trim(), rent_c: rent, start, signed: isDate(i.signed_date) ? i.signed_date : null, term_end: termEnd, deposit_c: dep, status, notes: i.note || null, attach },
        label:
          `📝 New lease: ${i.tenant_name} in ${r.unit.code} at ${money(rent)}/mo (${status})` +
          `\n   Start ${start || "?"} · first term ends ${termEnd || "?"} · deposit ${dep == null ? "amount not given" : money(dep) + (depGiven ? "" : " (1 month's rent)") + " — NOT paid until logged"}` +
          (attach ? "\n   📎 signed lease attached" : "") +
          (status === "active" && start ? (() => { const b = startCharges(rent, start, t, firstMonth); return b.length ? "\n   Bills " + b.map((c) => `${monthName(c.period).split(" ")[0]} ${money(c.amount_c)}${c.description.startsWith("First month") ? " (agreed first month)" : ""}`).join(", ") : ""; })() : ""),
      };
    }

    case "update_lease": {
      const r = unitLease(ctx, i.unit);
      if (r.error) return fail(r.error);
      if (!r.lease) return fail(`${r.unit.code} has no current lease.`);
      const fields = {};
      const parts = [];
      if (i.monthly_rent != null) { fields.monthly_rent_c = cents(i.monthly_rent); parts.push(`rent ${money(fields.monthly_rent_c)}`); }
      if (i.deposit_required != null) { fields.deposit_required_c = cents(i.deposit_required); parts.push(`deposit required ${money(fields.deposit_required_c)}`); }
      for (const k of ["start_date", "signed_date", "first_term_end"]) if (isDate(i[k])) { fields[k] = i[k]; parts.push(`${k.replace(/_/g, " ")} ${i[k]}`); }
      if (i.status) { fields.status = i.status; parts.push(`status ${i.status.replace(/_/g, "-")}`); }
      const attach = Boolean(i.use_attached_file && file);
      if (i.tenant_full_name) parts.push(`tenant name → ${i.tenant_full_name}`);
      if (attach) parts.push("📎 attach lease copy");
      if (!parts.length) return fail("What should I change on the lease?");
      return {
        op: { t: "update_lease", lease_id: r.lease.id, tenant_id: r.lease.tenant_id, fields, tenant_full_name: i.tenant_full_name || null, attach },
        label: `✏️ ${who(ctx, r.unit, r.lease)} lease: ${parts.join(", ")}`,
      };
    }

    case "end_lease": {
      const r = unitLease(ctx, i.unit);
      if (r.error) return fail(r.error);
      if (!r.lease) return fail(`${r.unit.code} has no current lease.`);
      const b = ctx.balByUnit.get(r.unit.id) || {};
      const dep = await env.DB.prepare("SELECT held_refundable_c FROM v_deposit_status WHERE lease_id = ?").bind(r.lease.id).first();
      const warn = [];
      if (b.balance_c > 0) warn.push(`still owes ${money(b.balance_c)}`);
      if (dep && dep.held_refundable_c > 0) warn.push(`${money(dep.held_refundable_c)} deposit to return or keep (${DEPOSIT_RETURN_NOTE})`);
      return {
        op: { t: "end_lease", lease_id: r.lease.id, end_date: date(i.end_date), notes: i.note || null },
        label: `🚪 ${who(ctx, r.unit, r.lease)} moves out ${date(i.end_date)}${warn.length ? "\n   ⚠️ " + warn.join("; ") : ""}`,
      };
    }

    case "add_charge": {
      const r = unitLease(ctx, i.unit);
      if (r.error) return fail(r.error);
      if (!r.lease) return fail(`${r.unit.code} has no current lease.`);
      const a = amt(i.amount);
      if (!a) return fail("What is the amount?");
      const per = isPeriod(i.period) ? i.period : t.slice(0, 7);
      if (i.kind === "late_fee" && r.lease.monthly_rent_c && a > Math.round(r.lease.monthly_rent_c * LATE_FEE_RATE))
        return fail(`Late fees are limited to ${LATE_FEE_RATE * 100}% of rent (${money(Math.round(r.lease.monthly_rent_c * LATE_FEE_RATE))} here) or of what's owed, whichever is less.`);
      return {
        op: { t: "charge", lease_id: r.lease.id, kind: i.kind, period: per, due: `${per}-01`, amount_c: a, description: i.description },
        label: `📄 Charge ${who(ctx, r.unit, r.lease)} ${money(a)} — ${i.description} (${monthName(per)})`,
      };
    }

    case "add_note": {
      let entity_type, entity_id, name;
      if (i.target_type === "property") {
        const p = ctx.property(i.target);
        if (!p) return fail(`I don't know the property "${i.target}".`);
        entity_type = "property"; entity_id = p.id; name = p.code;
      } else if (i.target_type === "record") {
        const ref = parseRef(i.target);
        if (!ref) return fail(`"${i.target}" isn't a record reference like E12.`);
        entity_type = ref.table; entity_id = ref.id; name = i.target.toUpperCase();
      } else {
        const r = unitLease(ctx, i.target);
        if (r.error) return fail(r.error);
        if (r.lease) { entity_type = "lease"; entity_id = r.lease.id; name = `${r.lease.tenant_name}'s lease (${r.unit.code})`; }
        else { entity_type = "unit"; entity_id = r.unit.id; name = r.unit.code; }
      }
      return { op: { t: "note", entity_type, entity_id, body: i.body }, label: `🗒 Note on ${name}: "${i.body}"` };
    }

    case "attach_file": {
      if (!file) return fail("Send the photo or PDF along with the message.");
      const ref = parseRef(i.ref);
      if (!ref) return fail(`"${i.ref}" isn't a record reference like E12.`);
      const row = await env.DB.prepare(`SELECT id FROM ${ref.table} WHERE id = ?`).bind(ref.id).first();
      if (!row) return fail(`I can't find ${i.ref}.`);
      return { op: { t: "attach", entity_type: ref.table, entity_id: ref.id, kind: i.kind, attach: true }, label: `📎 Attach this ${i.kind} to ${i.ref.toUpperCase()}` };
    }

    case "record_mileage": {
      const v = ctx.vehicle(i.vehicle);
      if (!v) return fail(`Which truck? (${ctx.vehicles.map((x) => x.name).join(", ")})`);
      const per = isPeriod(i.period) ? i.period : null;
      if (!per) return fail("Which month is the reading for?");
      let start = Number.isInteger(i.odometer_start) ? i.odometer_start : null;
      if (start == null) {
        const prev = await env.DB.prepare("SELECT odometer_end FROM mileage_readings WHERE vehicle_id = ? AND period < ? ORDER BY period DESC LIMIT 1").bind(v.id, per).first();
        start = prev ? prev.odometer_end : null;
      }
      if (start != null && i.odometer_end < start) return fail(`That's lower than the previous reading (${start}).`);
      return {
        op: { t: "mileage", vehicle_id: v.id, period: per, start, end: i.odometer_end },
        label: `🚚 ${v.name} ${monthName(per)}: odometer ${i.odometer_end}${start != null ? ` → ${i.odometer_end - start} miles` : " (first reading — miles start next month)"}`,
      };
    }

    case "generate_rent_charges": {
      if (!isPeriod(i.period)) return fail("Which month?");
      const rows = await rentChargePlan(env, i.period);
      const total = rows.reduce((x, r) => x + r.amount_c, 0);
      return { op: { t: "rent_charges", period: i.period }, label: `📅 Create ${monthName(i.period)} rent bills: ${rows.length} leases, ${money(total)} total` };
    }

    case "apply_late_fees": {
      // Late fees are only billed when an admin asks (or when the tenant pays one).
      if (!isPeriod(i.period)) return fail("Which month?");
      let fees = await lateFeePlan(env, i.period);
      if (i.unit) {
        const r = unitLease(ctx, i.unit);
        if (r.error || !r.lease) return fail(r.error || `${r.unit.code} has no current lease.`);
        fees = fees.filter((f) => f.lease_id === r.lease.id);
        if (!fees.length) {
          const has = await env.DB.prepare("SELECT 1 FROM charges WHERE lease_id = ? AND kind = 'late_fee' AND period = ? AND voided = 0").bind(r.lease.id, i.period).first();
          if (has) return fail(`${who(ctx, r.unit, r.lease)} already has a ${monthName(i.period)} late fee.`);
          const rent = r.lease.monthly_rent_c;
          if (!rent) return fail("I don't know the rent for that lease.");
          fees = [{ lease_id: r.lease.id, unit_code: r.unit.code, tenant: r.lease.tenant_name, amount_c: cents(i.amount) || Math.round(rent * LATE_FEE_RATE) }];
        } else if (cents(i.amount)) fees[0].amount_c = cents(i.amount);
      }
      if (!fees.length) return fail(`No late fees to add for ${monthName(i.period)}.`);
      fees = fees.map((f) => ({ ...f, approved_by: speaker.display_name }));
      return {
        op: { t: "late_fees", period: i.period, fees },
        label: `⏰ Late fees for ${monthName(i.period)} (${LATE_FEE_RATE * 100}% of rent or balance, whichever is less):\n` + fees.map((f) => `   ${f.unit_code} ${f.tenant}: ${money(f.amount_c)}`).join("\n"),
      };
    }

    case "rename_person": {
      if (speaker.user_role !== "admin") return fail(`Only ${ctx.adminNames()} can rename people.`);
      const newName = String(i.new_name || "").trim();
      if (!newName) return fail("What should the new name be?");
      const user = ctx.user(i.current_name);
      if (user) {
        if (ctx.user(newName) && ctx.user(newName).id !== user.id) return fail(`There is already a user called ${newName}.`);
        return { op: { t: "rename", person_id: user.id, old: user.display_name, new: newName, is_user: true }, label: `🏷 Rename ${user.display_name} → ${newName}` };
      }
      const r = unitLease(ctx, i.current_name);
      if (r.error) return fail(r.error);
      if (!r.lease || !r.lease.tenant_id) return fail(`${r.unit.code} has no current tenant.`);
      return { op: { t: "rename", person_id: r.lease.tenant_id, old: r.lease.tenant_name, new: newName, is_user: false }, label: `🏷 Rename tenant ${r.lease.tenant_name} (${r.unit.code}) → ${newName}` };
    }

    case "waive_late_fee": {
      if (speaker.user_role !== "admin") return fail(`Only ${ctx.adminNames()} can waive late fees.`);
      const r = unitLease(ctx, i.unit);
      if (r.error || !r.lease) return fail(r.error || `${r.unit.code} has no current lease.`);
      const fees = await env.DB.prepare(
        `SELECT c.id, c.period, c.amount_c FROM charges c WHERE c.lease_id = ? AND c.kind = 'late_fee' AND c.voided = 0${isPeriod(i.period) ? " AND c.period = ?" : ""} ORDER BY c.due_date`
      ).bind(...(isPeriod(i.period) ? [r.lease.id, i.period] : [r.lease.id])).all();
      if (!fees.results.length) return fail(`${who(ctx, r.unit, r.lease)} has no late fee${isPeriod(i.period) ? " for " + monthName(i.period) : ""} on the books.`);
      if (fees.results.length > 1 && !isPeriod(i.period))
        return fail(`${who(ctx, r.unit, r.lease)} has late fees for ${fees.results.map((f) => monthName(f.period)).join(", ")}. Which month should I waive?`);
      const f = fees.results[0];
      return { op: { t: "void", table: "charges", id: f.id, reason: `Late fee waived, approved by ${speaker.display_name}${i.reason ? ": " + i.reason : ""}` },
               label: `🙅 Waive ${who(ctx, r.unit, r.lease)}'s ${monthName(f.period)} late fee (${money(f.amount_c)}), approved by ${speaker.display_name}` };
    }

    case "adjust_payment": {
      // Re-label a saved payment: which month it was for, and/or how much of it was a late fee.
      let pay = null, r = null;
      const ref = parseRef(i.ref);
      if (ref && ref.prefix === "P") pay = await env.DB.prepare("SELECT * FROM payments WHERE id = ? AND voided = 0").bind(ref.id).first();
      else if (i.unit) {
        r = unitLease(ctx, i.unit);
        if (r.error || !r.lease) return fail(r.error || `${r.unit.code} has no current lease.`);
        pay = await env.DB.prepare(`SELECT * FROM payments WHERE lease_id = ? AND voided = 0${i.amount ? " AND amount_c = ?" : ""} ORDER BY received_date DESC, id DESC LIMIT 1`)
          .bind(...(i.amount ? [r.lease.id, cents(i.amount)] : [r.lease.id])).first();
      }
      if (!pay) return fail("Which payment? Give the tenant (and amount), or its number like P382.");
      const per = isPeriod(i.for_period) ? i.for_period : pay.for_period;
      const fee = cents(i.late_fee_included);
      let feeCharge = null, feeLine = "";
      if (fee) {
        if (fee >= pay.amount_c) return fail("The late fee can't be the whole payment.");
        const feePer = isPeriod(i.late_fee_for) ? i.late_fee_for : per || pay.received_date.slice(0, 7);
        const billed = await env.DB.prepare("SELECT id FROM charges WHERE lease_id = ? AND kind = 'late_fee' AND period = ? AND voided = 0").bind(pay.lease_id, feePer).first();
        if (!billed) feeCharge = { kind: "late_fee", period: feePer, due: `${feePer}-06`, amount_c: fee, description: `Late fee ${monthName(feePer)} (paid with P${pay.id})` };
        feeLine = `\n   ${money(fee)} of it is the ${monthName(feePer)} late fee${billed ? "" : " — billing that fee now"}; ${money(pay.amount_c - fee)} is rent`;
      }
      const note = [fee ? `Includes ${money(fee)} late fee` : null, i.note].filter(Boolean).join(". ");
      return {
        op: { t: "payment_adjust", id: pay.id, lease_id: pay.lease_id, for_period: per, note: note || null, fee_charge: feeCharge },
        label: `✏️ P${pay.id} (${money(pay.amount_c)} ${pay.method} on ${pay.received_date})${per && per !== pay.for_period ? ` → counts for ${monthName(per)}` : ""}${feeLine}`,
      };
    }

    case "void_record": {
      if (speaker.user_role !== "admin") return fail(`Only ${ctx.adminNames()} can undo saved records.`);
      const ref = parseRef(i.ref);
      if (!ref || ["N", "M", "R"].includes(ref.prefix)) return fail(ref && ref.prefix === "R" ? `To stop a reminder, say "stop reminder ${i.ref}".` : `"${i.ref}" isn't something I can undo.`);
      const row = await env.DB.prepare(`SELECT * FROM ${ref.table} WHERE id = ?`).bind(ref.id).first();
      if (!row) return fail(`I can't find ${i.ref}.`);
      return { op: { t: "void", table: ref.table, id: ref.id, reason: i.reason || null }, label: `↩️ Undo ${i.ref.toUpperCase()}${i.reason ? ` (${i.reason})` : ""}` };
    }
  }
  const extra = await planProperty(env, ctx, call, { speaker, file });
  if (extra) return extra;
  return fail(`Unknown action ${call.name}`);
}

export async function rentChargePlan(env, period) {
  const { results } = await env.DB.prepare(
    `SELECT l.id AS lease_id, l.monthly_rent_c AS amount_c, l.due_day
       FROM leases l
      WHERE l.status IN ('active','month_to_month') AND l.monthly_rent_c IS NOT NULL
        AND (l.start_date IS NULL OR l.start_date <= ?)
        AND NOT EXISTS (SELECT 1 FROM charges c WHERE c.lease_id = l.id AND c.kind = 'rent' AND c.period = ? AND c.voided = 0)`
  ).bind(`${period}-31`, period).all();
  return results;
}

export async function lateFeePlan(env, period) {
  const { results } = await env.DB.prepare(
    `SELECT r.lease_id, r.unit_code, r.tenant_name AS tenant, r.rent_c, r.balance_c
       FROM v_rent_roll r
      WHERE r.lease_id IS NOT NULL AND r.balance_c > 0 AND r.rent_c IS NOT NULL
        AND EXISTS (SELECT 1 FROM charges c WHERE c.lease_id = r.lease_id AND c.kind = 'rent' AND c.period = ? AND c.voided = 0)
        AND NOT EXISTS (SELECT 1 FROM charges c WHERE c.lease_id = r.lease_id AND c.kind = 'late_fee' AND c.period = ? AND c.voided = 0)`
  ).bind(period, period).all();
  return results.map((r) => ({ ...r, amount_c: Math.round(Math.min(r.rent_c, r.balance_c) * LATE_FEE_RATE) }));
}

// ---------------------------------------------------------------------------

async function audit(env, actorId, action, entity_type, entity_id, after) {
  await env.DB.prepare("INSERT INTO audit_log(actor_id, action, entity_type, entity_id, after_json, via) VALUES (?,?,?,?,?, 'bot')")
    .bind(actorId, action, entity_type, entity_id, after ? JSON.stringify(after) : null).run();
}

const ins = async (env, sql, ...args) => (await env.DB.prepare(sql).bind(...args).run()).meta.last_row_id;

const saveDoc = (env, entity_type, entity_id, kind, file, actorId) => saveFiles(env, entity_type, entity_id, kind, file, actorId);

// Runs one validated operation. Returns a short ref like "P12".
export async function execute(env, op, { actorId, file, sourceMessage, refs }) {
  if (op.lease_ref != null && !op.lease_id) {
    const m = String(refs[op.lease_ref] || "").match(/^L(\d+)/);
    if (!m) throw new Error("the new lease wasn't saved, so the payment/deposit couldn't be linked to it");
    op.lease_id = Number(m[1]);
  }
  switch (op.t) {
    case "payment": {
      if (op.fee_charge) {
        const has = await env.DB.prepare("SELECT 1 FROM charges WHERE lease_id = ? AND kind = 'late_fee' AND period = ? AND voided = 0").bind(op.lease_id, op.fee_charge.period).first();
        if (!has) {
          const cid = await ins(env, "INSERT INTO charges(lease_id, kind, period, due_date, amount_c, description, created_by) VALUES (?,?,?,?,?,?,?)",
            op.lease_id, "late_fee", op.fee_charge.period, op.fee_charge.due, op.fee_charge.amount_c, op.fee_charge.description, actorId);
          await audit(env, actorId, "create", "charges", cid, op.fee_charge);
        }
      }
      const id = await ins(env,
        "INSERT INTO payments(lease_id, received_date, amount_c, method, source_id, collected_by, for_period, notes, source_message, logged_by) VALUES (?,?,?,?,?,?,?,?,?,?)",
        op.lease_id, op.date, op.amount_c, op.method, op.source_id, op.collected_by, op.for_period, op.notes, sourceMessage, actorId);
      await audit(env, actorId, "create", "payments", id, op);
      return `P${id}`;
    }
    case "deposit": {
      let paymentId = null;
      if (op.kind === "applied_to_rent") {
        paymentId = await ins(env,
          "INSERT INTO payments(lease_id, received_date, amount_c, method, for_period, notes, source_message, logged_by) VALUES (?,?,?,'deposit_applied',?,?,?,?)",
          op.lease_id, op.date, op.amount_c, op.apply_period, "Security deposit applied to rent — non-refundable", sourceMessage, actorId);
      }
      const id = await ins(env,
        "INSERT INTO deposit_events(lease_id, event_date, kind, amount_c, source_id, payment_id, notes, logged_by) VALUES (?,?,?,?,?,?,?,?)",
        op.lease_id, op.date, op.kind, op.amount_c, op.source_id, paymentId, op.notes, actorId);
      await audit(env, actorId, "create", "deposit_events", id, op);
      return `D${id}`;
    }
    case "expense": {
      let vendorId = null;
      if (op.vendor) {
        const v = await env.DB.prepare("SELECT id FROM people WHERE is_vendor = 1 AND lower(full_name) = lower(?)").bind(op.vendor).first();
        vendorId = v ? v.id : await ins(env, "INSERT INTO people(full_name, display_name, is_vendor) VALUES (?,?,1)", op.vendor, op.vendor);
      }
      let projectId = null;
      if (op.project) {
        const p = await env.DB.prepare("SELECT id FROM projects WHERE lower(name) = lower(?)").bind(op.project).first();
        projectId = p ? p.id : await ins(env, "INSERT INTO projects(name, property_id, kind, start_date) VALUES (?,?,?,?)",
          op.project, op.splits.length === 1 ? op.splits[0].property_id : null, op.is_improvement ? "improvement" : "repair", op.date);
      }
      const hasFile = op.attach && file;
      const id = await ins(env,
        "INSERT INTO expenses(expense_date, amount_c, vendor_id, category_id, paid_with_id, project_id, is_improvement, description, receipt_status, source_message, logged_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        op.date, op.amount_c, vendorId, op.category_id, op.paid_with_id, projectId, op.is_improvement, op.description, hasFile ? "attached" : "missing", sourceMessage, actorId);
      for (const s of op.splits)
        await env.DB.prepare("INSERT INTO expense_splits(expense_id, property_id, unit_id, amount_c) VALUES (?,?,?,?)").bind(id, s.property_id, s.unit_id, s.amount_c).run();
      if (hasFile) await saveDoc(env, "expenses", id, "receipt", file, actorId);
      await audit(env, actorId, "create", "expenses", id, op);
      return `E${id}`;
    }
    case "transfer": {
      const id = await ins(env, "INSERT INTO transfers(transfer_date, from_id, to_id, amount_c, kind, notes, logged_by) VALUES (?,?,?,?,?,?,?)",
        op.date, op.from_id, op.to_id, op.amount_c, op.kind, op.notes, actorId);
      await audit(env, actorId, "create", "transfers", id, op);
      return `T${id}`;
    }
    case "other_income": {
      const id = await ins(env, "INSERT INTO other_income(received_date, property_id, unit_id, kind, amount_c, method, source_id, notes, logged_by) VALUES (?,?,?,?,?,?,?,?,?)",
        op.date, op.property_id, op.unit_id, op.kind, op.amount_c, op.method, op.source_id, op.notes, actorId);
      await audit(env, actorId, "create", "other_income", id, op);
      return `I${id}`;
    }
    case "new_lease": {
      // Re-check at save time: an earlier proposal may already have created this lease.
      const dupe = await env.DB.prepare(
        `SELECT l.id FROM leases l JOIN lease_tenants lt ON lt.lease_id = l.id JOIN people p ON p.id = lt.person_id
          WHERE l.unit_id = ? AND l.status IN ('pending','active','month_to_month') AND lower(p.full_name) = lower(?)`
      ).bind(op.unit_id, op.tenant_name).first();
      if (dupe) {
        if (op.attach && file) await saveDoc(env, "leases", dupe.id, "lease", file, actorId);
        return `L${dupe.id} (already existed${op.attach && file ? " — lease copy attached to it" : ""}; no duplicate made)`;
      }
      const existing = await env.DB.prepare(
        `SELECT p.id FROM people p WHERE p.is_tenant = 1 AND lower(p.full_name) = lower(?)
           AND NOT EXISTS (SELECT 1 FROM lease_tenants lt JOIN leases l ON l.id = lt.lease_id WHERE lt.person_id = p.id AND l.status IN ('active','month_to_month'))`
      ).bind(op.tenant_name).first();
      const personId = existing ? existing.id : await ins(env, "INSERT INTO people(full_name, display_name, is_tenant) VALUES (?,?,1)", op.tenant_name, op.tenant_name);
      const id = await ins(env,
        "INSERT INTO leases(unit_id, signed_date, start_date, first_term_end, monthly_rent_c, deposit_required_c, status, data_source, notes, first_month_c) VALUES (?,?,?,?,?,?,?,?,?,?)",
        op.unit_id, op.signed, op.start, op.term_end, op.rent_c, op.deposit_c, op.status, "Telegram bot", op.notes, op.first_c ?? null);
      await env.DB.prepare("INSERT INTO lease_tenants(lease_id, person_id, is_primary) VALUES (?,?,1)").bind(id, personId).run();
      if (op.attach && file) await saveDoc(env, "leases", id, "lease", file, actorId);
      await audit(env, actorId, "create", "leases", id, op);
      await billFromStart(env, id, op.first_c);
      return `L${id}`;
    }
    case "update_lease": {
      const before = await env.DB.prepare("SELECT * FROM leases WHERE id = ?").bind(op.lease_id).first();
      const keys = Object.keys(op.fields);
      if (keys.length)
        await env.DB.prepare(`UPDATE leases SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).bind(...keys.map((k) => op.fields[k]), op.lease_id).run();
      if (op.tenant_full_name && op.tenant_id)
        await env.DB.prepare("UPDATE people SET full_name = ?, display_name = ? WHERE id = ?").bind(op.tenant_full_name, op.tenant_full_name, op.tenant_id).run();
      if (op.attach && file) await saveDoc(env, "leases", op.lease_id, "lease", file, actorId);
      await env.DB.prepare("INSERT INTO audit_log(actor_id, action, entity_type, entity_id, before_json, after_json, via) VALUES (?,?,?,?,?,?, 'bot')")
        .bind(actorId, "update", "leases", op.lease_id, JSON.stringify(before), JSON.stringify(op)).run();
      return `L${op.lease_id}`;
    }
    case "end_lease": {
      await env.DB.prepare("UPDATE leases SET status = 'ended', end_date = ? WHERE id = ?").bind(op.end_date, op.lease_id).run();
      if (op.notes) await ins(env, "INSERT INTO notes(entity_type, entity_id, body, author_id) VALUES ('lease',?,?,?)", op.lease_id, op.notes, actorId);
      await audit(env, actorId, "update", "leases", op.lease_id, op);
      return `L${op.lease_id}`;
    }
    case "charge": {
      const id = await ins(env, "INSERT INTO charges(lease_id, kind, period, due_date, amount_c, description, created_by) VALUES (?,?,?,?,?,?,?)",
        op.lease_id, op.kind, op.period, op.due, op.amount_c, op.description, actorId);
      await audit(env, actorId, "create", "charges", id, op);
      return `C${id}`;
    }
    case "note": {
      const id = await ins(env, "INSERT INTO notes(entity_type, entity_id, body, author_id) VALUES (?,?,?,?)", op.entity_type, op.entity_id, op.body, actorId);
      await audit(env, actorId, "create", "notes", id, op);
      return `N${id}`;
    }
    case "attach": {
      await saveDoc(env, op.entity_type, op.entity_id, op.kind, file, actorId);
      if (op.entity_type === "expenses" && op.kind === "receipt")
        await env.DB.prepare("UPDATE expenses SET receipt_status = 'attached' WHERE id = ?").bind(op.entity_id).run();
      await audit(env, actorId, "update", op.entity_type, op.entity_id, { attached: op.kind });
      const prefix = Object.keys(REF_TABLES).find((k) => REF_TABLES[k] === op.entity_type);
      return `${prefix}${op.entity_id}`;
    }
    case "mileage": {
      await env.DB.prepare(
        `INSERT INTO mileage_readings(vehicle_id, period, odometer_start, odometer_end, logged_by) VALUES (?,?,?,?,?)
         ON CONFLICT(vehicle_id, period) DO UPDATE SET odometer_start = excluded.odometer_start, odometer_end = excluded.odometer_end, logged_by = excluded.logged_by`
      ).bind(op.vehicle_id, op.period, op.start, op.end, actorId).run();
      const row = await env.DB.prepare("SELECT id FROM mileage_readings WHERE vehicle_id = ? AND period = ?").bind(op.vehicle_id, op.period).first();
      await audit(env, actorId, "create", "mileage_readings", row.id, op);
      return `M${row.id}`;
    }
    case "rent_charges": {
      const n = await createRentCharges(env, op.period, actorId);
      return `${n} rent bills`;
    }
    case "late_fees": {
      for (const f of op.fees)
        await ins(env, "INSERT INTO charges(lease_id, kind, period, due_date, amount_c, description, created_by) VALUES (?,?,?,?,?,?,?)",
          f.lease_id, "late_fee", op.period, `${op.period}-06`, f.amount_c, `Late fee ${monthName(op.period)} - billed at ${f.approved_by || "an admin"}'s request`, actorId);
      await audit(env, actorId, "create", "charges", 0, op);
      return `${op.fees.length} late fees`;
    }
    case "rename": {
      await env.DB.prepare("UPDATE people SET full_name = ?, display_name = ? WHERE id = ?").bind(op.new, op.new, op.person_id).run();
      // Keep the old name as a nickname so it still works in chat.
      await env.DB.prepare("INSERT OR IGNORE INTO aliases(entity_type, entity_id, alias) VALUES ('person', ?, ?)").bind(op.person_id, op.old).run();
      if (op.is_user)
        await env.DB.prepare("UPDATE payment_sources SET name = replace(name, ?, ?) WHERE holder_id = ?").bind(op.old, op.new, op.person_id).run();
      await env.DB.prepare("INSERT INTO audit_log(actor_id, action, entity_type, entity_id, before_json, after_json, via) VALUES (?, 'update', 'people', ?, ?, ?, 'bot')")
        .bind(actorId, op.person_id, JSON.stringify({ name: op.old }), JSON.stringify({ name: op.new })).run();
      return `renamed`;
    }
    case "payment_adjust": {
      const before = await env.DB.prepare("SELECT * FROM payments WHERE id = ?").bind(op.id).first();
      if (op.fee_charge) {
        const has = await env.DB.prepare("SELECT 1 FROM charges WHERE lease_id = ? AND kind = 'late_fee' AND period = ? AND voided = 0").bind(op.lease_id, op.fee_charge.period).first();
        if (!has) {
          const cid = await ins(env, "INSERT INTO charges(lease_id, kind, period, due_date, amount_c, description, created_by) VALUES (?,?,?,?,?,?,?)",
            op.lease_id, "late_fee", op.fee_charge.period, op.fee_charge.due, op.fee_charge.amount_c, op.fee_charge.description, actorId);
          await audit(env, actorId, "create", "charges", cid, op.fee_charge);
        }
      }
      const notes = [before.notes, op.note].filter(Boolean).join(" | ") || null;
      await env.DB.prepare("UPDATE payments SET for_period = ?, notes = ? WHERE id = ?").bind(op.for_period, notes, op.id).run();
      await env.DB.prepare("INSERT INTO audit_log(actor_id, action, entity_type, entity_id, before_json, after_json, via) VALUES (?,?,?,?,?,?, 'bot')")
        .bind(actorId, "update", "payments", op.id, JSON.stringify(before), JSON.stringify(op)).run();
      return `P${op.id} updated`;
    }
    case "void": {
      const before = await env.DB.prepare(`SELECT * FROM ${op.table} WHERE id = ?`).bind(op.id).first();
      if (op.table === "leases") await env.DB.prepare("UPDATE leases SET status = 'void' WHERE id = ?").bind(op.id).run();
      else await env.DB.prepare(`UPDATE ${op.table} SET voided = 1 WHERE id = ?`).bind(op.id).run();
      // Undoing an applied deposit also undoes the payment it created.
      if (op.table === "deposit_events" && before && before.payment_id)
        await env.DB.prepare("UPDATE payments SET voided = 1 WHERE id = ?").bind(before.payment_id).run();
      await env.DB.prepare("INSERT INTO audit_log(actor_id, action, entity_type, entity_id, before_json, after_json, via) VALUES (?,?,?,?,?,?, 'bot')")
        .bind(actorId, "void", op.table, op.id, JSON.stringify(before), JSON.stringify({ reason: op.reason })).run();
      return `undone`;
    }
  }
  const extra = await executeProperty(env, op, { actorId, file, refs });
  if (extra) return extra;
  throw new Error("Unknown operation " + op.t);
}

export async function createRentCharges(env, period, actorId) {
  const rows = await rentChargePlan(env, period);
  for (const r of rows) {
    const due = `${period}-${String(r.due_day || 1).padStart(2, "0")}`;
    await env.DB.prepare("INSERT INTO charges(lease_id, kind, period, due_date, amount_c, description, created_by) VALUES (?,?,?,?,?,?,?)")
      .bind(r.lease_id, "rent", period, due, r.amount_c, `Rent ${period}`, actorId).run();
  }
  if (rows.length) await audit(env, actorId, "create", "charges", 0, { rent_charges: period, count: rows.length });
  return rows.length;
}
