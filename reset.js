// Kosongkan tabel di semua shard yang terkonfigurasi (SHARD_PORTS),
// dipakai sebelum seed ulang saat membandingkan konfigurasi 1/2/3 shard.
const { Pool } = require('pg');
const ports = (process.env.SHARD_PORTS || '5433,5434,5435').split(',').map(Number);
(async () => {
  for (const port of ports) {
    const pool = new Pool({ host: 'localhost', port, user: 'postgres', password: 'secret', database: 'shop' });
    await pool.query('TRUNCATE orders, accounts, customers, products');
    await pool.end();
    console.log('truncate port', port, 'ok');
  }
})();
