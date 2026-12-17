# UNO Multiplayer

Next.js (App Router) · TypeScript · Tailwind · Motion. **Tanpa database SQL**: room & progres disimpan di memori server (satu proses) atau, bila env Redis diisi, di Redis (Upstash) agar bisa dipakai di Vercel.

## Menjalankan
```bash
npm install
npm run build && npm start     # atau: npm run dev
```
Tanpa konfigurasi apa pun, state disimpan di memori satu proses Node (cocok untuk PC/laptop, VPS, Railway, Render, Fly.io).

## Deploy di Vercel (wajib pakai Redis bersama)
Vercel menjalankan banyak instance serverless terpisah, jadi memori satu proses tidak cukup: room yang dibuat di satu instance
tidak terlihat oleh instance lain (gejalanya: **"Room tidak ditemukan"**). Solusinya, simpan state di Redis:

1. Di dashboard Vercel: **Storage / Marketplace → Upstash Redis** (ada paket gratis) → buat database → **Connect Project**.
   Ini otomatis menambah env `KV_REST_API_URL` dan `KV_REST_API_TOKEN` (atau `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`).
2. Pilih region Redis yang dekat dengan region Function Vercel supaya cepat.
3. **Redeploy**. Aplikasi mendeteksi env tersebut dan otomatis memakai Redis (lihat `src/server/persist.ts`).

Mode Redis: SSE dimatikan (tidak bisa lintas instance), klien memakai polling tiap 2 detik; chat, lemparan item, roulette, dan
timer giliran semuanya tetap jalan lewat polling. Lihat `.env.example`.

## Cara kerja
- Identitas: browser membuat token acak (localStorage); server menurunkan ID pemain dari hash token.
- Realtime: Server-Sent Events (`/api/rooms/[code]/stream`) mendorong state & kartu tangan secara instan; polling 5 dtk jadi heartbeat/cadangan.
- Timer giliran, disconnect, dan pembersihan room dijalankan timer internal server (pengganti cron).

## Fitur
- **Kartu**: angka, Skip, Reverse, +2, Wild, Wild Draw Four (+4), dan **Blank** (4 kartu; bisa dimainkan kapan saja, warna tetap, tanpa efek). Total 112 kartu.
- **Stacking +2/+4** (boleh dicampur) sampai total maksimal 20 kartu (`MAX_STACK_DRAW`). Pemain yang tak bisa/boleh menumpuk mengambil seluruh tumpukan. Tidak ada challenge lagi.
- **Chat** untuk semua pemain di room (tombol 💬).
- **Lempar item** 🎯 (sandal, telur, durian, tomat, sepatu, pisang) ke pemain lain — hanya hiburan, tidak mengubah game.
- **Lapor Bug / Saran** di menu utama, diarahkan ke WhatsApp (nomor ada di `src/components/Menu.tsx`, konstanta `WA_NUMBER`).

## Musik & SFX (`src/lib/audio.ts`)
Disintesis dengan Web Audio API — tidak ada file audio.
- Musik bergaya lo-fi chill (piano elektrik, bass hangat, drum lembut, echo). **Lobby** (santai ±76 BPM) dipakai di menu & di dalam room; **game** chillhop yang sedikit lebih groovy (±90 BPM) saat bermain; pindah dengan crossfade.
- SFX: klik, kartu, wild, ambil kartu, pass, giliranmu, hitung mundur 5 dtk, UNO, catch, skip, reverse, penalti +2/+4, menang/kalah, join/leave/ready, error, roulette arena, mulai game.
- Tombol 🎵/🔊 melayang di pojok kanan atas + volume di menu *Settings*.
- Browser baru mengizinkan suara setelah tap/klik pertama.
