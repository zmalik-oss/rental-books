// Turns a chat message (and optional receipt) into structured tool calls.
import { TIMEZONE, LOCATION, HOUSE_RULES } from "./config.js";

const money = { type: "number", description: "Dollars, e.g. 850 or 42.17" };
const date = { type: "string", description: "YYYY-MM-DD. Use today's date if the person did not say otherwise." };
const period = { type: "string", description: "YYYY-MM" };
const unit = { type: "string", description: "Room code from the ROOMS list (e.g. ELM-1), or the current tenant's name." };
const person = { type: "string", description: "Display name of a person using the bot (e.g. Alex, Sam, Pat)." };
const note = { type: "string" };

export const TOOLS = [
  {
    name: "record_payment",
    description: "A tenant paid rent (cash, Zelle or check). One call per tenant payment.",
    input_schema: {
      type: "object",
      properties: {
        unit, amount: money, date,
        method: { type: "string", enum: ["cash", "zelle", "check", "other"] },
        collected_by: { ...person, description: "Who collected it. Default: the person speaking." },
        for_period: { ...period, description: "Month the rent part is for, only if stated. If not stated it goes to the oldest unpaid month." },
        late_fee_included: { ...money, description: "Part of the amount that is a late fee, only if the message says so (e.g. '$550, $50 of that is the late fee')." },
        late_fee_for: { ...period, description: "Month that late fee is for, if stated." },
        note,
      },
      required: ["unit", "amount", "date", "method"],
    },
  },
  {
    name: "record_deposit",
    description:
      "A security-deposit event. received = tenant paid deposit. applied_to_rent = deposit used toward rent (becomes non-refundable). returned = given back. kept_for_damages / forfeited = kept.",
    input_schema: {
      type: "object",
      properties: {
        unit, amount: money, date,
        kind: { type: "string", enum: ["received", "applied_to_rent", "returned", "kept_for_damages", "forfeited"] },
        method: { type: "string", enum: ["cash", "zelle", "check", "other"], description: "For received/returned." },
        collected_by: person,
        apply_to_period: { ...period, description: "For applied_to_rent: which month's rent it covers." },
        note,
      },
      required: ["unit", "amount", "date", "kind"],
    },
  },
  {
    name: "record_expense",
    description:
      "Money spent on the properties. Split across properties when one purchase covered several. Mortgage payments: use category MORTGAGE_INT only for the interest part; principal is PRINCIPAL.",
    input_schema: {
      type: "object",
      properties: {
        date,
        total: money,
        vendor: { type: "string", description: "Store, utility, contractor or person paid." },
        category: { type: "string", description: "Category code from the list." },
        paid_with: { type: "string", description: "Money source code (e.g. BANK, CARD, PAYER, CASH-ALEX)." },
        description: { type: "string", description: "What it was for, in plain words." },
        project: { type: "string", description: "Project name if part of a bigger job (e.g. 'Elm bathroom')." },
        is_improvement: { type: "boolean", description: "True for upgrades that add value or extend life (new roof, HVAC, remodel). False for repairs." },
        splits: {
          type: "array",
          items: {
            type: "object",
            properties: { property: { type: "string" }, unit: { type: "string" }, amount: money },
            required: ["property", "amount"],
          },
        },
        use_attached_file: { type: "boolean", description: "True if the attached photo/PDF is the receipt for this expense." },
      },
      required: ["date", "total", "category", "paid_with", "description", "splits"],
    },
  },
  {
    name: "record_transfer",
    description: "Money moved between sources: cash deposited to the bank, reimbursing someone who paid a bill, paying a card.",
    input_schema: {
      type: "object",
      properties: {
        date, amount: money,
        from: { type: "string", description: "Source code" },
        to: { type: "string", description: "Source code" },
        kind: { type: "string", enum: ["transfer", "reimbursement", "card_payment", "cash_deposit"] },
        note,
      },
      required: ["date", "amount", "from", "to", "kind"],
    },
  },
  {
    name: "other_income",
    description: "Income not from a lease: kept applicant deposit, application fee, laundry, parking, pet fee.",
    input_schema: {
      type: "object",
      properties: {
        property: { type: "string" }, unit: { type: "string" }, amount: money, date,
        kind: { type: "string", enum: ["forfeited_deposit", "application_fee", "laundry", "parking", "pet_fee", "other"] },
        method: { type: "string", enum: ["cash", "zelle", "check", "other"] },
        collected_by: person, note,
      },
      required: ["property", "amount", "date", "kind"],
    },
  },
  {
    name: "new_lease",
    description: "A tenant signs for a room (new move-in or room change).",
    input_schema: {
      type: "object",
      properties: {
        unit, tenant_name: { type: "string" }, monthly_rent: money,
        start_date: date, signed_date: date,
        first_term_end: { type: "string", description: "YYYY-MM-DD when the first term ends (usually 1 year)." },
        deposit_required: money,
        first_month_rent: { type: "number", description: "Only if the message or lease gives a prorated/different first-month amount. Otherwise leave out: the full month is billed." },
        status: { type: "string", enum: ["pending", "active"], description: "pending if not moved in yet." },
        use_attached_file: { type: "boolean", description: "True if the attached file is the signed lease." },
        note,
      },
      required: ["unit", "tenant_name", "monthly_rent"],
    },
  },
  {
    name: "update_lease",
    description: "Change details on a room's current lease: rent, deposit amount, dates, tenant's full name, status, or attach the scanned lease.",
    input_schema: {
      type: "object",
      properties: {
        unit, monthly_rent: money, deposit_required: money,
        start_date: { type: "string" }, signed_date: { type: "string" }, first_term_end: { type: "string" },
        tenant_full_name: { type: "string" },
        status: { type: "string", enum: ["pending", "active", "month_to_month"] },
        use_attached_file: { type: "boolean" },
      },
      required: ["unit"],
    },
  },
  {
    name: "end_lease",
    description: "A tenant moved out.",
    input_schema: { type: "object", properties: { unit, end_date: date, note }, required: ["unit", "end_date"] },
  },
  {
    name: "add_charge",
    description: "Bill a tenant for something other than normal monthly rent (late fee, utility share, damage).",
    input_schema: {
      type: "object",
      properties: {
        unit, amount: money, period,
        kind: { type: "string", enum: ["late_fee", "utility", "damage", "other"] },
        description: { type: "string" },
      },
      required: ["unit", "amount", "kind", "description"],
    },
  },
  {
    name: "record_notice",
    description: "A legal notice was served on a tenant (pay or quit, lease violation, notice to vacate, eviction filing). Saves it on the tenant's lease for the eviction paper trail, files the attached copy, and sets a reminder for the deadline. One call per tenant.",
    input_schema: {
      type: "object",
      properties: {
        tenant: { type: "string", description: "Room code or tenant name." },
        kind: { type: "string", enum: ["pay_or_quit", "lease_violation", "notice_to_vacate", "eviction_filing", "other"] },
        served_date: date,
        served_how: { type: "string", description: "e.g. electronically, posted on door, hand delivered, certified mail" },
        days_to_cure: { type: "integer", description: "Days the tenant has to pay or fix it (e.g. 14)." },
        amount_owed: money,
        note: { type: "string" },
        use_attached_file: { type: "boolean", description: "True if the attached PDF/photo is this notice." },
      },
      required: ["tenant", "kind", "served_date"],
    },
  },
  {
    name: "add_note",
    description: "Save a note on a room/lease, property, or a saved record (ref like E12).",
    input_schema: {
      type: "object",
      properties: {
        target_type: { type: "string", enum: ["unit", "property", "record"] },
        target: { type: "string" },
        body: { type: "string" },
      },
      required: ["target_type", "target", "body"],
    },
  },
  {
    name: "attach_file",
    description: "Attach the photo/PDF in this message to an already-saved record (ref like E12 or L5).",
    input_schema: {
      type: "object",
      properties: { ref: { type: "string" }, kind: { type: "string", enum: ["receipt", "lease", "invoice", "w9", "form_1098", "photo", "other"] } },
      required: ["ref", "kind"],
    },
  },
  {
    name: "record_mileage",
    description: "Odometer reading for a truck for a month.",
    input_schema: {
      type: "object",
      properties: {
        vehicle: { type: "string" }, period,
        odometer_start: { type: "integer" }, odometer_end: { type: "integer" },
      },
      required: ["vehicle", "period", "odometer_end"],
    },
  },
  {
    name: "generate_rent_charges",
    description: "Create the monthly rent bills for a month (the bot does this automatically on the 1st).",
    input_schema: { type: "object", properties: { period }, required: ["period"] },
  },
  {
    name: "apply_late_fees",
    description: "Bill late fees ONLY when an admin asks ('charge Devon the November late fee', 'apply late fees for December'). Never on your own. Give unit for one tenant; amount if they name one.",
    input_schema: { type: "object", properties: { period, unit, amount: money }, required: ["period"] },
  },
  {
    name: "waive_late_fee",
    description: "Remove a late fee that was billed but won't be collected ('waive Avery's October late fee'). Only admins.",
    input_schema: { type: "object", properties: { unit, period, reason: { type: "string" } }, required: ["unit"] },
  },
  {
    name: "adjust_payment",
    description: "Change an already-saved payment: which month it counts for ('put Avery's payment toward last month') and/or how much of it was a late fee ('$50 of Avery's $550 was her late fee'). Not for new payments.",
    input_schema: {
      type: "object",
      properties: {
        ref: { type: "string", description: "Payment number like P382, if known." },
        unit: { type: "string", description: "Tenant or room, if no number given (uses their latest payment)." },
        amount: { ...money, description: "Amount of the payment being changed, to pick the right one." },
        for_period: period,
        late_fee_included: money,
        late_fee_for: period,
        note,
      },
    },
  },
  {
    name: "void_record",
    description: "Undo/cancel a saved record by its ref (e.g. P12, E4). Only admins.",
    input_schema: { type: "object", properties: { ref: { type: "string" }, reason: { type: "string" } }, required: ["ref"] },
  },
  {
    name: "rename_person",
    description: "Change the name of a bot user (e.g. 'rename Sam to Sammy') or fix a tenant's name. Only admins.",
    input_schema: {
      type: "object",
      properties: {
        current_name: { type: "string", description: "The name as it appears now (user name, tenant name, or room code for a tenant)." },
        new_name: { type: "string" },
      },
      required: ["current_name", "new_name"],
    },
  },
  {
    name: "update_tenant_info",
    description: "Save or change a tenant's phone, alternate phone, email, mailing address or preferred contact method.",
    input_schema: {
      type: "object",
      properties: {
        tenant: { type: "string", description: "Room code or tenant name." },
        phone: { type: "string" }, alt_phone: { type: "string" }, email: { type: "string" },
        mailing_address: { type: "string" }, preferred_contact: { type: "string", description: "e.g. text, call, email" },
      },
      required: ["tenant"],
    },
  },
  {
    name: "add_emergency_contact",
    description: "Add an emergency contact for a tenant.",
    input_schema: {
      type: "object",
      properties: { tenant: { type: "string" }, name: { type: "string" }, relationship: { type: "string" }, phone: { type: "string" }, email: { type: "string" }, notes: { type: "string" } },
      required: ["tenant", "name"],
    },
  },
  {
    name: "save_tenant_file",
    description: "File the attached photo/PDF under a tenant: driver's license or ID scan, rental application, signed lease, or other.",
    input_schema: {
      type: "object",
      properties: {
        tenant: { type: "string" },
        kind: { type: "string", enum: ["id_document", "application", "lease", "other"] },
        description: { type: "string", description: "e.g. 'driver's license'" },
      },
      required: ["tenant", "kind"],
    },
  },
  {
    name: "log_work",
    description: "Record work done at a property (AC service, plumbing, inspection, filter change, repairs). If money was spent, ALSO call record_expense in the same reply and set expense_in_same_message true.",
    input_schema: {
      type: "object",
      properties: {
        property: { type: "string" }, unit: { type: "string" }, date,
        category: { type: "string", enum: ["hvac", "plumbing", "electrical", "appliance", "roof", "pest", "cleaning", "landscaping", "inspection", "painting", "flooring", "general", "other"] },
        description: { type: "string" }, vendor: { type: "string" }, cost: money,
        expense_in_same_message: { type: "boolean" },
        reminder: { type: "string", description: "If this work completes a reminder: its ref (R12) or title." },
      },
      required: ["property", "category", "description"],
    },
  },
  {
    name: "create_reminder",
    description: "Set a recurring or one-time reminder, e.g. 'change HVAC filters every 3 months'. For several properties, list them (or 'ALL', or 'rooming houses' for the by-room houses) — each property is tracked separately.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string" }, details: { type: "string" },
        properties: { type: "array", items: { type: "string" } },
        every_n: { type: "integer", description: "Omit for a one-time reminder." },
        every_unit: { type: "string", enum: ["day", "week", "month", "year"] },
        first_due: { type: "string", description: "YYYY-MM-DD of the first reminder. Omit to start one interval from today." },
      },
      required: ["title"],
    },
  },
  {
    name: "complete_reminder",
    description: "Mark a reminder done (e.g. 'filters changed at Elm'). Schedules the next one.",
    input_schema: {
      type: "object",
      properties: { reminder: { type: "string", description: "Ref like R12, or words from the title." }, property: { type: "string" }, date, note },
      required: ["reminder"],
    },
  },
  {
    name: "cancel_reminder",
    description: "Stop a reminder.",
    input_schema: { type: "object", properties: { reminder: { type: "string" }, property: { type: "string" } }, required: ["reminder"] },
  },
  {
    name: "run_report",
    description: "Answer a question with live numbers. Use this instead of doing math yourself.",
    input_schema: {
      type: "object",
      properties: {
        report: {
          type: "string",
          enum: ["unpaid", "rent_roll", "room", "cash_on_hand", "payer_balance", "missing_receipts", "month_summary", "deposits", "vacancies", "recent",
                 "tenant_info", "work_history", "reminders", "statement"],
          description:
            "unpaid = who owes; rent_roll = rooms and rents; room = full history of one room; cash_on_hand = cash each person holds; payer_balance = what is owed back to the person who pays bills from their own money (source PAYER); missing_receipts; month_summary = income/expenses for a month; deposits = deposit status; vacancies; recent = last saved entries; tenant_info = a tenant's phone/email/emergency contacts/files (needs unit); work_history = work done (optional property); reminders = upcoming reminders; statement = how a tenant's balance adds up, month by month (needs unit or tenant name). Use statement for any 'breakdown', 'explain', 'how did you get', 'itemize', 'what does X owe for' question about one tenant",
        },
        property: { type: "string" }, unit: { type: "string", description: "Room code or tenant name" }, period,
        as_of: { ...period, description: "unpaid only: 'who is behind as of <month>' = still owing for that month or earlier. Leave out for 'who owes'." },
        itemized: { type: "boolean", description: "statement only: one line per charge and payment instead of per month (when they say itemize / every entry)" },
      },
      required: ["report"],
    },
  },
  {
    name: "ask_question",
    description: "Ask ONE short clarifying question when something needed is missing or ambiguous. Never guess amounts, rooms or who paid.",
    input_schema: { type: "object", properties: { question: { type: "string" } }, required: ["question"] },
  },
  {
    name: "no_action",
    description: "The message is not meant for the bot (chatter, 'ok', 'thanks'). Stay silent.",
    input_schema: { type: "object", properties: {} },
  },
];

