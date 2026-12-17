// Isi 100 pelanggan (region bergantian Jawa/Sumatera; sebaran shard
// ditentukan hash MD5(id) mod jumlah shard, bukan region) dan
// 3 produk contoh yang direplikasi penuh ke semua shard.
const base = 'http://localhost:3000';
(async () => {
  for (let i = 1; i <= 100; i++) {
    const r = await fetch(`${base}/customers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: i, name: `User${i}`, region: i % 2 ? 'Jawa' : 'Sumatera' }),
    });
    if (!r.ok) console.log(i, await r.text());
  }
  const products = [
    { id: 1, name: 'Laptop', price: 9000000 },
    { id: 2, name: 'Mouse', price: 150000 },
    { id: 3, name: 'Keyboard', price: 400000 },
  ];
  for (const p of products) {
    const r = await fetch(`${base}/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(p),
    });
    console.log('product', p.id, r.status, await r.text());
  }
  console.log('selesai');
  console.log('stats:', await (await fetch(`${base}/stats`)).text());
  console.log('total-balance:', await (await fetch(`${base}/total-balance`)).text());
})();
