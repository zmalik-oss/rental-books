// Loads reference data once per message and resolves names to database IDs.
import { norm, money } from "./util.js";

export async function loadContext(env) {
  const q = (sql) => env.DB.prepare(sql).all().then((r) => r.results);
  const [properties, units, leases, aliases, sources, categories, users, vehicles, balances] = await Promise.all([
    q(`SELECT p.id, p.code, p.name, p.rental_use_pct, p.owner_id, o.code AS owner_code, o.name AS owner_name
         FROM properties p JOIN owners o ON o.id = p.owner_id WHERE p.status = 'active' ORDER BY p.id`),
    q(`SELECT u.id, u.code, u.property_id, u.unit_type, u.friendly_name, u.asking_rent_c FROM units u WHERE u.active = 1 ORDER BY u.id`),
    q(`SELECT id, unit_id, status, monthly_rent_c, deposit_required_c, start_date, tenant_id, tenant_name FROM v_current_leases`),
    q(`SELECT entity_type, entity_id, alias FROM aliases`),
    q(`SELECT id, code, name, kind, holder_id, owner_id FROM payment_sources WHERE active = 1`),
    q(`SELECT id, code, name, schedule_e_line FROM categories`),
    q(`SELECT id, full_name, display_name, user_role, telegram_id FROM people WHERE is_user = 1`),
    q(`SELECT id, name FROM vehicles WHERE active = 1`),
    q(`SELECT unit_id, lease_id, balance_c, deposit_required_c, deposit_received_c, deposit_outstanding_c FROM v_rent_roll`),
  ]);
  return new Ctx({ properties, units, leases, aliases, sources, categories, users, vehicles, balances });
}

class Ctx {
  constructor(d) {
    Object.assign(this, d);
    this.propById = new Map(this.properties.map((p) => [p.id, p]));
    this.unitById = new Map(this.units.map((u) => [u.id, u]));
    this.balByUnit = new Map(this.balances.map((b) => [b.unit_id, b]));
  }

  leasesForUnit(unitId) {
    return this.leases.filter((l) => l.unit_id === unitId);
  }

  // Current lease for a unit: prefer active / month-to-month over pending.
  currentLease(unitId) {
    const ls = this.leasesForUnit(unitId);
    return ls.find((l) => l.status !== "pending") || ls[0] || null;
  }

  property(ref) {
    const r = norm(ref);
    if (!r) return null;
    let p = this.properties.find((x) => norm(x.code) === r || norm(x.name) === r);
    if (p) return p;
    const a = this.aliases.find((x) => x.entity_type === "property" && norm(x.alias) === r);
    if (a) return this.propById.get(a.entity_id);
    p = this.properties.filter((x) => norm(x.name).includes(r));
    return p.length === 1 ? p[0] : null;
  }

  // Returns { unit } or { error }. Accepts a unit code, or a current tenant's name / alias.
  unit(ref) {
    const r = norm(ref).replace(/'s room$/, "").replace(/'s$/, "");
    if (!r) return { error: "No room given." };
    const byCode = this.units.find((u) => norm(u.code) === r);
    if (byCode) return { unit: byCode };
    const byFriendly = this.units.filter((u) => u.friendly_name && norm(u.friendly_name) === r);
    if (byFriendly.length === 1) return { unit: byFriendly[0] };

    // Tenant names and person aliases
    const personIds = new Set(
      this.aliases.filter((a) => a.entity_type === "person" && norm(a.alias) === r).map((a) => a.entity_id)
    );
    const matches = this.leases.filter(
      (l) => l.tenant_name && (norm(l.tenant_name) === r || personIds.has(l.tenant_id) || norm(l.tenant_name).split(" ")[0] === r)
    );
    const unitIds = [...new Set(matches.map((l) => l.unit_id))];
    if (unitIds.length === 1) return { unit: this.unitById.get(unitIds[0]), lease: matches.length === 1 ? matches[0] : null };
    if (unitIds.length > 1)
      return { error: `"${ref}" matches more than one room: ${unitIds.map((id) => this.unitById.get(id).code).join(", ")}. Which one?` };
    const unitAlias = this.aliases.find((a) => a.entity_type === "unit" && norm(a.alias) === r);
    if (unitAlias) return { unit: this.unitById.get(unitAlias.entity_id) };
    return { error: `I couldn't find a room or current tenant called "${ref}".` };
  }

