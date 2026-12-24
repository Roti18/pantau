// Semua tanggal memakai WIB, karena jam di server Cloudflare adalah UTC.
const TZ = { timeZone: 'Asia/Jakarta' }, WIB = 7 * 3600_000, DAY = 86_400_000;
const TIMEOUT = 10_000;
const DAYS = 90; // di HP yang tampil 30 terakhir, lihat CSS
// Setelan tiap layanan: [nama di halaman, bawaan, minimum, maksimum, kelipatan]. "every" dalam menit, mengikuti cron 5 menit.
const LIMITS = { every: ['Cek setiap', 10, 5, 60, 5], retries: ['Coba ulang', 2, 0, 5, 1], wait: ['Jeda coba ulang', 5, 1, 30, 1] };
// Paket gratis: 50 request keluar sekali jalan. Sisanya untuk Telegram dan situs yang mengalihkan alamat.
const MAX_REQUESTS = 40;

export class Salah extends Error {} // salah isi, pesannya boleh tampil di halaman

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const dayKey = (d) => new Date(+d + WIB).toISOString().slice(0, 10); // 2026-12-24
const hourKey = (d) => new Date(+d + WIB).toISOString().slice(0, 13).replace('T', ' '); // 2026-12-24 07
const fromKey = (k) => new Date(`${k}T00:00:00+07:00`);
const addDays = (d, n) => new Date(+fromKey(dayKey(d)) + n * DAY);
const fmtDay = new Intl.DateTimeFormat('id-ID', { ...TZ, day: 'numeric', month: 'short' });
const fmtClock = new Intl.DateTimeFormat('id-ID', { ...TZ, hour: '2-digit', minute: '2-digit' });
const dayLabel = (d) => fmtDay.format(d), clock = (d) => fmtClock.format(d);
// Dibulatkan ke bawah: pernah DOWN sekali pun tidak boleh tampil 100%.
export const pct = (ok, total) => `${(Math.floor((ok / total) * 1e4) / 100).toLocaleString('id-ID')}%`;

// ---------- Cek ----------
// code = kode HTTP, atau alasannya kalau tidak ada balasan. ms = waktu sampai server menjawab.
async function probe(url, timeout) {
	const start = Date.now();
	try {
		const res = await fetch(url, { signal: AbortSignal.timeout(timeout), headers: { 'user-agent': 'pantau', 'cache-control': 'no-cache' } });
		const ms = Date.now() - start;
		await res.body?.cancel();
		return { up: res.ok, code: String(res.status), ms };
	} catch (e) {
		return { up: false, code: e.name === 'TimeoutError' ? 'Timeout' : 'Tidak tersambung', ms: null };
	}
}

// DOWN baru sah setelah semua percobaan gagal. Jedanya penting: tanpa jeda, semuanya kena gangguan sesaat yang sama.
export async function isUp(url, { timeout = TIMEOUT, retries = 2, wait = 5_000 } = {}) {
	for (let n = 0; ; n++) {
		const result = await probe(url, timeout);
		if (result.up || n >= retries) return result;
		await new Promise((r) => setTimeout(r, wait));
	}
}

export async function check(db, list, { now = Date.now(), send, probeAll = isUp } = {}) {
	const queue = [...list], done = [];
	// Worker cuma boleh 6 koneksi sekaligus. Lebih dari itu mengantre dan bisa dikira Timeout.
	await Promise.all(Array.from({ length: 5 }, async () => {
		for (let s; (s = queue.shift());)
			// Yang sudah DOWN tidak perlu dicoba ulang, cukup dilihat apakah sudah hidup lagi.
			done.push([s, await probeAll(s.url, { retries: s.up === 0 ? 0 : s.retries, wait: s.wait * 1000 })]);
	}));
	if (!done.length) return;
	// Syarat name + url: hasil untuk layanan yang diubah atau dihapus selagi dicek dibuang.
	await db.batch(done.flatMap(([s, r]) => [
		...[['day', dayKey(now)], ['hour', hourKey(now)]].map(([table, key]) => db.prepare(`INSERT INTO ${table} (date, name, ok, total)
			SELECT ?, name, ?, 1 FROM service WHERE name = ? AND url = ?
			ON CONFLICT DO UPDATE SET ok = ok + excluded.ok, total = total + 1`).bind(key, +r.up, s.name, s.url)),
		// "since" cuma berubah kalau statusnya berubah.
		db.prepare(`UPDATE service SET since = CASE WHEN up IS ? THEN since ELSE ? END, up = ?, code = ?, ms = ?, checked = ?
			WHERE name = ? AND url = ?`).bind(+r.up, now, +r.up, r.code, r.ms, now, s.name, s.url)
	]));
	await notify(db, send);
}

