# Pantau

Dashboard uptime sederhana: UP atau DOWN, jalan di Cloudflare Workers + D1.

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/hari-gelap.png"><img src="docs/hari-terang.png" alt="Dashboard Pantau: semua layanan UP dengan riwayat 90 hari"></picture>

- Cek otomatis tiap 5 sampai 60 menit, diatur per layanan
- Baru dianggap DOWN setelah semua percobaan ulang gagal
- Riwayat 90 hari dan per jam, lengkap dengan kode balasan dan waktu respons
- Tambah, ubah, dan hapus layanan dari halaman
- Kabar DOWN dan UP lewat Telegram (opsional)

## Tampilan

| Per jam, saat ada yang DOWN | Tambah layanan |
|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/jam-gelap.png"><img src="docs/jam-terang.png" alt="Riwayat per jam dengan satu layanan DOWN"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/tambah-gelap.png"><img src="docs/tambah-terang.png" alt="Form tambah layanan"></picture> |

Di HP, terang dan gelap mengikuti setelan perangkat:

<p align="center">
<img src="docs/hp-terang.png" alt="Pantau di HP, mode terang" width="300">
&nbsp;&nbsp;
<img src="docs/hp-gelap.png" alt="Pantau di HP, mode gelap" width="300">
</p>

Nama layanan dan angkanya cuma data contoh.

## Jalankan di laptop

Butuh Node.js 22.13 ke atas.

```sh
npm install
npm run dev
```

Buka http://localhost:8787. Di laptop, cron tidak jalan sendiri. Klik tulisan "Dicek" di halaman, atau panggil:

```sh
curl "http://localhost:8787/cdn-cgi/handler/scheduled"
```

Tes logika: `npm test`

## Pasang ke Cloudflare

1. Login: `npx wrangler login`
2. Pasang: `npm run deploy`. Untuk akun Cloudflare lain, hapus dulu `database_id` di `wrangler.jsonc` supaya database D1 baru dibuat otomatis.
3. Alamatnya diatur di `routes` pada `wrangler.jsonc` (sekarang `uptime.rynds.my.id`). Subdomain itu tidak boleh punya record DNS lain.
4. Nyalakan login di dashboard Cloudflare: **Workers & Pages > pantau > Security > Enable access > All traffic**, lalu pilih aturan yang cuma mengizinkan akunmu.

Selama Access belum nyala, semua halaman terkunci (403). Pengecekan tetap jalan.

## Pengaturan

Env biasa, di bagian `vars` pada `wrangler.jsonc`:

| Nama | Isi |
|---|---|
| `BASE_DOMAIN` | Domain utama, menggantikan `{BASE_DOMAIN}` di alamat layanan |
| `SERVICES` | Daftar layanan awal: `name`, `url`, dan opsional `every` (menit), `retries`, `wait` (detik) |

Keduanya cuma dipakai untuk mengisi database yang masih kosong. Setelah itu, ubah layanan dari halaman lewat tombol **⋯**.

Secret, cuma untuk Telegram. Perintah ini mencari chat ID, mengirim pesan tes, lalu memasang `TELEGRAM_TOKEN` dan `TELEGRAM_CHAT_ID`:

```sh
npm run telegram
```

## Jatah paket gratis

Tiap pengecekan menulis 3 baris ke D1. Contoh 8 layanan, tujuh tiap 10 menit dan satu tiap 5 menit: sekitar 3.900 dari 100.000 baris tulis per hari, ditambah 288 request cron.

Total percobaan semua layanan (1 + coba ulang) dibatasi 40, karena paket gratis cuma mengizinkan 50 request keluar sekali jalan.

## Isi folder

| File | Fungsi |
|---|---|
| `src/index.js` | Rute halaman, login, dan cron |
| `src/pantau.js` | Pengecekan, database, dan tampilan |
| `migrations/` | Tabel D1 |
| `telegram.js` | Pemasangan Telegram |
| `tes.js` | Tes logika |
| `docs/` | Gambar untuk README |

Font Inter memakai lisensi di `fonts/LICENSE-inter`.
