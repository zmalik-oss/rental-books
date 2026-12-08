// Rental Books — Telegram bot on Cloudflare Workers.
import { Buffer } from "node:buffer";
import { tg, send, downloadFile } from "./telegram.js";
import { loadContext } from "./context.js";
import { askClaude, systemPrompt } from "./claude.js";
import { plan, execute, createRentCharges, lateFeePlan, billFromStart } from "./actions.js";
import { runReport } from "./reports.js";
import { dueReminders } from "./property.js";
import { createLoginLink, handleLogin, handleLogout, currentUser, page } from "./web/auth.js";
import { handleApi } from "./web/api.js";
import { APP_HTML } from "./web/app.js";

const SECURITY_HEADERS = { "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
import { today, weekday, money, monthName, norm, randomToken } from "./util.js";

const helpText = (payer, admins) => `How to talk to me — just type normally:

💵 Rent: "Jordan paid 1200 cash" · "Riley zelled 700 for October"
🧾 Expense: send a receipt photo + "faucet for Elm, paid with hardware store card"
👴 Bills: "${payer} paid the power company $243 electric for Cedar" · "gave ${payer} $500 cash back"
🔐 Deposits: "Taylor's deposit of 800 paid cash" · "use Taylor's deposit for November rent"
📝 Leases: "Morgan signed for CED-1 at 800, starts Nov 1, deposit 800" (+ photo of lease)
🚪 Move-out: "Robin moved out Oct 31"
🗒 Notes: "note on Taylor's lease: paying deposit in two parts"
🚚 Miles: "Truck 1 odometer 48210 for October"
📇 Tenants: "Jordan's phone is 555-555-0101" · "Jordan's emergency contact is his sister Quinn 555-555-0199" · photo + "Jordan's license"
🛠 Work: "AC serviced at Elm today by Acme HVAC, $180 paid with store card"
🔔 Reminders: "remind us every 3 months to change filters at all rooming houses" · "filters done at Elm" · "reminders?"
📊 Ask: "who owes?" · "cash on hand" · "what do we owe ${payer}" · "October summary" · "show ELM-1 history" · "missing receipts"
🖥 Dashboard: send /dashboard for a private sign-in link
↩️ Fix: reply with the correction before tapping ✅, or (${admins}) "undo P12"
🏷 Names (${admins}): "rename Sam to Sammy"

Every entry is shown back with ✅ Save / ✖️ Cancel. Nothing is saved until someone taps ✅.`;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/telegram" && request.method === "POST") {
      if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== String(env.WEBHOOK_SECRET || "").trim()) return new Response("forbidden", { status: 403 });
      const update = await request.json();
      ctx.waitUntil(handleUpdate(env, update, url.origin).catch((e) => console.log("update failed", e.stack || e)));
      return new Response("ok");
    }
    if (url.pathname === "/admin/setup" && env.SETUP_CODE && url.searchParams.get("code") === String(env.SETUP_CODE).trim()) {
      const hook = await tg(env, "setWebhook", {
        url: `${url.origin}/telegram`,
        secret_token: String(env.WEBHOOK_SECRET || "").trim(),
        allowed_updates: ["message", "callback_query"],
        drop_pending_updates: true,
      });
      await tg(env, "setMyCommands", {
        commands: [
          { command: "help", description: "How to use the bot" },
          { command: "owed", description: "Who owes rent" },
          { command: "cash", description: "Cash each person is holding" },
          { command: "iam", description: "Link your Telegram to your name, e.g. /iam Alex" },
          { command: "dashboard", description: "Get a sign-in link for the web dashboard" },
        ],
      });
      const me = await tg(env, "getMe", {});
      return Response.json({ webhook: hook, bot: me.result && me.result.username });
    }
    if (url.pathname === "/admin/cron" && env.SETUP_CODE && url.searchParams.get("code") === String(env.SETUP_CODE).trim()) {
      const out = await daily(env, url.searchParams.get("date") || undefined);
      return Response.json(out);
    }
    // ---- web dashboard
    if (url.pathname === "/login") return withHeaders(await handleLogin(env, url));
    if (url.pathname === "/logout") return withHeaders(await handleLogout(env, request));
    if (url.pathname === "/signed-out") return withHeaders(page("You're signed out. To sign in, send <strong>/dashboard</strong> to the bot in Telegram and tap the link it sends you."));
    if (url.pathname === "/app" || url.pathname === "/app/") {
      const user = await currentUser(env, request);
      if (!user) return withHeaders(page("Send <strong>/dashboard</strong> to the bot in Telegram and tap the link it sends you.", 401));
      return withHeaders(new Response(APP_HTML, { headers: { "content-type": "text/html; charset=utf-8", "Cache-Control": "no-store" } }));
    }
    if (url.pathname.startsWith("/api/")) {
      const user = await currentUser(env, request);
      if (!user) return Response.json({ error: "Not signed in" }, { status: 401 });
      try { return withHeaders(await handleApi(env, request, url, user)); }
      catch (e) { console.log(e.stack || e); return Response.json({ error: "Server error: " + String(e.message).slice(0, 200) }, { status: 500 }); }
    }
    if (url.pathname === "/") return Response.redirect(url.origin + "/app", 302);
    return new Response("Not found", { status: 404 });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(daily(env));
  },
};

