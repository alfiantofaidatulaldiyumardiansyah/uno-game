# GAME_RULES — aturan yang diimplementasikan engine

Sumber kebenaran perilaku: `src/engine/engine.ts`, diuji di `tests/engine.test.ts` (nomor AC merujuk PRD v1.1).

## Mode permainan (opsi host, hanya saat Waiting)
| Mode | Aturan |
|---|---|
| Classic (default) | Dek standar 108 kartu tanpa Blank; tanpa stacking (+2/+4 langsung kena target dan dilewati); draw hanya jika tak ada kartu cocok |
| Random | Server mengacak aturan saat permainan mulai (stacking, draw sampai cocok, draw kapan saja, batas penalti, jumlah dek, efek acak); aturan tampil di layar setelah mulai |
| Custom | Host mengatur: stacking, draw sampai cocok, draw kapan saja, efek acak, batas penalti (tanpa batas/100/200/300/angka sendiri), jumlah dek (∞/100/200/300) |
| Chaos | Stacking, draw sampai cocok, draw kapan saja, efek acak (10% per kartu: balik arah / lewati giliran / +2), batas penalti diacak (tanpa batas/100/200/300) |

- **Batas penalti**: maksimal kartu yang diterima satu pemain dari satu penalti (+2/+4/tumpukan).
- Belum ada: kartu Double Skip dan efek kartu yang diacak per kartu.

## Dek & pembagian
- **Kartu dibuat acak saat diambil** (draw, penalti, deal awal). Tiap kartu baru punya ID unik dan jenisnya acak tanpa batas per jenis (+2, Reverse, Wild, dst. bisa muncul berapa pun). Peluang mengikuti komposisi dek standar: per warna satu `0`, dua tiap angka 1–9, dua Skip/Reverse/Draw Two; plus Wild, Wild Draw Four, Blank.
- **Opsi host "Jumlah kartu (dek)"** (di bawah timer giliran): *Tanpa batas ∞* (default; kartu tidak pernah habis, penghitung dek tampil ∞) atau batas 100 / 200 / 300 kartu. Pada dek berbatas, setelah kartu baru habis, kartu yang sudah dibuang (kecuali yang teratas) dikocok dan diambil lagi.
- Dealer acak, giliran searah jarum jam mulai dari pemain setelah dealer. 7 kartu per pemain.
- **Kartu pembuka**: Wild Draw Four dikembalikan ke dek → kocok → buka lagi. Wild: pemain pertama memilih warna (aksi `color`). Skip: pemain pertama dilewati. Draw Two: pemain pertama ambil 2 dan dilewati. Reverse: arah dibalik, dealer main pertama.

## Giliran
- Valid: warna aktif sama, angka sama, simbol sama, atau Wild. Satu kartu per giliran; Wild/Wild Draw Four wajib menyertakan warna.
- **Draw** hanya jika tidak punya kartu valid. Kartu yang diambil: jika valid boleh dimainkan (hanya kartu itu) atau `pass`; jika tidak, giliran pindah otomatis. [K-7]
- Dek berbatas habis → discard (kecuali teratas) dikocok. Jika tetap kosong, pengambilan dilewati. Dek tanpa batas tidak pernah habis.

## Efek
| Kartu | Efek |
|---|---|
| Skip | pemain berikutnya dilewati |
| Reverse | arah dibalik; 2 pemain = Skip |
| Draw Two | pemain berikutnya +2 dan dilewati (stacking: lihat bawah) |
| Wild | pilih warna |
| Wild Draw Four | pilih warna; target Terima atau Tantang |

## Wild Draw Four & challenge (selalu aktif) [K-6]
- Boleh dimainkan kapan saja (bluff). Server menyimpan secara privat apakah **sah** (tidak ada kartu warna aktif lain di tangan sebelum dimainkan).
- Target punya 10 detik; tanpa respons = Terima.
- Terima → target +4, dilewati. Tantang & tidak sah → pemain +4, target main normal. Tantang & sah → target +6, dilewati.
- Respons hanya berisi `legit` / `illegit` / `accepted`; tangan tidak pernah dikirim.
- **Kartu terakhir**: Terima atau Tantang-sah → efek diterapkan lalu pemain menang. Tantang-tidak-sah → pemain +4, tidak menang, permainan lanjut.

## UNO & Catch
- UNO boleh ditekan saat memegang 2 kartu pada giliran sendiri, atau segera setelah memainkan kartu yang menyisakan 1.
- Menyisakan 1 kartu tanpa UNO membuka **jendela catch**: berakhir pada aksi pertama pemain lain atau 3 detik. Catch valid → pemain +2.
- Catch/UNO tidak valid ditolak tanpa penalti. Status UNO direset ketika kartu > 1.

## Kemenangan
- Pertama kehabisan kartu, setelah efek tertunda diselesaikan. Draw Two terakhir: target +2 (tanpa stacking) lalu menang.
- Tersisa 1 pemain karena yang lain keluar → pemain itu menang.

## Opsi host (hanya saat Waiting)
- **Timer giliran** Off/30/60/90 dtk: habis → server ambilkan 1 kartu, giliran pindah (kartu tidak dimainkan otomatis).
- **Stacking +2 / +4**: selalu aktif dan **tanpa batas total**. +2 dan +4 (dicampur pun boleh) ditumpuk bergantian, penalti bertambah +2 / +4 per kartu, sampai pemain yang tidak punya kartu + mengambil seluruh penalti dan dilewati. Selama ada penalti tidak ada kartu lain yang boleh dimainkan. +2 / +4 sebagai kartu pembuka atau kartu terakhir langsung menjatuhkan penalti ke target tanpa tumpukan lanjutan.

## Statistik (enam metrik, dari penghitung engine)
Kartu dimainkan, kartu diambil (draw, efek, penalti UNO & challenge), sisa kartu, durasi, kemenangan & permainan (kumulatif per room).
