/**
 * UNTALXUNTUL BANK — Backend Google Apps Script (Web App)
 * --------------------------------------------------------------
 * Tempel seluruh isi file ini ke Apps Script yang TERHUBUNG ke Google Sheet
 * (Sheet → Ekstensi → Apps Script). Jangan unggah file ini ke GitHub.
 *
 * Prinsip keamanan:
 *  - Login dicek di SERVER. Password & PIN disimpan sebagai hash (SHA-256 + salt).
 *  - Nasabah hanya menerima data rekeningnya sendiri.
 *  - Jejak audit dicatat server (nama pelaku diambil dari sesi, bukan dari browser).
 *  - Setiap rekening punya nomor revisi (rev) agar perubahan dari dua perangkat
 *    tidak saling menimpa diam-diam.
 */

// ===================== PENGATURAN AWAL =====================
// Hanya dipakai SEKALI, saat database di Google Sheet pertama kali dibuat.
// Setelah itu ganti lewat menu "Keamanan" di aplikasi.
const INITIAL_ADMIN_USERID = 'admin';
const INITIAL_ADMIN_PASSWORD = 'admin2026';
const INITIAL_PIN_1 = '123456';
const INITIAL_PIN_2 = '888888';
const INITIAL_PAMPAM_PASSWORD = 'pampam2026';
const INITIAL_OPERATORS = ['Admin Utama', 'Bendahara 1', 'Petugas Kasir'];

// ===================== KONSTANTA SISTEM =====================
const SESSION_TTL = 21600;   // 6 jam (maksimum CacheService)
const MAX_FAILS = 5;         // gagal login berturut-turut sebelum dikunci
const LOCK_SECONDS = 600;    // lama kunci (10 menit)
const MAX_AUDIT_ROWS = 1500;
const KEEP_AUDIT_ROWS = 1000;

const SH_CONFIG = 'Config';
const SH_CUST = 'Nasabah';
const SH_TX = 'Mutasi';
const SH_AUDIT = 'Audit';

const CUST_HEAD = ['id', 'fullName', 'bookTitle', 'accountNumber', 'userId', 'passHash', 'isDefault', 'auditBaseStart', 'rev'];
const TX_HEAD = ['custId', 'id', 'date', 'displayDate', 'desc', 'flow', 'amount', 'recordedBalance', 'updatedBy'];
const AUDIT_HEAD = ['id', 'time', 'actorName', 'role', 'method', 'customerId', 'customerName', 'actionType', 'detail'];

const MONTHS_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const AUDIT_TYPES = ['LOGIN', 'TAMBAH', 'EDIT', 'HAPUS', 'NASABAH', 'SISTEM', 'CLOUD'];

