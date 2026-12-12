import dotenv from 'dotenv';
import app from './src/app.js';
import pool from './src/config/db.js';

dotenv.config();

const PORT = process.env.PORT || 5000;

await pool.query(`
  ALTER TABLE projects
    ADD COLUMN IF NOT EXISTS alert_webhook_url TEXT
`);

app.listen(PORT, () => {
  console.log(`ShipCheck API running on http://localhost:${PORT}`);
});
