# ddbms-demo — Aplikasi Web Database Terdistribusi (3 Shard)

![Node.js](https://img.shields.io/badge/Node.js-%3E%3D18-339933?logo=node.js&logoColor=white)
![Express](https://img.shields.io/badge/Express-query%20router-000000?logo=express&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![Docker Compose](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)

Demo sistem basis data terdistribusi untuk domain **e-commerce sederhana**. Aplikasi Node.js (Express) berperan sebagai **query router** sekaligus **koordinator transaksi global** di atas 3 shard PostgreSQL. Proyek ini mendemonstrasikan fragmentasi horizontal, replikasi penuh tabel referensi, transaksi lintas shard dengan two-phase commit (2PC), dan query scatter-gather.

> **Tugas DDBMS** — Mata kuliah Komputasi Paralel dan Terdistribusi C
> **Nama:** Rifat Pratama · **NIM:** 2330511050 · **Prodi:** Teknik Informatika / 7C

## Daftar Isi

- [Arsitektur](#arsitektur)
- [Strategi fragmentasi, replikasi, dan alokasi](#strategi-fragmentasi-replikasi-dan-alokasi)
- [Cara menjalankan](#cara-menjalankan)
- [Endpoint API](#endpoint-api)
- [Pengujian](#pengujian)
- [Benchmark autocannon](#benchmark-autocannon)
- [Struktur berkas](#struktur-berkas)

## Arsitektur

```mermaid
flowchart TD
    B[Browser / HTTP client] --> R["Node.js (Express)<br/>query router + koordinator 2PC<br/>:3000"]
    R --> S1[("Shard 1<br/>PostgreSQL :5433")]
    R --> S2[("Shard 2<br/>PostgreSQL :5434")]
    R --> S3[("Shard 3<br/>PostgreSQL :5435")]
```

Setiap request masuk ke router. Router menentukan shard tujuan berdasarkan shard key, atau menyebarkan query ke semua shard bila shard key tidak tersedia.

## Strategi fragmentasi, replikasi, dan alokasi

| Tabel | Strategi | Keterangan |
|---|---|---|
| `customers`, `accounts` | Fragmentasi horizontal (hash sharding) | Shard tujuan = `hash MD5(id) mod jumlah shard` |
| `products` | Replikasi penuh ke semua shard | Baca dari replika mana pun; tulis ke semua replika secara atomik dengan 2PC |
| `orders` | Mengikuti pelanggan pemilik | Skema disiapkan mengikuti `customer_id` |

**Catatan desain**

- **Region bukan kunci partisi.** Region (Jawa/Sumatera) hanya atribut, supaya sebaran data merata dan tidak ada hotspot region. ID 1–100 tersebar **36/34/30** pada 3 shard.
- **Failover baca untuk `products`.** Bila satu shard mati, pembacaan dilayani replika lain.
- **Transfer saldo lintas shard** memakai 2PC: `PREPARE TRANSACTION`, lalu `COMMIT PREPARED`. Vote NO memicu `ROLLBACK PREPARED`.
- **Query tanpa shard key** (daftar pelanggan, total saldo) memakai **scatter-gather** ke semua shard.

## Cara menjalankan

**Prasyarat:** Node.js >= 18 dan Docker.

**1. Siapkan shard**

```bash
cd ddbms-demo
npm install
docker compose up -d
docker compose ps
```

**2. (Opsional) Verifikasi skema dan konfigurasi 2PC**

```bash
docker compose exec shard1 psql -U postgres -d shop -c "\dt"
docker compose exec shard1 psql -U postgres -d shop -c "SHOW max_prepared_transactions;"
```

**3. Jalankan server dan isi data** (di terminal terpisah)

```bash
node server.js   # terminal 1
node seed.js     # terminal 2
```

Buka **http://localhost:3000**. `seed.js` mengisi 100 pelanggan (saldo awal 1000, total 100.000) dan 3 produk contoh.

> [!NOTE]
> `init.sql` hanya dijalankan saat volume PostgreSQL pertama kali dibuat. Bila tabel tidak ditemukan, jalankan `docker compose down -v` lalu `docker compose up -d` lagi.
> `max_prepared_transactions=10` **wajib aktif** karena 2PC PostgreSQL membutuhkannya.

## Endpoint API

| Method | Endpoint | Deskripsi | Pola akses |
|---|---|---|---|
| GET | `/customers/:id` | Detail satu pelanggan | Routing ke 1 shard |
| GET | `/customers` | Daftar seluruh pelanggan | Scatter-gather |
| GET | `/total-balance` | Total saldo semua akun | Scatter-gather |
| GET | `/stats` | Distribusi data per shard | Scatter-gather |
| GET | `/products` | Daftar produk | Replika mana pun |
| POST | `/transfer` | Transfer saldo antar akun | 2PC lintas shard |

Contoh body `POST /transfer`:

```json
{ "from": 1, "to": 2, "amount": 250 }
```

## Pengujian

1. **Distribusi:** `GET /stats`, `GET /total-balance`, `GET /customers/7`.
2. **Transfer antar-shard:** `POST /transfer` dengan `{"from":1,"to":2,"amount":250}` (id 1 di shard 1, id 2 di shard 2 pada konfigurasi 3 shard). Lalu uji penolakan dengan `amount` 5000: vote NO dan saldo tidak berubah.
3. **Scatter-gather:** `GET /customers` mengembalikan 100 baris gabungan 3 shard.
4. **Kegagalan node:**
   ```bash
   docker compose stop shard3
   ```
   Muat ulang halaman. Query gabungan akan error, sedangkan pelanggan di shard lain dan `GET /products` tetap berjalan. Pulihkan dengan:
   ```bash
   docker compose start shard3
   ```

## Benchmark autocannon

Jumlah shard diatur lewat variabel lingkungan `SHARD_PORTS`. Untuk tiap konfigurasi: kosongkan tabel, seed ulang, jalankan server, lalu benchmark.

| Konfigurasi | `SHARD_PORTS` |
|---|---|
| 1 shard | `5433` |
| 2 shard | `5433,5434` |
| 3 shard (default) | `5433,5434,5435` |

Contoh untuk 2 shard:

```bash
SHARD_PORTS=5433,5434 node reset.js
SHARD_PORTS=5433,5434 node server.js
node seed.js
npx autocannon -c 20 -d 15 http://localhost:3000/customers/7
npx autocannon -c 20 -d 15 http://localhost:3000/customers
npx autocannon -c 20 -d 15 http://localhost:3000/products
```

Catat **requests/sec**, **latensi rata-rata**, dan **latensi p99** untuk tiap skenario.

<details>
<summary>Windows PowerShell</summary>

Set variabel dengan `$env:SHARD_PORTS="5433,5434"` sebelum menjalankan perintah `node`.

</details>

## Struktur berkas

```
ddbms-demo/
├── docker-compose.yml   # 3 shard PostgreSQL 16 (5433/5434/5435)
├── init.sql             # skema customers, accounts, products, orders
├── server.js            # query router, scatter-gather, replikasi, 2PC
├── seed.js              # 100 pelanggan + 3 produk
├── reset.js             # truncate semua tabel (ganti konfigurasi benchmark)
├── ring.js              # perbandingan mod N vs consistent hashing (tambahan)
└── public/
    └── index.html       # halaman demo
```
