// Reports are calculated here from the database, never by the AI.
import { money, monthName, today, isPeriod } from "./util.js";
import { propertyReport } from "./property.js";

const all = (env, sql, ...b) => env.DB.prepare(sql).bind(...b).all().then((r) => r.results);

// What a lease still owes, split up. Payments pay the oldest charges first.
// pastRent = rent from months before `month`; fees = late fees; current = `month`'s rent; other = utilities, damage etc.
export async function owedBreakdown(env, leaseIds, month) {
  if (!leaseIds.length) return new Map();
  const q = leaseIds.map(() => "?").join(",");
  const ch = await all(env, `SELECT lease_id, kind, period, due_date, amount_c FROM charges WHERE voided = 0 AND lease_id IN (${q}) ORDER BY lease_id, due_date, id`, ...leaseIds);
  const pay = await all(env, `SELECT lease_id, SUM(amount_c) AS s FROM payments WHERE voided = 0 AND lease_id IN (${q}) GROUP BY lease_id`, ...leaseIds);
  const paid = new Map(pay.map((p) => [p.lease_id, p.s]));
  const out = new Map();
  for (const id of leaseIds) out.set(id, { pastRent: 0, fees: 0, current: 0, other: 0, credit: 0, months: new Set(), feeMonths: new Set() });
  const left = new Map(leaseIds.map((id) => [id, paid.get(id) || 0]));
  for (const c of ch) {
    const l = left.get(c.lease_id);
    const use = Math.min(l, c.amount_c);
    left.set(c.lease_id, l - use);
    const due = c.amount_c - use;
    if (!due) continue;
    const b = out.get(c.lease_id), per = c.period || (c.due_date || "").slice(0, 7);
    if (c.kind === "late_fee") { b.fees += due; b.feeMonths.add(per); }
    else if (c.kind === "rent" || c.kind === "opening_balance") {
      if (per && per >= month && c.kind === "rent") b.current += due; else { b.pastRent += due; if (per) b.months.add(per); }
    } else b.other += due;
  }
  for (const [id, l] of left) if (l > 0) out.get(id).credit = l;
  return out;
}
const mons = (set) => [...set].sort().map((p) => monthName(p).split(" ")[0]).join(", ");

