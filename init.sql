CREATE TABLE IF NOT EXISTS customers (
  id     INTEGER PRIMARY KEY,
  name   TEXT NOT NULL,
  region TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS accounts (
  customer_id INTEGER PRIMARY KEY REFERENCES customers(id),
  balance     NUMERIC NOT NULL DEFAULT 1000 CHECK (balance >= 0)
);
-- Tabel referensi: direplikasi penuh ke kedua shard (isi harus identik).
CREATE TABLE IF NOT EXISTS products (
  id    INTEGER PRIMARY KEY,
  name  TEXT NOT NULL,
  price NUMERIC NOT NULL
);
CREATE TABLE IF NOT EXISTS orders (
  id          SERIAL PRIMARY KEY,
  customer_id INTEGER NOT NULL,
  product_id  INTEGER NOT NULL REFERENCES products(id),
  qty         INTEGER NOT NULL
);