function withHeaders(res) {
  const r = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) r.headers.set(k, v);
  return r;
}

// ---------------------------------------------------------------------------

async function getConfig(env, key) {
  const r = await env.DB.prepare("SELECT value FROM bot_config WHERE key = ?").bind(key).first();
  return r ? r.value : null;
}
const setConfig = (env, key, value) =>
  env.DB.prepare("INSERT INTO bot_config(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, value).run();

async function handleUpdate(env, update, origin) {
  const fresh = await env.DB.prepare("INSERT OR IGNORE INTO processed_updates(update_id) VALUES (?)").bind(update.update_id).run();
  if (!fresh.meta.changes) return; // Telegram resent an update we already handled.
  if (update.callback_query) return handleButton(env, update.callback_query);
  if (update.message) return handleMessage(env, update.message, origin);
}

async function userNames(env) {
  const { results } = await env.DB.prepare("SELECT display_name FROM people WHERE is_user = 1 ORDER BY id").all();
  return results.map((r) => r.display_name).join(", ");
}

async function roleNames(env, roles) {
  const { results } = await env.DB.prepare(
    `SELECT display_name FROM people WHERE is_user = 1 AND user_role IN (${roles.map(() => "?").join(",")}) ORDER BY id`
  ).bind(...roles).all();
  const n = results.map((r) => r.display_name);
  return n.length > 1 ? n.slice(0, -1).join(", ") + " or " + n[n.length - 1] : n[0] || "";
}

async function speakerFor(env, from) {
  return env.DB.prepare("SELECT id, full_name, display_name, user_role FROM people WHERE is_user = 1 AND telegram_id = ?").bind(String(from.id)).first();
}

async function handleMessage(env, msg, origin) {
  const chatId = String(msg.chat.id);
  const isPrivate = msg.chat.type === "private";
  const text = (msg.text || msg.caption || "").trim();
  const group = await getConfig(env, "group_chat_id");

  // /bind CODE — locks the bot to this group (one time, using the code from setup).
  if (/^\/bind(@\w+)?\s/.test(text)) {
    const code = text.split(/\s+/)[1];
    if (!env.SETUP_CODE || code !== String(env.SETUP_CODE).trim()) return send(env, chatId, "That setup code isn't right.");
    if (isPrivate) return send(env, chatId, "Send /bind in the group chat, not here.");
    await setConfig(env, "group_chat_id", chatId);
    return send(env, chatId, "✅ This group is now the bookkeeping chat.\n\nEveryone: send /iam followed by your name so I know who you are. Names on file: " + (await userNames(env)) + ".");
  }

  const inScope = chatId === group || isPrivate;
  if (!inScope) return; // ignore every other chat

  // /iam Name — links a Telegram account to a person on file.
  if (/^\/iam(@\w+)?(\s|$)/.test(text)) {
    if (!group) return send(env, chatId, "Set up the group first with /bind.");
    if (isPrivate && !(await speakerFor(env, msg.from))) return send(env, chatId, "Send /iam in the group chat first.");
    const name = text.replace(/^\/iam(@\w+)?/, "").trim();
    const person = await env.DB.prepare(
      "SELECT id, display_name, telegram_id FROM people WHERE is_user = 1 AND (lower(display_name) = lower(?) OR lower(full_name) = lower(?))"
    ).bind(name, name).first();
    if (!person) return send(env, chatId, `I don't have a user called "${name}". Names on file: ${await userNames(env)}.`);
    if (person.telegram_id && person.telegram_id !== String(msg.from.id)) return send(env, chatId, `${person.display_name} is already linked to another Telegram account.`);
    await env.DB.prepare("UPDATE people SET telegram_id = ? WHERE id = ?").bind(String(msg.from.id), person.id).run();
    return send(env, chatId, `👋 Got it — you're ${person.display_name}.`);
  }

  const speaker = await speakerFor(env, msg.from);
  if (!speaker) {
    if (isPrivate || /^\//.test(text)) await send(env, chatId, `I don't know who you are yet. Send /iam followed by your name (${await userNames(env)}).`);
    return;
  }

  // /dashboard — a one-time sign-in link, always sent privately.
  if (/^\/(dashboard|login)(@\w+)?(\s|$)/.test(text)) {
    const link = await createLoginLink(env, origin, speaker.id);
    const dm = await tg(env, "sendMessage", {
      chat_id: msg.from.id,
      text: `🔐 Your sign-in link for the dashboard (works once, for 15 minutes):\n${link}\n\nDon't forward it — it signs in as you.`,
      disable_web_page_preview: true,
    });
    if (!isPrivate) {
      if (dm.ok) return send(env, chatId, `📬 ${speaker.display_name}, I sent your sign-in link in a private message.`);
      const me = await tg(env, "getMe", {});
      return send(env, chatId, `${speaker.display_name}, open a private chat with me first (tap @${me.result ? me.result.username : "the bot"} → Start), then send /dashboard there.`);
    }
    return;
  }

  if (/^\/(start|help)/.test(text)) {
    const c = await loadContext(env);
    return send(env, chatId, helpText(c.payerName(), c.adminNames()));
  }
  const ctx0 = /^\/(owed|cash)/.test(text) ? await loadContext(env) : null;
  if (/^\/owed/.test(text)) return send(env, chatId, await runReport(env, ctx0, { report: "unpaid" }));
  if (/^\/cash/.test(text)) return send(env, chatId, await runReport(env, ctx0, { report: "cash_on_hand" }));

  // ---- Attachments. Any photo or file is stored; images and PDFs are also shown to Claude.
  // A multi-photo message (Telegram "album") arrives as several updates: collect them first.
  let file = null;
  const incoming = await storeIncomingFile(env, msg, chatId);
  if (incoming && incoming.error) return send(env, chatId, incoming.error, { reply_to_message_id: msg.message_id });

  let text2 = text;
  if (msg.media_group_id && incoming) {
    const g = await collectAlbum(env, msg, chatId, speaker, incoming, text);
    if (!g) return; // another page of the album; the first page's update handles the whole set
    file = g.file;
    text2 = g.caption;
  } else if (incoming) {
    file = await filesToAttachment(env, [incoming]);
  }
  if (!text2 && !file) return;

  // Files with no caption: hold them for this person's next message (15 minutes).
  const holdKey = `heldfile:${chatId}:${speaker.id}`;
  if (file && !text2) {
    await setConfig(env, holdKey, JSON.stringify({ parts: file.parts, at: Date.now() }));
    const late = await waitForLateFileTarget(env, chatId, speaker, holdKey);
    if (late.consumed) return; // their next message already picked the file up
    if (late.proposal) {
      // The file belongs to the message they sent just before it: add it to that unsaved proposal.
      await env.DB.prepare("DELETE FROM bot_config WHERE key = ?").bind(holdKey).run();
      return attachToProposal(env, chatId, late.proposal, file, msg.message_id);
    } else if (late.question) {
      return send(env, chatId, "📎 Got it — I'll attach this to your answer to my question above.", { reply_to_message_id: msg.message_id });
    } else {
      const what = file.parts.length > 1 ? `${file.parts.length} pages/files` : file.parts[0].name || "the photo";
      return send(env, chatId, `📎 Got ${what}. What is it? Reply with something like "signed lease for <name> in <room>" or "receipt for <what was bought>".`, { reply_to_message_id: msg.message_id });
    }
  }
  if (!file && text2) {
    const held = await getConfig(env, holdKey);
    if (held) {
      const h = JSON.parse(held);
      if (Date.now() - h.at < 15 * 60 * 1000) file = await filesToAttachment(env, h.parts || [h]);
      await env.DB.prepare("DELETE FROM bot_config WHERE key = ?").bind(holdKey).run();
    }
    // A correction or resend of an unsaved (or cancelled) proposal that had files: keep those files.
    if (!file) {
      const prev = await env.DB.prepare(
        "SELECT payload FROM pending_actions WHERE chat_id = ? AND person_id = ? AND status IN ('pending','cancelled') AND created_at >= datetime('now', '-30 minutes') AND payload LIKE '%\"file\":{%' ORDER BY id DESC LIMIT 1"
      ).bind(chatId, speaker.id).first();
      const pf = prev && JSON.parse(prev.payload).file;
      if (pf) file = await filesToAttachment(env, pf.parts || [pf]);
    }
  }
  const textForClaude = text2;

  // Viewers can ask questions but not log entries.
  await logChat(env, chatId, speaker.display_name, (textForClaude || "") + (file ? ` [attached: ${file.parts.map((x) => x.name || x.mime).join(", ")}]` : ""));
  const ctx = await loadContext(env);
  const transcript = await recentChat(env, chatId);
  let calls;
  try {
    await tg(env, "sendChatAction", { chat_id: chatId, action: "typing" });
    calls = await askClaude(env, {
      system: systemPrompt({ ctxText: ctx.describe(), speaker, todayStr: `${weekday()} ${today()}`, payerName: ctx.payerName() }),
      transcript,
      text: textForClaude,
      file,
    });
  } catch (e) {
    console.log(e.stack || e);
    return send(env, chatId, `⚠️ I couldn't reach the AI service (${String(e.message).slice(0, 120)}). Nothing was saved — please try again in a minute.`);
  }

  if (!calls.length || calls.every((c) => c.name === "no_action")) return;

  // Questions no longer stop the rest of the message: entries that are clear are still proposed.
  const questions = calls.filter((c) => c.name === "ask_question").map((c) => c.input.question).filter(Boolean);
  const holdFile = async () => {
    if (file) await setConfig(env, holdKey, JSON.stringify({ parts: file.parts, at: Date.now() }));
  };

  // Reports run right away.
  const reports = calls.filter((c) => c.name === "run_report");
  for (const r of reports) {
    const out = await runReport(env, ctx, r.input);
    await logChat(env, chatId, "Bot", out.slice(0, 400));
    await send(env, chatId, out);
  }

  // New leases first, so payments and deposits in the same message can attach to them.
  const writes = calls.filter((c) => !["run_report", "ask_question", "no_action"].includes(c.name))
    .sort((a, b) => (b.name === "new_lease") - (a.name === "new_lease"));
  if (!writes.length) {
    if (questions.length) {
      await holdFile(); // keep the file so the answer can attach it
      const t = "❓ " + questions.join("\n❓ ") + (file ? "\n\n📎 I'm holding your file for your answer." : "");
      await logChat(env, chatId, "Bot", t);
      return send(env, chatId, t, { reply_to_message_id: msg.message_id });
    }
    return;
  }
  if (speaker.user_role === "viewer") return send(env, chatId, `You can ask me questions, but only ${await roleNames(env, ["admin", "editor"])} can log entries.`);

  const ops = [], labels = [], errors = [];
  for (const c of writes) {
    try {
      const p = await plan(env, ctx, c, { speaker, file, batch: ops });
      if (p.error) errors.push(p.error);
      else { ops.push(p.op); labels.push(p.label); }
    } catch (e) {
      console.log(e.stack || e);
      errors.push(`Something went wrong reading that (${c.name}).`);
    }
  }
  const open = [...errors, ...questions];
  if (!ops.length) {
    await holdFile();
    const t = "❓ " + open.join("\n❓ ") + (file ? "\n\n📎 I'm holding your file for your answer." : "");
    await logChat(env, chatId, "Bot", t);
    return send(env, chatId, t, { reply_to_message_id: msg.message_id });
  }

  const payload = JSON.stringify({ ops, labels, file: file ? { key: file.key, mime: file.mime, name: file.name, parts: file.parts } : null, message: textForClaude });

  // A newer proposal from the same person replaces their older unsaved ones (stops double-saving).
  const older = await env.DB.prepare(
    "SELECT id, message_id, payload FROM pending_actions WHERE chat_id = ? AND person_id = ? AND status = 'pending' AND created_at >= datetime('now', '-1 day')"
  ).bind(chatId, speaker.id).all();
  for (const o of older.results) {
    await env.DB.prepare("UPDATE pending_actions SET status = 'cancelled', result = 'replaced by a newer proposal' WHERE id = ?").bind(o.id).run();
    if (o.message_id) {
      const ol = JSON.parse(o.payload).labels || [];
      await tg(env, "editMessageText", { chat_id: chatId, message_id: o.message_id, text: `↪️ Replaced by the newer version below — not saved:\n\n${ol.join("\n\n")}` });
    }
  }

  const pid = (await env.DB.prepare("INSERT INTO pending_actions(chat_id, person_id, payload) VALUES (?,?,?)").bind(chatId, speaker.id, payload).run()).meta.last_row_id;
  const body = `Please check:\n\n${labels.join("\n\n")}` +
    (open.length ? `\n\n⏸ Not included yet — answer and I'll add it:\n❓ ${open.join("\n❓ ")}` : "");
  await logChat(env, chatId, "Bot", "Proposed: " + labels.join(" | "));
  const sent = await send(env, chatId, body, {
    reply_to_message_id: msg.message_id,
    reply_markup: { inline_keyboard: [[{ text: "✅ Save", callback_data: `ok:${pid}` }, { text: "✖️ Cancel", callback_data: `no:${pid}` }]] },
  });
  if (sent && sent.ok) await env.DB.prepare("UPDATE pending_actions SET message_id = ? WHERE id = ?").bind(sent.result.message_id, pid).run();
  return sent;
}

async function handleButton(env, cb) {
  const answer = (text) => tg(env, "answerCallbackQuery", { callback_query_id: cb.id, text });
  const [verb, idStr] = String(cb.data || "").split(":");
  const speaker = await speakerFor(env, cb.from);
  if (!speaker || speaker.user_role === "viewer") return answer(`Only ${await roleNames(env, ["admin", "editor"])} can do that.`);
  const p = await env.DB.prepare("SELECT * FROM pending_actions WHERE id = ?").bind(Number(idStr)).first();
  if (!p) return answer("I can't find that entry.");
  if (p.status !== "pending") return answer(`Already ${p.status}.`);
  if (p.person_id !== speaker.id && speaker.user_role !== "admin") return answer(`Only the person who sent it (or ${await roleNames(env, ["admin"])}) can confirm this.`);

  const chatId = cb.message.chat.id, messageId = cb.message.message_id;
  const data = JSON.parse(p.payload);

  if (verb === "no") {
    await env.DB.prepare("UPDATE pending_actions SET status = 'cancelled' WHERE id = ?").bind(p.id).run();
    await tg(env, "editMessageText", { chat_id: chatId, message_id: messageId, text: `✖️ Cancelled by ${speaker.display_name}:\n\n${data.labels.join("\n\n")}` });
    return answer("Cancelled");
  }

  // Claim it first so a double-tap can't save twice.
  const claim = await env.DB.prepare("UPDATE pending_actions SET status = 'saved' WHERE id = ? AND status = 'pending'").bind(p.id).run();
  if (!claim.meta.changes) return answer("Already handled.");

  const refs = [];
  try {
    for (const op of data.ops) refs.push(await execute(env, op, { actorId: speaker.id, file: data.file, sourceMessage: data.message, refs }));
  } catch (e) {
    console.log(e.stack || e);
    await env.DB.prepare("UPDATE pending_actions SET status = 'failed', result = ? WHERE id = ?").bind(String(e.message), p.id).run();
    await send(env, chatId, `⚠️ Saving failed partway (${refs.length} of ${data.ops.length} saved: ${refs.join(", ") || "none"}). Error: ${String(e.message).slice(0, 200)}`);
    return answer("Error");
  }
  await env.DB.prepare("UPDATE pending_actions SET result = ? WHERE id = ?").bind(refs.join(","), p.id).run();
  const lines = data.labels.map((l, i) => `${l}\n   → ${/no duplicate/.test(refs[i]) ? refs[i] : "saved" + (/^[A-Z]\d/.test(refs[i]) ? " as " + refs[i] : "")}`);
  await tg(env, "editMessageText", { chat_id: chatId, message_id: messageId, text: `✅ Saved by ${speaker.display_name}:\n\n${lines.join("\n\n")}` });
  await logChat(env, String(chatId), "Bot", "Saved " + refs.join(", "));
  return answer("Saved");
}

// A file sent with no caption usually belongs to the text the same person sent just before or
// just after it. Telegram delivers the two at the same time, so wait (up to ~24s) to see which:
//  - consumed: their next message took the held file;
//  - proposal: their message from the last 3 minutes produced an unsaved proposal without a file;
//  - question: that message got a question back from the bot (the held file goes with the answer).
const FILE_OPS = { new_lease: "📎 signed lease attached", update_lease: "📎 signed lease attached", expense: "📎 receipt attached" };

async function attachToProposal(env, chatId, prop, file, replyTo) {
  const pl = prop.payload;
  const i = pl.ops.findIndex((o) => FILE_OPS[o.t]);
  pl.ops[i].attach = true;
  if (!/📎/.test(pl.labels[i])) pl.labels[i] += "\n   " + FILE_OPS[pl.ops[i].t];
  pl.file = { key: file.key, mime: file.mime, name: file.name, parts: file.parts };
  const claim = await env.DB.prepare("UPDATE pending_actions SET payload = ? WHERE id = ? AND status = 'pending'").bind(JSON.stringify(pl), prop.id).run();
  if (!claim.meta.changes) return send(env, chatId, "📎 That entry was already saved or cancelled. Reply to the file with what it is and I'll file it.", { reply_to_message_id: replyTo });
  const row = await env.DB.prepare("SELECT message_id FROM pending_actions WHERE id = ?").bind(prop.id).first();
  const body = `Please check:\n\n${pl.labels.join("\n\n")}`;
  const buttons = { inline_keyboard: [[{ text: "✅ Save", callback_data: `ok:${prop.id}` }, { text: "✖️ Cancel", callback_data: `no:${prop.id}` }]] };
  await logChat(env, chatId, "Bot", "Added the file to the proposal: " + pl.labels[i]);
  if (row && row.message_id) {
    const r = await tg(env, "editMessageText", { chat_id: chatId, message_id: row.message_id, text: body, reply_markup: buttons });
    if (r.ok) return send(env, chatId, "📎 Added to the entry above — tap ✅ Save there.", { reply_to_message_id: replyTo });
  }
  return send(env, chatId, body, { reply_to_message_id: replyTo, reply_markup: buttons });
}

async function waitForLateFileTarget(env, chatId, speaker, holdKey) {
  const lastText = await env.DB.prepare(
    "SELECT id FROM chat_log WHERE chat_id = ? AND speaker = ? AND at >= datetime('now', '-3 minutes') AND text NOT LIKE '%[attached:%' ORDER BY id DESC LIMIT 1"
  ).bind(chatId, speaker.display_name).first();
  const deadline = Date.now() + 24000;
  for (let i = 0; ; i++) {
    if (!(await getConfig(env, holdKey))) return { consumed: true };
    if (lastText) {
      const p = await env.DB.prepare(
        "SELECT id, payload FROM pending_actions WHERE chat_id = ? AND person_id = ? AND status = 'pending' AND created_at >= datetime('now', '-3 minutes') ORDER BY id DESC LIMIT 1"
      ).bind(chatId, speaker.id).first();
      if (p) {
        const pl = JSON.parse(p.payload);
        const targets = (pl.ops || []).filter((o) => FILE_OPS[o.t]);
        if (!pl.file && targets.length === 1) return { proposal: { id: p.id, payload: pl } };
      }
      const reply = await env.DB.prepare("SELECT text FROM chat_log WHERE chat_id = ? AND speaker = 'Bot' AND id > ? ORDER BY id LIMIT 1")
        .bind(chatId, lastText.id).first();
      if (reply && reply.text.startsWith("❓")) return { question: true };
      if (reply && !p) return {}; // their message was answered some other way (saved, report)
    } else if (i >= 4) {
      // No message just before: give them ~8 seconds to send the caption as a separate message.
      return {};
    }
    if (Date.now() > deadline) return {};
    await new Promise((r) => setTimeout(r, 2000));
  }
}

async function logChat(env, chatId, speaker, text) {
  await env.DB.prepare("INSERT INTO chat_log(chat_id, speaker, text) VALUES (?,?,?)").bind(chatId, speaker, String(text).slice(0, 1500)).run();
}

async function recentChat(env, chatId) {
  const { results } = await env.DB.prepare(
    "SELECT speaker, text FROM chat_log WHERE chat_id = ? AND at >= datetime('now', '-3 hours') ORDER BY id DESC LIMIT 11"
  ).bind(chatId).all();
  // Drop the newest row: it is the current message, which is sent separately.
  return results.slice(1).reverse().map((r) => `${r.speaker}: ${r.text}`);
}


// ---------------------------------------------------------------------------
// Files

const MAX_FILE = 20 * 1024 * 1024;           // Telegram bot download limit
const CLAUDE_IMAGE_MAX = 4.5 * 1024 * 1024;  // per image sent to Claude
const CLAUDE_PDF_MAX = 15 * 1024 * 1024;     // per PDF sent to Claude
const READABLE = /^(image\/(jpeg|png|webp|gif)|application\/pdf)$/;

// Downloads the photo/file in a message and stores it. Returns {key, mime, name, size} or {error}.
async function storeIncomingFile(env, msg, chatId) {
  const photo = msg.photo && msg.photo[msg.photo.length - 1];
  const doc = msg.document || null;
  if (!photo && !doc) return null;
  if (doc && doc.file_size && doc.file_size > MAX_FILE)
    return { error: `${doc.file_name || "That file"} is over 20 MB, which Telegram won't let bots download. Send it as a smaller PDF, or as photos of each page.` };
  const fileId = photo ? photo.file_id : doc.file_id;
  const dl = await downloadFile(env, fileId);
  if (!dl) return { error: "I couldn't download that file from Telegram. Try sending it again." };
  const mime = photo ? "image/jpeg" : (doc.mime_type || "application/octet-stream");
  const name = doc ? doc.file_name || null : null;
  const ext = name && name.includes(".") ? name.slice(name.lastIndexOf(".")) : mime === "application/pdf" ? ".pdf" : ".jpg";
  const key = `doc/${today()}/${randomToken(8)}${ext.replace(/[^.\w]/g, "")}`;
  await env.DOCS.put(key, dl.bytes, { metadata: { mime, telegram_file_id: fileId, chat: chatId, name } });
  return { key, mime, name, size: dl.bytes.length };
}

// Builds the attachment object: every part is filed; readable parts are also shown to Claude.
async function filesToAttachment(env, parts) {
  const shown = [];
  let budget = 24 * 1024 * 1024;
  for (const p of parts) {
    if (!READABLE.test(p.mime || "")) continue;
    const obj = await env.DOCS.get(p.key, { type: "arrayBuffer" });
    if (!obj) continue;
    const size = obj.byteLength;
    const limit = p.mime === "application/pdf" ? CLAUDE_PDF_MAX : CLAUDE_IMAGE_MAX;
    if (size > limit || size * 1.34 > budget || shown.length >= 12) continue;
    budget -= size * 1.34;
    shown.push({ key: p.key, mime: p.mime, name: p.name, base64: Buffer.from(new Uint8Array(obj)).toString("base64") });
  }
  const clean = parts.map((p) => ({ key: p.key, mime: p.mime, name: p.name }));
  return { key: clean[0].key, mime: clean[0].mime, name: clean[0].name, parts: clean, shown,
           unreadable: clean.filter((p) => !shown.some((x) => x.key === p.key)) };
}

// Telegram albums: each page is its own update. The first update to arrive waits a few seconds,
// then handles every page together; the others only store their page.
async function collectAlbum(env, msg, chatId, speaker, incoming, caption) {
  const gid = String(msg.media_group_id);
  await env.DB.prepare("INSERT INTO media_group_items(group_id, chat_id, person_id, message_id, file_key, mime_type, filename, caption) VALUES (?,?,?,?,?,?,?,?)")
    .bind(gid, chatId, speaker.id, msg.message_id, incoming.key, incoming.mime, incoming.name, caption || null).run();
  const lead = await env.DB.prepare("INSERT OR IGNORE INTO bot_config(key, value) VALUES (?, ?)").bind(`album:${gid}`, String(msg.message_id)).run();
  if (!lead.meta.changes) return null;
  await new Promise((r) => setTimeout(r, 6000));
  const { results } = await env.DB.prepare("SELECT * FROM media_group_items WHERE group_id = ? ORDER BY message_id").bind(gid).all();
  const cap = (results.find((x) => x.caption) || {}).caption || "";
  const file = await filesToAttachment(env, results.map((x) => ({ key: x.file_key, mime: x.mime_type, name: x.filename })));
  return { file, caption: cap };
}

// ---------------------------------------------------------------------------
// Daily reminders (runs once a day from the cron trigger).

export async function daily(env, dateOverride) {
  const group = await getConfig(env, "group_chat_id");
  const d = dateOverride || today();
  const [y, m, day] = d.split("-").map(Number);
  const period = d.slice(0, 7);
  const dow = dateOverride ? new Date(d + "T12:00:00Z").toLocaleString("en-US", { weekday: "short", timeZone: "UTC" }) : weekday();
  const posts = [];

  // Signed leases waiting to start become active on their start date.
  const started = await env.DB.prepare(
    "SELECT id, unit_code, tenant_name FROM v_current_leases WHERE status = 'pending' AND start_date IS NOT NULL AND start_date <= ?"
  ).bind(d).all();
  for (const l of started.results) {
    await env.DB.prepare("UPDATE leases SET status = 'active' WHERE id = ?").bind(l.id).run();
    await env.DB.prepare("INSERT INTO audit_log(action, entity_type, entity_id, after_json, via) VALUES ('update','leases',?,?, 'cron')")
      .bind(l.id, JSON.stringify({ status: "active", reason: "start date reached" })).run();
    await billFromStart(env, l.id); // the month's rent run may already have happened
  }
  if (started.results.length) posts.push("🏡 Leases starting today: " + started.results.map((l) => `${l.tenant_name} (${l.unit_code})`).join(", ") + ". Rent billing has started.");

  const ctx = await loadContext(env);

  if (day === 1) {
    const n = await createRentCharges(env, period, null);
    posts.push(`📅 ${monthName(period)} rent bills created for ${n} leases.\n\n🚚 Please send last month's odometer readings, e.g. "Truck 1 odometer 48210 for ${monthName(prevPeriod(period)).split(" ")[0]}".`);
  }
  if (day === 6) {
    const owed = await runReport(env, ctx, { report: "unpaid" });
    const fees = await lateFeePlan(env, period);
    let t = `⏰ Rent was due by the 5th.\n\n${owed}`;
    if (fees.length) t += `\n\nA late fee could apply (not billed - only if you decide to charge it or they pay it):\n` + fees.map((f) => `• ${f.tenant} (${f.unit_code}): up to ${money(f.amount_c)}`).join("\n") + `\nTo bill one, say e.g. "charge ${fees[0].tenant} the ${monthName(period).split(" ")[0]} late fee".`;
    const dep = await env.DB.prepare("SELECT count(*) AS n FROM v_rent_roll WHERE deposit_outstanding_c > 0").first();
    if (dep.n) t += `\n\n🔐 ${dep.n} tenant(s) still owe a deposit. Ask me "deposits" for the list.`;
    posts.push(t);
  }
  if (day === 25) posts.push(await runReport(env, ctx, { report: "vacancies" }));
  const rem = await dueReminders(env, d, dow === "Mon");
  if (rem) posts.push(rem);
  if (dow === "Mon") {
    const miss = await env.DB.prepare("SELECT count(*) AS n FROM v_missing_receipts").first();
    const owedPayer = await env.DB.prepare("SELECT owed_to_payer_c FROM v_payer_balance").first();
    const cash = await env.DB.prepare("SELECT name, on_hand_c FROM v_cash_on_hand WHERE on_hand_c != 0").all();
    const parts = [];
    if (miss.n) parts.push(`🧾 ${miss.n} expense(s) still need a receipt — ask "missing receipts".`);
    if (owedPayer && owedPayer.owed_to_payer_c > 0) parts.push(`👴 Owed to ${ctx.payerName()}: ${money(owedPayer.owed_to_payer_c)}`);
    if (cash.results.length) parts.push("💵 Cash being held: " + cash.results.map((c) => `${c.name.replace("Cash held by ", "")} ${money(c.on_hand_c)}`).join(", "));
    const leases = await env.DB.prepare(
      "SELECT unit_code, tenant_name, first_term_end FROM v_current_leases WHERE first_term_end BETWEEN ? AND date(?, '+30 days') AND status = 'active'"
    ).bind(d, d).all();
    if (leases.results.length) parts.push("📝 First-year terms ending within 30 days: " + leases.results.map((l) => `${l.unit_code} ${l.tenant_name} (${l.first_term_end})`).join(", "));
    if (parts.length) posts.push("Weekly check-in\n" + parts.join("\n"));
  }
  if (group) for (const p of posts) await send(env, group, p);
  return { date: d, posted: posts.length, group: Boolean(group), posts };
}

function prevPeriod(p) {
  let [y, m] = p.split("-").map(Number);
  m -= 1;
  if (m < 1) { m = 12; y -= 1; }
  return `${y}-${String(m).padStart(2, "0")}`;
}