// ---------- Telegram ----------
export const telegram = ({ TELEGRAM_TOKEN: token, TELEGRAM_CHAT_ID: chat_id }) => token && chat_id && (async (text) => {
	try {
		const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ chat_id, text }),
			signal: AbortSignal.timeout(TIMEOUT)
		});
		await res.body?.cancel();
		if (!res.ok) console.error(JSON.stringify({ message: 'Telegram menolak pesan', status: res.status }));
		return res.ok;
	} catch {
		console.error(JSON.stringify({ message: 'Telegram tidak terjangkau, dicoba lagi putaran berikutnya' }));
		return false;
	}
});

// Status yang belum terkirim tetap "tertunda", jadi pesan tidak hilang kalau Telegram sedang gagal.
async function notify(db, send) {
	const { results } = await db.prepare('SELECT name, up, since FROM service WHERE up <> notified').all();
	if (!results.length) return;
	const text = results.map((s) => `${s.up ? '🟢 UP lagi' : '🔴 DOWN'}: ${s.name} (sejak ${dayLabel(s.since)} ${clock(s.since)})`).join('\n');
	if (send && !(await send(text))) return;
	await db.batch(results.map((s) => db.prepare('UPDATE service SET notified = ? WHERE name = ?').bind(s.up, s.name)));
}

// ---------- Daftar layanan ----------
export const services = async (db) => (await db.prepare('SELECT * FROM service ORDER BY rowid').all()).results;

export function parseService(form, list) {
	const old = form.get('old') ?? '';
	const name = (form.get('name') ?? '').trim();
	let url = (form.get('url') ?? '').trim();
	if (!name || name.length > 60) throw new Salah('Nama harus diisi, maksimal 60 huruf.');
	if (old && !list.some((s) => s.name === old)) throw new Salah('Layanan ini sudah tidak ada. Muat ulang halaman.');
	if (name !== old && list.some((s) => s.name === name)) throw new Salah(`"${name}" sudah ada.`);
	if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = `https://${url}`;
	const u = URL.canParse(url) ? new URL(url) : null;
	if (!u || !/^https?:$/.test(u.protocol) || url.length > 500) throw new Salah('Alamat tidak valid. Contoh: https://contoh.com');
	if (u.username || u.password) throw new Salah('Alamat tidak boleh berisi username atau password.');
	const set = Object.fromEntries(Object.entries(LIMITS).map(([k, [label, , min, max, step]]) => {
		const n = Number(form.get(k) || NaN);
		if (!Number.isInteger(n) || n < min || n > max || n % step) throw new Salah(`${label}: isi angka ${min} sampai ${max}${step > 1 ? `, kelipatan ${step}` : ''}.`);
		return [k, n];
	}));
	const total = list.reduce((n, s) => n + (s.name === old ? 0 : 1 + s.retries), 1 + set.retries);
	if (total > MAX_REQUESTS) throw new Salah('Terlalu banyak untuk paket gratis. Kurangi "Coba ulang" atau hapus layanan lain.');
	return { old, name, url: u.href, ...set };
}

export async function save(db, form) {
	const { old, name, url, every, retries, wait } = parseService(form, await services(db));
	if (!old) await db.prepare('INSERT INTO service (name, url, every, retries, wait) VALUES (?, ?, ?, ?, ?)').bind(name, url, every, retries, wait).run();
	else await db.batch([
		// Riwayat disimpan per nama, jadi ikut pindah kalau namanya diganti.
		...(old === name ? [] : ['day', 'hour'].map((t) => db.prepare(`UPDATE OR REPLACE ${t} SET name = ? WHERE name = ?`).bind(name, old))),
		// Alamat baru = status lama tidak berlaku lagi.
		db.prepare(`UPDATE service SET up = CASE WHEN url = ? THEN up END, code = CASE WHEN url = ? THEN code END,
			name = ?, url = ?, every = ?, retries = ?, wait = ? WHERE name = ?`).bind(url, url, name, url, every, retries, wait, old)
	]);
	return name;
}

