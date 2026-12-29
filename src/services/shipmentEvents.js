const MAX_NOTE_LENGTH = 500;

export function normalizeShipmentEventNote(raw) {
  if (raw === undefined || raw === null) return { value: null };
  const note = String(raw).trim();
  if (!note) return { value: null };
  if (note.length > MAX_NOTE_LENGTH) {
    return { error: `note must be ${MAX_NOTE_LENGTH} characters or fewer` };
  }
  return { value: note };
}

export async function recordShipmentEvent(
  db,
  { shipmentId, status, note = null, actor = null }
) {
  const actorId = actor?.sub || actor?.id || null;
  const actorName = String(actor?.name || actor?.fullName || 'System').trim().slice(0, 150) || 'System';
  const actorRole = String(actor?.role || 'system').trim().slice(0, 20) || 'system';
  const cleanNote = note ? String(note).trim().slice(0, MAX_NOTE_LENGTH) : null;

  const { rows } = await db.query(
    `INSERT INTO shipment_events (
       shipment_id, status, note, actor_user_id, actor_name, actor_role
     )
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, shipment_id AS "shipmentId", status, note,
               actor_name AS "actorName", actor_role AS "actorRole",
               created_at AS "createdAt"`,
    [shipmentId, status, cleanNote || null, actorId, actorName, actorRole]
  );
  return rows[0];
}

export async function listShipmentTimeline(
  db,
  shipmentId,
  { includeActor = false, limit = 100 } = {}
) {
  const actorColumns = includeActor
    ? `, e.actor_name AS "actorName", e.actor_role AS "actorRole"`
    : '';
  const { rows } = await db.query(
    `SELECT e.id, e.status, e.note, e.created_at AS "createdAt"${actorColumns}
     FROM shipment_events e
     WHERE e.shipment_id = $1
     ORDER BY e.created_at ASC, e.id ASC
     LIMIT $2`,
    [shipmentId, limit]
  );
  return rows;
}
