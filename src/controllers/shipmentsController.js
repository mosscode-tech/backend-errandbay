import { pool } from '../db/pool.js';
import { ALLOWED_PAYMENT_STATUSES, ALLOWED_STATUSES } from '../utils/adminHelpers.js';
import { recordAudit } from '../services/auditLog.js';
import {
  listShipmentTimeline,
  normalizeShipmentEventNote,
  recordShipmentEvent,
} from '../services/shipmentEvents.js';

export async function listShipments(req, res, next) {
  try {
    const { rows } = await pool.query(
      `SELECT
         sh.tracking_code AS "trackingCode",
         sh.shipment_type AS "shipmentType",
         sh.status,
         sh.updated_at AS "updatedAt",
         COALESCE(NULLIF(dz.label::text, ''), NULLIF(dz.name::text, ''), dz.code::text) AS "zoneLabel",
         o.order_number AS "orderNumber",
         o.customer_name AS "customerName",
         o.total_kes AS "orderTotalKes",
         COALESCE(o.payment_status, p.payment_status) AS "paymentStatus",
         p.recipient_name AS "parcelRecipient",
         CASE
           WHEN p.id IS NULL THEN NULL
           WHEN COALESCE(p.total_fee_kes, 0) > 0 THEN p.total_fee_kes
           ELSE p.fee_kes
         END AS "parcelFeeKes"
       FROM shipments sh
       LEFT JOIN delivery_zones dz ON dz.id = sh.zone_id
       LEFT JOIN orders o ON o.id = sh.order_id
       LEFT JOIN parcels p ON p.id = sh.parcel_id
       ORDER BY sh.updated_at DESC
       LIMIT 200`
    );
    return res.json({ shipments: rows });
  } catch (err) {
    return next(err);
  }
}

export async function getShipmentDetails(req, res, next) {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!code) return res.status(400).json({ error: 'Tracking code is required' });

    const { rows } = await pool.query(
      `SELECT
         sh.id AS "shipmentId",
         sh.tracking_code AS "trackingCode",
         sh.shipment_type AS "shipmentType",
         sh.status,
         sh.updated_at AS "updatedAt",
         dz.code AS "zoneCode",
         COALESCE(NULLIF(dz.label::text, ''), NULLIF(dz.name::text, ''), dz.code::text) AS "zoneLabel",
         o.id AS "orderId",
         o.order_number AS "orderNumber",
         o.customer_name AS "customerName",
         o.customer_phone AS "customerPhone",
         o.subtotal_kes AS "subtotalKes",
         o.delivery_fee_kes AS "deliveryFeeKes",
         o.total_kes AS "totalKes",
         COALESCE(o.payment_status, p.payment_status) AS "paymentStatus",
         o.created_at AS "orderCreatedAt",
         p.id AS "parcelId",
         p.weight_kg AS "weightKg",
         p.fragile,
         p.sender_phone AS "senderPhone",
         p.recipient_name AS "recipientName",
         p.recipient_phone AS "recipientPhone",
         p.pickup_notes AS "pickupNotes",
         p.dropoff_notes AS "dropoffNotes",
         CASE
           WHEN p.id IS NULL THEN NULL
           WHEN COALESCE(p.total_fee_kes, 0) > 0 THEN p.total_fee_kes
           ELSE p.fee_kes
         END AS "feeKes",
         p.created_at AS "parcelCreatedAt"
       FROM shipments sh
       LEFT JOIN delivery_zones dz ON dz.id = sh.zone_id
       LEFT JOIN orders o ON o.id = sh.order_id
       LEFT JOIN parcels p ON p.id = sh.parcel_id
       WHERE UPPER(sh.tracking_code) = $1`,
      [code]
    );

    const row = rows[0];
    if (!row) return res.status(404).json({ error: 'Shipment not found' });

    const { shipmentId, ...shipment } = row;
    const timeline = await listShipmentTimeline(pool, shipmentId, { includeActor: true });

    let items = [];
    if (shipment.shipmentType === 'order' && shipment.orderId) {
      const { rows: itemRows } = await pool.query(
        `SELECT
           oi.id,
           oi.product_id AS "productId",
           COALESCE(pr.name, 'Product') AS name,
           oi.quantity,
           oi.unit_price_kes AS "unitPriceKes",
           (oi.quantity * oi.unit_price_kes) AS "lineTotalKes"
         FROM order_items oi
         LEFT JOIN products pr ON pr.id = oi.product_id
         WHERE oi.order_id = $1
         ORDER BY oi.id ASC`,
        [shipment.orderId]
      );
      items = itemRows;
    }

    return res.json({ details: { ...shipment, items, timeline } });
  } catch (err) {
    return next(err);
  }
}

