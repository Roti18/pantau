import f400 from '../fonts/inter-latin-400-normal.woff2';
import f500 from '../fonts/inter-latin-500-normal.woff2';
import f600 from '../fonts/inter-latin-600-normal.woff2';
import { Salah, check, load, page, remove, save, seed, services, telegram } from './pantau.js';

const FONTS = { 400: f400, 500: f500, 600: f600 };
const reply = (status, body = null, type = 'text/plain') =>
	new Response(body, { status, headers: { 'content-type': `${type}; charset=utf-8`, 'x-frame-options': 'DENY', 'cache-control': 'no-store' } });
const log = (message, e) => console.error(JSON.stringify({ message, error: String(e) }));

export default {
	async fetch(req, env, ctx) {
		// Tanpa login Cloudflare Access, tidak ada yang bisa dibuka sama sekali.
		if (!ctx.access) return reply(403, 'Terkunci. Nyalakan Cloudflare Access untuk Worker ini dulu.');
		const url = new URL(req.url), send = telegram(env);
		try {
			if (req.method === 'POST') {
				// Tanpa ini, situs lain yang kebetulan dibuka di browser bisa ikut mengubah daftar.
				if (req.headers.get('origin') !== url.origin) return reply(403, 'Ditolak');
				if (!(Number(req.headers.get('content-length') ?? NaN) <= 10_000)) return reply(413, 'Isian terlalu panjang.');
				const form = new URLSearchParams(await req.text());
				if (url.pathname === '/layanan') {
					const name = await save(env.DB, form);
					ctx.waitUntil(services(env.DB).then((all) => check(env.DB, all.filter((s) => s.name === name), { send })).catch((e) => log('cek gagal', e)));
				} else if (url.pathname === '/hapus') await remove(env.DB, form.get('old'));
				else if (url.pathname === '/cek') await check(env.DB, await services(env.DB), { send });
				else return reply(404, 'Tidak ada');
				return reply(204);
			}
			const font = FONTS[/^\/fonts\/inter-latin-(\d+)-normal\.woff2$/.exec(url.pathname)?.[1]];
			if (font) return new Response(font, { headers: { 'content-type': 'font/woff2', 'cache-control': 'private, max-age=31536000, immutable' } });
			if (url.pathname !== '/') return reply(404, 'Tidak ada');
			const jam = url.searchParams.get('jam');
			let data = await load(env.DB, jam);
			if (!data.rows.length && await seed(env.DB, env)) data = await load(env.DB, jam);
			return reply(200, page(data), 'text/html');
		} catch (e) {
			if (e instanceof Salah) return reply(400, e.message);
			log('permintaan gagal', e);
			return reply(500, 'Database sedang bermasalah. Coba lagi sebentar.');
		}
	},

	async scheduled(event, env) {
		// Dihitung dari jam, jadi tidak perlu mencatat kapan terakhir: 10 menit = menit 00, 10, 20, dan seterusnya.
		const minute = Math.floor(event.scheduledTime / 60_000);
		await seed(env.DB, env);
		// Yang belum pernah dicek tidak perlu menunggu gilirannya.
		const due = (await services(env.DB)).filter((s) => s.up === null || minute % s.every === 0);
		await check(env.DB, due, { send: telegram(env), now: event.scheduledTime });
	}
};