// Mengisi daftar awal dari "vars". Cuma sekali: kalau sudah ada riwayat, daftar kosong berarti memang dihapus.
export async function seed(db, { SERVICES = [], BASE_DOMAIN = '' }) {
	const { results } = await db.prepare('SELECT 1 FROM service UNION ALL SELECT 1 FROM day LIMIT 1').all();
	if (results.length || !SERVICES.length) return false;
	const bawaan = Object.fromEntries(Object.entries(LIMITS).map(([k, [, def]]) => [k, def])), list = [];
	for (const s of SERVICES)
		list.push(parseService(new URLSearchParams({ ...bawaan, ...s, url: s.url.replaceAll('{BASE_DOMAIN}', BASE_DOMAIN) }), list));
	await db.batch(list.map((s) => db.prepare('INSERT OR IGNORE INTO service (name, url, every, retries, wait) VALUES (?, ?, ?, ?, ?)')
		.bind(s.name, s.url, s.every, s.retries, s.wait)));
	return true;
}

export const remove = (db, name) => db.prepare('DELETE FROM service WHERE name = ?').bind(name ?? '').run();

// ---------- Data untuk halaman ----------
// "?jam" = hari ini, "?jam=2026-12-23" = tanggal itu. Di luar rentang digeser ke tanggal terdekat yang ada.
export function parseJam(value, first, now) {
	if (value === null) return null;
	const today = addDays(now, 0);
	const date = /^\d{4}-\d\d-\d\d$/.test(value) ? fromKey(value) : today;
	return !(date <= today) ? today : date < first ? first : date;
}

// Satu slot = satu bar. Tanpa "jam": 90 hari terakhir. Dengan "jam": 24 jam di tanggal itu.
export async function load(db, value = null, now = Date.now()) {
	const [list, min] = await db.batch([db.prepare('SELECT * FROM service ORDER BY rowid'), db.prepare('SELECT MIN(date) AS date FROM day')]);
	const first = fromKey(min.results[0].date ?? dayKey(now)), jam = parseJam(value, first, now);
	const slots = Array.from({ length: jam ? 24 : DAYS }, (_, i) => {
		const date = jam ? new Date(+jam + i * 3600_000) : addDays(now, i - DAYS + 1);
		return jam ? { date, key: hourKey(date), label: `${dayLabel(date)} jam ${clock(date)}` } : { date, key: dayKey(date), label: dayLabel(date) };
	});
	const { results } = await db.prepare(`SELECT * FROM ${jam ? 'hour' : 'day'} WHERE date BETWEEN ? AND ?`).bind(slots[0].key, slots.at(-1).key).all();
	const history = new Map(results.map((d) => [`${d.date} ${d.name}`, d]));
	const rows = list.results.map((s) => {
		const days = slots.map((x) => {
			const { ok = 0, total = 0 } = history.get(`${x.key} ${s.name}`) ?? {};
			return { ...x, ok, total };
		});
		const sum = (k) => days.reduce((n, d) => n + d[k], 0);
		return { ...s, up: s.up === null ? null : !!s.up, days, ok: sum('ok'), total: sum('total') };
	});
	return { rows, jam, now, first };
}

