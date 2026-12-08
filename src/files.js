// Files every page/file of an attachment under a record. Skips any already filed there.
export async function saveFiles(env, entity_type, entity_id, kind, file, actorId, description = null) {
  if (!file) return 0;
  const parts = file.parts && file.parts.length ? file.parts : [{ key: file.key, mime: file.mime, name: file.name }];
  let n = 0;
  for (const [i, p] of parts.entries()) {
    const dup = await env.DB.prepare("SELECT 1 FROM documents WHERE entity_type = ? AND entity_id = ? AND storage_key = ?").bind(entity_type, entity_id, p.key).first();
    if (dup) continue;
    const desc = parts.length > 1 ? `${description ? description + " — " : ""}page ${i + 1} of ${parts.length}` : description;
    await env.DB.prepare("INSERT INTO documents(entity_type, entity_id, kind, storage_key, filename, mime_type, description, uploaded_by) VALUES (?,?,?,?,?,?,?,?)")
      .bind(entity_type, entity_id, kind, p.key, p.name || null, p.mime, desc, actorId).run();
    n++;
  }
  return n;
}
