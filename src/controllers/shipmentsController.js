import { pool } from '../db/pool.js';
import { ALLOWED_PAYMENT_STATUSES, ALLOWED_STATUSES } from '../utils/adminHelpers.js';

export async function listShipments(req, res, next) {
  try {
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
         o.payment_status AS "paymentStatus",
         p.recipient_name AS "parcelRecipient",
         p.fee_kes AS "parcelFeeKes"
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
         sh.tracking_code AS "trackingCode",
         sh.shipment_type AS "shipmentType",
         sh.status,
         sh.updated_at AS "updatedAt",
         dz.code AS "zoneCode",
         dz.label AS "zoneLabel",
         o.id AS "orderId",
         o.order_number AS "orderNumber",
         o.customer_name AS "customerName",
         o.customer_phone AS "customerPhone",
         o.subtotal_kes AS "subtotalKes",
         o.delivery_fee_kes AS "deliveryFeeKes",
         o.total_kes AS "totalKes",
         o.payment_status AS "paymentStatus",
         o.created_at AS "orderCreatedAt",
         p.id AS "parcelId",
         p.weight_kg AS "weightKg",
         p.fragile,
         p.sender_phone AS "senderPhone",
         p.recipient_name AS "recipientName",
         p.recipient_phone AS "recipientPhone",
         p.pickup_notes AS "pickupNotes",
         p.dropoff_notes AS "dropoffNotes",
         p.fee_kes AS "feeKes",
         p.created_at AS "parcelCreatedAt"
       FROM shipments sh
       LEFT JOIN delivery_zones dz ON dz.id = sh.zone_id
       LEFT JOIN orders o ON o.id = sh.order_id
       LEFT JOIN parcels p ON p.id = sh.parcel_id
       WHERE UPPER(sh.tracking_code) = $1`,
      [code]
    );

    const shipment = rows[0];
    if (!shipment) return res.status(404).json({ error: 'Shipment not found' });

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

    return res.json({ details: { ...shipment, items } });
  } catch (err) {
    return next(err);
  }
}

export async function updateShipmentStatus(req, res, next) {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    const { status } = req.body;
    if (!ALLOWED_STATUSES.has(status)) {
      return res.status(400).json({ error: 'Invalid shipment status' });
    }

    const { rows } = await pool.query(
      `UPDATE shipments
       SET status = $2, updated_at = NOW()
       WHERE tracking_code = $1
       RETURNING tracking_code AS "trackingCode", status, updated_at AS "updatedAt"`,
      [code, status]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Shipment not found' });
    return res.json({ shipment: rows[0] });
  } catch (err) {
    return next(err);
  }
}

export async function updateShipmentPayment(req, res, next) {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    const paymentStatus = String(req.body?.paymentStatus || '').toLowerCase();
    if (!ALLOWED_PAYMENT_STATUSES.has(paymentStatus)) {
      return res.status(400).json({ error: 'Invalid payment status' });
    }

    const { rows: shRows } = await pool.query(
      `SELECT order_id FROM shipments WHERE tracking_code = $1`,
      [code]
    );
    const orderId = shRows[0]?.order_id;
    if (!orderId) return res.status(404).json({ error: 'Order shipment not found' });

    const { rows } = await pool.query(
      `UPDATE orders SET payment_status = $2 WHERE id = $1
       RETURNING id, order_number AS "orderNumber", payment_status AS "paymentStatus"`,
      [orderId, paymentStatus]
    );
    return res.json({ order: rows[0] });
  } catch (err) {
    return next(err);
  }
}