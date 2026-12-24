// Memasang kabar Telegram. Jalankan di terminal sendiri: npm run telegram
import { spawnSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

async function askToken(text) {
	process.stdout.write(text);
	// Tiap huruf tampil sebagai titik, supaya kelihatan masuk tanpa membocorkan isinya.
	const output = new Writable({
		write(chunk, enc, done) {
			const typed = String(chunk);
			if (!/[\x00-\x1f]/.test(typed)) process.stdout.write('•'.repeat(typed.length));
			done();
		}
	});
	const rl = createInterface({ input: process.stdin, output, terminal: true });
	rl.on('SIGINT', () => process.exit(1));
	const answer = (await rl.question('')).trim();
	rl.close();
	console.log(`\nToken diterima, ${answer.length} huruf.`);
	return answer;
}
const stop = (text) => (console.error(text), process.exit(1));

console.log('Bikin bot dulu: buka https://t.me/BotFather, kirim /newbot, lalu ikuti langkahnya.');
const token = await askToken('Tempel token dari BotFather (Ctrl+V atau klik kanan), lalu Enter:\n');
if (!/^\d+:[\w-]{30,}$/.test(token)) stop('Bentuk token salah. Contoh: 123456789:AAH...');

async function api(method, body = {}) {
	const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
		method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000)
	}).catch((e) => stop(`Telegram tidak terjangkau (${e.cause?.code ?? e.name}). Cek internet, lalu jalankan lagi.`));
	const data = await res.json();
	if (!data.ok) stop(`Telegram menolak: ${data.description}`);
	return data.result;
}

const { username } = await api('getMe');
await api('deleteWebhook'); // getUpdates tidak menerima apa-apa selama ada webhook
// Bot bisa disapa siapa saja. Kode ini memastikan yang tersambung adalah orang yang memegang terminal ini.
const kode = String(randomInt(1000, 10_000));
console.log(`Bot ketemu: @${username}\n\nBuka https://t.me/${username} lalu kirim kode ini ke bot-nya: ${kode}\n`);
let chat, offset;
// Tanya singkat tiap 2 detik. Koneksi yang ditahan lama bisa macet tanpa kabar di sebagian jaringan.
for (let n = 0; !chat && n < 90; n++) {
	for (const u of await api('getUpdates', { offset })) {
		offset = u.update_id + 1;
		const text = u.message?.text?.trim();
		if (text === kode) chat = u.message.chat;
		else console.log(`\nBot menerima ${text ? `"${text.slice(0, 30)}"` : 'sesuatu yang bukan teks'}. Sekarang kirim kodenya: ${kode}`);
	}
	if (chat) break;
	process.stdout.write(`\rMenunggu kode... ${n * 2} detik`);
	await new Promise((r) => setTimeout(r, 2000));
}
console.log();
if (!chat) stop(`Kodenya tidak masuk. Pastikan yang disapa @${username}, lalu jalankan lagi.`);

await api('sendMessage', { chat_id: chat.id, text: '✅ Pantau tersambung. Kabar UP dan DOWN dikirim ke sini.' });

const { status } = spawnSync(process.execPath, [fileURLToPath(new URL('node_modules/wrangler/bin/wrangler.js', import.meta.url)), 'secret', 'bulk'], {
	cwd: fileURLToPath(new URL('.', import.meta.url)),
	input: JSON.stringify({ TELEGRAM_TOKEN: token, TELEGRAM_CHAT_ID: String(chat.id) }),
	stdio: ['pipe', 'inherit', 'inherit']
});
if (status) stop('Secret gagal dipasang. Coba "npx wrangler login" dulu.');
console.log('Beres. Cek Telegram, harusnya sudah ada pesan tes.');
process.exit(0);
