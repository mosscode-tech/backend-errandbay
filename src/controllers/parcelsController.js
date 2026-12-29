import crypto from 'node:crypto';
import { pool } from '../db/pool.js';
import {
  isValidPhone,
  isValidZoneId,
  normalizePhone,
  UUID_REGEX,
} from '../utils/adminHelpers.js';
import { calculateParcelQuote } from '../services/parcelPricingService.js';
import { recordShipmentEvent } from '../services/shipmentEvents.js';

const VALID_MODES = new Set([
  'AGENT_TO_AGENT',
  'AGENT_TO_DOOR',
  'DOOR_TO_AGENT',
  'DOOR_TO_DOOR',
]);
const MAX_DECLARED_VALUE_KES = 10_000_000;

function generateTrackingCode() {
  return `EB-${crypto.randomInt(100000, 999999)}`;
}

async function validateAgent(client, agentId, expectedZoneId, role) {
  if (!agentId) return null;
  if (!UUID_REGEX.test(String(agentId))) {
    const err = new Error(`Invalid ${role} agent ID`);
    err.statusCode = 400;
    throw err;
  }

  const { rows } = await client.query(
    `SELECT id, zone_id, business_name, supports_dropoff, supports_pickup, is_active
     FROM pickup_agents
     WHERE id = $1`,
    [agentId]
  );
  const agent = rows[0];
  if (!agent || !agent.is_active) {
    const err = new Error(`Selected ${role} agent is not active`);
    err.statusCode = 400;
    throw err;
  }
  if (String(agent.zone_id) !== String(expectedZoneId)) {
    const err = new Error(`Selected ${role} agent does not belong to the chosen zone`);
    err.statusCode = 400;
    throw err;
  }
  if (role === 'dropoff' && !agent.supports_dropoff) {
    const err = new Error(`${agent.business_name} does not accept parcel drop-offs`);
    err.statusCode = 400;
    throw err;
  }
  if (role === 'pickup' && !agent.supports_pickup) {
    const err = new Error(`${agent.business_name} does not offer parcel pickups`);
    err.statusCode = 400;
    throw err;
  }
  return agent;
}

function parseDeclaredValue(raw) {
  const value = Number(raw ?? 0);
  if (!Number.isFinite(value) || value < 0 || value > MAX_DECLARED_VALUE_KES) {
    return { error: `declaredValueKes must be between 0 and ${MAX_DECLARED_VALUE_KES}` };
  }
  return { value: Math.round(value) };
}

function parseOptionalAgentId(raw, label) {
  if (raw === undefined || raw === null || raw === '') return { value: null };
  const id = String(raw).trim();
  if (!UUID_REGEX.test(id)) return { error: `Invalid ${label} agent ID` };
  return { value: id };
}

function cleanOptionalNote(raw, maxLength, fieldName) {
  if (raw === undefined || raw === null) return { value: null };
  const text = String(raw).trim();
  if (!text) return { value: null };
  if (text.length > maxLength) {
    return { error: `${fieldName} must be ${maxLength} characters or fewer` };
  }
  return { value: text };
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
         p.tracking_code AS "trackingCode",
         p.service_mode AS "serviceMode",
         p.declared_value_kes AS "declaredValueKes",
         p.base_fee_kes AS "baseFeeKes",
         p.value_fee_kes AS "valueFeeKes",
         p.total_fee_kes AS "feeKes",
         p.agent_payout_kes AS "agentPayoutKes",
         p.recipient_name AS "recipientName",
         p.recipient_phone AS "recipientPhone",
         p.status,
         p.created_at AS "createdAt",
         COALESCE(NULLIF(z_from.name::text, ''), NULLIF(z_from.label::text, ''), z_from.code::text) AS "originZoneName",
         COALESCE(NULLIF(z_to.name::text, ''), NULLIF(z_to.label::text, ''), z_to.code::text) AS "destinationZoneName",
         s.label AS "sizeLabel",
         sh.status AS "shipmentStatus",
         sh.updated_at AS "updatedAt",
         COALESCE(tl.timeline, '[]'::json) AS timeline
       FROM parcels p
       LEFT JOIN delivery_zones z_from ON z_from.id = p.origin_zone_id
       LEFT JOIN delivery_zones z_to ON z_to.id = p.destination_zone_id
       LEFT JOIN parcel_size_tiers s ON s.id = p.size_tier_id
       LEFT JOIN shipments sh ON sh.parcel_id = p.id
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
      `SELECT
         id,
         code,
         COALESCE(NULLIF(name::text, ''), NULLIF(label::text, ''), code::text) AS name,
         COALESCE(NULLIF(label::text, ''), NULLIF(name::text, ''), code::text) AS label,
         COALESCE(NULLIF(county::text, ''), 'Nairobi') AS county,
         is_active AS "isActive",
         COALESCE(base_kes, 0) AS "baseKes",
         COALESCE(per_kg_kes, 0) AS "perKgKes",
         COALESCE(fragile_fee_kes, 0) AS "fragileFeeKes"
       FROM delivery_zones
       WHERE is_active = TRUE
       ORDER BY COALESCE(NULLIF(name::text, ''), NULLIF(label::text, ''), code::text) ASC`
    );
    return res.json({ zones: rows });
  } catch (err) {
    return next(err);
  }
}

