const MAX_SUMMARY_LENGTH = 500;
const MAX_METADATA_LENGTH = 4000;

function cleanText(value, maxLength, fallback = '') {
  const text = String(value ?? '').trim().slice(0, maxLength);
  return text || fallback;
}

export async function recordAudit(
  db,
  req,
  { action, entityType, entityId = null, summary, metadata = {} }
) {
  const actor = req?.user || {};
  const actorId = actor.sub || actor.id || null;
  const actorName = cleanText(actor.name || actor.fullName, 150, 'System');
  const actorRole = cleanText(actor.role, 20, 'system');

  let metadataJson = '{}';
  try {
    metadataJson = JSON.stringify(metadata ?? {});
    if (metadataJson.length > MAX_METADATA_LENGTH) {
      metadataJson = JSON.stringify({ truncated: true });
    }
  } catch {
    metadataJson = '{}';
  }

  await db.query(
    `INSERT INTO admin_audit_log (
       actor_user_id, actor_name, actor_role, action, entity_type, entity_id, summary, metadata
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
    [
      actorId,
      actorName,
      actorRole,
      cleanText(action, 100, 'unknown'),
      cleanText(entityType, 60, 'unknown'),
      entityId != null ? String(entityId).slice(0, 200) : null,
      cleanText(summary || action, MAX_SUMMARY_LENGTH, 'Admin action'),
      metadataJson,
    ]
  );
}
