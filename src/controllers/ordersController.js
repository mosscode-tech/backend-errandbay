import crypto from 'node:crypto';
import { pool } from '../db/pool.js';
import { normalizePhone, UUID_REGEX } from '../utils/adminHelpers.js';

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
         sh.updated_at AS "updatedAt"
       FROM orders o
       LEFT JOIN shipments sh ON sh.order_id = o.id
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
  const client = await pool.connect();
  try {
    const customerName = String(req.body?.customerName ?? req.body?.customer_name ?? '').trim();
    const customerPhoneRaw = req.body?.customerPhone ?? req.body?.customer_phone ?? '';
    const items = req.body?.items;
    const zoneCode = req.body?.zoneCode ?? req.body?.zone_code ?? null;
    const weightKg = req.body?.weightKg ?? req.body?.weight_kg ?? 1;
    const fragile = Boolean(req.body?.fragile);

    if (!customerName) return res.status(400).json({ error: 'customerName is required' });
    if (!String(customerPhoneRaw).trim()) {
      return res.status(400).json({ error: 'customerPhone is required' });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'items must be a non-empty array' });
    }

    const userId = req.user?.sub || null;
    const normalizedCustomerPhone = normalizePhone(customerPhoneRaw);

    const consolidatedMap = new Map();
    for (const rawItem of items) {
      const productId = rawItem?.productId ?? rawItem?.product_id;
      const qty = Number(rawItem?.quantity);
      if (!productId || !UUID_REGEX.test(productId) || !Number.isInteger(qty) || qty <= 0) {
        return res.status(400).json({
          error: 'Each item must include a valid UUID productId and positive integer quantity',
        });
      }
      consolidatedMap.set(productId, (consolidatedMap.get(productId) || 0) + qty);
    }

    await client.query('BEGIN');

    let deliveryFeeKes = 0;
    let zoneId = null;
    if (zoneCode) {
      const { rows: zoneRows } = await client.query(
        `SELECT id, base_kes, per_kg_kes, fragile_fee_kes
         FROM delivery_zones
         WHERE code = $1 AND is_active = TRUE`,
        [zoneCode]
      );
      if (!zoneRows[0]) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Invalid or inactive delivery zone' });
      }
      const zone = zoneRows[0];
      const cleanWeight = Math.max(0.5, Number(weightKg) || 1);
      deliveryFeeKes =
        zone.base_kes +
        Math.round(cleanWeight * zone.per_kg_kes) +
        (fragile ? zone.fragile_fee_kes : 0);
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
    await client.query(
      `INSERT INTO shipments (tracking_code, shipment_type, order_id, zone_id, status)
       VALUES ($1, 'order', $2, $3, $4)`,
      [trackingCode, order.id, zoneId, initialStatus]
    );

    await client.query('COMMIT');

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
    await client.query('ROLLBACK');
    return next(err);
  } finally {
    client.release();
  }
}