// Data awal tabungan PAMPAM: [id, tanggal, teks tanggal, keterangan, CR/DB, nominal, sisa catatan]
const SEED_PAMPAM = [
  [1, '2026-02-02', '2 Februari 2026', 'Tabungan PAMPAM', 'CR', 1000000, 13400000],
  [2, '2026-02-27', '27 Februari 2026', 'Tabungan PAMPAM', 'CR', 1000000, 13400000],
  [3, '2026-03-08', '8 Maret 2026', 'ambil', 'DB', 100000, 13300000],
  [4, '2026-03-31', '31 Maret 2026', 'Tabungan PAMPAM', 'CR', 1000000, 13300000],
  [5, '2026-04-22', '22 April 2026', 'Penarikan', 'DB', 100000, 13200000],
  [6, '2026-04-29', '29 April 2026', 'Penarikan', 'DB', 300000, 12900000],
  [7, '2026-04-29', '29 April 2026', 'Setoran', 'CR', 1500000, 12900000],
  [8, '2026-05-06', '6 Mei 2026', 'ambil', 'DB', 1700000, 11200000],
  [9, '2026-05-28', '28 Mei 2026', 'Setoran', 'CR', 1000000, 11200000],
  [10, '2026-06-16', '16 Juni 2026', 'ambil', 'DB', 571600, 10628400],
  [11, '2026-06-18', '18/6/2026', 'ambil', 'DB', 300000, 10328400],
  [12, '2026-06-30', '30 Juni 2026', 'Setoran', 'CR', 1200000, 10328400],
  [13, '2026-07-10', '10 Juli 2026', 'Ambil', 'DB', 600000, 9728400],
  [14, '2026-07-30', '30 Juli 2026', 'Setoran', 'CR', 1000000, 9728400],
  [15, '2026-07-30', '30 Juli 2026', 'Ambil', 'DB', 500000, 9228400],
  [16, '2026-08-07', '7 Agustus 2026', 'Ambil', 'DB', 500000, 8728400],
  [17, '2026-08-24', '24 Agustus 2026', 'Setoran', 'CR', 700000, 8728400],
  [18, '2026-08-27', '27 Agustus 2026', 'Ambil', 'DB', 150000, 8578400],
  [19, '2026-08-28', '28 Agustus 2026', 'Setoran', 'CR', 1000000, 8578400],
  [20, '2026-09-10', '10 September 2026', 'Ambil', 'DB', 300000, 8278400],
  [21, '2026-09-30', '30 September 2026', 'Setoran', 'CR', 1000000, 8278400],
  [22, '2026-10-01', '1 Oktober 2026', 'Ambil', 'DB', 2000000, 6278400],
  [23, '2026-10-05', '5 Oktober 2026', 'Kembaliin uang mio', 'CR', 2000000, 6278400],
  [24, '2026-10-10', '10 Oktober 2026', 'Ambil', 'DB', 1000000, 5278400],
  [25, '2026-10-21', '21 Oktober 2026', 'Ambil', 'DB', 200000, 5078400],
  [26, '2026-10-27', '27 Oktober 2026', 'Penarikan', 'DB', 50000, 5028400],
  [27, '2026-11-09', '9 November 2026', 'Penarikan', 'DB', 1000000, 4028400],
  [28, '2026-11-20', '20 November 2026', 'Setoran', 'CR', 500000, 4028400],
  [29, '2026-12-01', '1 Desember 2026', 'Setoran', 'CR', 500000, 4028400],
  [30, '2026-12-11', '11 Desember 2026', 'Penarikan', 'DB', 1000000, 3028400]
];

// ===================== ENTRY POINT =====================
function doGet() {
  return jsonOut({ status: 'success', message: 'UNTALXUNTUL BANK API aktif.' });
}

function doPost(e) {
  let out;
  try {
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    out = route(req);
  } catch (err) {
    out = { status: 'error', message: 'Kesalahan server: ' + err.message };
  }
  return jsonOut(out);
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function route(req) {
  ensureInit();
  const action = String(req.action || '');

  if (action === 'publicInfo') {
    return { status: 'success', operators: getOperators() };
  }

  if (action === 'loginPin') return withLock(function () { return loginPin(req); });
  if (action === 'loginAccount') return withLock(function () { return loginAccount(req); });

  const sess = getSession(req.token);
  if (!sess) return { status: 'unauthorized', message: 'Sesi berakhir. Silakan masuk kembali.' };

  if (action === 'getData') {
    const version = Number(cfgGet('version', '0'));
    if (Number(req.knownVersion) === version && version > 0) {
      return { status: 'success', unchanged: true, version: version };
    }
    const data = buildData(sess);
    data.status = 'success';
    return data;
  }

  if (action === 'logout') {
    return withLock(function () {
      auditAddMany(sess, [{
        actionType: 'SISTEM',
        customerId: sess.lockedCustomerId || '',
        customerName: sess.role === 'ADMIN_UTAMA' ? 'Sistem Utama' : '',
        detail: sess.actorName + ' keluar / mengunci layar.'
      }]);
      CacheService.getScriptCache().remove('sess:' + req.token);
      return { status: 'success' };
    });
  }

  if (sess.role !== 'ADMIN_UTAMA') {
    return { status: 'forbidden', message: 'Akses khusus Admin Utama.' };
  }

  return withLock(function () {
    switch (action) {
      case 'saveTransactions': return actSaveTransactions(sess, req);
      case 'saveCustomer': return actSaveCustomer(sess, req);
      case 'deleteCustomer': return actDeleteCustomer(sess, req);
      case 'saveSecurity': return actSaveSecurity(sess, req);
      default: return { status: 'error', message: 'Aksi tidak dikenal.' };
    }
  });
}

function withLock(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    _cfgCache = null;
    return fn();
  } finally {
    lock.releaseLock();
  }
}