export async function updateShipmentStatus(req, res, next) {
  const client = await pool.connect();
  let inTransaction = false;
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!code) return res.status(400).json({ error: 'Tracking code is required' });

    const { status } = req.body || {};
    if (!ALLOWED_STATUSES.has(status)) {
      return res.status(400).json({ error: 'Invalid shipment status' });
    }
    const note = normalizeShipmentEventNote(req.body?.note);
    if (note.error) return res.status(400).json({ error: note.error });

    await client.query('BEGIN');
    inTransaction = true;

    const { rows: existingRows } = await client.query(
      `SELECT id, status FROM shipments WHERE UPPER(tracking_code) = $1 FOR UPDATE`,
      [code]
    );
    const existing = existingRows[0];
    if (!existing) {
      await client.query('ROLLBACK');
      inTransaction = false;
      return res.status(404).json({ error: 'Shipment not found' });
    }

    const { rows } = await client.query(
      `UPDATE shipments
       SET status = $2, updated_at = NOW()
       WHERE id = $1
       RETURNING tracking_code AS "trackingCode", status, updated_at AS "updatedAt"`,
      [existing.id, status]
    );

    if (existing.status !== status || note.value) {
      await recordShipmentEvent(client, {
        shipmentId: existing.id,
        status,
        note: note.value || `Status changed from ${existing.status} to ${status}`,
        actor: req.user,
      });

      await recordAudit(client, req, {
        action: 'shipment.status.update',
        entityType: 'shipment',
        entityId: rows[0].trackingCode,
        summary: `Updated ${rows[0].trackingCode} status to ${status}`,
        metadata: {
          trackingCode: rows[0].trackingCode,
          fromStatus: existing.status,
          toStatus: status,
          note: note.value,
        },
      });
    }

    await client.query('COMMIT');
    inTransaction = false;
    return res.json({ shipment: rows[0] });
  } catch (err) {
    if (inTransaction) {
      await client.query('ROLLBACK').catch(() => {});
    }
    return next(err);
  } finally {
    client.release();
  }
}

export async function updateShipmentPayment(req, res, next) {
  const client = await pool.connect();
  let inTransaction = false;
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!code) return res.status(400).json({ error: 'Tracking code is required' });

    const paymentStatus = String(req.body?.paymentStatus || '').toLowerCase();
    if (!ALLOWED_PAYMENT_STATUSES.has(paymentStatus)) {
      return res.status(400).json({ error: 'Invalid payment status' });
    }

    await client.query('BEGIN');
    inTransaction = true;

    const { rows: shRows } = await client.query(
      `SELECT sh.order_id, o.payment_status
       FROM shipments sh
       JOIN orders o ON o.id = sh.order_id
       WHERE UPPER(sh.tracking_code) = $1
       FOR UPDATE OF o`,
      [code]
    );
    const shipment = shRows[0];
    if (!shipment) {
      await client.query('ROLLBACK');
      inTransaction = false;
      return res.status(404).json({ error: 'Order shipment not found' });
    }

    const { rows } = await client.query(
      `UPDATE orders SET payment_status = $2 WHERE id = $1
       RETURNING id, order_number AS "orderNumber", payment_status AS "paymentStatus"`,
      [shipment.order_id, paymentStatus]
    );

    if (shipment.payment_status !== paymentStatus) {
      await recordAudit(client, req, {
        action: 'shipment.payment.update',
        entityType: 'shipment',
        entityId: code,
        summary: `Marked ${code} payment as ${paymentStatus}`,
        metadata: {
          trackingCode: code,
          orderNumber: rows[0].orderNumber,
          fromStatus: shipment.payment_status,
          toStatus: paymentStatus,
        },
      });
    }

    await client.query('COMMIT');
    inTransaction = false;
    return res.json({ order: rows[0] });
  } catch (err) {
    if (inTransaction) {
      await client.query('ROLLBACK').catch(() => {});
    }
    return next(err);
  } finally {
    client.release();
  }
}