export async function getParcelOptions(req, res, next) {
  try {
    const zoneId = String(req.query?.zoneId || '').trim();
    const role = String(req.query?.role || '').trim().toLowerCase();

    const agentConditions = ['a.is_active = TRUE'];
    const agentValues = [];

    if (isValidZoneId(zoneId)) {
      agentValues.push(zoneId);
      agentConditions.push(`a.zone_id::text = $${agentValues.length}::text`);
    }
    if (role === 'dropoff') {
      agentConditions.push('a.supports_dropoff = TRUE');
    } else if (role === 'pickup') {
      agentConditions.push('a.supports_pickup = TRUE');
    }

    const [zonesRes, agentsRes, sizeRes, valueRes] = await Promise.all([
      pool.query(
        `SELECT
           id,
           code,
           COALESCE(NULLIF(name::text, ''), NULLIF(label::text, ''), code::text) AS name,
           COALESCE(NULLIF(label::text, ''), NULLIF(name::text, ''), code::text) AS label,
           COALESCE(NULLIF(county::text, ''), 'Nairobi') AS county,
           COALESCE(base_kes, 0) AS "baseKes",
           COALESCE(per_kg_kes, 0) AS "perKgKes",
           COALESCE(fragile_fee_kes, 0) AS "fragileFeeKes"
         FROM delivery_zones
         WHERE is_active = TRUE
         ORDER BY COALESCE(NULLIF(name::text, ''), NULLIF(label::text, ''), code::text) ASC`
      ),
      pool.query(
        `SELECT
           a.id,
           a.zone_id AS "zoneId",
           COALESCE(NULLIF(z.name::text, ''), NULLIF(z.label::text, ''), z.code::text) AS "zoneName",
           a.code,
           a.business_name AS "businessName",
           a.contact_name AS "contactName",
           a.phone,
           a.address_line AS "addressLine",
           a.landmark,
           a.supports_dropoff AS "supportsDropoff",
           a.supports_pickup AS "supportsPickup",
           a.commission_pct AS "commissionPct"
         FROM pickup_agents a
         JOIN delivery_zones z ON z.id = a.zone_id
         WHERE ${agentConditions.join(' AND ')}
         ORDER BY
           COALESCE(NULLIF(z.name::text, ''), NULLIF(z.label::text, ''), z.code::text) ASC,
           a.business_name ASC`,
        agentValues
      ),
      pool.query(
        `SELECT
           id,
           code,
           label,
           max_length_cm AS "maxLengthCm",
           max_width_cm AS "maxWidthCm",
           max_height_cm AS "maxHeightCm",
           sort_order AS "sortOrder"
         FROM parcel_size_tiers
         ORDER BY sort_order ASC, label ASC`
      ),
      pool.query(
        `SELECT
           id,
           min_value_kes AS "minValueKes",
           max_value_kes AS "maxValueKes",
           flat_fee_kes AS "flatFeeKes",
           percent_fee AS "percentFee",
           requires_otp AS "requiresOtp"
         FROM parcel_value_tiers
         WHERE is_active = TRUE
         ORDER BY min_value_kes ASC`
      ),
    ]);

    return res.json({
      zones: zonesRes.rows,
      agents: agentsRes.rows,
      sizeTiers: sizeRes.rows,
      valueTiers: valueRes.rows,
    });
  } catch (err) {
    return next(err);
  }
}

