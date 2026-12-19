import crypto from 'node:crypto';
import { pool } from '../db/pool.js';
import { normalizePhone } from '../utils/adminHelpers.js';

function generateTrackingCode() {
  return `EB-${crypto.randomInt(100000, 999999)}`;
}

export async function listMyParcels(req, res, next) {
  try {
    const { rows: userRows } = await pool.query(
      `SELECT phone FROM users WHERE id = $1`,
      [req.user.sub]
    );
    const userPhone = userRows[0]?.phone || null;

    const { rows } = await pool.query(
      `SELECT
         p.id,
         p.weight_kg AS "weightKg",
         p.fragile,
         p.recipient_name AS "recipientName",
         p.recipient_phone AS "recipientPhone",
         p.fee_kes AS "feeKes",
         p.created_at AS "createdAt",
         dz.label AS "zoneLabel",
         sh.tracking_code AS "trackingCode",
         sh.status AS "shipmentStatus",
         sh.updated_at AS "updatedAt"
       FROM parcels p
       LEFT JOIN delivery_zones dz ON dz.id = p.zone_id
       LEFT JOIN shipments sh ON sh.parcel_id = p.id
       WHERE p.user_id = $1
          OR ($2::text IS NOT NULL AND p.sender_phone = $2)
       ORDER BY p.created_at DESC
       LIMIT 100`,
      [req.user.sub, userPhone]
    );
    return res.json({ parcels: rows });
  } catch (err) {
    return next(err);
  }
}

export async function listZones(req, res, next) {
  try {
    const { rows } = await pool.query(
      `SELECT code, label, base_kes AS "baseKes", per_kg_kes AS "perKgKes", fragile_fee_kes AS "fragileFeeKes"
       FROM delivery_zones
       WHERE is_active = TRUE
       ORDER BY id ASC`
    );
    return res.json({ zones: rows });
  } catch (err) {
    return next(err);
  }
}

export async function quoteParcel(req, res, next) {
  try {
    const rawZoneCode = req.body?.zoneCode ?? req.body?.zone_code;
    const zoneCode = typeof rawZoneCode === 'string' ? rawZoneCode.trim() : '';
    const weightKg = req.body?.weightKg ?? req.body?.weight_kg ?? 1;
    const fragile = Boolean(req.body?.fragile);

    const { rows } = await pool.query(
      `SELECT id, code, label, base_kes, per_kg_kes, fragile_fee_kes
       FROM delivery_zones
       WHERE code = $1 AND is_active = TRUE`,
      [zoneCode]
    );
    const zone = rows[0];
    if (!zone) {
      return res.status(400).json({ error: 'Invalid or inactive delivery zone' });
    }

    const cleanWeight = Math.max(0.5, Number(weightKg) || 1);
    const quoteKes =
      zone.base_kes +
      Math.round(cleanWeight * zone.per_kg_kes) +
      (fragile ? zone.fragile_fee_kes : 0);

    return res.json({
      zoneCode: zone.code,
      zone: zone.label,
      weightKg: cleanWeight,
      fragile,
      quoteKes,
    });
  } catch (err) {
    return next(err);
  }
}

export async function createParcel(req, res, next) {
  const client = await pool.connect();
  try {
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).json({ error: 'Invalid JSON request body' });
    }

    const rawZoneCode = req.body.zoneCode ?? req.body.zone_code;
    const rawRecipientName = req.body.recipientName ?? req.body.recipient_name;
    const rawRecipientPhone = req.body.recipientPhone ?? req.body.recipient_phone;
    const rawSenderPhone = req.body.senderPhone ?? req.body.sender_phone ?? null;
    const rawPickupNotes = req.body.pickupNotes ?? req.body.pickup_notes ?? null;
    const rawDropoffNotes = req.body.dropoffNotes ?? req.body.dropoff_notes ?? null;
    const weightKg = req.body.weightKg ?? req.body.weight_kg ?? 1;
    const fragile = Boolean(req.body.fragile);

    const zoneCode = typeof rawZoneCode === 'string' ? rawZoneCode.trim() : '';
    const recipientName = typeof rawRecipientName === 'string' ? rawRecipientName.trim() : '';
    const recipientPhone = typeof rawRecipientPhone === 'string' ? rawRecipientPhone.trim() : '';

    if (!zoneCode || !recipientName || !recipientPhone) {
      return res.status(400).json({
        error: 'zoneCode, recipientName, and recipientPhone are required',
      });
    }

    const userId = req.user?.sub || null;
    const normalizedSenderPhone = normalizePhone(rawSenderPhone);
    const normalizedRecipientPhone = normalizePhone(recipientPhone);

    await client.query('BEGIN');

    const { rows: zoneRows } = await client.query(
      `SELECT id, code, label, base_kes, per_kg_kes, fragile_fee_kes
       FROM delivery_zones
       WHERE code = $1 AND is_active = TRUE`,
      [zoneCode]
    );
    const zone = zoneRows[0];
    if (!zone) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Invalid or inactive delivery zone: ${zoneCode}` });
    }

    const cleanWeight = Math.max(0.5, Number(weightKg) || 1);
    const feeKes =
      zone.base_kes +
      Math.round(cleanWeight * zone.per_kg_kes) +
      (fragile ? zone.fragile_fee_kes : 0);

    const { rows: parcelRows } = await client.query(
      `INSERT INTO parcels (
        user_id, zone_id, weight_kg, fragile, sender_phone, recipient_name, recipient_phone, pickup_notes, dropoff_notes, fee_kes
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING id, user_id, fee_kes, created_at`,
      [
        userId,
        zone.id,
        cleanWeight,
        fragile,
        normalizedSenderPhone,
        recipientName,
        normalizedRecipientPhone,
        rawPickupNotes,
        rawDropoffNotes,
        feeKes,
      ]
    );

    let trackingCode = generateTrackingCode();
    for (let attempt = 0; attempt < 5; attempt++) {
      const { rows: existing } = await client.query(
        `SELECT 1 FROM shipments WHERE tracking_code = $1`,
        [trackingCode]
      );
      if (existing.length === 0) break;
      trackingCode = generateTrackingCode();
    }

    await client.query(
      `INSERT INTO shipments (tracking_code, shipment_type, parcel_id, zone_id, status)
       VALUES ($1, 'parcel', $2, $3, 'Awaiting Rider Pickup')`,
      [trackingCode, parcelRows[0].id, zone.id]
    );

    await client.query('COMMIT');

    return res.status(201).json({
      parcel: {
        id: parcelRows[0].id,
        userId: parcelRows[0].user_id,
        trackingCode,
        status: 'Awaiting Rider Pickup',
        zone: zone.label,
        weightKg: cleanWeight,
        feeKes,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    return next(err);
  } finally {
    client.release();
  }
}