// ===================== INISIALISASI DATABASE =====================
function ensureInit() {
  const book = ss();
  if (book.getSheetByName(SH_CONFIG) && book.getSheetByName(SH_CUST) &&
      book.getSheetByName(SH_TX) && book.getSheetByName(SH_AUDIT)) {
    return;
  }
  setup();
}

/** Boleh dijalankan manual dari editor Apps Script. Aman dijalankan berulang kali. */
function setup() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const book = ss();
    const cfg = prepareSheet(book, SH_CONFIG, ['key', 'value'], [1, 2]);
    const cust = prepareSheet(book, SH_CUST, CUST_HEAD, [1, 2, 3, 4, 5, 6]);
    prepareSheet(book, SH_TX, TX_HEAD, [1, 3, 4, 5, 6, 9]);
    prepareSheet(book, SH_AUDIT, AUDIT_HEAD, [2, 3, 4, 5, 6, 7, 8, 9]);
    _cfgCache = null;

    if (cfg.getLastRow() < 2) {
      cfgSet('adminUserId', INITIAL_ADMIN_USERID.toLowerCase());
      cfgSet('adminPass', hashSecret(INITIAL_ADMIN_PASSWORD));
      cfgSet('pin1', hashSecret(INITIAL_PIN_1));
      cfgSet('pin2', hashSecret(INITIAL_PIN_2));
      cfgSet('operators', JSON.stringify(INITIAL_OPERATORS));
      cfgSet('version', '1');
    }

    if (cust.getLastRow() < 2) {
      cust.appendRow(['cust_pampam', 'PAMPAM', 'Tabungan PAMPAM', '8802 2026 3028', 'pampam',
        hashSecret(INITIAL_PAMPAM_PASSWORD), 1, 0, 1]);
      writeTransactions('cust_pampam', SEED_PAMPAM.map(function (r) {
        return { id: r[0], date: r[1], displayDate: r[2], desc: r[3], flow: r[4], amount: r[5], recordedBalance: r[6], updatedBy: null };
      }));
    }
  } finally {
    lock.releaseLock();
  }
}

/** Darurat: lupa password/PIN admin. Jalankan dari editor Apps Script (tombol Run). */
function resetAdminAccess() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    ensureInit();
    _cfgCache = null;
    cfgSet('adminUserId', INITIAL_ADMIN_USERID.toLowerCase());
    cfgSet('adminPass', hashSecret(INITIAL_ADMIN_PASSWORD));
    cfgSet('pin1', hashSecret(INITIAL_PIN_1));
    cfgSet('pin2', hashSecret(INITIAL_PIN_2));
    bumpVersion();
  } finally {
    lock.releaseLock();
  }
}

