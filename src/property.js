// Tenant contact info, ID/document files, property work log, and recurring reminders.
import { cents, money, isDate, today, norm } from "./util.js";
import { saveFiles } from "./files.js";

const fail = (error) => ({ error });

export const WORK_CATEGORIES = ["hvac", "plumbing", "electrical", "appliance", "roof", "pest", "cleaning",
  "landscaping", "inspection", "painting", "flooring", "general", "other"];

export function addInterval(dateStr, n, unit) {
  const d = new Date(dateStr + "T12:00:00Z");
  if (unit === "day") d.setUTCDate(d.getUTCDate() + n);
  else if (unit === "week") d.setUTCDate(d.getUTCDate() + 7 * n);
  else if (unit === "month") {
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + n);
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last));
  } else if (unit === "year") d.setUTCFullYear(d.getUTCFullYear() + n);
  return d.toISOString().slice(0, 10);
}

const everyText = (n, unit) => (n ? `every ${n === 1 ? "" : n + " "}${unit}${n === 1 ? "" : "s"}` : "one time");

// Current tenant by room/name, or a past tenant by exact name.
async function resolveTenant(env, ctx, ref) {
  const u = ctx.unit(ref);
  if (!u.error) {
    const l = ctx.currentLease(u.unit.id);
    if (l && l.tenant_id) return { person_id: l.tenant_id, name: l.tenant_name, unit: u.unit.code, lease_id: l.id };
    return { error: `${u.unit.code} has no current tenant.` };
  }
  const p = await env.DB.prepare(
    `SELECT id, COALESCE(display_name, full_name) AS name FROM people
      WHERE is_tenant = 1 AND (lower(full_name) = lower(?) OR lower(display_name) = lower(?)
        OR id IN (SELECT entity_id FROM aliases WHERE entity_type = 'person' AND alias = ? COLLATE NOCASE))`
  ).bind(ref, ref, ref).all();
  if (p.results.length === 1) return { person_id: p.results[0].id, name: p.results[0].name, unit: null, lease_id: null };
  if (p.results.length > 1) return { error: `More than one tenant is called "${ref}". Use the room code.` };
  return { error: u.error };
}

