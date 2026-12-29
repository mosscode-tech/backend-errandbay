import { pool } from '../db/pool.js';
import {
  isValidPhone,
  isValidZoneId,
  normalizeBoolean,
  normalizePhone,
  normalizeZoneId,
  UUID_REGEX,
} from '../utils/adminHelpers.js';
import { recordAudit } from '../services/auditLog.js';

const VALID_SERVICE_MODES = new Set([
  'AGENT_TO_AGENT',
  'AGENT_TO_DOOR',
  'DOOR_TO_AGENT',
  'DOOR_TO_DOOR',
]);
const MAX_KES = 100_000_000;
const MAX_ESTIMATED_HOURS = 8760;

const ZONE_NAME_SQL = `COALESCE(NULLIF(z.name::text, ''), NULLIF(z.label::text, ''), z.code::text)`;

function parseKes(value, fieldName, { required = false, fallback = null } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) return { error: `${fieldName} is required` };
    return { value: fallback };
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > MAX_KES) {
    return { error: `${fieldName} must be a number between 0 and ${MAX_KES}` };
  }
  return { value: Math.round(num) };
}

function parseHours(value, { required = false, fallback = null } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) return { error: 'estimatedHours is required' };
    return { value: fallback };
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num < 1 || num > MAX_ESTIMATED_HOURS) {
    return { error: `estimatedHours must be between 1 and ${MAX_ESTIMATED_HOURS}` };
  }
  return { value: Math.round(num) };
}

function parseCommissionPct(value, fallback = null) {
  if (value === undefined || value === null || value === '') {
    return { value: fallback };
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    return { error: 'commissionPct must be between 0 and 100' };
  }
  return { value: Math.round(num * 100) / 100 };
}

export async function listParcelRates(req, res, next) {
  try {
    const [ratesRes, zonesRes, sizesRes, valueTiersRes] = await Promise.all([
      pool.query(
        `SELECT
           r.id,
           r.origin_zone_id AS "originZoneId",
           COALESCE(NULLIF(z_from.name::text, ''), NULLIF(z_from.label::text, ''), z_from.code::text) AS "originZoneName",
           r.destination_zone_id AS "destinationZoneId",
           COALESCE(NULLIF(z_to.name::text, ''), NULLIF(z_to.label::text, ''), z_to.code::text) AS "destinationZoneName",
           r.size_tier_id AS "sizeTierId",
           s.code AS "sizeCode",
           s.label AS "sizeLabel",
           r.service_mode AS "serviceMode",
           r.base_fee_kes AS "baseFeeKes",
           r.agent_handling_fee_kes AS "agentHandlingFeeKes",
           r.estimated_hours AS "estimatedHours",
           r.is_active AS "isActive"
         FROM parcel_route_rates r
         JOIN delivery_zones z_from ON z_from.id = r.origin_zone_id
         JOIN delivery_zones z_to ON z_to.id = r.destination_zone_id
         JOIN parcel_size_tiers s ON s.id = r.size_tier_id
         ORDER BY
           COALESCE(NULLIF(z_from.name::text, ''), NULLIF(z_from.label::text, ''), z_from.code::text) ASC,
           COALESCE(NULLIF(z_to.name::text, ''), NULLIF(z_to.label::text, ''), z_to.code::text) ASC,
           s.sort_order ASC, r.service_mode ASC`
      ),
      pool.query(
        `SELECT
           id,
           code,
           COALESCE(NULLIF(name::text, ''), NULLIF(label::text, ''), code::text) AS name,
           COALESCE(NULLIF(label::text, ''), NULLIF(name::text, ''), code::text) AS label,
           COALESCE(NULLIF(county::text, ''), 'Nairobi') AS county,
           is_active AS "isActive"
         FROM delivery_zones
         ORDER BY COALESCE(NULLIF(name::text, ''), NULLIF(label::text, ''), code::text) ASC`
      ),
      pool.query(
        `SELECT id, code, label, sort_order AS "sortOrder"
         FROM parcel_size_tiers
         ORDER BY sort_order ASC`
      ),
      pool.query(
        `SELECT id, min_value_kes AS "minValueKes", max_value_kes AS "maxValueKes",
                flat_fee_kes AS "flatFeeKes", percent_fee AS "percentFee",
                requires_otp AS "requiresOtp", is_active AS "isActive"
         FROM parcel_value_tiers
         ORDER BY min_value_kes ASC`
      ),
    ]);

    return res.json({
      rates: ratesRes.rows,
      zones: zonesRes.rows,
      sizeTiers: sizesRes.rows,
      valueTiers: valueTiersRes.rows,
    });
  } catch (err) {
    return next(err);
  }
}

