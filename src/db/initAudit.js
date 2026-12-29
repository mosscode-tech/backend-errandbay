import { pool } from './pool.js';

export async function initAuditTables() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`CREATE EXTENSION IF NOT EXISTS pgcrypto;`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS shipment_events (
        id BIGSERIAL PRIMARY KEY,
        shipment_id UUID NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
        status VARCHAR(40) NOT NULL,
        note TEXT,
        actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        actor_name TEXT NOT NULL DEFAULT 'System',
        actor_role VARCHAR(20) NOT NULL DEFAULT 'system',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_shipment_events_shipment_created
        ON shipment_events (shipment_id, created_at ASC, id ASC);
      CREATE INDEX IF NOT EXISTS idx_shipment_events_created_at
        ON shipment_events (created_at DESC);
    `);

    // Backfill a single starting event for shipments that predate the timeline.
    // The NOT EXISTS guard keeps this idempotent on every startup.
    await client.query(`
      INSERT INTO shipment_events (shipment_id, status, note, actor_name, actor_role, created_at)
      SELECT
        sh.id,
        sh.status,
        CASE WHEN sh.shipment_type = 'order' THEN 'Order placed' ELSE 'Shipment booked' END,
        'System',
        'system',
        COALESCE(sh.updated_at, NOW())
      FROM shipments sh
      WHERE NOT EXISTS (
        SELECT 1 FROM shipment_events e WHERE e.shipment_id = sh.id
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS admin_audit_log (
        id BIGSERIAL PRIMARY KEY,
        actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        actor_name TEXT NOT NULL DEFAULT 'System',
        actor_role VARCHAR(20) NOT NULL DEFAULT 'system',
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT,
        summary TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_admin_audit_log_created_at
        ON admin_audit_log (created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_admin_audit_log_entity
        ON admin_audit_log (entity_type, entity_id);
      CREATE INDEX IF NOT EXISTS idx_admin_audit_log_actor
        ON admin_audit_log (actor_user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_admin_audit_log_action
        ON admin_audit_log (action, created_at DESC);
    `);

    await client.query('COMMIT');
    console.log('[DB] Shipment timeline and admin audit log tables initialized.');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

if (process.argv[1]?.endsWith('initAudit.js')) {
  initAuditTables()
    .then(async () => {
      await pool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('[DB] Audit/timeline init failed:', err);
      try {
        await pool.end();
      } catch {
        // ignore pool shutdown errors
      }
      process.exit(1);
    });
}
