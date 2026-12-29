import { pool } from '../db/pool.js';

const MAX_LIMIT = 100;
const MAX_FILTER_LENGTH = 80;

export async function listAuditLog(req, res, next) {
  try {
    const limit = Math.min(MAX_LIMIT, Math.max(1, Number(req.query.limit) || 50));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const action = String(req.query.action || '').trim().slice(0, MAX_FILTER_LENGTH);
    const entityType = String(req.query.entityType || '').trim().slice(0, MAX_FILTER_LENGTH);
    const entityId = String(req.query.entityId || '').trim().slice(0, 200);

    const where = [];
    const params = [];

    if (action) {
      params.push(action);
      where.push(`action = $${params.length}`);
    }
    if (entityType) {
      params.push(entityType);
      where.push(`entity_type = $${params.length}`);
    }
    if (entityId) {
      params.push(entityId);
      where.push(`entity_id = $${params.length}`);
    }

    params.push(limit, offset);
    const limitIdx = params.length - 1;
    const offsetIdx = params.length;
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const { rows } = await pool.query(
      `SELECT
         id,
         actor_user_id AS "actorUserId",
         actor_name AS "actorName",
         actor_role AS "actorRole",
         action,
         entity_type AS "entityType",
         entity_id AS "entityId",
         summary,
         metadata,
         created_at AS "createdAt"
       FROM admin_audit_log
       ${whereSql}
       ORDER BY created_at DESC, id DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      params
    );

    return res.json({ entries: rows, limit, offset });
  } catch (err) {
    return next(err);
  }
}