export async function upsertParcelRate(req, res, next) {
  try {
    const {
      originZoneId,
      destinationZoneId,
      sizeTierId,
      serviceMode = 'AGENT_TO_AGENT',
      baseFeeKes,
      agentHandlingFeeKes = 0,
      estimatedHours = 24,
      isActive = true,
    } = req.body || {};

    const mode = String(serviceMode || '').trim().toUpperCase();
    if (
      !isValidZoneId(originZoneId) ||
      !isValidZoneId(destinationZoneId) ||
      !UUID_REGEX.test(String(sizeTierId))
    ) {
      return res
        .status(400)
        .json({ error: 'Valid originZoneId, destinationZoneId, and sizeTierId are required' });
    }
    if (!VALID_SERVICE_MODES.has(mode)) {
      return res.status(400).json({ error: 'Invalid serviceMode' });
    }

    const baseFee = parseKes(baseFeeKes, 'baseFeeKes', { required: true });
    if (baseFee.error) return res.status(400).json({ error: baseFee.error });
    const handlingFee = parseKes(agentHandlingFeeKes, 'agentHandlingFeeKes', { fallback: 0 });
    if (handlingFee.error) return res.status(400).json({ error: handlingFee.error });
    const hours = parseHours(estimatedHours, { fallback: 24 });
    if (hours.error) return res.status(400).json({ error: hours.error });

    const { rows } = await pool.query(
      `INSERT INTO parcel_route_rates (
        origin_zone_id, destination_zone_id, size_tier_id, service_mode,
        base_fee_kes, agent_handling_fee_kes, estimated_hours, is_active
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (origin_zone_id, destination_zone_id, size_tier_id, service_mode)
      DO UPDATE SET
        base_fee_kes = EXCLUDED.base_fee_kes,
        agent_handling_fee_kes = EXCLUDED.agent_handling_fee_kes,
        estimated_hours = EXCLUDED.estimated_hours,
        is_active = EXCLUDED.is_active
      RETURNING id`,
      [
        normalizeZoneId(originZoneId),
        normalizeZoneId(destinationZoneId),
        sizeTierId,
        mode,
        baseFee.value,
        handlingFee.value,
        hours.value,
        normalizeBoolean(isActive, true),
      ]
    );

    await recordAudit(pool, req, {
      action: 'parcel_rate.upsert',
      entityType: 'parcel_rate',
      entityId: rows[0].id,
      summary: `Saved ${mode} parcel rate`,
      metadata: {
        originZoneId,
        destinationZoneId,
        sizeTierId,
        serviceMode: mode,
        baseFeeKes: baseFee.value,
        agentHandlingFeeKes: handlingFee.value,
        estimatedHours: hours.value,
        isActive: normalizeBoolean(isActive, true),
      },
    });

    return res.json({ id: rows[0].id, saved: true });
  } catch (err) {
    return next(err);
  }
}