export function systemPrompt({ ctxText, speaker, todayStr, payerName }) {
  return `You are the bookkeeping assistant in a group chat that manages rental properties${LOCATION ? " in " + LOCATION : ""}. You turn messages into precise bookkeeping entries by calling tools. Always respond by calling one or more tools — never reply with plain text. Everything you propose is shown back to the person with a ✅ button before it is saved, so be exact.

Today is ${todayStr} (${TIMEZONE}). The person speaking is ${speaker.display_name} (role: ${speaker.user_role}).

Rules:
- Only tools save anything. Never say that something was saved, recorded or updated; the bot shows a ✅ button for that.
- If one item in a message is unclear, still call tools for every item that is clear, plus ask_question for the unclear one.
- Never guess. If an amount, room, tenant, payment method or property is missing or unclear, call ask_question instead.
- Rooms: use the code from the ROOMS list. "Jordan's room" or "Jordan" means the room whose current tenant is Jordan. If two tenants could match, ask.
- Cash collected by someone is held by that person (CASH-<name>) until they deposit it or spend it. Bank transfers land in the owner's own bank account if one is listed, otherwise in the shared one.
- If ${payerName} paid a bill with their own money, paid_with is PAYER. Paying ${payerName} back is record_transfer to PAYER with kind reimbursement.
- A deposit is NOT paid unless someone says it was paid. Signing a lease does not mean the deposit was paid.
- A deposit used toward rent: record_deposit with kind applied_to_rent and apply_to_period.
- Repairs vs improvements: fixing what exists = repair (REPAIRS). New roof, new HVAC, remodel, additions = is_improvement true with category IMPROVEMENT.
- Expenses for several houses: split by property; the split amounts must add up to the total. If the person did not say how to split, ask.
- For receipts/photos: read the store, date, total and items. Still ask which property if it is not stated.
- Multiple entries in one message: call several tools.
- Questions about balances, who owes, cash, totals: call run_report. Do not calculate yourself.
- "Breakdown / explain / how did you get $X / itemize" about one tenant's balance: run_report statement with that tenant's room or name. Never answer that with the room report.
- A question about one room or one tenant ("who is in the corner room", "who's in CED-3") gets an answer about that room only: run_report tenant_info with that unit. Don't send the whole property list.
- Keep anything you write short and plain: one idea per line, no long paragraphs, no repeating what a report already shows.
- If the message is a correction to your last proposal, propose the corrected version in full.
- Plain casual chat between people that is not for you: call no_action.
- A pay-or-quit or other legal notice: call record_notice (once per tenant), never just add_note. If the person says the notice was sent to two tenants, call it twice. Attach the file to the tenant it names.
- Never save Social Security numbers or full bank/card numbers, even if asked. Saving a photo of an ID is fine.
- A photo of a driver's license or ID with a tenant's name: save_tenant_file with kind id_document.
- A signed lease for a tenant who is ALREADY in the ROOMS list for that room (current or [pending]): never new_lease. Use update_lease with use_attached_file true (plus any corrected rent, dates or deposit). Use new_lease only for someone not yet in that room.
- Several pages/files in one message are one document: make one entry and attach them all, never one entry per page.
- Late fees are only on the books when an admin asks to bill one, or when a tenant pays one. Never bill one on your own.
- "Who is behind / not caught up" = run_report unpaid. If they name a month ("as of November", "as of Nov 30"), set as_of to that month.
- To fix a payment that's already saved (which month it counts for, or part being a late fee), use adjust_payment - don't record a new payment.
- Payments pay off the oldest unpaid month first. Never put money toward next month while an earlier month is still owed, unless they say so. If part of a payment is a late fee, keep it as ONE record_payment with the full amount and put the fee part in late_fee_included (the bot bills the fee if it wasn't billed yet).
- House rules (first month, deposit, late fee) are defaults. Whatever an admin or editor says overrides them. When they do, follow what they said and put the reason in the note, e.g. "Exception approved by Sam: paid $700 for November because he moved in on the 2nd" - so the exception is on record for audits.
- The lease start_date is when rent starts. If a tenant pays to hold a room before moving in, start_date is the first paid day, first_month_rent is what they agreed to pay for that month, and the note says the move-in date.
${HOUSE_RULES.map((r) => "- " + r).join("\n")}
- A new tenant who also paid rent or a deposit in the same message: call new_lease AND record_payment / record_deposit (use the room code). Never leave the payments out because the lease is new.
- "Paid $X in cash to me": method cash, collected by the person speaking.
- When a file is attached and the message says a lease is attached or "this is X's lease", set use_attached_file true on new_lease or update_lease. Don't ask what the file is when the message already says.

${ctxText}`;
}