export async function quoteParcel(req, res, next) {
  try {
    const originZoneId = req.body?.originZoneId ?? req.body?.origin_zone_id;
    const destinationZoneId = req.body?.destinationZoneId ?? req.body?.destination_zone_id;
    const sizeTierId = req.body?.sizeTierId ?? req.body?.size_tier_id;
    const serviceMode = String(req.body?.serviceMode ?? req.body?.service_mode ?? 'AGENT_TO_AGENT')
      .trim()
      .toUpperCase();
    const declaredValueKes = req.body?.declaredValueKes ?? req.body?.declared_value_kes ?? 0;
    const dropoffAgent = parseOptionalAgentId(
      req.body?.dropoffAgentId ?? req.body?.dropoff_agent_id ?? null,
      'drop-off'
    );
    const pickupAgent = parseOptionalAgentId(
      req.body?.pickupAgentId ?? req.body?.pickup_agent_id ?? null,
      'pickup'
    );

    if (!isValidZoneId(originZoneId) || !isValidZoneId(destinationZoneId)) {
      return res.status(400).json({ error: 'Valid originZoneId and destinationZoneId are required' });
    }
    if (!UUID_REGEX.test(String(sizeTierId))) {
      return res.status(400).json({ error: 'Valid sizeTierId is required' });
    }
    if (!VALID_MODES.has(serviceMode)) {
      return res.status(400).json({ error: `Invalid serviceMode: ${serviceMode}` });
    }
    if (dropoffAgent.error) return res.status(400).json({ error: dropoffAgent.error });
    if (pickupAgent.error) return res.status(400).json({ error: pickupAgent.error });
    const declared = parseDeclaredValue(declaredValueKes);
    if (declared.error) return res.status(400).json({ error: declared.error });

    const quote = await calculateParcelQuote({
      originZoneId,
      destinationZoneId,
      sizeTierId,
      serviceMode,
      declaredValueKes: declared.value,
      dropoffAgentId: dropoffAgent.value,
      pickupAgentId: pickupAgent.value,
    });

    return res.json({ quote });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    return next(err);
  }
}

