import { pool } from '../db/pool.js';
import { hashPassword } from '../utils/auth.js';
import { isValidPhone, normalizePhone, UUID_REGEX } from '../utils/adminHelpers.js';

export async function listStaffUsers(req, res, next) {
  try {
    const { rows } = await pool.query(
      `SELECT id, full_name AS "fullName", phone, email, role, is_active AS "isActive", created_at AS "createdAt"
       FROM users WHERE role IN ('staff', 'admin') ORDER BY created_at DESC`
    );
    return res.json({ users: rows });
  } catch (err) {
    return next(err);
  }
}

export async function createStaffUser(req, res, next) {
  try {
    const { fullName, phone, email, password, role = 'staff' } = req.body;
    if (!fullName?.trim() || !phone?.trim() || !password || password.length < 6) {
      return res.status(400).json({
        error: 'fullName, phone, and a password of at least 6 characters are required',
      });
    }
    if (role !== 'staff' && role !== 'admin') {
      return res.status(400).json({ error: 'Role must be staff or admin' });
    }
    const normalizedPhone = normalizePhone(phone);
    if (!isValidPhone(normalizedPhone)) {
      return res.status(400).json({
        error: 'Enter a valid 10-digit Kenyan phone number (07.../01...) or +2547.../2547...',
      });
    }
    const normalizedEmail = email?.trim() ? email.trim().toLowerCase() : null;
    const passwordHash = hashPassword(password);

    const { rows } = await pool.query(
      `INSERT INTO users (full_name, phone, email, password_hash, role, is_active)
       VALUES ($1, $2, $3, $4, $5, TRUE)
       RETURNING id, full_name AS "fullName", phone, email, role, is_active AS "isActive", created_at AS "createdAt"`,
      [fullName.trim(), normalizedPhone, normalizedEmail, passwordHash, role]
    );
    return res.status(201).json({ user: rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'A user with that phone number or email already exists' });
    }
    return next(err);
  }
}

export async function updateUserStatus(req, res, next) {
  try {
    const { id } = req.params;
    const { isActive } = req.body;
    if (!UUID_REGEX.test(id)) return res.status(400).json({ error: 'Invalid user ID' });
    if (typeof isActive !== 'boolean') return res.status(400).json({ error: 'isActive must be boolean' });
    if (req.user.sub === id && !isActive) {
      return res.status(400).json({ error: 'You cannot deactivate your own admin account' });
    }
    const { rows } = await pool.query(
      `UPDATE users SET is_active = $2 WHERE id = $1 AND role IN ('staff', 'admin')
       RETURNING id, full_name AS "fullName", phone, email, role, is_active AS "isActive"`,
      [id, isActive]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Staff or admin user not found' });
    return res.json({ user: rows[0] });
  } catch (err) {
    return next(err);
  }
}

export async function updateUserRole(req, res, next) {
  try {
    const { id } = req.params;
    const { role } = req.body;
    if (!UUID_REGEX.test(id)) return res.status(400).json({ error: 'Invalid user ID' });
    if (role !== 'staff' && role !== 'admin') return res.status(400).json({ error: 'Invalid role' });
    if (req.user.sub === id && role !== 'admin') {
      return res.status(400).json({ error: 'You cannot demote your own admin account' });
    }
    const { rows } = await pool.query(
      `UPDATE users SET role = $2 WHERE id = $1 AND role IN ('staff', 'admin')
       RETURNING id, full_name AS "fullName", phone, email, role, is_active AS "isActive"`,
      [id, role]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Staff or admin user not found' });
    return res.json({ user: rows[0] });
  } catch (err) {
    return next(err);
  }
}

export async function deleteStaffUser(req, res, next) {
  try {
    const { id } = req.params;
    if (!UUID_REGEX.test(id)) return res.status(400).json({ error: 'Invalid user ID' });
    if (req.user.sub === id) {
      return res.status(400).json({ error: 'You cannot delete your own admin account' });
    }
    const { rows: targetRows } = await pool.query(`SELECT id, role FROM users WHERE id = $1`, [id]);
    if (!targetRows[0]) return res.status(404).json({ error: 'User not found' });
    if (targetRows[0].role === 'admin') {
      const { rows: adminCountRows } = await pool.query(
        `SELECT COUNT(*)::int AS count FROM users WHERE role = 'admin' AND is_active = TRUE`
      );
      if (adminCountRows[0].count <= 1) {
        return res.status(400).json({ error: 'Cannot remove the last active admin account' });
      }
    }
    await pool.query(`DELETE FROM users WHERE id = $1`, [id]);
    return res.json({ deleted: true, id });
  } catch (err) {
    return next(err);
  }
}