function prepareSheet(book, name, head, textCols) {
  let sh = book.getSheetByName(name);
  if (!sh) sh = book.insertSheet(name);
  textCols.forEach(function (c) {
    sh.getRange(1, c, sh.getMaxRows(), 1).setNumberFormat('@');
  });
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function ss() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

// ===================== CONFIG =====================
let _cfgCache = null;

function cfgMap() {
  if (_cfgCache) return _cfgCache;
  const sh = ss().getSheetByName(SH_CONFIG);
  const n = sh.getLastRow() - 1;
  const rows = n > 0 ? sh.getRange(2, 1, n, 2).getValues() : [];
  const map = {};
  rows.forEach(function (r, i) {
    map[String(r[0])] = { value: String(r[1]), row: i + 2 };
  });
  _cfgCache = map;
  return map;
}

function cfgGet(key, def) {
  const m = cfgMap();
  if (m[key]) return m[key].value;
  return def === undefined ? '' : def;
}

function cfgSet(key, value) {
  const sh = ss().getSheetByName(SH_CONFIG);
  const m = cfgMap();
  value = String(value);
  if (m[key]) {
    sh.getRange(m[key].row, 2).setValue(value);
    m[key].value = value;
  } else {
    sh.appendRow([key, value]);
    m[key] = { value: value, row: sh.getLastRow() };
  }
}

function bumpVersion() {
  cfgSet('version', String(Number(cfgGet('version', '0')) + 1));
}

function getOperators() {
  try {
    const a = JSON.parse(cfgGet('operators', '[]'));
    if (Array.isArray(a) && a.length) return a.map(String);
  } catch (e) { /* abaikan */ }
  return INITIAL_OPERATORS.slice();
}

function setOperators(list) {
  cfgSet('operators', JSON.stringify(list));
}

// ===================== HASH, SESI, ANTI BRUTE-FORCE =====================
function sha256hex(s) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function hashSecret(secret) {
  const salt = Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  return salt + '$' + sha256hex(salt + '|' + secret);
}

function checkSecret(secret, stored) {
  if (!stored) return false;
  const p = String(stored).split('$');
  if (p.length !== 2) return false;
  return sha256hex(p[0] + '|' + secret) === p[1];
}

function failKey(ident) {
  return 'fail:' + sha256hex(String(ident).toLowerCase()).slice(0, 24);
}

function isLocked(ident) {
  return Number(CacheService.getScriptCache().get(failKey(ident)) || 0) >= MAX_FAILS;
}

function registerFail(ident) {
  const cache = CacheService.getScriptCache();
  const k = failKey(ident);
  const n = Number(cache.get(k) || 0) + 1;
  cache.put(k, String(n), LOCK_SECONDS);
  return n;
}

function clearFails(ident) {
  CacheService.getScriptCache().remove(failKey(ident));
}

function lockedResponse() {
  return { status: 'locked', message: 'Terlalu banyak percobaan gagal. Coba lagi dalam 10 menit.' };
}

function newSession(info) {
  const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  CacheService.getScriptCache().put('sess:' + token, JSON.stringify(info), SESSION_TTL);
  info.token = token;
  return info;
}

function getSession(token) {
  if (!token || typeof token !== 'string' || token.length < 40) return null;
  const raw = CacheService.getScriptCache().get('sess:' + token);
  return raw ? JSON.parse(raw) : null;
}

// ===================== LOGIN =====================
function failLogin(ident, who, msg) {
  const n = registerFail(ident);
  auditAddMany({ actorName: '-', role: '-', method: '-' }, [{
    actionType: 'SISTEM',
    customerId: '',
    customerName: 'Keamanan Login',
    detail: 'Percobaan login gagal (' + who + '), percobaan ke-' + n + '.'
  }]);
  if (n >= MAX_FAILS) return lockedResponse();
  return { status: 'error', message: msg + ' (Percobaan ' + n + '/' + MAX_FAILS + ')' };
}

function loginPin(req) {
  const operator = clean(req.operator, 40);
  const pin = String(req.pin || '');
  if (!operator) return { status: 'error', message: 'Harap pilih atau ketik nama operator.' };
  if (isLocked('pin')) return lockedResponse();

  const valid = /^\d{6}$/.test(pin);
  const okMain = valid && checkSecret(pin, cfgGet('pin1'));
  const okAlt = valid && checkSecret(pin, cfgGet('pin2'));

  if (okMain || okAlt) {
    clearFails('pin');
    const ops = getOperators();
    const known = ops.some(function (o) { return o.toLowerCase() === operator.toLowerCase(); });
    if (!known && ops.length < 30) {
      ops.push(operator);
      setOperators(ops);
    }
    const sess = newSession({
      role: 'ADMIN_UTAMA',
      actorName: operator,
      method: okMain ? 'PIN Utama' : 'PIN Cadangan',
      lockedCustomerId: null
    });
    auditAddMany(sess, [{
      actionType: 'LOGIN',
      customerId: '',
      customerName: 'Semua Rekening (Admin Utama)',
      detail: 'Berhasil masuk sebagai ' + operator + ' (' + sess.method + ').'
    }]);
    return { status: 'success', session: sess };
  }
  return failLogin('pin', 'operator ' + operator, 'PIN tidak valid.');
}

function loginAccount(req) {
  const uid = clean(req.userId, 40).toLowerCase();
  const pwd = String(req.password || '');
  if (!uid || !pwd) return { status: 'error', message: 'Isi User ID dan kata sandi.' };
  const ident = 'acct:' + uid;
  if (isLocked(ident)) return lockedResponse();

  if (uid === cfgGet('adminUserId').toLowerCase() && checkSecret(pwd, cfgGet('adminPass'))) {
    clearFails(ident);
    const sess = newSession({
      role: 'ADMIN_UTAMA',
      actorName: 'Admin Utama',
      method: 'Password Admin Utama',
      lockedCustomerId: null
    });
    auditAddMany(sess, [{
      actionType: 'LOGIN',
      customerId: '',
      customerName: 'Semua Rekening (Admin Utama)',
      detail: 'Berhasil masuk sebagai Admin Utama (Password).'
    }]);
    return { status: 'success', session: sess };
  }

  const cust = readCustomers().filter(function (c) { return c.userId.toLowerCase() === uid; })[0];
  if (cust && checkSecret(pwd, cust.passHash)) {
    clearFails(ident);
    const sess = newSession({
      role: 'NASABAH',
      actorName: cust.fullName,
      method: 'Akun Nasabah (' + cust.userId + ')',
      lockedCustomerId: cust.id
    });
    auditAddMany(sess, [{
      actionType: 'LOGIN',
      customerId: cust.id,
      customerName: cust.bookTitle,
      detail: 'Berhasil masuk sebagai ' + cust.fullName + ' (' + sess.method + ').'
    }]);
    return { status: 'success', session: sess };
  }
  return failLogin(ident, 'User ID ' + uid, 'User ID atau kata sandi tidak cocok.');
}

// ===================== PEMBACAAN DATA =====================
function asText(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'Asia/Jakarta', 'yyyy-MM-dd');
  return v === null || v === undefined ? '' : String(v);
}

