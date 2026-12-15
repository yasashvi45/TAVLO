import readline from 'readline/promises';
import {stdin as input, stdout as output} from 'process';
import {getDbPool, withTransaction} from '../config/db.ts';
import {hashPassword} from '../utils/crypto.ts';
import {isValidEmail, isNonEmptyString} from '../utils/validation.ts';

async function createAdminCli(): Promise<void> {
  const pool = getDbPool();
  if (!pool) {
    console.error('[TAVLO Admin CLI] DATABASE_URL is not configured.');
    process.exit(1);
  }

  const rl = readline.createInterface({input, output});
  try {
    const fullName = (await rl.question('Admin full name: ')).trim();
    const email = (await rl.question('Admin email: ')).trim().toLowerCase();
    const password = await rl.question('Admin password (min 10 chars): ');

    if (!isNonEmptyString(fullName, 120) || fullName.length < 2) {
      throw new Error('Full name must be at least 2 characters.');
    }
    if (!isValidEmail(email)) {
      throw new Error('Invalid email address.');
    }
    if (password.length < 10) {
      throw new Error('Admin password must be at least 10 characters.');
    }

    const passwordHash = await hashPassword(password);

    const created = await withTransaction(async (client) => {
      const existing = await client.query<{id: string}>(
        'SELECT id FROM users WHERE LOWER(email) = $1',
        [email],
      );
      if (existing.rowCount && existing.rowCount > 0) {
        throw new Error('An account with this email already exists.');
      }

      const res = await client.query<{id: string; email: string; role: string}>(
        `INSERT INTO users (email, password_hash, full_name, role, is_active)
         VALUES ($1, $2, $3, 'ADMIN', TRUE)
         RETURNING id, email, role`,
        [email, passwordHash, fullName],
      );
      return res.rows[0];
    });

    console.log(`[TAVLO Admin CLI] Created ADMIN user ${created.email} (id: ${created.id})`);
  } finally {
    rl.close();
    await pool.end();
  }
}

createAdminCli().catch((err) => {
  console.error('[TAVLO Admin CLI] Error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
