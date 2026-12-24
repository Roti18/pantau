// Memasang kabar Telegram. Jalankan di terminal sendiri: npm run telegram
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

async function ask(text, hidden) {
	process.stdout.write(text);
	const output = hidden ? new Writable({ write: (chunk, enc, done) => done() }) : process.stdout; // token tidak tampil di layar
	const rl = createInterface({ input: process.stdin, output, terminal: hidden });
	rl.on('SIGINT', () => process.exit(1));
	const answer = (await rl.question('')).trim();
	rl.close();
	if (hidden) console.log();
	return answer;
}
const stop = (text) => (console.error(text), process.exit(1));

console.log('Bikin bot dulu: buka https://t.me/BotFather, kirim /newbot, lalu ikuti langkahnya.');
const token = await ask('Tempel token dari BotFather (tidak akan tampil), lalu Enter: ', true);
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
console.log(`Bot ketemu: @${username}\nBuka https://t.me/${username}, klik Start, lalu kirim pesan apa saja, misalnya "halo".`);
let chat, offset;
// Tanya singkat tiap 2 detik. Koneksi yang ditahan lama bisa macet tanpa kabar di sebagian jaringan.
for (let n = 0; !chat && n < 90; n++) {
	for (const u of await api('getUpdates', { offset })) {
		offset = u.update_id + 1;
		const from = (u.message ?? u.edited_message ?? u.my_chat_member)?.chat;
		if (from?.type === 'private') chat = from;
		else console.log(`\nAda pesan, tapi bukan dari chat pribadi (${from?.type ?? 'tidak dikenal'}). Kirim langsung ke bot-nya.`);
	}
	if (chat) break;
	process.stdout.write(`\rMenunggu pesanmu... ${n * 2} detik`);
	await new Promise((r) => setTimeout(r, 2000));
}
console.log();
if (!chat) stop(`Tidak ada pesan masuk. Pastikan yang disapa @${username}, lalu jalankan lagi.`);

// Bot bisa disapa siapa saja, jadi pastikan dulu orangnya.
const who = [chat.first_name, chat.last_name, chat.username && `@${chat.username}`].filter(Boolean).join(' ');
if (!/^y/i.test(await ask(`Kirim kabar ke ${who}? (y/n) `))) stop('Dibatalkan.');
await api('sendMessage', { chat_id: chat.id, text: '✅ Pantau tersambung. Kabar UP dan DOWN dikirim ke sini.' });

const { status } = spawnSync(process.execPath, [fileURLToPath(new URL('node_modules/wrangler/bin/wrangler.js', import.meta.url)), 'secret', 'bulk'], {
	cwd: fileURLToPath(new URL('.', import.meta.url)),
	input: JSON.stringify({ TELEGRAM_TOKEN: token, TELEGRAM_CHAT_ID: String(chat.id) }),
	stdio: ['pipe', 'inherit', 'inherit']
});
if (status) stop('Secret gagal dipasang. Coba "npx wrangler login" dulu.');
console.log('Beres. Cek Telegram, harusnya sudah ada pesan tes.');
process.exit(0);
