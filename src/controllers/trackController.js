import { pool } from '../db/pool.js';

export async function trackShipmentByCode(req, res, next) {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!code) return res.status(400).json({ error: 'Tracking code is required' });

    const { rows } = await pool.query(
      `SELECT
         sh.tracking_code AS "trackingCode",
         sh.shipment_type AS "shipmentType",
         sh.status,
         sh.updated_at AS "updatedAt",
         dz.label AS "zoneLabel",
         o.order_number AS "orderNumber",
         o.customer_name AS "customerName",
         o.total_kes AS "orderTotalKes",
         p.recipient_name AS "parcelRecipient",
         p.fee_kes AS "parcelFeeKes"
       FROM shipments sh
       LEFT JOIN delivery_zones dz ON dz.id = sh.zone_id
       LEFT JOIN orders o ON o.id = sh.order_id
       LEFT JOIN parcels p ON p.id = sh.parcel_id
       WHERE UPPER(sh.tracking_code) = $1`,
      [code]
    );

    if (!rows[0]) return res.status(404).json({ error: 'Shipment not found' });
    return res.json({ shipment: rows[0] });
  } catch (err) {
    return next(err);
  }
}