export async function runReport(env, ctx, input) {
  const period = isPeriod(input.period) ? input.period : today().slice(0, 7);
  const prop = input.property ? ctx.property(input.property) : null;
  const pf = prop ? " AND property_code = ?" : "";
  const pb = prop ? [prop.code] : [];

  switch (input.report) {
    case "unpaid": {
      // "Behind" = still owed from months before `cut` (default: this month). This month's rent is listed separately.
      const cut = isPeriod(input.as_of) ? nextMonth(input.as_of) : today().slice(0, 7);
      const cutName = monthName(cut).split(" ")[0];
      const rows = await all(env, `SELECT lease_id, unit_code, tenant_name, balance_c FROM v_rent_roll WHERE lease_id IS NOT NULL AND balance_c > 0${pf} ORDER BY property_code, tenant_name`, ...pb);
      const bd = await owedBreakdown(env, rows.map((r) => r.lease_id), cut);
      const former = await all(env,
        `SELECT u.code AS unit_code, COALESCE(pe.display_name, pe.full_name) AS tenant_name, b.balance_c, l.end_date
           FROM leases l JOIN v_lease_balance b ON b.lease_id = l.id JOIN units u ON u.id = l.unit_id JOIN properties p ON p.id = u.property_id
           LEFT JOIN lease_tenants lt ON lt.lease_id = l.id AND lt.is_primary = 1 LEFT JOIN people pe ON pe.id = lt.person_id
          WHERE l.status = 'ended' AND b.balance_c > 0${prop ? " AND p.code = ?" : ""} ORDER BY l.end_date DESC`, ...pb);
      const deps = await all(env, `SELECT unit_code, tenant_name, deposit_outstanding_c FROM v_rent_roll WHERE deposit_outstanding_c > 0${pf} ORDER BY property_code, tenant_name`, ...pb);
      const behind = rows.filter((r) => { const b = bd.get(r.lease_id); return b.pastRent + b.fees + b.other > 0; });
      const notYet = rows.filter((r) => bd.get(r.lease_id).current > 0);
      if (!behind.length && !notYet.length && !former.length && !deps.length) return `✅ Nobody owes anything${prop ? " at " + prop.code : ""}.`;
      const nm = (r) => `${r.tenant_name} (${r.unit_code})`;
      const out = [];
      const pastTot = behind.reduce((x, r) => { const b = bd.get(r.lease_id); return x + b.pastRent + b.fees + b.other; }, 0);
      const label = isPeriod(input.as_of) ? `Behind as of the end of ${monthName(input.as_of).split(" ")[0]}` : `Behind from before ${cutName}`;
      out.push(`🔴 ${label}${prop ? " at " + prop.code : ""} (${behind.length} tenants, ${money(pastTot)}):`);
      if (!behind.length) out.push("• nobody");
      for (const r of behind) {
        const b = bd.get(r.lease_id);
        const parts = [];
        if (b.pastRent) parts.push(`${money(b.pastRent)} rent (${mons(b.months)})`);
        if (b.fees) parts.push(`${money(b.fees)} late fees (${mons(b.feeMonths)})`);
        if (b.other) parts.push(`${money(b.other)} other`);
        out.push(`• ${nm(r)}: ${parts.join(" + ")}`);
      }
      if (!isPeriod(input.as_of) || input.include_current) {
        const curTot = notYet.reduce((x, r) => x + bd.get(r.lease_id).current, 0);
        out.push("", `🟡 ${cutName} rent not paid yet (${notYet.length}, ${money(curTot)}):`);
        out.push(...(notYet.length ? notYet.map((r) => `• ${nm(r)}: ${money(bd.get(r.lease_id).current)}`) : ["• nobody"]));
      }
      if (deps.length)
        out.push("", `🔐 Deposits not paid yet (${money(deps.reduce((x, r) => x + r.deposit_outstanding_c, 0))}):`, ...deps.map((r) => `• ${nm(r)}: ${money(r.deposit_outstanding_c)}`));
      if (former.length)
        out.push("", `Former tenants still paying off (${money(former.reduce((x, r) => x + r.balance_c, 0))}):`, ...former.map((r) => `• ${r.tenant_name} (left ${r.unit_code} ${r.end_date}): ${money(r.balance_c)}`));
      return out.join("\n");
    }
    case "rent_roll": {
      const rows = await all(env, `SELECT property_code, unit_code, tenant_name, rent_c, occupancy, balance_c, start_date FROM v_rent_roll WHERE 1=1${pf} ORDER BY property_code, unit_code`, ...pb);
      const occ = rows.filter((r) => r.occupancy === "occupied");
      const upcoming = rows.filter((r) => r.occupancy === "pending");
      const rentNow = occ.reduce((x, r) => x + (r.rent_c || 0), 0);
      const rentAll = rentNow + upcoming.reduce((x, r) => x + (r.rent_c || 0), 0);
      const starts = upcoming.map((r) => (r.start_date ? dayShort(r.start_date) : "soon"));
      const head = `🏠 ${prop ? prop.name : "All properties"}: ${occ.length + upcoming.length}/${rows.length} rented` +
        (upcoming.length ? ` (${upcoming.length} starting ${[...new Set(starts)].join(", ")})` : "") +
        ` · rent ${money(rentNow)}/mo` + (upcoming.length ? `, ${money(rentAll)}/mo once ${upcoming.length > 1 ? "they start" : "it starts"}` : "");
      return head + "\n" + rows.map((r) => `• ${r.unit_code} ${r.occupancy === "vacant" ? "VACANT (asking " + money(r.rent_c) + ")"
        : `${r.tenant_name} ${r.rent_c == null ? "rent ?" : money(r.rent_c)}${r.occupancy === "pending" ? ` · starts ${r.start_date ? dayShort(r.start_date) : "soon"}` : ""}${r.balance_c > 0 ? " · owes " + money(r.balance_c) : ""}`}`).join("\n");
    }
    case "room": {
      const u = ctx.unit(input.unit || "");
      if (u.error) return u.error;
      const unit = u.unit;
      const leases = await all(env,
        `SELECT l.*, COALESCE(pe.display_name, pe.full_name) AS tenant FROM leases l
           LEFT JOIN lease_tenants lt ON lt.lease_id = l.id AND lt.is_primary = 1 LEFT JOIN people pe ON pe.id = lt.person_id
          WHERE l.unit_id = ? AND l.status != 'void' ORDER BY COALESCE(l.start_date, l.created_at) DESC`, unit.id);
      const out = [`🚪 ${unit.code} — lease history`];
      for (const l of leases) {
        const bal = await env.DB.prepare("SELECT balance_c FROM v_lease_balance WHERE lease_id = ?").bind(l.id).first();
        const dep = await env.DB.prepare("SELECT * FROM v_deposit_status WHERE lease_id = ?").bind(l.id).first();
        const docs = await env.DB.prepare("SELECT count(*) AS n FROM documents WHERE entity_type = 'leases' AND entity_id = ?").bind(l.id).first();
        out.push(`\nL${l.id} ${l.tenant} · ${money(l.monthly_rent_c)}/mo · ${l.status.replace(/_/g, "-")}` +
          `\n  ${l.start_date || "start ?"} → ${l.end_date || "present"}${l.first_term_end ? ` (first term ends ${l.first_term_end})` : ""}` +
          `\n  Balance ${money(bal.balance_c)} · Deposit ${dep.deposit_required_c == null ? "amount unknown" : `required ${money(dep.deposit_required_c)}, received ${money(dep.received_c)}${dep.applied_to_rent_c ? `, applied to rent ${money(dep.applied_to_rent_c)} (non-refundable)` : ""}${dep.outstanding_c > 0 ? ` ⚠️ ${money(dep.outstanding_c)} NOT paid` : ""}`}` +
          `\n  Signed lease on file: ${docs.n ? "yes" : "no"}`);
        const pays = await all(env, "SELECT id, received_date, amount_c, method FROM payments WHERE lease_id = ? AND voided = 0 ORDER BY received_date DESC LIMIT 5", l.id);
        if (pays.length) out.push("  Recent payments: " + pays.map((p) => `P${p.id} ${p.received_date} ${money(p.amount_c)} ${p.method}`).join("; "));
        const notes = await all(env, "SELECT body, created_at FROM notes WHERE entity_type = 'lease' AND entity_id = ? AND superseded_by IS NULL ORDER BY id DESC LIMIT 5", l.id);
        if (notes.length) out.push("  Notes: " + notes.map((n) => `${n.created_at.slice(0, 10)} ${n.body}`).join(" | "));
      }
      if (!leases.length) out.push("No leases on record.");
      return out.join("\n");
    }
    case "statement":
      return statement(env, ctx, input);
    case "cash_on_hand": {
      const rows = await all(env, "SELECT name, on_hand_c FROM v_cash_on_hand");
      return "💵 Cash being held:\n" + rows.map((r) => `• ${r.name}: ${money(r.on_hand_c)}`).join("\n");
    }
    case "payer_balance": {
      const r = await env.DB.prepare("SELECT * FROM v_payer_balance").first();
      const who = ctx.payerName();
      return `👴 ${who} has paid ${money(r.paid_out_c)} in bills, been paid back ${money(r.reimbursed_c)}.\nStill owed to ${who}: ${money(r.owed_to_payer_c)}`;
    }
    case "missing_receipts": {
      const rows = await all(env, "SELECT id, expense_date, amount_c, description FROM v_missing_receipts ORDER BY expense_date");
      if (!rows.length) return "✅ Every expense has a receipt.";
      return `🧾 ${rows.length} expenses need a receipt (send a photo and say "receipt for E12"):\n` +
        rows.slice(0, 25).map((r) => `• E${r.id} ${r.expense_date} ${money(r.amount_c)} — ${r.description}`).join("\n");
    }
    case "month_summary": {
      const inc = await all(env, `SELECT property_code, SUM(amount_c) AS c FROM v_income_lines WHERE substr(income_date,1,7) = ?${pf} GROUP BY property_code`, period, ...pb);
      const exp = await all(env, `SELECT property_code, SUM(CASE WHEN deductible = 1 AND is_improvement = 0 THEN rental_share_c ELSE 0 END) AS c,
                                         SUM(CASE WHEN is_improvement = 1 THEN gross_c ELSE 0 END) AS imp
                                    FROM v_expense_lines WHERE substr(expense_date,1,7) = ?${pf} GROUP BY property_code`, period, ...pb);
      const codes = [...new Set([...inc.map((r) => r.property_code), ...exp.map((r) => r.property_code)])].sort();
      if (!codes.length) return `Nothing recorded for ${monthName(period)} yet.`;
      let ti = 0, te = 0, timp = 0;
      const lines = codes.map((c) => {
        const i = inc.find((r) => r.property_code === c)?.c || 0;
        const e = exp.find((r) => r.property_code === c);
        ti += i; te += e?.c || 0; timp += e?.imp || 0;
        return `• ${c}: income ${money(i)} · expenses ${money(e?.c || 0)} · net ${money(i - (e?.c || 0))}${e?.imp ? ` · improvements ${money(e.imp)}` : ""}`;
      });
      return `📊 ${monthName(period)}${prop ? " — " + prop.code : ""}\n${lines.join("\n")}\nTOTAL: income ${money(ti)} · expenses ${money(te)} · net ${money(ti - te)}` +
        (timp ? `\n(Improvements ${money(timp)} are depreciated, not deducted.)` : "") +
        "\nMortgage interest only counts once mortgage payments are logged.";
    }
    case "deposits": {
      // Lead with the tenant's name; the room goes in brackets.
      const rows = await all(env, `SELECT r.property_code, r.unit_code, r.tenant_name, r.deposit_required_c, r.deposit_received_c, r.deposit_outstanding_c
                                     FROM v_rent_roll r WHERE r.lease_id IS NOT NULL${pf} ORDER BY r.property_code, r.tenant_name`, ...pb);
      const owed = rows.filter((r) => r.deposit_outstanding_c > 0);
      const unknown = rows.filter((r) => r.deposit_required_c == null);
      const held = rows.filter((r) => r.deposit_required_c != null && !(r.deposit_outstanding_c > 0));
      const name = (r) => `${r.tenant_name || "?"} (${r.unit_code})`;
      const out = [`🔐 Deposits${prop ? " — " + prop.code : ""}`, "", `Not paid yet (${owed.length}):`];
      out.push(...(owed.length ? owed.map((r) => `• ${name(r)}: owes ${money(r.deposit_outstanding_c)} of ${money(r.deposit_required_c)}`) : ["• none"]));
      out.push("", `No deposit info on file (${unknown.length}):`);
      if (!unknown.length) out.push("• none");
      for (const pc of [...new Set(unknown.map((r) => r.property_code))])
        out.push(`${pc}: ` + unknown.filter((r) => r.property_code === pc).map(name).join(", "));
      out.push("", `Paid / on file: ${held.length}`);
      return out.join("\n");
    }
    case "vacancies": {
      const rows = await all(env, `SELECT unit_code, rent_c FROM v_rent_roll WHERE occupancy = 'vacant'${pf} ORDER BY property_code, unit_code`, ...pb);
      const pend = await all(env, "SELECT unit_code, tenant_name FROM v_current_leases WHERE status = 'pending'");
      return `🔑 Vacant (${rows.length}): ` + (rows.map((r) => `${r.unit_code} (${money(r.rent_c)})`).join(", ") || "none") +
        (pend.length ? `\nSigned, not moved in: ` + pend.map((p) => `${p.unit_code} ${p.tenant_name}`).join(", ") : "");
    }
    case "recent": {
      const rows = await all(env, "SELECT at, entity_type, entity_id, action FROM audit_log WHERE via = 'bot' ORDER BY id DESC LIMIT 15");
      const pre = { payments: "P", deposit_events: "D", expenses: "E", transfers: "T", other_income: "I", charges: "C", leases: "L", notes: "N", mileage_readings: "M" };
      return "🕘 Last entries:\n" + rows.map((r) => `• ${r.at.slice(0, 16)} ${r.action} ${pre[r.entity_type] || r.entity_type}${r.entity_id || ""}`).join("\n");
    }
  }
  return (await propertyReport(env, ctx, input)) || "I don't have that report yet.";
}

