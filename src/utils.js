import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

const TOKEN_TTL = '7d';
const SCRYPT_KEY_LEN = 64;

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || !String(secret).trim()) {
    throw new Error('JWT_SECRET is not configured in environment variables');
  }
  return String(secret).trim();
}

export function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 6) {
    throw new Error('Password must be at least 6 characters');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEY_LEN).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!password || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;

  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;

  const derived = crypto.scryptSync(password, salt, SCRYPT_KEY_LEN);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;

  return crypto.timingSafeEqual(derived, keyBuf);
}

export function signToken(user) {
  const secret = getJwtSecret();
  return jwt.sign(
    {
      sub: user.id,
      email: user.email || null,
      phone: user.phone || null,
      role: user.role,
      name: user.full_name ?? user.fullName ?? '',
    },
    secret,
    { expiresIn: TOKEN_TTL }
  );
}

function extractBearerToken(req) {
  const header = req.get('authorization') || '';
  if (!header.startsWith('Bearer ')) return '';
  return header.slice(7).trim();
}

export function requireAuth(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  try {
    const secret = getJwtSecret();
    req.user = jwt.verify(token, secret);
    return next();
  } catch (err) {
    if (err.message?.includes('JWT_SECRET')) {
      return res.status(503).json({ error: 'Authentication service misconfigured' });
    }
    return res.status(401).json({ error: 'Invalid or expired token' });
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

export function optionalAuth(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) return next();

  try {
    const secret = getJwtSecret();
    req.user = jwt.verify(token, secret);
  } catch {
    // Guest flow continues if token is missing, malformed, or expired
  }
  return next();
}