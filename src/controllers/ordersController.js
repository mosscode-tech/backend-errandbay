import crypto from 'node:crypto';
import { pool } from '../db/pool.js';
import {
  isValidPhone,
  normalizeBoolean,
  normalizePhone,
  UUID_REGEX,
} from '../utils/adminHelpers.js';
import { recordShipmentEvent } from '../services/shipmentEvents.js';

const MAX_ORDER_ITEMS = 50;
const MAX_ITEM_QUANTITY = 1000;
const MAX_ORDER_TOTAL_KES = 2_000_000_000;

function generateOrderNumber() {
  return `ORD-${crypto.randomInt(100000, 999999)}`;
}

function generateTrackingCode() {
  return `EB-${crypto.randomInt(100000, 999999)}`;
}

export async function listMyOrders(req, res, next) {
  try {
    const { rows } = await pool.query(
      `SELECT
         o.id,
         o.order_number AS "orderNumber",
         o.customer_name AS "customerName",
         o.customer_phone AS "customerPhone",
         o.subtotal_kes AS "subtotalKes",
         o.delivery_fee_kes AS "deliveryFeeKes",
         o.total_kes AS "totalKes",
         o.payment_status AS "paymentStatus",
         o.created_at AS "createdAt",
         sh.tracking_code AS "trackingCode",
         sh.status AS "shipmentStatus",
         sh.updated_at AS "updatedAt",
         COALESCE(tl.timeline, '[]'::json) AS timeline
       FROM orders o
       LEFT JOIN shipments sh ON sh.order_id = o.id
       LEFT JOIN LATERAL (
         SELECT json_agg(
           json_build_object(
             'id', e.id,
             'status', e.status,
             'note', e.note,
             'createdAt', e.created_at
           ) ORDER BY e.created_at ASC, e.id ASC
         ) AS timeline
         FROM shipment_events e
         WHERE e.shipment_id = sh.id
       ) tl ON TRUE
       WHERE o.user_id = $1
       ORDER BY o.created_at DESC
       LIMIT 100`,
      [req.user.sub]
    );
    return res.json({ orders: rows });
  } catch (err) {
    return next(err);
  }
}

