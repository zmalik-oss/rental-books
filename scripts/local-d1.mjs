// A small stand-in for Cloudflare D1 on top of Node's built-in SQLite.
// Lets the real Worker code run in tests and in the demo build without a Cloudflare account.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

export function localD1(extraSql = "") {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../db/categories.sql", import.meta.url), "utf8"));
  if (extraSql) db.exec(extraSql);
  const statement = (sql, args = []) => ({
    bind: (...a) => statement(sql, a.map((v) => (v === undefined ? null : typeof v === "boolean" ? Number(v) : v))),
    all: async () => ({ results: db.prepare(sql).all(...args).map((r) => ({ ...r })) }),
    first: async (col) => { const r = db.prepare(sql).get(...args); return r ? (col ? r[col] : { ...r }) : null; },
    run: async () => { const r = db.prepare(sql).run(...args); return { success: true, meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } }; },
  });
  return { prepare: (sql) => statement(sql), batch: async (list) => { const out = []; for (const s of list) out.push(await s.run()); return out; } };
}