function parseJson(v) {
  if (v === '' || v === null || v === undefined) return null;
  try { return JSON.parse(String(v)); } catch (e) { return null; }
}

function readCustomers() {
  const sh = ss().getSheetByName(SH_CUST);
  const n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, 9).getValues().map(function (r, i) {
    return {
      id: String(r[0]),
      fullName: asText(r[1]),
      bookTitle: asText(r[2]),
      accountNumber: asText(r[3]),
      userId: asText(r[4]),
      passHash: asText(r[5]),
      isDefault: Number(r[6]) === 1,
      auditBaseStart: Number(r[7]) || 0,
      rev: Number(r[8]) || 1,
      _row: i + 2
    };
  });
}

function readTxByCustomer() {
  const sh = ss().getSheetByName(SH_TX);
  const n = sh.getLastRow() - 1;
  const map = {};
  if (n < 1) return map;
  sh.getRange(2, 1, n, 9).getValues().forEach(function (r) {
    const cid = String(r[0]);
    if (!map[cid]) map[cid] = [];
    map[cid].push({
      id: Number(r[1]),
      date: asText(r[2]),
      displayDate: asText(r[3]),
      desc: asText(r[4]),
      flow: asText(r[5]),
      amount: Number(r[6]) || 0,
      recordedBalance: (r[7] === '' || r[7] === null) ? null : Number(r[7]),
      updatedBy: parseJson(r[8])
    });
  });
  return map;
}

function readAuditLogs() {
  const sh = ss().getSheetByName(SH_AUDIT);
  const last = sh.getLastRow();
  if (last < 2) return [];
  const start = Math.max(2, last - 799);
  const vals = sh.getRange(start, 1, last - start + 1, 9).getValues();
  return vals.reverse().map(function (r) {
    return {
      id: Number(r[0]),
      time: asText(r[1]),
      actorName: asText(r[2]),
      role: asText(r[3]),
      method: asText(r[4]),
      customerId: asText(r[5]),
      customerName: asText(r[6]),
      actionType: asText(r[7]),
      detail: asText(r[8])
    };
  });
}

