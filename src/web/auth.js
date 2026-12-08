// Sign-in for the web dashboard: the bot sends a one-time link; the link sets a session cookie.
import { randomToken } from "../util.js";

const COOKIE = "rb_session";
const SESSION_DAYS = 30;

export async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const isoIn = (minutes) => new Date(Date.now() + minutes * 60000).toISOString().replace("T", " ").slice(0, 19);

// Called by the bot. Returns a URL valid for 15 minutes, usable once.
export async function createLoginLink(env, origin, personId) {
  const token = randomToken(24);
  await env.DB.prepare("INSERT INTO login_tokens(token_hash, person_id, expires_at) VALUES (?,?,?)")
    .bind(await sha256(token), personId, isoIn(15)).run();
  return `${origin}/login?t=${token}`;
}

export async function handleLogin(env, url) {
  const token = url.searchParams.get("t") || "";
  const h = await sha256(token);
  const row = await env.DB.prepare(
    "SELECT person_id FROM login_tokens WHERE token_hash = ? AND used_at IS NULL AND expires_at > datetime('now')"
  ).bind(h).first();
  if (!row) return page("That sign-in link has expired or was already used. Send /dashboard to the bot for a new one.", 401);
  await env.DB.prepare("UPDATE login_tokens SET used_at = datetime('now') WHERE token_hash = ?").bind(h).run();
  const session = randomToken(32);
  await env.DB.prepare("INSERT INTO sessions(token_hash, person_id, expires_at) VALUES (?,?,?)")
    .bind(await sha256(session), row.person_id, isoIn(SESSION_DAYS * 1440)).run();
  return new Response(null, {
    status: 302,
    headers: {
      Location: "/app",
      "Set-Cookie": `${COOKIE}=${session}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`,
      "Cache-Control": "no-store",
    },
  });
}

export async function currentUser(env, request) {
  const cookie = request.headers.get("Cookie") || "";
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]+)`));
  if (!m) return null;
  const h = await sha256(m[1]);
  const u = await env.DB.prepare(
    `SELECT p.id, p.display_name, p.user_role FROM sessions s JOIN people p ON p.id = s.person_id
      WHERE s.token_hash = ? AND s.expires_at > datetime('now') AND p.is_user = 1`
  ).bind(h).first();
  if (u) await env.DB.prepare("UPDATE sessions SET last_seen_at = datetime('now') WHERE token_hash = ?").bind(h).run();
  return u;
}

export async function handleLogout(env, request) {
  const cookie = request.headers.get("Cookie") || "";
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]+)`));
  if (m) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(m[1])).run();
  return new Response(null, { status: 302, headers: { Location: "/signed-out", "Set-Cookie": `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` } });
}

export function page(message, status = 200) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Rental Books</title>
<style>body{margin:0;font-family:system-ui,sans-serif;background:#F6F5F1;color:#1B1F1D;display:grid;place-items:center;min-height:100vh}
main{max-width:420px;padding:32px;background:#fff;border:1px solid #E2E0D8;border-radius:14px;margin:16px;line-height:1.5}
h1{font-size:20px;margin:0 0 8px;color:#1E6B50}</style></head>
<body><main><h1>Rental Books</h1><p>${message}</p></main></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "Cache-Control": "no-store" } }
  );
}
