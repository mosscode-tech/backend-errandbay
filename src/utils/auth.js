import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { pool } from '../db/pool.js';

const TOKEN_TTL = '7d';
const SCRYPT_KEY_LEN = 64;

function createAuthConfigError() {
  const err = new Error('Authentication service misconfigured');
  err.code = 'AUTH_CONFIG';
  err.statusCode = 503;
  err.expose = true;
  return err;
}

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || !String(secret).trim()) {
    throw createAuthConfigError();
  }
  return String(secret).trim();
}

export function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 6) {
    const err = new Error('Password must be at least 6 characters');
    err.statusCode = 400;
    err.expose = true;
    throw err;
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEY_LEN).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;

  const [salt, keyHex] = parts;
  if (!salt || !/^[0-9a-f]+$/i.test(keyHex) || keyHex.length !== SCRYPT_KEY_LEN * 2) {
    return false;
  }

  try {
    const derived = crypto.scryptSync(password, salt, SCRYPT_KEY_LEN);
    const keyBuf = Buffer.from(keyHex, 'hex');
    if (derived.length !== keyBuf.length) return false;
    return crypto.timingSafeEqual(derived, keyBuf);
  } catch {
    return false;
  }
}

export function signToken(user) {
  const secret = getJwtSecret();
  const userId = user?.id ?? user?.sub;
  if (!userId || !user?.role) {
    const err = new Error('Cannot sign token for an invalid user');
    err.statusCode = 500;
    throw err;
  }

  return jwt.sign(
    {
      sub: String(userId),
      email: user.email ?? null,
      phone: user.phone ?? null,
      role: user.role,
      name: user.full_name ?? user.fullName ?? user.name ?? '',
    },
    secret,
    { expiresIn: TOKEN_TTL }
  );
}

function extractBearerToken(req) {
  const header = req.get('authorization') || '';
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : '';
}

function normalizeVerifiedUser(payload, dbUser) {
  return {
    ...payload,
    sub: dbUser.id,
    id: dbUser.id,
    role: dbUser.role,
    email: dbUser.email ?? payload.email ?? null,
    phone: dbUser.phone ?? payload.phone ?? null,
    name: dbUser.full_name ?? payload.name ?? '',
  };
}

export async function requireAuth(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  let payload;
  try {
    payload = jwt.verify(token, getJwtSecret());
  } catch (err) {
    if (err?.code === 'AUTH_CONFIG') {
      return res.status(503).json({ error: 'Authentication service misconfigured' });
    }
    return res.status(401).json({ error: 'Invalid or expired token' });
  }

  const userId = payload?.sub;
  if (!userId) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }

  try {
    const { rows } = await pool.query(
      `SELECT id, role, email, phone, full_name, is_active
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [userId]
    );
    const dbUser = rows[0];
    if (!dbUser || !dbUser.is_active) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    req.user = normalizeVerifiedUser(payload, dbUser);
    return next();
  } catch (err) {
    if (err?.code === '22P02') {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    return next(err);
  }
}

export function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    return next();
  };
}

export async function optionalAuth(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) return next();

  try {
    const payload = jwt.verify(token, getJwtSecret());
    if (!payload?.sub) return next();

    const { rows } = await pool.query(
      `SELECT id, role, email, phone, full_name
       FROM users
       WHERE id = $1 AND is_active = TRUE
       LIMIT 1`,
      [payload.sub]
    );
    if (rows[0]) {
      req.user = normalizeVerifiedUser(payload, rows[0]);
    }
  } catch {
    // Guest flow continues if token is missing, malformed, expired, or inactive.
  }
  return next();
}