function shapeCustomer(c, txs) {
  return {
    id: c.id,
    isDefault: c.isDefault,
    fullName: c.fullName,
    bookTitle: c.bookTitle,
    accountNumber: c.accountNumber,
    userId: c.userId,
    auditBaseStart: c.auditBaseStart,
    rev: c.rev,
    transactions: txs || []
  };
}

/** Admin menerima semuanya; nasabah hanya menerima rekening & log miliknya sendiri. */
function buildData(sess) {
  const txMap = readTxByCustomer();
  let list = readCustomers().map(function (c) { return shapeCustomer(c, txMap[c.id]); });
  let logs = readAuditLogs();
  const isAdmin = sess.role === 'ADMIN_UTAMA';
  if (!isAdmin) {
    list = list.filter(function (c) { return c.id === sess.lockedCustomerId; });
    logs = logs.filter(function (l) { return l.customerId === sess.lockedCustomerId; });
  }
  return {
    version: Number(cfgGet('version', '0')),
    customers: list,
    auditLogs: logs.slice(0, 300),
    operators: isAdmin ? getOperators() : []
  };
}

// ===================== PENULISAN DATA =====================
function ensureRows(sh, needLastRow) {
  const max = sh.getMaxRows();
  if (max < needLastRow) sh.insertRowsAfter(max, needLastRow - max);
}

function appendRows(sh, rows) {
  if (!rows.length) return;
  const start = sh.getLastRow() + 1;
  ensureRows(sh, start + rows.length - 1);
  sh.getRange(start, 1, rows.length, rows[0].length).setValues(rows);
}

function writeTransactions(custId, txs) {
  const sh = ss().getSheetByName(SH_TX);
  const n = sh.getLastRow() - 1;
  let keep = [];
  if (n >= 1) {
    keep = sh.getRange(2, 1, n, 9).getValues().filter(function (r) { return String(r[0]) !== custId; });
    sh.getRange(2, 1, n, 9).clearContent();
  }
  const add = txs.map(function (t) {
    return [custId, t.id, t.date, t.displayDate, t.desc, t.flow, t.amount,
      t.recordedBalance === null ? '' : t.recordedBalance,
      t.updatedBy ? JSON.stringify(t.updatedBy) : ''];
  });
  const all = keep.concat(add);
  if (all.length) {
    ensureRows(sh, all.length + 1);
    sh.getRange(2, 1, all.length, 9).setValues(all);
  }
}

function clean(s, max) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, max || 200);
}

function roleLabel(role) {
  if (role === 'ADMIN_UTAMA') return 'Admin Utama';
  if (role === 'NASABAH') return 'Nasabah';
  return '-';
}

function safeAction(t) {
  t = String(t || '').toUpperCase();
  return AUDIT_TYPES.indexOf(t) >= 0 ? t : 'SISTEM';
}

function wibStamp() {
  const d = new Date();
  const dd = Utilities.formatDate(d, 'Asia/Jakarta', 'dd');
  const mm = Number(Utilities.formatDate(d, 'Asia/Jakarta', 'M'));
  const yy = Utilities.formatDate(d, 'Asia/Jakarta', 'yyyy');
  const tt = Utilities.formatDate(d, 'Asia/Jakarta', 'HH:mm:ss');
  return dd + ' ' + MONTHS_ID[mm - 1] + ' ' + yy + ', ' + tt + ' WIB';
}

function auditAddMany(sess, entries) {
  if (!entries || !entries.length) return;
  const sh = ss().getSheetByName(SH_AUDIT);
  const stamp = wibStamp();
  const rows = entries.map(function (e, i) {
    return [
      Date.now() + i,
      stamp,
      clean(sess.actorName, 60),
      roleLabel(sess.role),
      clean(sess.method, 80),
      clean(e.customerId, 60),
      clean(e.customerName, 120),
      safeAction(e.actionType),
      clean(e.detail, 600)
    ];
  });
  appendRows(sh, rows);
  const last = sh.getLastRow();
  if (last > MAX_AUDIT_ROWS + 1) sh.deleteRows(2, last - 1 - KEEP_AUDIT_ROWS);
  bumpVersion();
}

