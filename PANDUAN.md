# Panduan Pemasangan UNTALXUNTUL BANK (GitHub Pages + Google Sheets)

Ada dua bagian: **server** (Google Sheet + Apps Script, tempat data disimpan) dan **tampilan** (GitHub Pages).

File yang Anda terima:

| File | Dipasang di | Diunggah ke GitHub? |
|---|---|---|
| `Code.gs` | Google Apps Script | **Tidak** (berisi password awal & data PAMPAM) |
| `index.html`, `style.css`, `app.js` | GitHub Pages | Ya |

---

## Bagian A. Server di Google Sheets

1. Buka sheets.google.com, buat spreadsheet baru, beri nama misalnya `Database UNTALXUNTUL BANK`.
2. Menu **Ekstensi → Apps Script**.
3. Hapus kode bawaan, lalu tempel seluruh isi `Code.gs`.
4. **Ganti password dan PIN awal** di bagian atas file (`INITIAL_ADMIN_PASSWORD`, `INITIAL_PIN_1`, `INITIAL_PIN_2`, `INITIAL_PAMPAM_PASSWORD`). Bagian ini hanya terpakai sekali, saat database dibuat. Setelah itu bisa diganti lewat menu **Keamanan** di aplikasi.
5. Klik ikon simpan, lalu **Deploy → Deployment baru**.
   - Jenis: **Aplikasi web**
   - Jalankan sebagai: **Saya**
   - Yang memiliki akses: **Siapa saja**
6. Klik **Deploy**, lalu izinkan akses (Review permissions → pilih akun → *Lanjutan* → *Buka … (tidak aman)* → *Izinkan*). Peringatan ini normal untuk skrip buatan sendiri.
7. Salin **URL aplikasi web** (berakhiran `/exec`).

Sheet `Config`, `Nasabah`, `Mutasi`, dan `Audit` dibuat otomatis saat pertama kali dipakai. Data PAMPAM (30 mutasi) terisi otomatis.

> Setiap kali Anda mengubah `Code.gs`, buat versi baru: **Deploy → Kelola deployment → ikon pensil → Versi: Versi baru → Deploy**. URL tidak berubah.

## Bagian B. Tampilan di GitHub

1. Buka `app.js`, cari baris `const API_URL = '';` lalu tempel URL tadi di antara tanda kutip.
2. Di github.com buat repository baru (mis. `untalxuntul-bank`, **Public**).
3. **Add file → Upload files**, unggah `index.html`, `style.css`, `app.js`, lalu **Commit changes**.
4. **Settings → Pages → Source: Deploy from a branch → main / (root) → Save**.
5. Tunggu 1-2 menit. Alamat: `https://USERNAME.github.io/untalxuntul-bank/`

Tidak mau mengedit `app.js`? Buka aplikasinya, klik **Atur URL Server** di layar login, lalu tempel URL. Tetapi cara ini hanya tersimpan di perangkat itu, jadi isi di `app.js` lebih praktis.

## Bagian C. Login pertama

- Admin: tab **Login Akun** → User ID `admin` + password yang Anda tetapkan, atau tab PIN.
- Nasabah PAMPAM: User ID `pampam` + password yang Anda tetapkan.
- Nasabah baru: **Kelola Nasabah → + Tambah Nasabah**. Berikan User ID dan password kepada yang bersangkutan.
- Lupa password atau PIN admin? Di Apps Script, pilih fungsi `resetAdminAccess` lalu klik **Run**. Password dan PIN kembali ke nilai awal di `Code.gs`.

## Cara kerja sinkronisasi

- Perubahan Admin langsung tersimpan di Google Sheet.
- Setiap perangkat memeriksa pembaruan tiap 30 detik. Nasabah melihat saldo terbaru tanpa kiriman apa pun.
- Nasabah hanya menerima data rekeningnya sendiri dari server.
- Kalau dua perangkat mengubah rekening yang sama bersamaan, yang kedua mendapat pemberitahuan dan data terbaru dimuat, sehingga tidak ada yang tertimpa diam-diam.
- Gagal login 5 kali berturut-turut mengunci login selama 10 menit.

## Hal yang perlu diketahui

- **Jangan bagikan Google Sheet-nya** ke orang lain. Siapa pun yang bisa membuka Sheet dapat melihat semua data. Password dan PIN tersimpan sebagai hash, bukan teks asli.
- Sesi login berlaku 6 jam. Setelah itu perlu masuk lagi.
- Cadangan: Sheet punya riwayat versi (**File → Riwayat versi**). Tombol *Backup JSON* mengunduh salinan data tanpa password.
- Ini cocok untuk catatan pribadi atau keluarga. Untuk uang sungguhan atau banyak pengguna, gunakan backend dengan autentikasi penuh.
