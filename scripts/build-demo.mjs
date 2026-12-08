// Builds docs/index.html: the real dashboard page with saved API answers from the fictional portfolio.
// It is read-only and needs no server, so it can be hosted on GitHub Pages.
import { writeFileSync } from "node:fs";
import { localD1 } from "./local-d1.mjs";
import { demoSql } from "./demo-data.mjs";
import { handleApi } from "../src/web/api.js";
import { APP_HTML } from "../src/web/app.js";
import { today } from "../src/util.js";

const asOf = today();
const env = { DB: localD1(demoSql(asOf)) };
const user = { id: 1, display_name: "Demo", user_role: "viewer" };
const saved = {};
async function save(path) {
  const url = new URL("https://demo.local/api" + path);
  const res = await handleApi(env, new Request(url), url, user);
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return (saved[path] = await res.json());
}
await save("/me?owner=all");
for (const owner of ["all", ...saved["/me?owner=all"].owners.map((o) => o.code)]) {
  const o = `owner=${owner}`;
  for (const p of ["month", "ytd", "t12"]) await save(`/dashboard?period=${p}&${o}`);
  for (const p of ["/properties", "/tenants", "/work", "/ledger", "/reports/pnl"]) await save(`${p}?${o}`);
}
for (const p of saved["/properties?owner=all"].properties) await save(`/property/${p.code}?owner=all`);
for (const t of saved["/tenants?owner=all"].tenants) await save(`/tenant/${t.id}?owner=all`);

const shim = `<script>
const DEMO = ${JSON.stringify(saved).replace(/</g, "\\u003c")};
window.fetch = async (input) => {
  const u = new URL(input, "https://demo.local"), path = u.pathname.replace(/^\\/api/, ""), q = u.searchParams;
  const owner = q.get("owner") || "all", json = (d, s) => new Response(JSON.stringify(d), { status: s || 200 });
  if (path === "/dashboard") return json(DEMO["/dashboard?period=" + (q.get("period") || "ytd") + "&owner=" + owner]);
  if (path === "/ledger") {
    const all = DEMO["/ledger?owner=" + owner], from = q.get("from") || all.from, to = q.get("to") || all.to, prop = q.get("property") || "all", type = q.get("type") || "all";
    const rows = all.rows.filter((r) => r.date >= from && r.date <= to && (prop === "all" || r.property === prop) && (type === "all" || r.type.toLowerCase() === type));
    const sum = (f) => rows.filter(f).reduce((x, r) => x + Math.abs(r.amount_c), 0);
    return json({ from, to, rows, count: rows.length, income: sum((r) => r.amount_c > 0), expense: sum((r) => r.amount_c < 0) });
  }
  const hit = DEMO[path + "?owner=" + owner] || DEMO[path + "?owner=all"];
  return hit ? json(hit) : json({ error: "Not available in the read-only demo." }, 404);
};
document.addEventListener("click", (e) => { const a = e.target.closest('a[href^="/"]'); if (a) e.preventDefault(); });
</script>`;
const banner = `<div style="background:#1E6B50;color:#fff;text-align:center;padding:8px 16px;font:14px system-ui">Read-only demo. Sample data only: every person, address and amount is made up. Data as of ${asOf}.</div>`;
const html = APP_HTML.replace(/<a class="btn" href="\/logout">Sign out<\/a>/, "").replace("<body>", () => "<body>" + banner + shim);
writeFileSync(new URL("../docs/index.html", import.meta.url), html);
console.log("docs/index.html", Math.round(html.length / 1024) + " KB");
