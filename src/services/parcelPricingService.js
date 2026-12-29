import { pool } from '../db/pool.js';
import { UUID_REGEX } from '../utils/adminHelpers.js';

const MAX_DECLARED_VALUE_KES = 10_000_000;

export async function calculateParcelQuote({
  originZoneId,
  destinationZoneId,
  sizeTierId,
  serviceMode,
  declaredValueKes = 0,
  dropoffAgentId = null,
  pickupAgentId = null,
}) {
  const rawValue = Number(declaredValueKes);
  const valueKes =
    Number.isFinite(rawValue) && rawValue > 0
      ? Math.min(MAX_DECLARED_VALUE_KES, Math.round(rawValue))
      : 0;

  const { rows: rateRows } = await pool.query(
    `SELECT
       r.id,
       r.base_fee_kes,
       r.agent_handling_fee_kes,
       r.estimated_hours,
       COALESCE(NULLIF(z_from.name::text, ''), NULLIF(z_from.label::text, ''), z_from.code::text) AS origin_zone_name,
       COALESCE(NULLIF(z_to.name::text, ''), NULLIF(z_to.label::text, ''), z_to.code::text) AS destination_zone_name,
       s.code AS size_code,
       s.label AS size_label
     FROM parcel_route_rates r
     JOIN delivery_zones z_from ON z_from.id = r.origin_zone_id
     JOIN delivery_zones z_to ON z_to.id = r.destination_zone_id
     JOIN parcel_size_tiers s ON s.id = r.size_tier_id
     WHERE r.origin_zone_id = $1
       AND r.destination_zone_id = $2
       AND r.size_tier_id = $3
       AND r.service_mode = $4
       AND r.is_active = TRUE
     LIMIT 1`,
    [originZoneId, destinationZoneId, sizeTierId, serviceMode]
  );

  if (!rateRows[0]) {
    const err = new Error('No active rate configured for this route, size, and mode');
    err.statusCode = 404;
    throw err;
  }

  const rate = rateRows[0];

  const { rows: tierRows } = await pool.query(
    `SELECT id, flat_fee_kes, percent_fee, requires_otp
     FROM parcel_value_tiers
     WHERE is_active = TRUE
       AND min_value_kes <= $1
       AND (max_value_kes IS NULL OR max_value_kes >= $1)
     ORDER BY min_value_kes DESC
     LIMIT 1`,
    [valueKes]
  );

  const tier = tierRows[0] || { flat_fee_kes: 0, percent_fee: 0, requires_otp: false };
  const valueFeeKes = Math.round(Number(tier.flat_fee_kes) + valueKes * Number(tier.percent_fee));
  const baseFeeKes = Number(rate.base_fee_kes) + Number(rate.agent_handling_fee_kes);
  const totalFeeKes = baseFeeKes + valueFeeKes;

  let agentPayoutKes = 0;
  const agentIds = [...new Set([dropoffAgentId, pickupAgentId].filter((id) => id && UUID_REGEX.test(String(id))))];
  if (agentIds.length > 0) {
    const { rows: agentRows } = await pool.query(
      `SELECT id, commission_pct FROM pickup_agents WHERE id = ANY($1::uuid[]) AND is_active = TRUE`,
      [agentIds]
    );
    const splitBase = baseFeeKes / agentRows.length;
    agentPayoutKes = agentRows.reduce(
      (sum, a) => sum + Math.round(splitBase * (Number(a.commission_pct) / 100)),
      0
    );
  }

  return {
    originZoneName: rate.origin_zone_name,
    destinationZoneName: rate.destination_zone_name,
    sizeCode: rate.size_code,
    sizeLabel: rate.size_label,
    serviceMode,
    declaredValueKes: valueKes,
    baseFeeKes,
    valueFeeKes,
    totalFeeKes,
    agentPayoutKes,
    estimatedHours: rate.estimated_hours,
    requiresOtp: Boolean(tier.requires_otp),
  };
}