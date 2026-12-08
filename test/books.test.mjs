import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { localD1 } from "../scripts/local-d1.mjs";
import { demoSql } from "../scripts/demo-data.mjs";
import { loadContext } from "../src/context.js";
import { plan, execute, parseRef, startCharges } from "../src/actions.js";
import { handleApi } from "../src/web/api.js";
import { createLoginLink, handleLogin, currentUser } from "../src/web/auth.js";
import worker from "../src/index.js";
import { today } from "../src/util.js";

const setup = async () => {
  const env = { DB: localD1(demoSql()) };
  const ctx = await loadContext(env);
  return { env, ctx, speaker: ctx.user("Alex") };
};
const count = (env, table) => env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first("n");
const balance = (env, code) => env.DB.prepare("SELECT balance_c FROM v_rent_roll WHERE unit_code = ?").bind(code).first("balance_c");

test("entry references parse, and junk does not", () => {
  assert.deepEqual(parseRef("p12"), { prefix: "P", table: "payments", id: 12 });
  assert.equal(parseRef("hello"), null);
});

test("house rule: the first month is billed in full unless another amount was agreed", () => {
  assert.equal(startCharges(80000, "2026-03-10", "2026-03-20")[0].amount_c, 80000);
  assert.equal(startCharges(80000, "2026-03-20", "2026-03-25", 30000)[0].amount_c, 30000);
  assert.deepEqual(startCharges(80000, "2026-05-01", "2026-03-20"), []);
});

test("planning a payment saves nothing; executing it lowers the balance", async () => {
  const { env, ctx, speaker } = await setup();
  const owing = await env.DB.prepare("SELECT unit_code, balance_c FROM v_rent_roll WHERE balance_c > 0 ORDER BY unit_code").first();
  const before = await count(env, "payments");
  const p = await plan(env, ctx, { name: "record_payment", input: { unit: owing.unit_code, amount: 100, date: today(), method: "zelle" } }, { speaker });
  assert.ok(p.op, p.error);
  assert.equal(await count(env, "payments"), before);
  await execute(env, p.op, { actorId: speaker.id });
  assert.equal(await count(env, "payments"), before + 1);
  assert.equal(await balance(env, owing.unit_code), owing.balance_c - 10000);
});

test("an unknown tenant is refused, not guessed", async () => {
  const { env, ctx, speaker } = await setup();
  const p = await plan(env, ctx, { name: "record_payment", input: { unit: "Nobody", amount: 100, date: today(), method: "cash" } }, { speaker });
  assert.ok(p.error);
});

test("owner-occupied house: only the rental share counts for tax", async () => {
  const { env } = await setup();
  const r = await env.DB.prepare("SELECT SUM(gross_c) AS g, SUM(rental_share_c) AS s FROM v_expense_lines WHERE property_code = 'MPL'").first();
  assert.ok(Math.abs(r.s / r.g - 0.5) < 0.001);
});

test("dashboard totals match the ledger", async () => {
  const { env, speaker } = await setup();
  const get = async (p) => { const u = new URL("https://x/api" + p); return (await handleApi(env, new Request(u), u, speaker)).json(); };
  const d = await get("/dashboard?period=ytd"), l = await get("/ledger");
  assert.equal(d.profit.income, l.income);
  assert.equal(d.profit.noi, d.profit.income - d.profit.opex);
});

test("only admins can change property financials", async () => {
  const { env } = await setup();
  const u = new URL("https://x/api/property/ELM/financials");
  const res = await handleApi(env, new Request(u, { method: "PUT", body: "{}" }), u, { id: 3, user_role: "editor" });
  assert.equal(res.status, 403);
});

test("the API and webhook reject callers without credentials", async () => {
  const { env } = await setup();
  assert.equal((await worker.fetch(new Request("https://x/api/dashboard"), env, {})).status, 401);
  assert.equal((await worker.fetch(new Request("https://x/telegram", { method: "POST", body: "{}" }), { ...env, WEBHOOK_SECRET: "s" }, {})).status, 403);
});

test("a sign-in link works once", async () => {
  const { env } = await setup();
  const url = new URL(await createLoginLink(env, "https://x", 1));
  const first = await handleLogin(env, url);
  assert.equal(first.status, 302);
  const cookie = first.headers.get("Set-Cookie").split(";")[0];
  assert.equal((await currentUser(env, new Request("https://x/app", { headers: { Cookie: cookie } }))).display_name, "Alex");
  assert.equal((await handleLogin(env, url)).status, 401);
});

test("the blank setup file works: new tenant, then rent, lands in the shared account", async () => {
  const env = { DB: localD1(readFileSync(new URL("../db/setup.example.sql", import.meta.url), "utf8")) };
  let ctx = await loadContext(env);
  const speaker = ctx.user("FIRST");
  const lease = await plan(env, ctx, { name: "new_lease", input: { unit: "AAA-1", tenant_name: "New Tenant", monthly_rent: 700, start_date: today() } }, { speaker });
  assert.ok(lease.op, lease.error);
  await execute(env, lease.op, { actorId: speaker.id });
  ctx = await loadContext(env);
  const pay = await plan(env, ctx, { name: "record_payment", input: { unit: "New Tenant", amount: 700, date: today(), method: "zelle" } }, { speaker });
  assert.ok(pay.op, pay.error);
  await execute(env, pay.op, { actorId: speaker.id });
  assert.equal(await env.DB.prepare("SELECT s.code FROM payments p JOIN payment_sources s ON s.id = p.source_id").first("code"), "BANK");
});

test("an owner's own bank account is used when there is one", async () => {
  const { ctx } = await setup();
  assert.equal(ctx.bankFor(ctx.property("JUN")).code, "LLC-BANK");
  assert.equal(ctx.bankFor(ctx.property("ELM")).code, "BANK");
});