// ---- Balance breakdown ("how did you get $X?") ---------------------------------------------
// One line per month, oldest first, with a running balance. Starts from the last time the
// tenant owed nothing; if that is more than SHOW_MONTHS ago, older months collapse into one
// "carried in" line. itemized = one line per charge/payment instead of per month.
const SHOW_MONTHS = 6;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monShort = (p) => MON[Number(p.slice(5, 7)) - 1];
const dayShort = (d) => `${monShort(d)} ${Number(d.slice(8, 10))}`;
const KIND = { rent: "rent", late_fee: "late fee", opening_balance: "earlier balance", utility: "utilities", damage: "damage", other: "other" };

async function findStatementLease(env, ctx, ref) {
  const u = ctx.unit(ref || "");
  if (!u.error) {
    const l = u.lease || ctx.currentLease(u.unit.id);
    if (l) return { lease_id: l.id, tenant: l.tenant_name, unit: u.unit.code };
  }
  // Former tenants (or a tenant name the room lookup didn't catch): most recent lease for that name.
  const r = await env.DB.prepare(
    `SELECT l.id, COALESCE(pe.display_name, pe.full_name) AS tenant, un.code AS unit
       FROM leases l JOIN lease_tenants lt ON lt.lease_id = l.id JOIN people pe ON pe.id = lt.person_id JOIN units un ON un.id = l.unit_id
      WHERE l.status != 'void' AND (lower(pe.full_name) = lower(?) OR lower(pe.display_name) = lower(?)
         OR pe.id IN (SELECT entity_id FROM aliases WHERE entity_type = 'person' AND alias = ? COLLATE NOCASE))
      ORDER BY COALESCE(l.start_date, l.created_at) DESC LIMIT 1`).bind(ref, ref, ref).first();
  if (r) return { lease_id: r.id, tenant: r.tenant, unit: r.unit };
  return { error: u.error || `I couldn't find "${ref}".` };
}