export async function createOrder(req, res, next) {
  try {
    const customerName = String(req.body?.customerName ?? req.body?.customer_name ?? '').trim();
    const customerPhoneRaw = req.body?.customerPhone ?? req.body?.customer_phone ?? '';
    const items = req.body?.items;
    const zoneCodeRaw = req.body?.zoneCode ?? req.body?.zone_code ?? null;
    const weightKgRaw = req.body?.weightKg ?? req.body?.weight_kg ?? 1;
    const fragile = normalizeBoolean(req.body?.fragile, false);

    if (!customerName) return res.status(400).json({ error: 'customerName is required' });
    if (customerName.length > 150) {
      return res.status(400).json({ error: 'customerName must be 150 characters or fewer' });
    }
    if (!String(customerPhoneRaw).trim()) {
      return res.status(400).json({ error: 'customerPhone is required' });
    }
    const normalizedCustomerPhone = normalizePhone(customerPhoneRaw);
    if (!isValidPhone(normalizedCustomerPhone)) {
      return res.status(400).json({ error: 'Enter a valid customer phone number' });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'items must be a non-empty array' });
    }
    if (items.length > MAX_ORDER_ITEMS) {
      return res.status(400).json({ error: `Order cannot contain more than ${MAX_ORDER_ITEMS} items` });
    }

    const weightKg = Number(weightKgRaw);
    if (!Number.isFinite(weightKg) || weightKg <= 0 || weightKg > 1000) {
      return res.status(400).json({ error: 'weightKg must be a positive number up to 1000' });
    }

    let zoneCode = null;
    if (zoneCodeRaw !== null && String(zoneCodeRaw).trim() !== '') {
      zoneCode = String(zoneCodeRaw).trim();
      if (zoneCode.length > 64) {
        return res.status(400).json({ error: 'Invalid delivery zone code' });
      }
    }

    const consolidatedMap = new Map();
    for (const rawItem of items) {
      const productId = rawItem?.productId ?? rawItem?.product_id;
      const qty = Number(rawItem?.quantity);
      if (
        !productId ||
        !UUID_REGEX.test(String(productId)) ||
        !Number.isInteger(qty) ||
        qty <= 0 ||
        qty > MAX_ITEM_QUANTITY
      ) {
        return res.status(400).json({
          error: `Each item must include a valid UUID productId and a quantity between 1 and ${MAX_ITEM_QUANTITY}`,
        });
      }
      consolidatedMap.set(productId, (consolidatedMap.get(productId) || 0) + qty);
    }

    const userId = req.user?.sub || req.user?.id || null;
    const client = await pool.connect();
    let inTransaction = false;

    try {
      await client.query('BEGIN');
      inTransaction = true;

      let deliveryFeeKes = 0;
      let zoneId = null;
      if (zoneCode) {
        const { rows: zoneRows } = await client.query(
          `SELECT id,
                  COALESCE(base_kes, 0) AS base_kes,
                  COALESCE(per_kg_kes, 0) AS per_kg_kes,
                  COALESCE(fragile_fee_kes, 0) AS fragile_fee_kes
           FROM delivery_zones
           WHERE code = $1 AND is_active = TRUE`,
          [zoneCode]
        );
        if (!zoneRows[0]) {
          await client.query('ROLLBACK');
          inTransaction = false;
          return res.status(400).json({ error: 'Invalid or inactive delivery zone' });
        }
        const zone = zoneRows[0];
        const cleanWeight = Math.min(1000, Math.max(0.5, weightKg));
        deliveryFeeKes =
          Number(zone.base_kes) +
          Math.round(cleanWeight * Number(zone.per_kg_kes)) +
          (fragile ? Number(zone.fragile_fee_kes) : 0);
        zoneId = zone.id;
      }

      let subtotalKes = 0;
      const pricedItems = [];

      for (const [productId, quantity] of consolidatedMap.entries()) {
        const { rows: updatedProducts } = await client.query(
          `UPDATE products
           SET stock_qty = stock_qty - $2
           WHERE id = $1 AND is_active = TRUE AND stock_qty >= $2
           RETURNING id, name, price_kes, stock_qty`,
          [productId, quantity]
        );
        if (!updatedProducts[0]) {
          await client.query('ROLLBACK');
          inTransaction = false;
          return res.status(409).json({
            error: `Insufficient stock or inactive product for ID ${productId}`,
          });
        }
        const prod = updatedProducts[0];
        const unitPriceKes = Number(prod.price_kes);
        subtotalKes += unitPriceKes * quantity;
        pricedItems.push({ productId: prod.id, name: prod.name, quantity, unitPriceKes });
      }

      const totalKes = subtotalKes + deliveryFeeKes;
      if (!Number.isSafeInteger(totalKes) || totalKes > MAX_ORDER_TOTAL_KES) {
        await client.query('ROLLBACK');
        inTransaction = false;
        return res.status(400).json({ error: 'Order total is too large' });
      }

      const orderNumber = generateOrderNumber();

      const { rows: orderRows } = await client.query(
        `INSERT INTO orders (
          user_id, order_number, customer_name, customer_phone, subtotal_kes, delivery_fee_kes, total_kes, payment_status
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
        RETURNING id, user_id, order_number, subtotal_kes, delivery_fee_kes, total_kes, payment_status, created_at`,
        [userId, orderNumber, customerName, normalizedCustomerPhone, subtotalKes, deliveryFeeKes, totalKes]
      );

      const order = orderRows[0];
      for (const line of pricedItems) {
        await client.query(
          `INSERT INTO order_items (order_id, product_id, quantity, unit_price_kes)
           VALUES ($1, $2, $3, $4)`,
          [order.id, line.productId, line.quantity, line.unitPriceKes]
        );
      }

      let trackingCode = generateTrackingCode();
      for (let attempt = 0; attempt < 5; attempt++) {
        const { rows: existing } = await client.query(
          `SELECT 1 FROM shipments WHERE tracking_code = $1`,
          [trackingCode]
        );
        if (existing.length === 0) break;
        trackingCode = generateTrackingCode();
      }

      const initialStatus = 'Order Confirmed';
      const { rows: shipmentRows } = await client.query(
        `INSERT INTO shipments (tracking_code, shipment_type, order_id, zone_id, status)
         VALUES ($1, 'order', $2, $3, $4)
         RETURNING id`,
        [trackingCode, order.id, zoneId, initialStatus]
      );

      await recordShipmentEvent(client, {
        shipmentId: shipmentRows[0].id,
        status: initialStatus,
        note: 'Order placed',
        actor: req.user || null,
      });

      await client.query('COMMIT');
      inTransaction = false;

      return res.status(201).json({
        order: {
          id: order.id,
          userId: order.user_id,
          orderNumber: order.order_number,
          trackingCode,
          status: initialStatus,
          paymentStatus: order.payment_status,
          subtotalKes: order.subtotal_kes,
          deliveryFeeKes: order.delivery_fee_kes,
          totalKes: order.total_kes,
          items: pricedItems,
          createdAt: order.created_at,
        },
      });
    } catch (err) {
      if (inTransaction) {
        await client.query('ROLLBACK').catch(() => {});
      }
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    return next(err);
  }
}
