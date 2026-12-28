const express = require('express');
const { Pool } = require('pg');
const { waitlistContact, saveWaitlistContact } = require('./waitlist');
const { waitlistConversion } = require('./waitlist-conversions');

const app = express();
app.use(express.json({ limit: '8kb' }));
// extensions: чтобы /terms отдавал public/terms.html
app.use(express.static('public', { extensions: ['html'] }));

// DATABASE_URL появляется автоматически, когда в Replit добавлена PostgreSQL
const dbUrl = process.env.DATABASE_URL;
const pool = dbUrl
  ? new Pool({
      connectionString: dbUrl,
      ssl: dbUrl.includes('localhost') ? false : { rejectUnauthorized: false },
    })
  : null;

const ready = pool
  ? pool.query(`CREATE TABLE IF NOT EXISTS leads (
      id SERIAL PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      source TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`).then(() => pool.query('ALTER TABLE leads ADD COLUMN IF NOT EXISTS ad_id VARCHAR(20)'))
  : null;
if (ready) ready.catch((err) => console.error('DB init failed:', err));

// Шлёт новый лид в Telegram-чат, если заданы секреты TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID
async function notifyTelegram(email, source) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return;
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: `🆕 Лид re:verse\n${email}\nформа: ${source || '—'}`,
      }),
    });
    if (!r.ok) console.error('telegram notify failed:', r.status, await r.text());
  } catch (err) {
    console.error('telegram notify failed:', err);
  }
}

app.post('/api/subscribe', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const { contact, error } = waitlistContact(req.body);
  if (error) return res.status(400).json({ error });
  const apiKey = process.env.LOOPS_API_KEY_REVERSE;
  if (!apiKey) return res.status(503).json({ error: 'receiver_not_configured' });

  if (pool) {
    try {
      await ready;
      const { email, adId = null } = contact;
      const source = req.body.source;
      const { rowCount } = await pool.query(
        'INSERT INTO leads (email, source, ad_id) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING',
        [email, source, adId]
      );
      if (!rowCount && adId) {
        await pool.query('UPDATE leads SET ad_id = $2 WHERE email = $1 AND ad_id IS NULL', [email, adId]);
      }
      if (rowCount) notifyTelegram(email, source);
    } catch (err) {
      console.error('Waitlist database write failed:', err.code);
      return res.status(500).json({ error: 'server_error' });
    }
  }

  try {
    res.json(await saveWaitlistContact(contact, apiKey));
  } catch (err) {
    console.error('Loops waitlist delivery failed:', err.message);
    res.status(502).json({ error: 'delivery_failed' });
  }
});

app.post('/api/waitlist/conversion', waitlistConversion());

// Выгрузка лидов в CSV: /api/leads?key=<ADMIN_KEY>.
// Работает только если в секретах задан ADMIN_KEY; иначе endpoint себя не выдаёт.
app.get('/api/leads', async (req, res) => {
  if (!pool || !process.env.ADMIN_KEY || req.query.key !== process.env.ADMIN_KEY) {
    return res.status(404).end();
  }
  try {
    await ready;
    const { rows } = await pool.query(
      'SELECT email, source, created_at FROM leads ORDER BY created_at'
    );
    const csv =
      'email,source,created_at\n' +
      rows.map((r) => `${r.email},${r.source},${r.created_at.toISOString()}`).join('\n');
    res.type('text/csv').send(csv);
  } catch (err) {
    console.error('leads export failed:', err);
    res.status(500).end();
  }
});

if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, '0.0.0.0', () => console.log(`re:verse landing listening on :${port}`));
}

module.exports = app;