async function statement(env, ctx, input) {
  const who = await findStatementLease(env, ctx, input.unit || input.tenant || "");
  if (who.error) return who.error;
  const charges = await all(env, "SELECT id, kind, period, due_date AS d, amount_c FROM charges WHERE lease_id = ? AND voided = 0", who.lease_id);
  const pays = await all(env, "SELECT id, received_date AS d, amount_c, method FROM payments WHERE lease_id = ? AND voided = 0", who.lease_id);
  const events = [
    ...charges.map((c) => ({ d: c.d, c: c.amount_c, kind: c.kind, period: c.period, ref: "C" + c.id })),
    ...pays.map((p) => ({ d: p.d, c: -p.amount_c, method: p.method, ref: "P" + p.id })),
  ].sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : b.c - a.c)); // same day: charge before payment
  const title = `📄 ${who.tenant} — ${who.unit}`;
  // Deposit is tracked separately from rent; always say if any of it is still owed.
  const dep = await env.DB.prepare("SELECT deposit_required_c, received_c, held_refundable_c, outstanding_c FROM v_deposit_status WHERE lease_id = ?").bind(who.lease_id).first();
  const depDue = dep && dep.outstanding_c > 0 ? await env.DB.prepare(
    `SELECT r.next_due FROM reminders r JOIN leases l ON l.unit_id = r.unit_id WHERE l.id = ? AND r.active = 1 AND lower(r.title) LIKE '%deposit%' ORDER BY r.next_due LIMIT 1`).bind(who.lease_id).first() : null;
  const depOwed = dep && dep.outstanding_c > 0 ? dep.outstanding_c : 0;
  const depLine = !dep || dep.deposit_required_c == null ? "Deposit: amount not on file"
    : depOwed ? `🔐 Deposit: owes ${money(depOwed)}${dep.received_c ? ` (paid ${money(dep.received_c)} of ${money(dep.deposit_required_c)})` : ""}${depDue ? ` · due ${dayShort(depDue.next_due)}` : ""}`
    : `Deposit: ${money(dep.held_refundable_c)} held`;
  if (!events.length) return `${title}\nNothing billed or paid yet.\n${depLine}`;

  let bal = 0, lastZero = -1;
  events.forEach((e, i) => { bal += e.c; e.bal = bal; if (bal <= 0) lastZero = i; });
  const total = bal;
  const b = (await owedBreakdown(env, [who.lease_id], today().slice(0, 7))).get(who.lease_id);
  const owedLines = [];
  if (b.pastRent) owedLines.push(`Past-due rent: ${money(b.pastRent)} (${mons(b.months)})`);
  if (b.fees) owedLines.push(`Late fees: ${money(b.fees)} (${mons(b.feeMonths)})`);
  if (b.current) owedLines.push(`${monthName(today().slice(0, 7)).split(" ")[0]} rent not paid yet: ${money(b.current)}`);
  if (b.other) owedLines.push(`Other charges: ${money(b.other)}`);
  const rentLine = total > 0 ? owedLines.join("\n") : total < 0 ? `Rent: credit of ${money(-total)} (paid ahead)` : "Rent: all paid up ✅";
  const owedAll = Math.max(total, 0) + depOwed;
  const head = `${title}\n${owedAll > 0 ? `Owes ${money(owedAll)} in total` : "Owes nothing ✅"}\n${rentLine}\n${depLine}`;
  if (total <= 0 && !input.itemized) {
    const lp = pays.sort((a, b) => (a.d < b.d ? 1 : -1))[0];
    return head + (lp ? `\nLast payment: ${dayShort(lp.d)}, ${money(lp.amount_c)}` : "");
  }

  let rest = events.slice(lastZero + 1);
  let carried = lastZero >= 0 ? events[lastZero].bal : 0;
  const month = (e) => e.d.slice(0, 7);
  const months = [...new Set(rest.map(month))];
  let fromLabel = null;
  if (months.length > SHOW_MONTHS) {
    const firstShown = months[months.length - SHOW_MONTHS];
    const older = rest.filter((e) => month(e) < firstShown);
    carried = older[older.length - 1].bal;
    rest = rest.filter((e) => month(e) >= firstShown);
    fromLabel = monthName(firstShown).split(" ")[0];
  }

  const lines = [head, ""];
  if (carried > 0) lines.push(`Owed before ${fromLabel || dayShort(rest[0].d)}: ${money(carried)}`);
  if (input.itemized) {
    for (const e of rest) {
      const what = e.c > 0 ? `${KIND[e.kind] || e.kind}${e.period ? " " + monShort(e.period) : ""}` : e.method && e.method !== "other" ? `paid (${e.method.replace("_", " ")})` : "paid";
      lines.push(`${dayShort(e.d)} · ${what} ${e.c > 0 ? "+" : "−"}${money(Math.abs(e.c))} → ${money(e.bal)}`);
    }
  } else {
    for (const m of [...new Set(rest.map(month))]) {
      const es = rest.filter((e) => month(e) === m);
      const billed = {};
      for (const e of es.filter((x) => x.c > 0)) billed[e.kind] = (billed[e.kind] || 0) + e.c;
      const paid = es.filter((x) => x.c < 0);
      const paidSum = -paid.reduce((x, e) => x + e.c, 0);
      const billText = Object.entries(billed).map(([k, c]) => `${KIND[k] || k} ${money(c)}`).join(" + ") || "nothing billed";
      const paidText = paidSum ? `paid ${money(paidSum)}${paid.length > 1 ? ` (${paid.length} payments)` : ""}` : "paid $0";
      lines.push(`${monShort(m)}: ${billText} · ${paidText} → ${money(es[es.length - 1].bal)}`);
    }
  }
  const lp = [...pays].sort((a, b) => (a.d < b.d ? 1 : -1))[0];
  lines.push("", lp ? `Last payment: ${dayShort(lp.d)}, ${money(lp.amount_c)}` : "No payments yet.");
  if (!input.itemized) lines.push(`(Say "itemize" for every entry.)`);
  return lines.join("\n");
}

function nextMonth(p) {
  const [y, m] = p.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}