export async function createParcel(req, res, next) {
  try {
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).json({ error: 'Invalid JSON request body' });
    }

    const originZoneId = req.body.originZoneId ?? req.body.origin_zone_id;
    const destinationZoneId = req.body.destinationZoneId ?? req.body.destination_zone_id;
    const sizeTierId = req.body.sizeTierId ?? req.body.size_tier_id;
    const serviceMode = String(req.body.serviceMode ?? req.body.service_mode ?? 'AGENT_TO_AGENT')
      .trim()
      .toUpperCase();
    const declaredValueKes = req.body.declaredValueKes ?? req.body.declared_value_kes ?? 0;
    const dropoffAgent = parseOptionalAgentId(
      req.body.dropoffAgentId ?? req.body.dropoff_agent_id ?? null,
      'drop-off'
    );
    const pickupAgent = parseOptionalAgentId(
      req.body.pickupAgentId ?? req.body.pickup_agent_id ?? null,
      'pickup'
    );

    const recipientName = String(req.body.recipientName ?? req.body.recipient_name ?? '').trim();
    const recipientPhoneRaw = String(req.body.recipientPhone ?? req.body.recipient_phone ?? '').trim();
    const senderPhoneRaw = req.body.senderPhone ?? req.body.sender_phone ?? null;
    const pickupNotes = cleanOptionalNote(
      req.body.pickupNotes ?? req.body.pickup_notes ?? null,
      500,
      'pickupNotes'
    );
    const dropoffNotes = cleanOptionalNote(
      req.body.dropoffNotes ?? req.body.dropoff_notes ?? null,
      500,
      'dropoffNotes'
    );

    if (!recipientName || !recipientPhoneRaw) {
      return res.status(400).json({ error: 'recipientName and recipientPhone are required' });
    }
    if (recipientName.length > 150) {
      return res.status(400).json({ error: 'recipientName must be 150 characters or fewer' });
    }
    if (!isValidZoneId(originZoneId) || !isValidZoneId(destinationZoneId)) {
      return res.status(400).json({ error: 'Valid originZoneId and destinationZoneId are required' });
    }
    if (!UUID_REGEX.test(String(sizeTierId))) {
      return res.status(400).json({ error: 'Valid sizeTierId is required' });
    }
    if (!VALID_MODES.has(serviceMode)) {
      return res.status(400).json({ error: `Invalid serviceMode: ${serviceMode}` });
    }
    if (dropoffAgent.error) return res.status(400).json({ error: dropoffAgent.error });
    if (pickupAgent.error) return res.status(400).json({ error: pickupAgent.error });
    if (pickupNotes.error) return res.status(400).json({ error: pickupNotes.error });
    if (dropoffNotes.error) return res.status(400).json({ error: dropoffNotes.error });
    const declared = parseDeclaredValue(declaredValueKes);
    if (declared.error) return res.status(400).json({ error: declared.error });

    const normalizedRecipientPhone = normalizePhone(recipientPhoneRaw);
    if (!isValidPhone(normalizedRecipientPhone)) {
      return res.status(400).json({ error: 'Enter a valid recipient phone number' });
    }
    let normalizedSenderPhone = null;
    if (senderPhoneRaw !== null && String(senderPhoneRaw).trim() !== '') {
      normalizedSenderPhone = normalizePhone(senderPhoneRaw);
      if (!isValidPhone(normalizedSenderPhone)) {
        return res.status(400).json({ error: 'Enter a valid sender phone number' });
      }
    }

    if ((serviceMode === 'AGENT_TO_AGENT' || serviceMode === 'AGENT_TO_DOOR') && !dropoffAgent.value) {
      return res.status(400).json({ error: 'A drop-off agent is required for this service mode' });
    }
    if ((serviceMode === 'AGENT_TO_AGENT' || serviceMode === 'DOOR_TO_AGENT') && !pickupAgent.value) {
      return res.status(400).json({ error: 'A pickup agent is required for this service mode' });
    }

    const userId = req.user?.sub || req.user?.id || null;
    const client = await pool.connect();
    let inTransaction = false;

    try {
      await client.query('BEGIN');
      inTransaction = true;

      await validateAgent(client, dropoffAgent.value, originZoneId, 'dropoff');
      await validateAgent(client, pickupAgent.value, destinationZoneId, 'pickup');

      // Always re-calculate pricing on the server; never trust client totals
      const quote = await calculateParcelQuote({
        originZoneId,
        destinationZoneId,
        sizeTierId,
        serviceMode,
        declaredValueKes: declared.value,
        dropoffAgentId: dropoffAgent.value,
        pickupAgentId: pickupAgent.value,
      });

      let trackingCode = generateTrackingCode();
      for (let attempt = 0; attempt < 5; attempt++) {
        const { rows: existing } = await client.query(
          `SELECT 1 FROM parcels WHERE tracking_code = $1`,
          [trackingCode]
        );
        if (existing.length === 0) break;
        trackingCode = generateTrackingCode();
      }

      const initialStatus = dropoffAgent.value ? 'PENDING_DROPOFF' : 'Awaiting Rider Pickup';

      // Legacy compatibility columns (zone_id, weight_kg, fee_kes) are populated
      // alongside the location-based columns so existing installs stay insertable.
      const { rows: parcelRows } = await client.query(
        `INSERT INTO parcels (
          tracking_code,
          user_id,
          zone_id,
          origin_zone_id,
          destination_zone_id,
          dropoff_agent_id,
          pickup_agent_id,
          size_tier_id,
          service_mode,
          declared_value_kes,
          base_fee_kes,
          value_fee_kes,
          total_fee_kes,
          agent_payout_kes,
          fee_kes,
          weight_kg,
          sender_phone,
          recipient_name,
          recipient_phone,
          pickup_notes,
          dropoff_notes,
          status
        )
        VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
          $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22
        )
        RETURNING id, tracking_code AS "trackingCode", total_fee_kes AS "totalFeeKes", status, created_at AS "createdAt"`,
        [
          trackingCode,
          userId,
          destinationZoneId,
          originZoneId,
          destinationZoneId,
          dropoffAgent.value,
          pickupAgent.value,
          sizeTierId,
          serviceMode,
          quote.declaredValueKes,
          quote.baseFeeKes,
          quote.valueFeeKes,
          quote.totalFeeKes,
          quote.agentPayoutKes,
          quote.totalFeeKes,
          1,
          normalizedSenderPhone,
          recipientName,
          normalizedRecipientPhone,
          pickupNotes.value,
          dropoffNotes.value,
          initialStatus,
        ]
      );

      const { rows: shipmentRows } = await client.query(
        `INSERT INTO shipments (tracking_code, shipment_type, parcel_id, zone_id, status)
         VALUES ($1, 'parcel', $2, $3, $4)
         RETURNING id`,
        [trackingCode, parcelRows[0].id, destinationZoneId, initialStatus]
      );

      await recordShipmentEvent(client, {
        shipmentId: shipmentRows[0].id,
        status: initialStatus,
        note: 'Parcel booking created',
        actor: req.user || null,
      });

      await client.query('COMMIT');
      inTransaction = false;

      return res.status(201).json({
        parcel: {
          ...parcelRows[0],
          ...quote,
        },
      });
    } catch (err) {
      if (inTransaction) {
        await client.query('ROLLBACK').catch(() => {});
      }
      if (err.statusCode) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    return next(err);
  }
}
