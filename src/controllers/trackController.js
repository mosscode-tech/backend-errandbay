import { pool } from '../db/pool.js';
import { listShipmentTimeline } from '../services/shipmentEvents.js';

export async function trackShipmentByCode(req, res, next) {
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
         COALESCE(NULLIF(dz.label::text, ''), NULLIF(dz.name::text, ''), dz.code::text) AS "zoneLabel",
         o.order_number AS "orderNumber",
         o.customer_name AS "customerName",
         o.total_kes AS "orderTotalKes",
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
       WHERE UPPER(sh.tracking_code) = $1`,
      [code]
    );

    const row = rows[0];
    if (!row) return res.status(404).json({ error: 'Shipment not found' });

    const { shipmentId, ...shipment } = row;
    const timeline = await listShipmentTimeline(pool, shipmentId, { includeActor: false });
    return res.json({ shipment: { ...shipment, timeline } });
  } catch (err) {
    return next(err);
  }
}