// ---------- Halaman ----------
const CSS = `${[400, 500, 600].map((w) => `
@font-face{font-family:Inter;font-weight:${w};font-display:swap;src:url(/fonts/inter-latin-${w}-normal.woff2)}`).join('')}
:root{color-scheme:light dark;--bg:light-dark(#fff,#151517);--fg:light-dark(#1b1b1d,#f4f4f5);--dim:light-dark(#6b6b72,#8e8e96);
--line:light-dark(#e6e6e9,#2b2b2f);--track:light-dark(#e8e8eb,#2b2b2f);
--up:light-dark(#24c19a,#1fa37f);--up-fg:light-dark(#0b7a5c,#3cc49d);--up-bg:light-dark(#daf8f0,#0e483a);
--down:light-dark(#ef5a4c,#e5533f);--down-fg:light-dark(#c4291c,#ff7d6b);--down-bg:light-dark(#fee6e3,#4e1e19);--part:light-dark(#fbbd2c,#f0a020)}
*{box-sizing:border-box}
body{margin:0 auto;max-width:44rem;padding:0 1rem 3rem;background:var(--bg);color:var(--fg);font:400 .9375rem/1.5 Inter,system-ui,sans-serif;letter-spacing:-.006em;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased}
header,.head,.row{display:flex;align-items:center;gap:.5rem}
html{scroll-padding-top:14rem}
.top{position:sticky;top:0;z-index:1;padding:1.5rem 0 1rem;background:var(--bg)}
header{justify-content:flex-end;margin-bottom:1.25rem}
header div{margin-right:auto}
header strong{display:block;line-height:1.3}
button,input{font:inherit;letter-spacing:inherit;color:inherit}
button{cursor:pointer;background:none;border:0;padding:0}
button:disabled{cursor:default;opacity:.6}
button:focus-visible,input:focus-visible{outline:2px solid var(--up-fg);outline-offset:2px}
#cek{font-size:.8125rem;text-align:left;border-radius:2px}
#cek:hover{color:var(--fg)}
.btn{padding:.4rem .75rem;border:1px solid var(--line);border-radius:.375rem;font-size:.875rem;font-weight:500;white-space:nowrap}
.btn:hover{background:var(--track)}
.btn.solid{background:var(--fg);border-color:var(--fg);color:var(--bg)}
.btn.solid:hover{opacity:.88}
.more{display:grid;place-items:center;width:1.75rem;height:1.75rem;margin:-.25rem 0;border-radius:.375rem;color:var(--dim)}
.more:hover{background:var(--track);color:var(--fg)}
li .more svg{color:inherit}
dialog{width:min(26rem,calc(100vw - 2rem));padding:1.25rem;border:1px solid var(--line);border-radius:.625rem;background:var(--bg);color:var(--fg)}
dialog::backdrop{background:#0009}
dialog h2{font-size:1.0625rem;font-weight:600}
label{display:block;margin-top:1rem;font-size:.875rem;font-weight:500}
label small{display:block;font-size:.8125rem;font-weight:400;color:var(--dim)}
input{display:block;width:100%;margin-top:.35rem;padding:.5rem .65rem;border:1px solid var(--line);border-radius:.375rem;background:none;font-size:1rem;font-weight:400}
.num{display:flex;align-items:center;justify-content:space-between;gap:1rem}
.num input{width:5.5rem;margin:0;text-align:right;appearance:textfield}
input::-webkit-inner-spin-button{appearance:none}
.err{margin:1rem 0 0;color:var(--down-fg);font-size:.875rem}
.err:empty{display:none}
.act{display:flex;flex-direction:row-reverse;gap:.5rem;margin-top:1.25rem}
.act .del{margin-right:auto;color:var(--down-fg)}
header strong{font-size:1.125rem;font-weight:600;letter-spacing:-.02em}
.dim{color:var(--dim)}
section{border:1px solid var(--line);border-radius:.5rem;overflow:hidden}
h1,h2{margin:0;font-size:1rem;font-weight:500;letter-spacing:-.011em}
svg{flex:none;width:1rem;height:1rem;color:var(--up)}
.down svg{color:var(--down)}
.banner{border-color:var(--up)}
.banner .head{padding:1rem;background:var(--up-bg)}
.banner p{margin:0;padding:.9rem 1rem;max-height:7rem;overflow-y:auto}
.banner.down{border-color:var(--down)}
.banner.down .head{background:var(--down-bg)}
.list .head{flex-wrap:wrap;gap:.35rem .75rem;padding:.7rem 1rem}
.range{display:flex;align-items:center;gap:.15rem}
.nav{display:grid;place-items:center;width:1.75rem;height:1.75rem;border-radius:.375rem}
.nav svg{color:inherit}
span.nav{opacity:.35}
.pick{display:flex;align-items:center;gap:.4rem;padding:.15rem .5rem;border-radius:.375rem}
.pick:hover{background:var(--track);color:var(--fg)}
.pick svg{color:inherit}
#kal{position:fixed;inset:auto;width:17.5rem;margin:0;padding:.75rem;border:1px solid var(--line);border-radius:.625rem;background:var(--bg);color:var(--fg);box-shadow:0 .75rem 2rem #0003}
#kal .bulan{display:flex;align-items:center;justify-content:space-between;margin-bottom:.35rem;font-weight:500}
#kal .nav:hover:enabled{background:var(--track)}
#kal .nav:disabled{opacity:.3}
#tip{position:fixed;inset:auto;width:max-content;max-width:min(18rem,calc(100vw - 1rem));margin:0;padding:.3rem .55rem;border:0;border-radius:.375rem;background:var(--fg);color:var(--bg);font-size:.8125rem;font-weight:500;line-height:1.4;overflow-wrap:anywhere;pointer-events:none}
.grid{display:grid;grid-template-columns:repeat(7,1fr);text-align:center;font-size:.875rem}
.grid>*{display:grid;place-items:center;height:2.25rem;border-radius:.375rem;font-weight:400}
.grid span{color:var(--dim);opacity:.45}
.grid.minggu span{height:1.75rem;font-size:.75rem;opacity:1}
.grid a:hover{background:var(--track);text-decoration:none}
.grid a.kini{box-shadow:inset 0 0 0 1px var(--line)}
.grid a[aria-current]{background:var(--fg);color:var(--bg);font-weight:500}
.seg{display:flex;margin-left:auto;padding:2px;border:1px solid var(--line);border-radius:.375rem}
.seg a{padding:.15rem .65rem;border-radius:.25rem;font-size:.875rem;color:var(--dim)}
.seg a:hover{color:var(--fg);text-decoration:none}
.seg a[aria-current]{background:var(--track);color:var(--fg)}
ul{list-style:none;margin:0;padding:0}
li{padding:.8rem 1rem .95rem;border-top:1px solid var(--line)}
a{color:inherit;font-weight:500;text-decoration:none;overflow-wrap:anywhere}
a:hover{text-decoration:underline;text-underline-offset:.2em}
a:focus-visible{outline:2px solid var(--up-fg);outline-offset:2px;border-radius:2px}
.ping{margin-left:auto;color:var(--dim);text-align:right}
.pct{min-width:3.6rem;text-align:right;color:var(--dim)}
b{min-width:3.4rem;text-align:right;font-weight:500;color:var(--up-fg)}
li.down b{color:var(--down-fg)}
li.wait b,li.wait .row>svg{color:var(--dim)}
.bars{display:flex;gap:2px;height:1rem;margin-top:.5rem}
i{flex:1;border-radius:1px;background:var(--up)}
i:hover{opacity:.65}
i[data-jam]{cursor:pointer}
.axis{display:grid;grid-template-columns:repeat(4,1fr);margin-top:.3rem;font-size:.75rem;line-height:1.2}
i.none{background:var(--track)}i.part{background:var(--part)}i.bad{background:var(--down)}
.m{display:none}
@media(max-height:30rem){.top{position:static}}
@media(max-width:36rem){.row{flex-wrap:wrap;row-gap:.1rem}.row a{max-width:calc(100% - 11.5rem);overflow-wrap:anywhere}.ping{order:1;width:100%;margin:0;padding-left:1.5rem;text-align:left}.ping,.pct{font-size:.8125rem}.pct{margin-left:auto;min-width:2.9rem}.top{padding-top:1rem}.bars.hari i:nth-child(-n+${DAYS - 30}){display:none}.range{order:1;width:100%}.m{display:inline}.d,li .since{display:none}.bars{height:1.25rem}}`;

