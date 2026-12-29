import { pool } from '../db/pool.js';
import { hashPassword } from '../utils/auth.js';
import { isValidPhone, normalizePhone, UUID_REGEX } from '../utils/adminHelpers.js';
import { recordAudit } from '../services/auditLog.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function hasAnotherActiveAdmin(client, excludeId = null) {
  const params = excludeId ? [excludeId] : [];
  const sql = excludeId
    ? `SELECT 1 FROM users WHERE role = 'admin' AND is_active = TRUE AND id <> $1 LIMIT 1`
    : `SELECT 1 FROM users WHERE role = 'admin' AND is_active = TRUE LIMIT 1`;
  const { rows } = await client.query(sql, params);
  return rows.length > 0;
}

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
    const { fullName, phone, email, password, role = 'staff' } = req.body || {};
    if (!fullName?.trim() || !phone?.trim() || !password || password.length < 6) {
      return res.status(400).json({
        error: 'fullName, phone, and a password of at least 6 characters are required',
      });
    }
    if (fullName.trim().length > 150) {
      return res.status(400).json({ error: 'fullName must be 150 characters or fewer' });
    }
    if (password.length > 200) {
      return res.status(400).json({ error: 'Password must be 200 characters or fewer' });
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
    let normalizedEmail = null;
    if (email?.trim()) {
      normalizedEmail = email.trim().toLowerCase();
      if (normalizedEmail.length > 254 || !EMAIL_REGEX.test(normalizedEmail)) {
        return res.status(400).json({ error: 'Enter a valid email address' });
      }
    }
    const passwordHash = hashPassword(password);

    const { rows } = await pool.query(
      `INSERT INTO users (full_name, phone, email, password_hash, role, is_active)
       VALUES ($1, $2, $3, $4, $5, TRUE)
       RETURNING id, full_name AS "fullName", phone, email, role, is_active AS "isActive", created_at AS "createdAt"`,
      [fullName.trim(), normalizedPhone, normalizedEmail, passwordHash, role]
    );
    await recordAudit(pool, req, {
      action: 'user.create',
      entityType: 'user',
      entityId: rows[0].id,
      summary: `Created ${role} account for ${rows[0].fullName}`,
      metadata: { role: rows[0].role, isActive: true },
    });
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
    if (!UUID_REGEX.test(id)) return res.status(400).json({ error: 'Invalid user ID' });
    if (typeof req.body?.isActive !== 'boolean') {
      return res.status(400).json({ error: 'isActive must be boolean' });
    }
    const isActive = req.body.isActive;
    if (req.user.sub === id && !isActive) {
      return res.status(400).json({ error: 'You cannot deactivate your own admin account' });
    }

    if (!isActive) {
      const { rows: targetRows } = await pool.query(
        `SELECT role, is_active FROM users WHERE id = $1 AND role IN ('staff', 'admin')`,
        [id]
      );
      if (!targetRows[0]) return res.status(404).json({ error: 'Staff or admin user not found' });
      if (targetRows[0].role === 'admin' && targetRows[0].is_active) {
        const { rows: otherAdmins } = await pool.query(
          `SELECT 1 FROM users
           WHERE role = 'admin' AND is_active = TRUE AND id <> $1
           LIMIT 1`,
          [id]
        );
        if (otherAdmins.length === 0) {
          return res.status(400).json({ error: 'Cannot deactivate the last active admin account' });
        }
      }
    }

    const { rows } = await pool.query(
      `UPDATE users SET is_active = $2 WHERE id = $1 AND role IN ('staff', 'admin')
       RETURNING id, full_name AS "fullName", phone, email, role, is_active AS "isActive"`,
      [id, isActive]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Staff or admin user not found' });

    await recordAudit(pool, req, {
      action: 'user.status.update',
      entityType: 'user',
      entityId: rows[0].id,
      summary: `${isActive ? 'Activated' : 'Deactivated'} ${rows[0].fullName}`,
      metadata: { isActive, role: rows[0].role },
    });

    return res.json({ user: rows[0] });
  } catch (err) {
    return next(err);
  }
}

export async function updateUserRole(req, res, next) {
  try {
    const { id } = req.params;
    const { role } = req.body || {};
    if (!UUID_REGEX.test(id)) return res.status(400).json({ error: 'Invalid user ID' });
    if (role !== 'staff' && role !== 'admin') return res.status(400).json({ error: 'Invalid role' });
    if (req.user.sub === id && role !== 'admin') {
      return res.status(400).json({ error: 'You cannot demote your own admin account' });
    }

    if (role === 'staff') {
      const { rows: targetRows } = await pool.query(
        `SELECT role, is_active FROM users WHERE id = $1 AND role IN ('staff', 'admin')`,
        [id]
      );
      if (!targetRows[0]) return res.status(404).json({ error: 'Staff or admin user not found' });
      if (targetRows[0].role === 'admin' && targetRows[0].is_active) {
        const { rows: otherAdmins } = await pool.query(
          `SELECT 1 FROM users
           WHERE role = 'admin' AND is_active = TRUE AND id <> $1
           LIMIT 1`,
          [id]
        );
        if (otherAdmins.length === 0) {
          return res.status(400).json({ error: 'Cannot demote the last active admin account' });
        }
      }
    }

    const { rows } = await pool.query(
      `UPDATE users SET role = $2 WHERE id = $1 AND role IN ('staff', 'admin')
       RETURNING id, full_name AS "fullName", phone, email, role, is_active AS "isActive"`,
      [id, role]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Staff or admin user not found' });

    await recordAudit(pool, req, {
      action: 'user.role.update',
      entityType: 'user',
      entityId: rows[0].id,
      summary: `Changed ${rows[0].fullName} role to ${role}`,
      metadata: { role: rows[0].role },
    });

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
    const { rows: targetRows } = await pool.query(
      `SELECT id, role, full_name FROM users WHERE id = $1 AND role IN ('staff', 'admin')`,
      [id]
    );
    if (!targetRows[0]) return res.status(404).json({ error: 'Staff or admin user not found' });
    if (targetRows[0].role === 'admin') {
      const canKeepAdmin = await hasAnotherActiveAdmin(pool, id);
      if (!canKeepAdmin) {
        return res.status(400).json({ error: 'Cannot remove the last active admin account' });
      }
    }
    await pool.query(`DELETE FROM users WHERE id = $1`, [id]);
    await recordAudit(pool, req, {
      action: 'user.delete',
      entityType: 'user',
      entityId: id,
      summary: `Deleted ${targetRows[0].role} account ${targetRows[0].full_name}`,
      metadata: { role: targetRows[0].role },
    });
    return res.json({ deleted: true, id });
  } catch (err) {
    return next(err);
  }
}