/** Entri audit dari browser: aksi & detail dipakai, tetapi pelaku selalu dari sesi server. */
function normalizeAudit(list, cust) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 20).map(function (a) {
    a = a || {};
    return {
      actionType: a.actionType,
      customerId: cust ? cust.id : clean(a.customerId, 60),
      customerName: cust ? cust.bookTitle : clean(a.customerName, 120),
      detail: a.detail
    };
  });
}

function validateTxList(list) {
  if (!Array.isArray(list)) return { ok: false, message: 'Daftar mutasi tidak valid.' };
  if (list.length > 3000) return { ok: false, message: 'Jumlah mutasi terlalu banyak.' };
  const seen = {};
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const t = list[i] || {};
    const row = ' (baris ' + (i + 1) + ')';
    const id = Number(t.id);
    if (!isFinite(id) || id < 1 || Math.floor(id) !== id || seen[id]) return { ok: false, message: 'ID mutasi tidak valid' + row + '.' };
    seen[id] = true;

    const date = String(t.date || '');
    const flow = String(t.flow || '');
    const amount = Number(t.amount);
    const displayDate = clean(t.displayDate, 40);
    const desc = clean(t.desc, 120);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, message: 'Tanggal tidak valid' + row + '.' };
    if (flow !== 'CR' && flow !== 'DB') return { ok: false, message: 'Jenis mutasi tidak valid' + row + '.' };
    if (!isFinite(amount) || amount < 0 || amount > 1e13) return { ok: false, message: 'Nominal tidak valid' + row + '.' };
    if (!displayDate || !desc) return { ok: false, message: 'Keterangan/teks tanggal kosong' + row + '.' };

    let rec = null;
    if (t.recordedBalance !== null && t.recordedBalance !== undefined && t.recordedBalance !== '') {
      rec = Number(t.recordedBalance);
      if (!isFinite(rec) || Math.abs(rec) > 1e14) return { ok: false, message: 'Sisa saldo tidak valid' + row + '.' };
    }

    let ub = null;
    if (t.updatedBy && typeof t.updatedBy === 'object') {
      ub = {
        actorName: clean(t.updatedBy.actorName, 60),
        method: clean(t.updatedBy.method, 80),
        time: clean(t.updatedBy.time, 40)
      };
    }
    out.push({ id: id, date: date, displayDate: displayDate, desc: desc, flow: flow, amount: amount, recordedBalance: rec, updatedBy: ub });
  }
  return { ok: true, txs: out };
}

// ===================== AKSI ADMIN =====================
function actSaveTransactions(sess, req) {
  const cid = String(req.customerId || '');
  const cust = readCustomers().filter(function (c) { return c.id === cid; })[0];
  if (!cust) return { status: 'error', message: 'Rekening nasabah tidak ditemukan.' };

  if (Number(req.baseRev) !== cust.rev) {
    return {
      status: 'conflict',
      message: 'Rekening ini baru saja diubah dari perangkat lain. Data terbaru sudah dimuat, silakan ulangi perubahan Anda.',
      data: buildData(sess)
    };
  }

  const v = validateTxList(req.transactions);
  if (!v.ok) return { status: 'error', message: v.message };

  writeTransactions(cid, v.txs);
  ss().getSheetByName(SH_CUST).getRange(cust._row, 9).setValue(cust.rev + 1);
  auditAddMany(sess, normalizeAudit(req.audit, cust));
  return { status: 'success', data: buildData(sess) };
}