const icon = (d) => `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="8" fill="currentColor"/><path d="${d}" fill="none" stroke="var(--bg)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const chevron = (d) => `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const PREV = chevron('m9.5 4-4 4 4 4'), NEXT = chevron('m6.5 4 4 4-4 4');
const CAL = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6.5h11M5.5 2v2.5m5-2.5v2.5M4 3.5h8A1.5 1.5 0 0 1 13.5 5v7a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 12V5A1.5 1.5 0 0 1 4 3.5Z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
const DOTS = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="13" cy="8" r="1.3"/></svg>';
const ICON = { wait: icon('M5 8h6'), up: icon('m4.8 8.3 2.2 2.2 4.3-4.6'), down: icon('m5.4 5.4 5.2 5.2m0-5.2-5.2 5.2') };

function bars(days, jam) {
	const bad = days.filter((d) => d.ok < d.total);
	const label = bad.length
		? `Gangguan: ${bad.map((d) => `${d.label} ${pct(d.ok, d.total)}`).join(', ')}`
		: 'Tidak ada gangguan tercatat';
	return `<div class="bars ${jam ? 'jam' : 'hari'}" role="img" aria-label="${label}">${days.map((d) => {
		// Merah kalau UP di bawah 95%, kuning kalau gangguannya lebih kecil.
		const cls = !d.total ? 'none' : d.ok === d.total ? '' : d.ok / d.total < 0.95 ? 'bad' : 'part';
		return `<i${cls && ` class="${cls}"`}${jam || !d.total ? '' : ` data-jam="${d.key}"`} data-tip="${d.label}: ${d.total ? `${pct(d.ok, d.total)} UP` : 'belum ada data'}"></i>`;
	}).join('')}</div>${jam ? '<div class="axis dim" aria-hidden="true"><span>00.00</span><span>06.00</span><span>12.00</span><span>18.00</span></div>' : ''}`;
}

const kind = (r) => (r.up === null ? 'wait' : r.up ? 'up' : 'down');
const ORDER = ['down', 'wait', 'up'];
const LABEL = { up: 'UP', down: 'DOWN', wait: 'Dicek...' };