async function findReminder(env, ctx, ref, propertyRef) {
  const m = String(ref || "").trim().toUpperCase().match(/^#?R\s*-?\s*(\d+)$/);
  if (m) {
    const r = await env.DB.prepare("SELECT * FROM reminders WHERE id = ?").bind(Number(m[1])).first();
    return r ? { reminder: r } : { error: `I can't find reminder ${ref}.` };
  }
  const prop = propertyRef ? ctx.property(propertyRef) : null;
  const { results } = await env.DB.prepare(
    `SELECT * FROM reminders WHERE active = 1 AND lower(title) LIKE ?${prop ? " AND property_id = ?" : ""} ORDER BY next_due`
  ).bind(`%${norm(ref)}%`, ...(prop ? [prop.id] : [])).all();
  if (results.length === 1) return { reminder: results[0] };
  if (!results.length) return { error: `I don't have an active reminder matching "${ref}"${prop ? " at " + prop.code : ""}.` };
  const list = results.slice(0, 10).map((r) => `R${r.id} ${r.title}${r.property_id ? " (" + ctx.propById.get(r.property_id)?.code + ")" : ""}`).join(", ");
  return { error: `Which one? ${list}` };
}

export async function planProperty(env, ctx, call, { speaker, file }) {
  const i = call.input;
  const t = today();
  const date = (d) => (isDate(d) ? d : t);

  switch (call.name) {
    case "record_notice": {
      const who = await resolveTenant(env, ctx, i.tenant);
      if (who.error) return fail(who.error);
      if (!who.lease_id) return fail(`${who.name} has no current lease to attach the notice to.`);
      const served = date(i.served_date);
      const days = Number.isInteger(i.days_to_cure) && i.days_to_cure > 0 ? i.days_to_cure : null;
      const deadline = days ? addInterval(served, days, "day") : null;
      const kindText = { pay_or_quit: "Pay-or-quit notice", lease_violation: "Lease violation notice", notice_to_vacate: "Notice to vacate", eviction_filing: "Eviction filing", other: "Notice" }[i.kind] || "Notice";
      const bal = await env.DB.prepare("SELECT balance_c FROM v_lease_balance WHERE lease_id = ?").bind(who.lease_id).first();
      const owed = i.amount_owed != null ? cents(i.amount_owed) : null;
      const body = `${kindText} served ${served}${i.served_how ? " (" + i.served_how + ")" : ""}` +
        (days ? `; ${days} days to ${i.kind === "pay_or_quit" ? "pay" : "comply"} — deadline ${deadline}` : "") +
        (owed != null ? `; amount demanded ${money(owed)}` : bal && bal.balance_c > 0 ? `; balance on record ${money(bal.balance_c)}` : "") +
        (i.note ? `. ${i.note}` : "") + ` (logged by ${speaker.display_name})`;
      const attach = Boolean(i.use_attached_file && file);
      const unit = ctx.unit(who.unit || "");
      return {
        op: { t: "notice", lease_id: who.lease_id, body, attach, kindText, deadline, tenant: who.name,
              property_id: unit.unit ? unit.unit.property_id : null, unit_id: unit.unit ? unit.unit.id : null },
        label: `⚖️ ${kindText} — ${who.name}${who.unit ? " (" + who.unit + ")" : ""}\n   Served ${served}${i.served_how ? " " + i.served_how : ""}` +
          (deadline ? ` · deadline ${deadline} (reminder set)` : "") +
          (owed != null ? ` · demanded ${money(owed)}` : bal && bal.balance_c > 0 ? ` · owes ${money(bal.balance_c)} on record` : "") +
          (attach ? "\n   📎 copy of the notice attached" : "\n   ⚠️ no copy attached — send the PDF with it"),
      };
    }
    case "update_tenant_info": {
      const who = await resolveTenant(env, ctx, i.tenant);
      if (who.error) return fail(who.error);
      const fields = {};
      for (const k of ["phone", "alt_phone", "email", "mailing_address", "preferred_contact"]) if (i[k]) fields[k] = String(i[k]).trim();
      if (!Object.keys(fields).length) return fail("What contact info should I save?");
      return {
        op: { t: "tenant_info", person_id: who.person_id, fields },
        label: `📇 ${who.name}${who.unit ? " (" + who.unit + ")" : ""}: ` + Object.entries(fields).map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`).join(", "),
      };
    }
    case "add_emergency_contact": {
      const who = await resolveTenant(env, ctx, i.tenant);
      if (who.error) return fail(who.error);
      if (!i.name || !(i.phone || i.email)) return fail("I need the emergency contact's name and a phone number or email.");
      return {
        op: { t: "emergency_contact", person_id: who.person_id, name: i.name, relationship: i.relationship || null, phone: i.phone || null, email: i.email || null, notes: i.notes || null },
        label: `🆘 Emergency contact for ${who.name}: ${i.name}${i.relationship ? " (" + i.relationship + ")" : ""} ${i.phone || ""} ${i.email || ""}`.trim(),
      };
    }
    case "save_tenant_file": {
      if (!file) return fail("Send the photo or PDF with the message.");
      const who = await resolveTenant(env, ctx, i.tenant);
      if (who.error) return fail(who.error);
      const onLease = i.kind === "lease" && who.lease_id;
      return {
        op: { t: "tenant_file", entity_type: onLease ? "leases" : "people", entity_id: onLease ? who.lease_id : who.person_id, kind: i.kind, description: i.description || null, attach: true },
        label: `🗂 Save ${i.kind.replace(/_/g, " ")} for ${who.name}${who.unit ? " (" + who.unit + ")" : ""}${i.description ? " — " + i.description : ""}`,
      };
    }
    case "log_work": {
      const p = ctx.property(i.property);
      if (!p) return fail(`Which property? I don't know "${i.property}".`);
      let unitId = null;
      if (i.unit) { const u = ctx.unit(i.unit); if (!u.error) unitId = u.unit.id; }
      const cat = WORK_CATEGORIES.includes(i.category) ? i.category : "general";
      let reminderId = null, reminderLabel = "";
      if (i.reminder) {
        const r = await findReminder(env, ctx, i.reminder, p.code);
        if (!r.error) { reminderId = r.reminder.id; reminderLabel = `\n   Counts as done for R${r.reminder.id} ${r.reminder.title}`; }
      }
      return {
        op: { t: "work", property_id: p.id, unit_id: unitId, date: date(i.date), category: cat, description: i.description, vendor: i.vendor || null,
              cost_c: i.cost != null ? cents(i.cost) : null, link_batch_expense: Boolean(i.cost != null && i.expense_in_same_message), reminder_id: reminderId },
        label: `🛠 Work at ${p.code}${i.unit ? " " + i.unit : ""} on ${date(i.date)}: ${i.description} (${cat})${i.vendor ? " · " + i.vendor : ""}${i.cost != null ? " · " + money(cents(i.cost)) : ""}${reminderLabel}`,
      };
    }
    case "create_reminder": {
      const props = [];
      const list = Array.isArray(i.properties) ? i.properties : i.properties ? [i.properties] : [];
      if (list.some((x) => norm(x) === "all")) props.push(...ctx.properties);
      else if (list.some((x) => norm(x) === "owners pay utilities" || norm(x) === "rooming houses"))
        props.push(...ctx.properties.filter((p) => ctx.units.some((u) => u.property_id === p.id && u.unit_type !== "whole_house")));
      else for (const x of list) { const p = ctx.property(x); if (!p) return fail(`I don't know the property "${x}".`); props.push(p); }
      const every_n = Number.isInteger(i.every_n) && i.every_n > 0 ? i.every_n : null;
      const every_unit = every_n ? (["day", "week", "month", "year"].includes(i.every_unit) ? i.every_unit : null) : null;
      if (every_n && !every_unit) return fail("How often — days, weeks, months, or years?");
      const first = isDate(i.first_due) ? i.first_due : every_n ? addInterval(t, every_n, every_unit) : null;
      if (!first) return fail("When should I remind you?");
      return {
        op: { t: "reminders", title: i.title, details: i.details || null, property_ids: props.map((p) => p.id), every_n, every_unit, first },
        label: `🔔 Reminder: "${i.title}" ${everyText(every_n, every_unit)}, first on ${first}` +
          `\n   ${props.length ? props.map((p) => p.code).join(", ") + (props.length > 1 ? " (tracked separately for each)" : "") : "not tied to a property"}`,
      };
    }
    case "complete_reminder": {
      const r = await findReminder(env, ctx, i.reminder, i.property);
      if (r.error) return fail(r.error);
      const rem = r.reminder;
      const done = date(i.date);
      const next = rem.every_n ? addInterval(done, rem.every_n, rem.every_unit) : null;
      const prop = rem.property_id ? ctx.propById.get(rem.property_id) : null;
      return {
        op: { t: "reminder_done", id: rem.id, done, next, property_id: rem.property_id, title: rem.title, note: i.note || null },
        label: `✅ Done: R${rem.id} ${rem.title}${prop ? " at " + prop.code : ""} on ${done}${next ? `\n   Next reminder ${next}` : " (one-time — closes it)"}`,
      };
    }
    case "cancel_reminder": {
      const r = await findReminder(env, ctx, i.reminder, i.property);
      if (r.error) return fail(r.error);
      return { op: { t: "reminder_cancel", id: r.reminder.id }, label: `🔕 Stop reminder R${r.reminder.id} ${r.reminder.title}` };
    }
  }
  return null;
}

export async function executeProperty(env, op, { actorId, file, refs }) {
  const run = (sql, ...b) => env.DB.prepare(sql).bind(...b).run();
  const audit = (action, type, id, after) =>
    run("INSERT INTO audit_log(actor_id, action, entity_type, entity_id, after_json, via) VALUES (?,?,?,?,?, 'bot')", actorId, action, type, id, JSON.stringify(after));
  switch (op.t) {
    case "notice": {
      const run2 = (sql, ...b) => env.DB.prepare(sql).bind(...b).run();
      const nid = (await run2("INSERT INTO notes(entity_type, entity_id, body, author_id) VALUES ('lease', ?, ?, ?)", op.lease_id, op.body, actorId)).meta.last_row_id;
      if (op.attach && file) await saveFiles(env, "leases", op.lease_id, "other", file, actorId, `${op.kindText} — copy as served`);
      if (op.deadline)
        await run2("INSERT INTO reminders(title, details, property_id, unit_id, next_due, created_by) VALUES (?,?,?,?,?,?)",
          `${op.kindText} deadline — ${op.tenant}`, "Check whether they paid / complied. If not, next step in the eviction process.", op.property_id, op.unit_id, op.deadline, actorId);
      await audit("create", "notes", nid, op);
      return `N${nid}`;
    }
    case "tenant_info": {
      const keys = Object.keys(op.fields);
      await run(`UPDATE people SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, ...keys.map((k) => op.fields[k]), op.person_id);
      await audit("update", "people", op.person_id, op.fields);
      return "contact info";
    }
    case "emergency_contact": {
      const id = (await run("INSERT INTO emergency_contacts(person_id, name, relationship, phone, email, notes, created_by) VALUES (?,?,?,?,?,?,?)",
        op.person_id, op.name, op.relationship, op.phone, op.email, op.notes, actorId)).meta.last_row_id;
      await audit("create", "emergency_contacts", id, op);
      return "emergency contact";
    }
    case "tenant_file": {
      if (!file) throw new Error("File missing");
      await saveFiles(env, op.entity_type, op.entity_id, op.kind, file, actorId, op.description);
      await audit("update", op.entity_type, op.entity_id, { attached: op.kind });
      return "tenant file";
    }
    case "work": {
      let vendorId = null;
      if (op.vendor) {
        const v = await env.DB.prepare("SELECT id FROM people WHERE is_vendor = 1 AND lower(full_name) = lower(?)").bind(op.vendor).first();
        vendorId = v ? v.id : (await run("INSERT INTO people(full_name, display_name, is_vendor) VALUES (?,?,1)", op.vendor, op.vendor)).meta.last_row_id;
      }
      let expenseId = null;
      if (op.link_batch_expense) {
        const e = [...(refs || [])].reverse().find((r) => /^E\d+$/.test(r));
        if (e) expenseId = Number(e.slice(1));
      }
      const id = (await run("INSERT INTO work_log(property_id, unit_id, work_date, category, description, vendor_id, cost_c, expense_id, reminder_id, logged_by) VALUES (?,?,?,?,?,?,?,?,?,?)",
        op.property_id, op.unit_id, op.date, op.category, op.description, vendorId, op.cost_c, expenseId, op.reminder_id, actorId)).meta.last_row_id;
      if (op.reminder_id) {
        const r = await env.DB.prepare("SELECT * FROM reminders WHERE id = ?").bind(op.reminder_id).first();
        const next = r.every_n ? addInterval(op.date, r.every_n, r.every_unit) : null;
        if (next) await run("UPDATE reminders SET last_done = ?, next_due = ? WHERE id = ?", op.date, next, r.id);
        else await run("UPDATE reminders SET last_done = ?, active = 0 WHERE id = ?", op.date, r.id);
      }
      if (file) await saveFiles(env, "work_log", id, "work_photo", file, actorId);
      await audit("create", "work_log", id, op);
      return `W${id}`;
    }
    case "reminders": {
      const ids = [];
      const targets = op.property_ids.length ? op.property_ids : [null];
      for (const pid of targets) {
        const id = (await run("INSERT INTO reminders(title, details, property_id, every_n, every_unit, next_due, created_by) VALUES (?,?,?,?,?,?,?)",
          op.title, op.details, pid, op.every_n, op.every_unit, op.first, actorId)).meta.last_row_id;
        ids.push(`R${id}`);
        await audit("create", "reminders", id, { ...op, property_id: pid });
      }
      return ids.length > 3 ? `${ids[0]}–${ids[ids.length - 1]}` : ids.join(", ");
    }
    case "reminder_done": {
      if (op.next) await run("UPDATE reminders SET last_done = ?, next_due = ? WHERE id = ?", op.done, op.next, op.id);
      else await run("UPDATE reminders SET last_done = ?, active = 0 WHERE id = ?", op.done, op.id);
      if (op.property_id)
        await run("INSERT INTO work_log(property_id, work_date, category, description, reminder_id, logged_by) VALUES (?,?,?,?,?,?)",
          op.property_id, op.done, "general", op.title + (op.note ? ` — ${op.note}` : ""), op.id, actorId);
      await audit("update", "reminders", op.id, { done: op.done, next: op.next });
      return `R${op.id}`;
    }
    case "reminder_cancel": {
      await run("UPDATE reminders SET active = 0 WHERE id = ?", op.id);
      await audit("update", "reminders", op.id, { active: 0 });
      return `R${op.id} stopped`;
    }
  }
  return null;
}

// ---------------------------------------------------------------- reports
export async function propertyReport(env, ctx, input) {
  const all = (sql, ...b) => env.DB.prepare(sql).bind(...b).all().then((r) => r.results);
  if (input.report === "tenant_info") {
    const who = await resolveTenant(env, ctx, input.unit || input.tenant || "");
    if (who.error) return who.error;
    const p = await env.DB.prepare("SELECT * FROM people WHERE id = ?").bind(who.person_id).first();
    const ec = await all("SELECT name, relationship, phone, email FROM emergency_contacts WHERE person_id = ?", who.person_id);
    const docs = await all(
      `SELECT kind, uploaded_at, description FROM documents WHERE (entity_type = 'people' AND entity_id = ?)
          OR (entity_type = 'leases' AND entity_id IN (SELECT lease_id FROM lease_tenants WHERE person_id = ?)) ORDER BY uploaded_at DESC`, who.person_id, who.person_id);
    return `📇 ${p.full_name}${who.unit ? " — " + who.unit : ""}\n` +
      `Phone: ${p.phone || "—"}${p.alt_phone ? " · alt " + p.alt_phone : ""}\nEmail: ${p.email || "—"}\n` +
      (p.mailing_address ? `Mailing address: ${p.mailing_address}\n` : "") +
      `Emergency contacts: ${ec.length ? ec.map((e) => `${e.name}${e.relationship ? " (" + e.relationship + ")" : ""} ${e.phone || ""} ${e.email || ""}`.trim()).join("; ") : "none on file"}\n` +
      `Files on file: ${docs.length ? docs.map((d) => `${d.kind.replace(/_/g, " ")} (${d.uploaded_at.slice(0, 10)})`).join(", ") : "none"}`;
  }
  if (input.report === "work_history") {
    const p = input.property ? ctx.property(input.property) : null;
    const rows = await all(
      `SELECT w.id, w.work_date, w.category, w.description, w.cost_c, pr.code, COALESCE(v.display_name, v.full_name) AS vendor
         FROM work_log w JOIN properties pr ON pr.id = w.property_id LEFT JOIN people v ON v.id = w.vendor_id
        WHERE w.voided = 0${p ? " AND w.property_id = ?" : ""} ORDER BY w.work_date DESC LIMIT 25`, ...(p ? [p.id] : []));
    if (!rows.length) return `No work logged${p ? " at " + p.code : ""} yet.`;
    return `🛠 Work history${p ? " — " + p.name : ""}:\n` + rows.map((r) =>
      `• W${r.id} ${r.work_date} ${r.code} ${r.category}: ${r.description}${r.vendor ? " · " + r.vendor : ""}${r.cost_c != null ? " · " + money(r.cost_c) : ""}`).join("\n");
  }
  if (input.report === "reminders") {
    const rows = await all(
      `SELECT r.id, r.title, r.next_due, r.every_n, r.every_unit, r.last_done, p.code FROM reminders r
         LEFT JOIN properties p ON p.id = r.property_id WHERE r.active = 1 ORDER BY r.next_due LIMIT 40`);
    if (!rows.length) return "No reminders set.";
    const t = today();
    return "🔔 Reminders:\n" + rows.map((r) =>
      `• R${r.id} ${r.title}${r.code ? " (" + r.code + ")" : ""} — ${r.next_due < t ? "⚠️ overdue since" : "next"} ${r.next_due}, ${everyText(r.every_n, r.every_unit)}${r.last_done ? ", last done " + r.last_done : ""}`).join("\n");
  }
  return null;
}

// Reminders to post today: due today, or overdue (repeated on Mondays).
export async function dueReminders(env, d, isMonday) {
  const { results } = await env.DB.prepare(
    `SELECT r.id, r.title, r.next_due, r.details, p.code FROM reminders r LEFT JOIN properties p ON p.id = r.property_id
      WHERE r.active = 1 AND (r.next_due = ? OR (r.next_due < ? AND ? = 1)) ORDER BY r.title, p.code`
  ).bind(d, d, isMonday ? 1 : 0).all();
  if (!results.length) return null;
  return "🔔 Reminders due:\n" + results.map((r) =>
    `• R${r.id} ${r.title}${r.code ? " at " + r.code : ""}${r.next_due < d ? ` (overdue since ${r.next_due})` : ""}${r.details ? " — " + r.details : ""}`).join("\n") +
    `\n\nWhen finished, say e.g. "filters done at ${results[0].code || "Elm"}".`;
}
