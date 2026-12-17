# ddbms-demo — Aplikasi Web Database Terdistribusi (3 Shard)

Tugas DDBMS, mata kuliah Komputasi Paralel dan Terdistribusi C.
Nama: Rifat Pratama — NIM: 2330511050 — Prodi: Teknik Informatika / 7C.

Domain: e-commerce sederhana. Aplikasi Node.js (Express) berperan sebagai
query router sekaligus koordinator transaksi global di atas 3 shard
PostgreSQL (port 5433, 5434, 5435).

## Strategi fragmentasi, replikasi, dan alokasi

- `customers` dan `accounts`: fragmentasi horizontal dengan hash sharding,
  shard tujuan = `hash MD5(id) mod jumlah shard`. Region (Jawa/Sumatera)
  hanya atribut, bukan kunci partisi, supaya sebaran merata dan tidak ada
  hotspot region. ID 1-100 tersebar 36/34/30 pada 3 shard.
- `products`: tabel referensi yang direplikasi penuh ke semua shard.
  Baca dilayani replika mana pun (failover bila satu shard mati); tulis
  dilakukan ke semua replika secara atomik dengan two-phase commit (2PC).
- `orders`: skema disiapkan mengikuti pelanggan pemiliknya (customer_id).
- Transfer saldo lintas shard memakai 2PC (PREPARE TRANSACTION lalu
  COMMIT PREPARED; vote NO memicu ROLLBACK PREPARED).
- Query tanpa shard key (daftar pelanggan, total saldo) memakai
  scatter-gather ke semua shard.

## Cara menjalankan (Docker Compose)

Prasyarat: Node.js >= 18 dan Docker.

```
cd ddbms-demo
npm install
docker compose up -d
docker compose ps
docker compose exec shard1 psql -U postgres -d shop -c "\dt"
docker compose exec shard1 psql -U postgres -d shop -c "SHOW max_prepared_transactions;"
node server.js
node seed.js
```

Buka http://localhost:3000. `seed.js` mengisi 100 pelanggan (saldo awal
1000, total 100000) dan 3 produk contoh.

Catatan: `init.sql` hanya dijalankan saat volume PostgreSQL pertama kali
dibuat. Bila tabel tidak ditemukan, jalankan `docker compose down -v`
lalu `docker compose up -d` lagi. `max_prepared_transactions=10` wajib
aktif karena 2PC PostgreSQL membutuhkannya.

## Pengujian

1. Distribusi: `GET /stats`, `GET /total-balance`, `GET /customers/7`.
2. Transfer antar-shard: `POST /transfer` {"from":1,"to":2,"amount":250}
   (id 1 di shard 1, id 2 di shard 2 pada konfigurasi 3 shard), lalu uji
   penolakan dengan amount 5000 (vote NO, saldo tidak berubah).
3. Scatter-gather: `GET /customers` (100 baris gabungan 3 shard).
4. Kegagalan node: `docker compose stop shard3`, muat ulang halaman,
   amati query gabungan error sedangkan pelanggan shard lain dan
   `GET /products` tetap jalan; lalu `docker compose start shard3`.

## Benchmark autocannon (konfigurasi 1, 2, dan 3 shard)

Jumlah shard diatur lewat variabel lingkungan `SHARD_PORTS`. Untuk tiap
konfigurasi: kosongkan tabel, seed ulang, jalankan server, lalu benchmark.

```
# contoh konfigurasi 2 shard (sesuaikan SHARD_PORTS)
SHARD_PORTS=5433,5434 node reset.js
SHARD_PORTS=5433,5434 node server.js
node seed.js
npx autocannon -c 20 -d 15 http://localhost:3000/customers/7
npx autocannon -c 20 -d 15 http://localhost:3000/customers
npx autocannon -c 20 -d 15 http://localhost:3000/products
```

Konfigurasi 1 shard: `SHARD_PORTS=5433`. Konfigurasi 3 shard:
`SHARD_PORTS=5433,5434,5435` (default). Catat requests/sec, latensi
rata-rata, dan latensi p99 untuk tiap skenario.

Di Windows PowerShell, set variabelnya dengan
`$env:SHARD_PORTS="5433,5434"` sebelum menjalankan perintah node.

## Struktur berkas

- `docker-compose.yml` — 3 shard PostgreSQL 16 (5433/5434/5435).
- `init.sql` — skema customers, accounts, products, orders.
- `server.js` — query router, scatter-gather, replikasi, 2PC.
- `seed.js` — 100 pelanggan + 3 produk.
- `reset.js` — truncate semua tabel (untuk ganti konfigurasi benchmark).
- `public/index.html` — halaman demo.
- `ring.js` — perbandingan mod N vs consistent hashing (tambahan).