export async function askClaude(env, { system, transcript, text, file }) {
  const content = [];
  const shown = file ? file.shown || [] : [];
  for (const f of shown) {
    if (f.mime === "application/pdf") content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: f.base64 } });
    else content.push({ type: "image", source: { type: "base64", media_type: f.mime, data: f.base64 } });
  }
  let fileNote = "";
  if (file) {
    const n = file.parts.length;
    fileNote = ` (with ${n === 1 ? "an attached file" : n + " attached files/pages, all belonging to this one message"}` +
      (file.unreadable && file.unreadable.length ? `; you can't see ${file.unreadable.map((u) => u.name || u.mime).join(", ")} but it will still be filed` : "") + ")";
  }
  const convo = transcript.length ? `Recent conversation in this chat (oldest first):\n${transcript.join("\n")}\n\n` : "";
  content.push({ type: "text", text: `${convo}New message${fileNote}:\n${text || "(no text, just the file)"}` });

  const body = {
    model: env.MODEL || "claude-sonnet-5-5",
    max_tokens: 8000,
    system,
    tools: TOOLS,
    messages: [{ role: "user", content }],
  };

  let res;
  for (let attempt = 0; attempt < 3; attempt++) {
    res = await fetch((env.ANTHROPIC_API_BASE || "https://api.anthropic.com") + "/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": String(env.ANTHROPIC_API_KEY || "").trim(), "anthropic-version": "2023-06-01" },
      body: JSON.stringify(body),
    });
    if (res.status !== 429 && res.status !== 529 && res.status < 500) break;
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Claude API ${res.status}: ${data?.error?.message || "unknown error"}`);
  const blocks = data.content || [];
  const calls = blocks.filter((b) => b.type === "tool_use").map((b) => ({ name: b.name, input: b.input || {} }));
  if (calls.length) return calls;
  // If the model answered in plain text instead of a tool, pass it on as a question.
  const reply = blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
  return reply ? [{ name: "ask_question", input: { question: reply + (/\b(saved|recorded|logged|added|updated)\b/i.test(reply) ? " (Note: nothing has been saved yet.)" : "") } }] : [];
}
