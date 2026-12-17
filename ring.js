// Modul 6: hash mod N vs consistent hashing saat shard bertambah.
const crypto = require('crypto');
const h32 = s => parseInt(crypto.createHash('md5').update(String(s)).digest('hex').slice(0, 8), 16);
function buildRing(nodes, vnodes = 100) {
  const ring = [];
  nodes.forEach((n, i) => {
    for (let v = 0; v < vnodes; v++) ring.push({ pos: h32(`${n}#${v}`), node: i });
  });
  return ring.sort((a, b) => a.pos - b.pos);
}
function lookup(ring, key) {
  const p = h32(key);
  return (ring.find(x => x.pos >= p) || ring[0]).node;
}
const keys = Array.from({ length: 10000 }, (_, i) => i + 1);
for (const [a, b] of [[2, 3], [4, 5]]) {
  const modMoved = keys.filter(k => h32(k) % a !== h32(k) % b).length;
  const ra = buildRing(Array.from({ length: a }, (_, i) => `s${i + 1}`));
  const rb = buildRing(Array.from({ length: b }, (_, i) => `s${i + 1}`));
  const ringMoved = keys.filter(k => lookup(ra, k) !== lookup(rb, k)).length;
  console.log(`${a} -> ${b} shard: mod N pindah ${modMoved} (${(modMoved / 100).toFixed(1)}%), ring pindah ${ringMoved} (${(ringMoved / 100).toFixed(1)}%)`);
}
for (const vnodes of [1, 10, 100, 500]) {
  const ring = buildRing(['s1', 's2', 's3'], vnodes);
  const dist = [0, 0, 0];
  keys.forEach(k => dist[lookup(ring, k)]++);
  console.log(`vnodes=${vnodes}: sebaran s1/s2/s3 = ${dist.join(' / ')}`);
}