const SCRIPT = `
const $ = (s, el = document) => el.querySelector(s);
const cek = $('#cek');
async function post(path, data) {
	const res = await fetch(path, { method: 'POST', body: new URLSearchParams(data) }).catch(() => null);
	if (!res) throw new Error('Server pantau tidak menjawab.');
	if (!res.ok) throw new Error(await res.text());
}
async function refresh() {
	if (cek.disabled) return;
	try {
		const doc = new DOMParser().parseFromString(await (await fetch(location.href)).text(), 'text/html');
		const parts = $('.list') && $('.list', doc) ? ['.banner', '.range', 'ul'] : ['.banner', 'main'];
		for (const s of parts) {
			if ($(s, doc).outerHTML === $(s).outerHTML) continue;
			// Fokus keyboard dikembalikan ke tombol yang sama setelah isinya diganti.
			const focus = [...$(s).querySelectorAll('a,button')].indexOf(document.activeElement);
			$(s).replaceWith($(s, doc));
			if (focus >= 0) $(s).querySelectorAll('a,button')[focus]?.focus({ preventScroll: true });
		}
		if (pemilik && !pemilik.isConnected) tip();
		if (cek.disabled) return;
		cek.textContent = $('#cek', doc).textContent;
		document.title = doc.title;
		$('link[rel=icon]').href = $('link[rel=icon]', doc).href;
	} catch {
		cek.textContent = 'Gagal memuat, muat ulang halaman';
	}
}
// Hemat jatah request: tab yang tidak dilihat tidak memuat apa-apa.
(function ulang() {
	setTimeout(async () => {
		if (!document.hidden) await refresh();
		ulang();
	}, $('li.wait') ? 3000 : 60000);
})();
document.addEventListener('visibilitychange', () => document.hidden || refresh());
cek.onclick = async () => {
	cek.disabled = true;
	cek.textContent = 'Mengecek...';
	await post('/cek').catch(() => {});
	cek.disabled = false;
	refresh();
};
document.addEventListener('click', (e) => {
	const bar = e.target.closest('[data-jam]');
	if (bar) return void (location.href = '/?jam=' + bar.dataset.jam);
	const btn = e.target.closest('[data-open]');
	if (e.target.closest('[data-close]')) e.target.closest('dialog').close();
	if (!btn) return;
	const dialog = $(btn.dataset.open), form = $('form', dialog);
	form.reset();
	$('.err', dialog).textContent = '';
	const { name = '' } = btn.dataset;
	for (const [k, v] of Object.entries(btn.dataset)) if (form.elements[k]) form.elements[k].value = v;
	form.elements.old.value = name;
	$('h2', dialog).textContent = name ? 'Ubah layanan' : 'Tambah layanan';
	$('.del', dialog).hidden = !name;
	dialog.showModal();
});
const kal = $('#kal'), kunci = (d) => d.toLocaleDateString('sv-SE'), tanggal = (k) => new Date(k + 'T00:00');
let rentang, bulan;
function gambar(fokus) {
	const { min, max, val } = rentang, y = bulan.getFullYear(), m = bulan.getMonth();
	$('strong', kal).textContent = bulan.toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });
	$('[data-geser="-1"]', kal).disabled = kunci(new Date(y, m, 0)) < min;
	$('[data-geser="1"]', kal).disabled = kunci(new Date(y, m + 1, 1)) > max;
	const kosong = (new Date(y, m, 1).getDay() + 6) % 7;
	let html = '<span></span>'.repeat(kosong);
	for (let n = 1; n <= new Date(y, m + 1, 0).getDate(); n++) {
		const k = kunci(new Date(y, m, n));
		html += k < min || k > max ? '<span>' + n + '</span>'
			: '<a href="/?jam=' + k + '" data-k="' + k + '"' + (k === max ? ' class="kini"' : '') + (k === val ? ' aria-current="date"' : '') + '>' + n + '</a>';
	}
	$('.tgl', kal).innerHTML = html;
	if (fokus) $('[data-k="' + fokus + '"]', kal)?.focus();
}
// Digambar sebelum terbuka supaya tidak sempat tampil kosong. Tinggi dan fokus baru bisa diurus setelah terbuka.
kal.addEventListener('beforetoggle', (e) => {
	if (e.newState !== 'open') return;
	rentang = { ...$('.pick').dataset };
	bulan = tanggal(rentang.val);
	gambar();
	const r = $('.pick').getBoundingClientRect();
	kal.style.left = Math.max(8, Math.min(r.left, document.documentElement.clientWidth - 288)) + 'px';
	kal.style.top = r.bottom + 6 + 'px';
});
kal.addEventListener('toggle', (e) => {
	if (e.newState !== 'open') return;
	kal.style.top = Math.max(8, Math.min(parseFloat(kal.style.top), innerHeight - kal.offsetHeight - 8)) + 'px';
	$('[aria-current]', kal)?.focus({ preventScroll: true });
});
kal.addEventListener('click', (e) => {
	const btn = e.target.closest('[data-geser]');
	if (!btn) return;
	bulan = new Date(bulan.getFullYear(), bulan.getMonth() + Number(btn.dataset.geser), 1);
	gambar();
});
kal.addEventListener('keydown', (e) => {
	const n = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key], k = e.target.dataset.k;
	if (!n || !k) return;
	e.preventDefault();
	const ke = tanggal(k);
	ke.setDate(ke.getDate() + n);
	if (kunci(ke) < rentang.min || kunci(ke) > rentang.max) return;
	bulan = ke;
	gambar(kunci(ke));
});
addEventListener('scroll', () => kal.matches(':popover-open') && kal.hidePopover());
const kotak = $('#tip');
let pemilik = null;
function tip(asal) {
	const el = asal?.closest('[data-tip],[aria-description],a[aria-label],button[aria-label]') ?? null;
	if (el === pemilik) return;
	pemilik = el;
	if (!el) return kotak.hidePopover();
	kotak.textContent = el.dataset.tip ?? el.getAttribute('aria-description') ?? el.getAttribute('aria-label');
	kotak.showPopover();
	const r = el.getBoundingClientRect(), w = kotak.offsetWidth, h = kotak.offsetHeight;
	kotak.style.left = Math.max(8, Math.min(r.left + (r.width - w) / 2, document.documentElement.clientWidth - w - 8)) + 'px';
	kotak.style.top = (r.top - h - 6 < 8 ? r.bottom + 6 : r.top - h - 6) + 'px';
}
// Celah antar bar diabaikan supaya tooltip tidak berkedip saat digeser.
document.addEventListener('pointerover', (e) => e.pointerType === 'touch' || e.target.matches('.bars') || tip(e.target));
document.documentElement.addEventListener('pointerleave', () => tip());
document.addEventListener('focusin', (e) => e.target.matches(':focus-visible') && tip(e.target));
document.addEventListener('focusout', () => tip());
document.addEventListener('pointerdown', () => tip());
document.addEventListener('keydown', (e) => e.key === 'Escape' && tip());
addEventListener('scroll', () => tip());
document.addEventListener('submit', async (e) => {
	e.preventDefault();
	const btn = e.submitter, form = e.target;
	btn.disabled = true;
	try {
		await post(btn.dataset.action || form.getAttribute('action'), new FormData(form));
		location.reload();
	} catch (err) {
		$('.err', form).textContent = err.message;
		btn.disabled = false;
	}
});`;

