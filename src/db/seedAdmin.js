import dotenv from 'dotenv';
import { pool } from './pool.js';
import { hashPassword } from '../utils/auth.js';

dotenv.config();

function normalizePhone(raw) {
  const cleaned = String(raw || '').replace(/[\s()-]/g, '');
  if (!cleaned) return null;
  if (/^\+254\d+$/.test(cleaned)) return cleaned;
  if (/^254\d+$/.test(cleaned)) return `+${cleaned}`;
  if (/^0\d{9}$/.test(cleaned)) return `+254${cleaned.slice(1)}`;
  return cleaned;
}

async function seedAdmin() {
  const fullName = process.env.ADMIN_NAME || 'ErrandBay Admin';
  const email = process.env.ADMIN_EMAIL
    ? process.env.ADMIN_EMAIL.trim().toLowerCase()
    : null;
  const phone = normalizePhone(process.env.ADMIN_PHONE || '0712345678');
  const password = process.env.ADMIN_PASSWORD || 'ChangeMe123!';

  if (!/^\+254[17]\d{8}$/.test(phone || '')) {
    console.error('Invalid ADMIN_PHONE. Use Kenyan format e.g. 0712345678 or +254712345678.');
    process.exitCode = 1;
    return;
  }

  try {
    const passwordHash = hashPassword(password);
    const { rows } = await pool.query(
      `INSERT INTO users (full_name, email, phone, password_hash, role)
       VALUES ($1, $2, $3, $4, 'admin')
       ON CONFLICT (phone) DO UPDATE
         SET full_name = EXCLUDED.full_name,
             email = COALESCE(EXCLUDED.email, users.email),
             password_hash = EXCLUDED.password_hash,
             role = 'admin',
             is_active = TRUE
       RETURNING id, full_name, phone, email, role`,
      [fullName, email, phone, passwordHash]
    );
    console.log('Admin account ready:', rows[0]);
  } catch (err) {
    console.error('Admin seed failed:', err);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

seedAdmin();