import dotenv from 'dotenv';
import { pool } from './pool.js';
import { hashPassword } from '../utils/auth.js';
import { normalizePhone } from '../utils/adminHelpers.js';

dotenv.config();

async function seedAdmin() {
  const fullName = process.env.ADMIN_NAME || 'ErrandBay Admin';
  const email = process.env.ADMIN_EMAIL
    ? process.env.ADMIN_EMAIL.trim().toLowerCase()
    : null;
  const phone = normalizePhone(process.env.ADMIN_PHONE || '0712345678');
  const usingDefaultPassword = !process.env.ADMIN_PASSWORD;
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
    const admin = rows[0];
    console.log(`Admin account ready: ${admin.id} (${admin.role})`);
    if (usingDefaultPassword) {
      console.warn(
        'ADMIN_PASSWORD was not set; the admin account uses the default password. Set ADMIN_PASSWORD and rotate it immediately.'
      );
    }
  } catch (err) {
    console.error('Admin seed failed:', err?.code || err?.message || 'Unknown error');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

seedAdmin();