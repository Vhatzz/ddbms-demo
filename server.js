// ddbms-demo — aplikasi Node.js bertindak sebagai query router +
// global transaction manager di atas 3 shard PostgreSQL.
// Shard pelanggan: hash MD5(id) mod 2 (region hanya atribut, bukan kunci partisi).
const express = require('express');
const crypto = require('crypto');
const { Pool } = require('pg');

const app = express();
app.use(express.json());
app.use(express.static('public'));

// Jumlah shard bisa diatur lewat SHARD_PORTS (dipakai untuk benchmark 1/2/3 shard).
const ports = (process.env.SHARD_PORTS || '5433,5434,5435').split(',').map(Number);
const shards = ports.map(port => new Pool({
  host: 'localhost', port, user: 'postgres', password: 'secret',
  database: 'shop', connectionTimeoutMillis: 2000,
}));
// Wajib: tanpa handler ini, error pada koneksi idle saat satu shard mati
// (pengujian kegagalan node) menjatuhkan seluruh proses server, bukan hanya
// membuat query ke shard itu gagal. Dengan handler, server tetap hidup,
// query scatter-gather error, dan layanan pulih saat shard dinyalakan lagi.
shards.forEach((pool, i) => pool.on('error', e =>
  console.error(`shard${i + 1} pool error (server tetap jalan):`, e.message)));

const h32 = s => parseInt(crypto.createHash('md5').update(String(s)).digest('hex').slice(0, 8), 16);
const shardOf = id => h32(id) % shards.length;
const h = fn => (req, res) => fn(req, res).catch(e =>
  res.status(500).json({ error: e.message || e.code || 'shard tidak tersedia' }));
