import { pool } from '../db/pool.js';
import { hashPassword, signToken, verifyPassword } from '../utils/auth.js';
import { isValidPhone, normalizePhone } from '../utils/adminHelpers.js';

export async function registerUser(req, res, next) {
  try {
    const fullName = String(req.body?.fullName || '').trim();
    const rawPhone = req.body?.phone;
    const rawEmail = req.body?.email;
    const password = String(req.body?.password || '');

    if (!fullName || !rawPhone || password.length < 6) {
      return res.status(400).json({
        error: 'fullName, phone, and a password of at least 6 characters are required',
      });
    }

    const phone = normalizePhone(rawPhone);
    if (!isValidPhone(phone)) {
      return res.status(400).json({
        error: 'Enter a valid Kenyan phone number (07.../01... or +254...)',
      });
    }

    const email = rawEmail?.trim() ? rawEmail.trim().toLowerCase() : null;
    const passwordHash = hashPassword(password);

    const { rows } = await pool.query(
      `INSERT INTO users (full_name, phone, email, password_hash, role, is_active)
       VALUES ($1, $2, $3, $4, 'client', TRUE)
       RETURNING id, full_name AS "fullName", phone, email, role`,
      [fullName, phone, email, passwordHash]
    );

    const user = rows[0];
    const token = signToken({ sub: user.id, role: user.role, phone: user.phone });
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
    if (!account || !account.isActive || !verifyPassword(password, account.password_hash)) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const user = {
      id: account.id,
      fullName: account.fullName,
      phone: account.phone,
      email: account.email,
      role: account.role,
    };
    const token = signToken({ sub: user.id, role: user.role, phone: user.phone });
    return res.json({ token, user });
  } catch (err) {
    return next(err);
  }
}

export async function getCurrentUser(req, res, next) {
  try {
    const { rows } = await pool.query(
      `SELECT id, full_name AS "fullName", phone, email, role
       FROM users
       WHERE id = $1 AND is_active = TRUE`,
      [req.user.sub]
    );
    if (!rows[0]) {
      return res.status(404).json({ error: 'User not found' });
    }
    return res.json({ user: rows[0] });
  } catch (err) {
    return next(err);
  }
}