function actSaveCustomer(sess, req) {
  const p = req.customer || {};
  const id = String(p.id || '');
  const fullName = clean(p.fullName, 80);
  const bookTitle = clean(p.bookTitle, 80);
  const accountNumber = clean(p.accountNumber, 30);
  const userId = clean(p.userId, 30).toLowerCase();
  const password = String(p.password || '');

  if (!fullName || !bookTitle || !accountNumber) return { status: 'error', message: 'Nama, buku tabungan, dan nomor rekening wajib diisi.' };
  if (!/^[a-z0-9._-]{3,30}$/.test(userId)) return { status: 'error', message: 'User ID harus 3-30 karakter (huruf kecil, angka, titik, strip, garis bawah).' };
  if (userId === cfgGet('adminUserId').toLowerCase()) return { status: 'error', message: 'User ID "' + userId + '" dipakai Admin Utama.' };

  const custs = readCustomers();
  const existing = id ? custs.filter(function (c) { return c.id === id; })[0] : null;
  if (id && !existing) return { status: 'error', message: 'Nasabah tidak ditemukan.' };

  const dup = custs.filter(function (c) { return c.userId.toLowerCase() === userId && c.id !== id; })[0];
  if (dup) return { status: 'error', message: 'User ID "' + userId + '" sudah dipakai nasabah lain.' };

  const sh = ss().getSheetByName(SH_CUST);

  if (existing) {
    if (password && password.length < 6) return { status: 'error', message: 'Password minimal 6 karakter.' };
    const newHash = password ? hashSecret(password) : existing.passHash;
    sh.getRange(existing._row, 2, 1, 5).setValues([[fullName, bookTitle, accountNumber, userId, newHash]]);
    const c2 = { id: existing.id, bookTitle: bookTitle };
    auditAddMany(sess, normalizeAudit(req.audit, c2));
    return { status: 'success', customerId: existing.id, data: buildData(sess) };
  }

  if (password.length < 6) return { status: 'error', message: 'Password minimal 6 karakter.' };
  const v = validateTxList(req.transactions || []);
  if (!v.ok) return { status: 'error', message: v.message };

  const newId = 'cust_' + Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  sh.appendRow([newId, fullName, bookTitle, accountNumber, userId, hashSecret(password), 0, 0, 1]);
  writeTransactions(newId, v.txs);
  auditAddMany(sess, normalizeAudit(req.audit, { id: newId, bookTitle: bookTitle }));
  return { status: 'success', customerId: newId, data: buildData(sess) };
}

function actDeleteCustomer(sess, req) {
  const cid = String(req.customerId || '');
  const cust = readCustomers().filter(function (c) { return c.id === cid; })[0];
  if (!cust) return { status: 'error', message: 'Nasabah tidak ditemukan.' };
  if (cust.isDefault) return { status: 'error', message: 'Rekening utama default tidak dapat dihapus.' };

  writeTransactions(cid, []);
  ss().getSheetByName(SH_CUST).deleteRow(cust._row);
  auditAddMany(sess, normalizeAudit(req.audit, cust));
  return { status: 'success', data: buildData(sess) };
}

function actSaveSecurity(sess, req) {
  const changes = [];

  if (req.primaryPin) {
    if (!/^\d{6}$/.test(String(req.primaryPin))) return { status: 'error', message: 'PIN Utama harus 6 digit angka.' };
    cfgSet('pin1', hashSecret(String(req.primaryPin)));
    changes.push('PIN Utama');
  }
  if (req.secondaryPin) {
    if (!/^\d{6}$/.test(String(req.secondaryPin))) return { status: 'error', message: 'PIN Cadangan harus 6 digit angka.' };
    cfgSet('pin2', hashSecret(String(req.secondaryPin)));
    changes.push('PIN Cadangan');
  }
  if (req.adminPassword) {
    if (String(req.adminPassword).length < 6) return { status: 'error', message: 'Password Admin minimal 6 karakter.' };
    cfgSet('adminPass', hashSecret(String(req.adminPassword)));
    changes.push('Password Admin Utama');
  }
  if (Array.isArray(req.operators)) {
    const seen = {};
    const ops = [];
    req.operators.forEach(function (o) {
      const name = clean(o, 40);
      const key = name.toLowerCase();
      if (name && !seen[key] && ops.length < 30) { seen[key] = true; ops.push(name); }
    });
    if (!ops.length) return { status: 'error', message: 'Minimal harus ada satu operator.' };
    setOperators(ops);
    changes.push('Daftar operator');
  }

  if (!changes.length) return { status: 'error', message: 'Tidak ada perubahan yang dikirim.' };

  auditAddMany(sess, [{
    actionType: 'SISTEM',
    customerId: '',
    customerName: 'Keamanan Sistem',
    detail: 'Memperbarui: ' + changes.join(', ') + '.'
  }]);
  return { status: 'success', data: buildData(sess) };
}
