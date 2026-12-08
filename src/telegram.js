// Thin Telegram Bot API helpers.

const token = (env) => String(env.TELEGRAM_TOKEN || "").trim();
const api = (env) => (env.TELEGRAM_API_BASE || "https://api.telegram.org") + "/bot" + token(env);

export async function tg(env, method, body) {
  const res = await fetch(`${api(env)}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) console.log("telegram error", method, JSON.stringify(data));
  return data;
}

// Telegram caps messages at 4096 chars.
export async function send(env, chatId, text, extra = {}) {
  const chunks = [];
  let t = String(text);
  while (t.length > 4000) {
    const cut = t.lastIndexOf("\n", 4000) > 0 ? t.lastIndexOf("\n", 4000) : 4000;
    chunks.push(t.slice(0, cut));
    t = t.slice(cut);
  }
  chunks.push(t);
  let last;
  for (let i = 0; i < chunks.length; i++) {
    last = await tg(env, "sendMessage", {
      chat_id: chatId,
      text: chunks[i],
      ...(i === chunks.length - 1 ? extra : {}),
    });
  }
  return last;
}

export async function downloadFile(env, fileId) {
  const info = await tg(env, "getFile", { file_id: fileId });
  if (!info.ok) return null;
  const base = env.TELEGRAM_API_BASE || "https://api.telegram.org";
  const res = await fetch(`${base}/file/bot${token(env)}/${info.result.file_path}`);
  if (!res.ok) return null;
  return { bytes: new Uint8Array(await res.arrayBuffer()), path: info.result.file_path };
}