export function page({ rows, jam, now, first }) {
	const at = Math.max(0, ...rows.map((r) => r.checked ?? 0)) || null;
	const telat = rows.some((r) => r.checked && now - r.checked > (r.every + 10) * 60_000);
	const note = telat ? `Pengecekan berhenti sejak ${dayLabel(at)} ${clock(at)}. Yang tampil adalah status terakhir.` : '';
	const go = (n, text, label) => {
		const to = addDays(jam, n);
		return to < first || to > now ? `<span class="nav">${text}</span>` : `<a class="nav" href="/?jam=${dayKey(to)}" aria-label="${label}">${text}</a>`;
	};
	const since = (r) => (r.since ? `sejak ${dayLabel(r.since)} ${clock(r.since)}` : 'baru ditambah');
	const ping = (r) => {
		if (!r.code) return '<span class="ping"></span>';
		const ms = r.ms === null ? '' : `${r.ms.toLocaleString('id-ID')} ms`;
		return `<span class="ping" data-tip="Balasan terakhir: ${esc(r.code)}${ms && `, dalam ${ms}`}">${ms ? `<span class="code">${esc(r.code)}, </span>${ms}` : esc(r.code)}</span>`;
	};
	const down = rows.filter((r) => r.up === false);
	const cls = down.length ? 'down' : 'up';
	const checked = rows.some((r) => r.up !== null);
	const title = !rows.length ? 'Belum ada layanan' : down.length ? `${down.length} DOWN` : checked ? 'Semua UP' : 'Sedang dicek';
	const detail = note ? esc(note)
		: down.length ? down.map((r) => `${esc(r.name)} tidak bisa dibuka ${since(r)}${r.code ? ` (${esc(r.code)})` : ''}.`).join('<br>')
		: !rows.length ? 'Klik Tambah untuk mulai memantau.'
		: checked ? `${rows.filter((r) => r.up).length} layanan jalan normal.` : 'Pengecekan pertama sedang jalan.';
	const range = (n) => rows.length ? `${dayLabel(rows[0].days.at(-n).date)} - ${dayLabel(rows[0].days.at(-1).date)}` : '';
	const items = rows.toSorted((a, b) => ORDER.indexOf(kind(a)) - ORDER.indexOf(kind(b))).map((r) => `<li class="${kind(r)}">
<div class="row">${ICON[kind(r)]}<a href="${esc(r.url)}" target="_blank" rel="noreferrer">${esc(r.name)}</a><span class="since dim" data-tip="Dicek tiap ${r.every} menit">${since(r)}</span><button class="more" data-open="#layanan" data-name="${esc(r.name)}" data-url="${esc(r.url)}" ${Object.keys(LIMITS).map((k) => `data-${k}="${r[k]}"`).join(' ')} aria-label="Ubah ${esc(r.name)}">${DOTS}</button>${ping(r)}<span class="pct">${r.total ? pct(r.ok, r.total) : ''}</span><b>${LABEL[kind(r)]}</b></div>
${bars(r.days, jam)}</li>`).join('');
	// title="" mematikan tooltip "isi kolom ini" bawaan browser di isian wajib.
	const num = (k, hint) => {
		const [label, def, min, max, step] = LIMITS[k];
		return `<label class="num"><span>${label}<small>${hint}</small></span><input name="${k}" type="number" inputmode="numeric" min="${min}" max="${max}" step="${step}" value="${def}" title="" required></label>`;
	};
	return `<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${title}</title>
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 8'><circle cx='4' cy='4' r='4' fill='${down.length ? '%23e5533f' : '%231fa37f'}'/></svg>">
<style>${CSS}</style></head><body>
<div class="top"><header><div><strong>Pantau</strong><button id="cek" class="dim" aria-description="Cek semua sekarang">${at ? `Dicek ${clock(at)}` : 'Mengecek...'}</button></div>
<button class="btn solid" data-open="#layanan">Tambah</button></header>
<section class="banner ${cls}"><div class="head">${ICON[cls]}<h1>${title}</h1></div><p>${detail}</p></section></div>
<main>${rows.length ? `<section class="list"><div class="head"><h2>Status layanan</h2><span class="range dim">${jam
		? `${go(-1, PREV, 'Hari sebelumnya')}<button class="pick" popovertarget="kal" aria-description="Pilih tanggal" data-min="${dayKey(first)}" data-max="${dayKey(now)}" data-val="${dayKey(jam)}">${CAL}${dayLabel(jam)}</button>${go(1, NEXT, 'Hari berikutnya')}`
		: `<span class="d">${range(DAYS)}</span><span class="m">${range(30)}</span>`}</span>
<nav class="seg" aria-label="Rentang"><a href="/?jam"${jam ? ' aria-current="page"' : ''}>Jam</a><a href="/"${jam ? '' : ' aria-current="page"'}>Hari</a></nav></div><ul>${items}</ul></section>` : ''}</main>
<div id="kal" popover role="dialog" aria-label="Pilih tanggal"><div class="bulan"><button class="nav" data-geser="-1" aria-label="Bulan sebelumnya">${PREV}</button><strong></strong><button class="nav" data-geser="1" aria-label="Bulan berikutnya">${NEXT}</button></div>
<div class="grid minggu" aria-hidden="true">${['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'].map((h) => `<span>${h}</span>`).join('')}</div><div class="grid tgl"></div></div>
<div id="tip" popover="manual" role="tooltip"></div>
<dialog id="layanan" aria-labelledby="t1"><form name="layanan" action="/layanan"><h2 id="t1">Tambah layanan</h2><input type="hidden" name="old">
<label>Nama<input name="name" maxlength="60" title="" required autocomplete="off"></label>
<label>Alamat<input name="url" inputmode="url" maxlength="500" placeholder="https://contoh.com" title="" required autocomplete="off" spellcheck="false"></label>
${num('every', 'Dalam menit, kelipatan 5')}
${num('retries', 'Berapa kali sebelum dianggap DOWN')}
${num('wait', 'Dalam detik')}
<p class="err" role="alert"></p>
<div class="act"><button class="btn solid">Simpan</button><button class="btn" type="button" data-close>Batal</button><button class="btn del" data-action="/hapus" formnovalidate>Hapus</button></div></form></dialog>
<script>${SCRIPT}</script></body></html>`;
}
