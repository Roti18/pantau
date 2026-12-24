// Tes logika tanpa Cloudflare: D1 ditiru dengan SQLite bawaan Node. Jalankan: npm test
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { Salah, check, dayKey, isUp, load, page, parseJam, parseService, pct, remove, save, seed, services } from './src/pantau.js';

const sql = new DatabaseSync(':memory:');
sql.exec(readFileSync(new URL('migrations/0001_tabel.sql', import.meta.url), 'utf8'));
const prepare = (q, a = []) => ({ bind: (...b) => prepare(q, b), all: async () => ({ results: sql.prepare(q).all(...a) }), run: async () => sql.prepare(q).run(...a) });
const db = { prepare, batch: (l) => Promise.all(l.map((s) => s.all())) };
const at = (day, h, m = 0) => Date.UTC(2026, 11, day, h - 7, m); // jam WIB
const f = (o) => new URLSearchParams({ every: '10', retries: '2', wait: '5', ...o });

let hits = 0;
const s = createServer((q, r) => q.url === '/hang' || r.writeHead(q.url === '/ok' || (q.url === '/sesaat' && ++hits === 3) ? 200 : 503).end()).listen(0, '127.0.0.1');
await new Promise((r) => s.once('listening', r));
const base = `http://127.0.0.1:${s.address().port}`;
assert.equal((await isUp(`${base}/ok`)).up, true);
assert.equal((await isUp(`${base}/503`, { wait: 10 })).code, '503');
assert.equal((await isUp(`${base}/hang`, { timeout: 200, retries: 0 })).code, 'Timeout');
assert.equal((await isUp(`${base}/sesaat`, { wait: 10 })).up, true, 'gangguan sesaat bukan DOWN');
s.closeAllConnections();
await new Promise((r) => s.close(r));
assert.equal((await isUp(`${base}/ok`, { retries: 0 })).code, 'Tidak tersambung');

assert.ok(page(await load(db, null, at(23, 0))).includes('Belum ada layanan'));
await save(db, f({ name: 'a', url: 'a.com' }));
await save(db, f({ name: '<x>', url: 'https://x.com', every: '5', retries: '4', wait: '9' }));
const sent = [], opts = [];
let telegramOk = true;
const run = async (upA, upX, now, list) => check(db, list ?? await services(db), {
	now, probeAll: async (u, o) => (opts.push(o), { up: u === 'https://a.com/' ? upA : upX, code: '200', ms: 12 }), send: async (m) => (sent.push(m), telegramOk)
});
await run(true, true, at(23, 0, 30));
assert.equal(sent.length, 0, 'UP pertama tidak dikabari');
assert.deepEqual(opts, [{ retries: 2, wait: 5000 }, { retries: 4, wait: 9000 }], 'retry per layanan');
await run(true, false, at(24, 9));
opts.length = 0;
await run(true, false, at(24, 10));
assert.equal(opts[1].retries, 0, 'yang sudah DOWN tidak dicoba ulang');
assert.equal(sent.length, 1, 'DOWN dikabari sekali saja');
assert.equal(sent[0], '🔴 DOWN: <x> (sejak 24 Des 09.00)');
let { rows: [a, x] } = await load(db, null, at(24, 10));
assert.deepEqual([x.since, a.since, a.code, a.ms], [at(24, 9), at(23, 0, 30), '200', 12]);
assert.deepEqual([x.ok, x.total, x.days.length], [1, 3, 90]);
assert.deepEqual([x.days.at(-1).total, x.days.at(-2).total, x.days.at(-3).total], [2, 1, 0], '00.30 WIB masuk tanggal WIB, bukan UTC');
telegramOk = false;
await run(true, true, at(24, 11));
telegramOk = true;
await run(true, true, at(24, 12));
assert.equal(sent.length, 3, 'pesan gagal dikirim ulang');
await run(true, false, at(24, 14));

const html = page(await load(db, null, at(24, 14)));
assert.ok(html.includes('1 DOWN') && !html.includes('<x>') && html.includes('Dicek 14.00'));
assert.ok(html.includes('data-tip="24 Des: ') && !/ title="[^"]/.test(html), 'tanpa tooltip bawaan browser');
assert.ok(html.indexOf('>DOWN<') < html.indexOf('>UP<'), 'DOWN di atas');
assert.ok(!html.includes('Pengecekan berhenti') && page(await load(db, null, at(24, 15))).includes('Pengecekan berhenti sejak 24 Des 14.00'));
assert.equal(pct(99999, 100000), '99,99%');
const jam = await load(db, '2026-12-24', at(24, 14));
assert.deepEqual([9, 10, 11, 12, 13, 14].map((h) => [jam.rows[1].days[h].ok, jam.rows[1].days[h].total]), [[0, 1], [0, 1], [1, 1], [1, 1], [0, 0], [0, 1]]);
const jamAt = (v) => dayKey(parseJam(v, jam.first, at(24, 14)));
for (const v of ['', 'x', '2026-12-25', '9999-99-99']) assert.equal(jamAt(v), '2026-12-24', v);
for (const v of ['2026-12-23', '2026-01-01']) assert.equal(jamAt(v), '2026-12-23', v);

const list = await services(db);
assert.deepEqual(parseService(f({ name: ' B ', url: 'b.com' }), list), { old: '', name: 'B', url: 'https://b.com/', every: 10, retries: 2, wait: 5 });
for (const o of [{ name: 'a' }, { name: '' }, { old: 'hilang' }, { every: '7' }, { every: '0' }, { every: '65' }, { retries: '-1' }, { wait: '2.5' }, { every: '' }, ...['', 'javascript:alert(1)', 'ftp://x.com', 'https://u:p@x.com', 'a b'].map((url) => ({ url }))])
	assert.throws(() => parseService(f({ name: 'B', url: 'b.com', ...o }), list), Salah, JSON.stringify(o));
assert.throws(() => parseService(f({ name: 'B', url: 'b.com' }), Array(13).fill({ name: 'z', retries: 2 })), /Terlalu banyak/);

await save(db, f({ old: 'a', name: 'z', url: 'a.com' }));
await run(true, false, at(24, 14), list); // memakai daftar lama: "a" sudah tidak ada
let [z] = (await load(db, null, at(24, 14))).rows;
assert.deepEqual([z.name, z.up, z.total], ['z', true, 6], 'riwayat ikut nama baru, hasil lama dibuang');
await save(db, f({ old: 'z', name: 'z', url: 'baru.com' }));
assert.equal((await services(db))[0].up, null, 'alamat baru dicek dari awal');
await remove(db, 'z');
assert.deepEqual((await services(db)).map((r) => r.name), ['<x>']);
await remove(db, '<x>');
const env = { BASE_DOMAIN: 'contoh.id', SERVICES: [{ name: 'A', url: 'https://a.{BASE_DOMAIN}/' }, { name: 'B', url: 'https://b.{BASE_DOMAIN}/', every: 5 }] };
assert.equal(await seed(db, env), false, 'dihapus semua = tidak diisi ulang');
sql.exec('DELETE FROM day');
assert.equal(await seed(db, env), true);
assert.equal(await seed(db, env), false, 'cuma sekali');
assert.deepEqual((await services(db)).map((r) => [r.url, r.every, r.retries]), [['https://a.contoh.id/', 10, 2], ['https://b.contoh.id/', 5, 2]]);
console.log('ok');