export async function updateParcelRate(req, res, next) {
  try {
    const { id } = req.params;
    if (!UUID_REGEX.test(id)) return res.status(400).json({ error: 'Invalid rate ID' });

    const { baseFeeKes, agentHandlingFeeKes, estimatedHours, isActive } = req.body || {};

    const baseFee = parseKes(baseFeeKes, 'baseFeeKes');
    if (baseFee.error) return res.status(400).json({ error: baseFee.error });
    const handlingFee = parseKes(agentHandlingFeeKes, 'agentHandlingFeeKes');
    if (handlingFee.error) return res.status(400).json({ error: handlingFee.error });
    const hours = parseHours(estimatedHours);
    if (hours.error) return res.status(400).json({ error: hours.error });

    const { rows } = await pool.query(
      `UPDATE parcel_route_rates
       SET base_fee_kes = COALESCE($2, base_fee_kes),
           agent_handling_fee_kes = COALESCE($3, agent_handling_fee_kes),
           estimated_hours = COALESCE($4, estimated_hours),
           is_active = COALESCE($5, is_active)
       WHERE id = $1
       RETURNING id`,
      [
        id,
        baseFee.value,
        handlingFee.value,
        hours.value,
        isActive !== undefined ? normalizeBoolean(isActive, true) : null,
      ]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Rate not found' });

    await recordAudit(pool, req, {
      action: 'parcel_rate.update',
      entityType: 'parcel_rate',
      entityId: rows[0].id,
      summary: 'Updated parcel route rate',
      metadata: {
        baseFeeKes: baseFee.value,
        agentHandlingFeeKes: handlingFee.value,
        estimatedHours: hours.value,
        isActive: isActive !== undefined ? normalizeBoolean(isActive, true) : null,
      },
    });

    return res.json({ id: rows[0].id, updated: true });
  } catch (err) {
    return next(err);
  }
}

export async function listAgents(req, res, next) {
  try {
    const { rows } = await pool.query(
      `SELECT
         a.id,
         a.zone_id AS "zoneId",
         ${ZONE_NAME_SQL} AS "zoneName",
         a.code,
         a.business_name AS "businessName",
         a.contact_name AS "contactName",
         a.phone,
         a.address_line AS "addressLine",
         a.landmark,
         a.supports_dropoff AS "supportsDropoff",
         a.supports_pickup AS "supportsPickup",
         a.commission_pct AS "commissionPct",
         a.is_active AS "isActive"
       FROM pickup_agents a
       JOIN delivery_zones z ON z.id = a.zone_id
       ORDER BY ${ZONE_NAME_SQL} ASC, a.business_name ASC`
    );
    return res.json({ agents: rows });
  } catch (err) {
    return next(err);
  }
}

export async function createAgent(req, res, next) {
  try {
    const {
      zoneId,
      code,
      businessName,
      contactName,
      phone,
      addressLine,
      landmark = '',
      supportsDropoff = true,
      supportsPickup = true,
      commissionPct = 15,
      isActive = true,
    } = req.body || {};

    const cleanBusinessName = String(businessName || '').trim();
    const cleanAddress = String(addressLine || '').trim();
    const cleanPhoneRaw = String(phone || '').trim();

    if (!isValidZoneId(zoneId) || !cleanBusinessName || !cleanPhoneRaw || !cleanAddress) {
      return res
        .status(400)
        .json({ error: 'zoneId, businessName, phone, and addressLine are required' });
    }
    if (cleanBusinessName.length > 150 || cleanAddress.length > 250) {
      return res.status(400).json({ error: 'businessName or addressLine is too long' });
    }
    const cleanPhone = normalizePhone(cleanPhoneRaw);
    if (!isValidPhone(cleanPhone)) {
      return res.status(400).json({ error: 'Enter a valid phone number' });
    }
    const commission = parseCommissionPct(commissionPct, 15);
    if (commission.error) return res.status(400).json({ error: commission.error });

    const cleanCode = String(code || `AGT-${Date.now().toString().slice(-5)}`)
      .trim()
      .toUpperCase()
      .slice(0, 40);
    if (!cleanCode) {
      return res.status(400).json({ error: 'Agent code is invalid' });
    }

    const { rows } = await pool.query(
      `INSERT INTO pickup_agents (
        zone_id, code, business_name, contact_name, phone, address_line, landmark,
        supports_dropoff, supports_pickup, commission_pct, is_active
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING id, code`,
      [
        normalizeZoneId(zoneId),
        cleanCode,
        cleanBusinessName,
        String(contactName || cleanBusinessName).trim().slice(0, 150),
        cleanPhone,
        cleanAddress,
        String(landmark || '').trim().slice(0, 250),
        normalizeBoolean(supportsDropoff, true),
        normalizeBoolean(supportsPickup, true),
        commission.value,
        normalizeBoolean(isActive, true),
      ]
    );

    await recordAudit(pool, req, {
      action: 'agent.create',
      entityType: 'agent',
      entityId: rows[0].id,
      summary: `Created pickup agent ${rows[0].code}`,
      metadata: {
        code: rows[0].code,
        zoneId,
        businessName: cleanBusinessName,
        supportsDropoff: normalizeBoolean(supportsDropoff, true),
        supportsPickup: normalizeBoolean(supportsPickup, true),
      },
    });

    return res.status(201).json({ agent: rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Agent code already exists' });
    return next(err);
  }
}

export async function updateAgent(req, res, next) {
  try {
    const { id } = req.params;
    if (!UUID_REGEX.test(id)) return res.status(400).json({ error: 'Invalid agent ID' });

    const {
      zoneId,
      businessName,
      contactName,
      phone,
      addressLine,
      landmark,
      supportsDropoff,
      supportsPickup,
      commissionPct,
      isActive,
    } = req.body || {};

    if (zoneId !== undefined && zoneId !== null && !isValidZoneId(zoneId)) {
      return res.status(400).json({ error: 'Invalid zoneId' });
    }
    let cleanPhone = null;
    if (phone !== undefined) {
      cleanPhone = normalizePhone(phone);
      if (!isValidPhone(cleanPhone)) {
        return res.status(400).json({ error: 'Enter a valid phone number' });
      }
    }
    const commission = parseCommissionPct(commissionPct);
    if (commission.error) return res.status(400).json({ error: commission.error });

    const cleanBusinessName =
      businessName !== undefined ? String(businessName).trim() : null;
    const cleanAddress = addressLine !== undefined ? String(addressLine).trim() : null;
    if (businessName !== undefined && !cleanBusinessName) {
      return res.status(400).json({ error: 'businessName cannot be empty' });
    }
    if (addressLine !== undefined && !cleanAddress) {
      return res.status(400).json({ error: 'addressLine cannot be empty' });
    }

    const { rows } = await pool.query(
      `UPDATE pickup_agents
       SET zone_id = COALESCE($2, zone_id),
           business_name = COALESCE($3, business_name),
           contact_name = COALESCE($4, contact_name),
           phone = COALESCE($5, phone),
           address_line = COALESCE($6, address_line),
           landmark = COALESCE($7, landmark),
           supports_dropoff = COALESCE($8, supports_dropoff),
           supports_pickup = COALESCE($9, supports_pickup),
           commission_pct = COALESCE($10, commission_pct),
           is_active = COALESCE($11, is_active)
       WHERE id = $1
       RETURNING id`,
      [
        id,
        zoneId !== undefined && zoneId !== null && zoneId !== '' ? normalizeZoneId(zoneId) : null,
        cleanBusinessName,
        contactName !== undefined ? String(contactName).trim().slice(0, 150) : null,
        cleanPhone,
        cleanAddress,
        landmark !== undefined ? String(landmark).trim().slice(0, 250) : null,
        supportsDropoff !== undefined ? normalizeBoolean(supportsDropoff, false) : null,
        supportsPickup !== undefined ? normalizeBoolean(supportsPickup, false) : null,
        commission.value,
        isActive !== undefined ? normalizeBoolean(isActive, true) : null,
      ]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Agent not found' });

    await recordAudit(pool, req, {
      action: 'agent.update',
      entityType: 'agent',
      entityId: rows[0].id,
      summary: `Updated pickup agent ${rows[0].id}`,
      metadata: {
        zoneId: zoneId ?? null,
        businessName: cleanBusinessName,
        supportsDropoff: supportsDropoff !== undefined ? normalizeBoolean(supportsDropoff, false) : null,
        supportsPickup: supportsPickup !== undefined ? normalizeBoolean(supportsPickup, false) : null,
        commissionPct: commission.value,
        isActive: isActive !== undefined ? normalizeBoolean(isActive, true) : null,
      },
    });

    return res.json({ id: rows[0].id, updated: true });
  } catch (err) {
    return next(err);
  }
}

export async function createZone(req, res, next) {
  try {
    const rawCode = String(req.body?.code || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, '_')
      .slice(0, 64);
    const name = String(req.body?.name || '').trim();
    const county = String(req.body?.county || '').trim();
    const isActive = normalizeBoolean(req.body?.isActive, true);

    if (!rawCode || !name || !county) {
      return res.status(400).json({ error: 'code, name, and county are required' });
    }
    if (name.length > 120 || county.length > 80) {
      return res.status(400).json({ error: 'name or county is too long' });
    }

    const { rows } = await pool.query(
      `INSERT INTO delivery_zones (code, label, name, county, is_active)
       VALUES ($1::text, $2::text, $2::text, $3::text, $4)
       RETURNING
         id,
         code,
         COALESCE(NULLIF(name::text, ''), NULLIF(label::text, ''), code::text) AS name,
         COALESCE(NULLIF(label::text, ''), NULLIF(name::text, ''), code::text) AS label,
         COALESCE(NULLIF(county::text, ''), 'Nairobi') AS county,
         is_active AS "isActive"`,
      [rawCode, name, county, isActive]
    );

    await recordAudit(pool, req, {
      action: 'zone.create',
      entityType: 'zone',
      entityId: rows[0].id,
      summary: `Created delivery zone ${rows[0].code}`,
      metadata: { code: rows[0].code, name, county, isActive },
    });

    return res.status(201).json({ zone: rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'A destination with that code already exists' });
    }
    return next(err);
  }
}

export async function updateZone(req, res, next) {
  try {
    const { id } = req.params;
    if (!isValidZoneId(id)) {
      return res.status(400).json({ error: 'Invalid zone ID' });
    }

    const { name, county, isActive } = req.body || {};
    const cleanName = name !== undefined ? String(name).trim() : null;
    const cleanCounty = county !== undefined ? String(county).trim() : null;
    if (name !== undefined && !cleanName) {
      return res.status(400).json({ error: 'name cannot be empty' });
    }
    if (county !== undefined && !cleanCounty) {
      return res.status(400).json({ error: 'county cannot be empty' });
    }
    if ((cleanName && cleanName.length > 120) || (cleanCounty && cleanCounty.length > 80)) {
      return res.status(400).json({ error: 'name or county is too long' });
    }

    const { rows } = await pool.query(
      `UPDATE delivery_zones
       SET label = COALESCE($2, label),
           name = COALESCE($2, name),
           county = COALESCE($3, county),
           is_active = COALESCE($4, is_active)
       WHERE id = $1
       RETURNING
         id,
         code,
         COALESCE(NULLIF(name::text, ''), NULLIF(label::text, ''), code::text) AS name,
         COALESCE(NULLIF(label::text, ''), NULLIF(name::text, ''), code::text) AS label,
         COALESCE(NULLIF(county::text, ''), 'Nairobi') AS county,
         is_active AS "isActive"`,
      [
        normalizeZoneId(id),
        cleanName,
        cleanCounty,
        isActive !== undefined ? normalizeBoolean(isActive, true) : null,
      ]
    );

    if (!rows[0]) {
      return res.status(404).json({ error: 'Destination zone not found' });
    }

    await recordAudit(pool, req, {
      action: 'zone.update',
      entityType: 'zone',
      entityId: rows[0].id,
      summary: `Updated delivery zone ${rows[0].code}`,
      metadata: {
        name: cleanName,
        county: cleanCounty,
        isActive: isActive !== undefined ? normalizeBoolean(isActive, true) : null,
      },
    });

    return res.json({ zone: rows[0] });
  } catch (err) {
    return next(err);
  }
}