const gid = tag => `${tag}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

// Two-phase commit generik: work[i] = async client => {...} dijalankan di shard i.
// Fase 1 PREPARE TRANSACTION di semua peserta; kalau ada yang gagal (vote NO)
// semua di-ROLLBACK PREPARED. Fase 2 COMMIT PREPARED di semua peserta.
async function twoPhaseCommit(tag, work) {
  const clients = [];
  const gids = work.map((_, i) => gid(`${tag}${i}`));
  try {
    for (let i = 0; i < work.length; i++) {
      const c = await shards[work[i].shard].connect();
      clients.push(c);
      await c.query('BEGIN');
      await work[i].run(c); // galat di sini = vote NO
      await c.query(`PREPARE TRANSACTION '${gids[i]}'`);
    }
  } catch (e) {
    // Abort: rollback peserta yang sudah PREPARE, rollback biasa yang belum.
    for (let i = 0; i < clients.length; i++) {
      try { await clients[i].query(`ROLLBACK PREPARED '${gids[i]}'`); }
      catch { try { await clients[i].query('ROLLBACK'); } catch {} }
      clients[i].release();
    }
    throw e;
  }
  const DELAY = Number(process.env.COMMIT_DELAY || 0); // simulasi crash koordinator (Modul 4C)
  if (DELAY) await new Promise(r => setTimeout(r, DELAY));
  for (let i = 0; i < clients.length; i++) {
    await clients[i].query(`COMMIT PREPARED '${gids[i]}'`);
    clients[i].release();
  }
}

// --- Modul 1: hash sharding ---
app.post('/customers', h(async (req, res) => {
  const { id, name, region } = req.body;
  const s = shardOf(id);
  const c = await shards[s].connect();
  try {
    await c.query('BEGIN');
    await c.query('INSERT INTO customers(id,name,region) VALUES($1,$2,$3)', [id, name, region]);
    await c.query('INSERT INTO accounts(customer_id,balance) VALUES($1,1000)', [id]);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  res.status(201).json({ id, name, region, balance: 1000, shard: s });
}));

app.get('/customers/:id', h(async (req, res) => {
  const s = shardOf(req.params.id); // query dengan shard key -> 1 node saja
  const r = await shards[s].query(
    'SELECT c.*, a.balance FROM customers c JOIN accounts a ON a.customer_id=c.id WHERE c.id=$1',
    [req.params.id]);
  if (!r.rows.length) return res.status(404).json({ error: 'tidak ditemukan', shard: s });
  res.json({ ...r.rows[0], balance: Number(r.rows[0].balance), shard: s });
}));

// --- Modul 3: scatter-gather (query tanpa shard key -> semua node, hasil digabung) ---
app.get('/customers', h(async (req, res) => {
  const parts = await Promise.all(shards.map((db, s) => db.query(
    'SELECT c.*, a.balance FROM customers c JOIN accounts a ON a.customer_id=c.id ORDER BY c.id')
    .then(r => r.rows.map(row => ({ ...row, balance: Number(row.balance), shard: s })))));
  res.json(parts.flat().sort((a, b) => a.id - b.id));
}));

app.get('/stats', h(async (req, res) => {
  const parts = await Promise.all(shards.map(db =>
    db.query('SELECT COUNT(*)::int AS n FROM customers')));
  const per = parts.map(r => r.rows[0].n);
  res.json({ per_shard: per, total: per.reduce((a, b) => a + b, 0) });
}));

app.get('/total-balance', h(async (req, res) => {
  const parts = await Promise.all(shards.map(db =>
    db.query('SELECT COALESCE(SUM(balance),0) AS s FROM accounts')));
  const per = parts.map(r => Number(r.rows[0].s));
  res.json({ total: per.reduce((a, b) => a + b, 0), per_shard: per });
}));

// --- Modul 2: replikasi penuh tabel referensi products ---
app.post('/products', h(async (req, res) => {
  const { id, name, price } = req.body;
  // Tulis ke SEMUA replika secara atomik (2PC): gagal di satu shard = tidak ada yang berubah.
  await twoPhaseCommit('prod', shards.map((_, s) => ({
    shard: s,
    run: c => c.query('INSERT INTO products(id,name,price) VALUES($1,$2,$3)', [id, name, price]),
  })));
  res.status(201).json({ id, name, price, replicated_to: shards.length });
}));

app.get('/products', h(async (req, res) => {
  // Baca dari replika acak; kalau replika terpilih mati, coba replika lain (failover, Modul 5).
  const order = [...shards.keys()].sort(() => Math.random() - 0.5);
  for (const i of order) {
    try {
      const r = await shards[i].query('SELECT * FROM products ORDER BY id');
      return res.json({ served_by_shard: i, products: r.rows.map(p => ({ ...p, price: Number(p.price) })) });
    } catch { /* coba replika berikutnya */ }
  }
  throw new Error('Semua replika tidak tersedia');
}));

// --- Modul 4: transfer saldo (satu shard = transaksi lokal, lintas shard = 2PC) ---
app.post('/transfer', h(async (req, res) => {
  const { from, to, amount } = req.body;
  if (!(amount > 0)) return res.status(400).json({ error: 'amount harus > 0' });
  const sf = shardOf(from), st = shardOf(to);
  const debit = c => c.query(
    'UPDATE accounts SET balance=balance-$1 WHERE customer_id=$2 AND balance>=$1 RETURNING balance',
    [amount, from]).then(r => { if (!r.rows.length) throw new Error('saldo tidak cukup / pengirim tidak ada (vote NO)'); });
  const credit = c => c.query(
    'UPDATE accounts SET balance=balance+$1 WHERE customer_id=$2 RETURNING balance',
    [amount, to]).then(r => { if (!r.rows.length) throw new Error('penerima tidak ada (vote NO)'); });

  if (sf === st) {
    const c = await shards[sf].connect();
    try { await c.query('BEGIN'); await debit(c); await credit(c); await c.query('COMMIT'); }
    catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    return res.json({ ok: true, mode: 'lokal (satu shard)', shard: sf, from, to, amount });
  }
  await twoPhaseCommit('xfer', [{ shard: sf, run: debit }, { shard: st, run: credit }]);
  res.json({ ok: true, mode: '2PC (lintas shard)', from_shard: sf, to_shard: st, from, to, amount });
}));

app.listen(3000, '127.0.0.1', () => console.log('ddbms-demo jalan di http://localhost:3000'));