  source(code) {
    const r = norm(code);
    return this.sources.find((s) => norm(s.code) === r || norm(s.name) === r) || null;
  }

  category(code) {
    const r = norm(code);
    return this.categories.find((c) => norm(c.code) === r || norm(c.name) === r) || null;
  }

  user(ref) {
    const r = norm(ref);
    const direct = this.users.find((u) => norm(u.display_name) === r || norm(u.full_name) === r);
    if (direct) return direct;
    const a = this.aliases.find((x) => x.entity_type === "person" && norm(x.alias) === r && this.users.some((u) => u.id === x.entity_id));
    return a ? this.users.find((u) => u.id === a.entity_id) : null;
  }

  adminNames() {
    return this.users.filter((u) => u.user_role === "admin").map((u) => u.display_name).join(" or ");
  }

  // The person who pays bills out of pocket (holder of the PAYER source).
  payerName() {
    const s = this.sources.find((x) => x.code === "PAYER");
    const u = s && this.users.find((x) => x.id === s.holder_id);
    return u ? u.display_name : "the bill payer";
  }

  // Where bank payments land: the owner's dedicated account if there is one, else the shared account.
  bankFor(property) {
    const banks = this.sources.filter((s) => s.kind === "bank");
    return (property && banks.find((s) => s.owner_id === property.owner_id)) || banks.find((s) => s.owner_id == null) || null;
  }

  cashSourceFor(personId) {
    return this.sources.find((s) => s.kind === "cash" && s.holder_id === personId) || null;
  }

  vehicle(ref) {
    const r = norm(ref);
    return this.vehicles.find((v) => norm(v.name) === r) || (this.vehicles.length === 1 ? this.vehicles[0] : null);
  }

  // Compact reference sheet included in every prompt.
  describe() {
    const lines = [];
    lines.push("PROPERTIES (code | name | owner | also called):");
    for (const p of this.properties) {
      const aka = this.aliases.filter((a) => a.entity_type === "property" && a.entity_id === p.id).map((a) => a.alias);
      const pct = p.rental_use_pct < 1 ? ` | ${Math.round(p.rental_use_pct * 100)}% rental use` : "";
      lines.push(`- ${p.code} | ${p.name} | ${p.owner_name}${aka.length ? " | " + aka.join(", ") : ""}${pct}`);
    }
    lines.push("", "ROOMS (code | tenant | rent | balance owed | deposit):");
    for (const u of this.units) {
      const l = this.currentLease(u.id);
      const b = this.balByUnit.get(u.id) || {};
      const extra = this.leasesForUnit(u.id).filter((x) => x !== l).map((x) => ` [pending: ${x.tenant_name}]`).join("");
      let dep = "";
      if (l) dep = l.deposit_required_c == null ? "deposit unknown" : b.deposit_outstanding_c > 0 ? `deposit owed ${money(b.deposit_outstanding_c)}` : "deposit paid";
      const tenant = l ? l.tenant_name : "VACANT";
      const rent = l ? (l.monthly_rent_c == null ? "rent unknown" : money(l.monthly_rent_c)) : `asking ${money(u.asking_rent_c)}`;
      const person = l && this.aliases.filter((a) => a.entity_type === "person" && a.entity_id === l.tenant_id).map((a) => a.alias);
      lines.push(`- ${u.code} | ${tenant}${person && person.length ? ` (aka ${person.join(", ")})` : ""} | ${rent} | ${l ? "owes " + money(b.balance_c || 0) : "-"} | ${dep}${extra}`);
    }
    lines.push("", "MONEY SOURCES (code: name): " + this.sources.map((s) => `${s.code}: ${s.name}`).join("; "));
    lines.push("EXPENSE CATEGORIES (code: name): " + this.categories.map((c) => `${c.code}: ${c.name}`).join("; "));
    lines.push("PEOPLE USING THE BOT: " + this.users.map((u) => `${u.display_name} (${u.user_role})`).join(", "));
    lines.push("VEHICLES: " + this.vehicles.map((v) => v.name).join(", "));
    return lines.join("\n");
  }
}
