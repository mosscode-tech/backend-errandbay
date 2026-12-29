import crypto from 'node:crypto';
import { pool } from '../db/pool.js';
import { hashPassword, signToken, verifyPassword } from '../utils/auth.js';
import { isValidPhone, normalizePhone } from '../utils/adminHelpers.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DUMMY_PASSWORD_HASH = `${crypto.randomBytes(16).toString('hex')}:${crypto
  .scryptSync('not-a-real-password', 'dummy-salt', 64)
  .toString('hex')}`;

function normalizeEmail(rawEmail) {
  if (!rawEmail || !String(rawEmail).trim()) return { email: null, error: null };
  const email = String(rawEmail).trim().toLowerCase();
  if (email.length > 254 || !EMAIL_REGEX.test(email)) {
    return { email: null, error: 'Enter a valid email address' };
  }
  return { email, error: null };
}

export async function registerUser(req, res, next) {
  try {
    const fullName = String(req.body?.fullName || '').trim();
    const rawPhone = req.body?.phone;
    const password = String(req.body?.password || '');

    if (!fullName || !rawPhone || password.length < 6) {
      return res.status(400).json({
        error: 'fullName, phone, and a password of at least 6 characters are required',
      });
    }
    if (fullName.length > 150) {
      return res.status(400).json({ error: 'fullName must be 150 characters or fewer' });
    }
    if (password.length > 200) {
      return res.status(400).json({ error: 'Password must be 200 characters or fewer' });
    }

    const phone = normalizePhone(rawPhone);
    if (!isValidPhone(phone)) {
      return res.status(400).json({
        error: 'Enter a valid Kenyan phone number (07.../01... or +254...)',
      });
    }

    const { email, error: emailError } = normalizeEmail(req.body?.email);
    if (emailError) return res.status(400).json({ error: emailError });

    const passwordHash = hashPassword(password);

    const { rows } = await pool.query(
      `INSERT INTO users (full_name, phone, email, password_hash, role, is_active)
       VALUES ($1, $2, $3, $4, 'client', TRUE)
       RETURNING id, full_name AS "fullName", phone, email, role`,
      [fullName, phone, email, passwordHash]
    );

    const user = rows[0];
    const token = signToken(user);
    return res.status(201).json({ token, user });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({
        error: 'An account with that phone number or email already exists',
      });
    }
    return next(err);
  }
}

export async function loginUser(req, res, next) {
  try {
    const identifier = String(req.body?.identifier || '').trim();
    const password = String(req.body?.password || '');

    if (!identifier || !password) {
      return res.status(400).json({ error: 'identifier and password are required' });
    }
    if (identifier.length > 254 || password.length > 200) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const normalizedPhone = normalizePhone(identifier);
    const normalizedEmail = identifier.toLowerCase();

    const { rows } = await pool.query(
      `SELECT id, full_name AS "fullName", phone, email, role, is_active AS "isActive", password_hash
       FROM users
       WHERE phone = $1 OR LOWER(email) = $2
       LIMIT 1`,
      [normalizedPhone, normalizedEmail]
    );

    const account = rows[0];
    const passwordMatches = verifyPassword(
      password,
      account?.password_hash || DUMMY_PASSWORD_HASH
    );
    if (!account || !account.isActive || !passwordMatches) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const user = {
      id: account.id,
      fullName: account.fullName,
      phone: account.phone,
      email: account.email,
      role: account.role,
    };
    const token = signToken(user);
    return res.json({ token, user });
  } catch (err) {
    return next(err);
  }
}

export async function getCurrentUser(req, res, next) {
  try {
    const userId = req.user?.sub;
    if (!userId) {
      return res.status(401).json({ error: 'Invalid session token' });
    }

    const { rows } = await pool.query(
      `SELECT id, full_name AS "fullName", phone, email, role
       FROM users
       WHERE id = $1 AND is_active = TRUE`,
      [userId]
    );
    if (!rows[0]) {
      return res.status(401).json({ error: 'User not found or inactive' });
    }
    return res.json({ user: rows[0] });
  } catch (err) {
    return next(err);
  }
}
