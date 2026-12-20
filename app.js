'use strict';

/* =========================================================================
   KONFIGURASI
   Tempel URL Web App Google Apps Script (berakhiran /exec) di bawah ini
   SEKALI SAJA, lalu simpan ke GitHub. Semua perangkat otomatis terhubung.
   (URL ini boleh publik: tanpa login yang benar, server tidak memberi data.)
========================================================================= */
const API_URL = 'https://script.google.com/macros/s/AKfycbwNTDADPSFWKFH1YIzEF_D6pZrz9i6-tAA8q_8pLYntRDCcbIfwCvEpWBDtPocns_E/exec';
const POLL_MS = 30000; // cek pembaruan otomatis setiap 30 detik

const STORAGE_KEYS = {
    SESSION: 'untalxuntul_session_v3',
    API: 'untalxuntul_api_url_v3'
};

const MONTHS_ID = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

/* =========================================================================
   STATE
========================================================================= */
let db = { customers: [], auditLogs: [], version: 0, operators: [] };
let session = null; // { token, role, actorName, method, lockedCustomerId }
let selectedCustomerId = null;
let calcMode = 'original';
let isBalanceMasked = false;
let currentReceiptCopy = '';
let busy = false;
let loginBusy = false;
let pollTimer = null;

const $ = (id) => document.getElementById(id);

/* =========================================================================
   UTILITAS
========================================================================= */
function esc(v) {
    return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
}

function formatRupiah(amount, respectMask = true) {
    if (respectMask && isBalanceMasked) return 'Rp ••••••••';
    const n = Number(amount) || 0;
    return (n < 0 ? '-Rp ' : 'Rp ') + Math.abs(n).toLocaleString('id-ID');
}

function todayIsoWIB() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
}

function displayDateFromIso(iso) {
    const parts = String(iso).split('-').map(Number);
    if (parts.length !== 3 || !parts[0]) return '';
    return `${parts[2]} ${MONTHS_ID[parts[1] - 1]} ${parts[0]}`;
}

function getWIBTimestamp() {
    const now = new Date();
    const d = now.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' });
    const t = now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'Asia/Jakarta' }).replace(/\./g, ':');
    return `${d}, ${t} WIB`;
}

function timeHM() {
    return new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Jakarta' }).replace('.', ':');
}

function toast(message) {
    const container = $('toastArea');
    const div = document.createElement('div');
    div.className = 'toast-msg fade-up';
    div.textContent = message;
    container.appendChild(div);
    setTimeout(() => {
        div.style.opacity = '0';
        div.style.transition = 'opacity 0.25s';
        setTimeout(() => div.remove(), 260);
    }, 3500);
}

function fallbackCopy(str, done) {
    const ta = document.createElement('textarea');
    ta.value = str;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* abaikan */ }
    document.body.removeChild(ta);
    done();
}

function copyString(str, msg) {
    const done = () => toast(msg);
    if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(str).then(done).catch(() => fallbackCopy(str, done));
    } else {
        fallbackCopy(str, done);
    }
}

function closeModal(id) {
    $(id).classList.add('hidden');
}

/* =========================================================================
   KOMUNIKASI DENGAN SERVER (GOOGLE APPS SCRIPT)
========================================================================= */
function getApiUrl() {
    const fixed = (API_URL || '').trim();
    if (fixed) return fixed;
    return (localStorage.getItem(STORAGE_KEYS.API) || '').trim();
}

function setSync(state, text) {
    const pill = $('cloudStatusBadge');
    if (!pill) return;
    pill.className = 'cloud-pill ' + state;
    $('cloudStatusLabel').textContent = text;
}

async function api(action, payload = {}) {
    const url = getApiUrl();
    if (!url) throw new Error('URL server belum diatur.');

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    let res;
    try {
        res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action, token: session ? session.token : null, ...payload }),
            signal: ctrl.signal
        });
    } catch (err) {
        clearTimeout(timer);
        if (err && err.name === 'AbortError') throw new Error('Server tidak merespons (waktu habis).');
        throw new Error('Tidak dapat terhubung ke server. Periksa koneksi internet.');
    }
    clearTimeout(timer);

    let json;
    try {
        json = await res.json();
    } catch (err) {
        throw new Error('Respons server tidak valid. Pastikan URL benar dan akses Web App diset "Anyone".');
    }

    if (json && json.status === 'unauthorized' && session) {
        forceLogout(json.message);
    }
    return json;
}

/** Menjalankan perubahan data (admin) dan menerapkan hasil terbaru dari server. */
async function runWrite(action, payload, okMsg) {
    if (busy) {
        toast('Masih menyimpan, tunggu sebentar...');
        return null;
    }
    busy = true;
    setSync('syncing', 'Menyimpan...');
    try {
        const r = await api(action, payload);
        if (r.status === 'success') {
            if (r.data) applyData(r.data);
            setSync('connected', 'Tersimpan • ' + timeHM());
            if (okMsg) toast(okMsg);
            return r;
        }
        if (r.status === 'conflict') {
            if (r.data) applyData(r.data);
            setSync('connected', 'Diperbarui • ' + timeHM());
            toast(r.message);
            return null;
        }
        if (r.status !== 'unauthorized') {
            setSync('local', 'Gagal menyimpan');
            toast(r.message || 'Gagal menyimpan data.');
        }
        return null;
    } catch (err) {
        setSync('local', 'Offline');
        toast(err.message);
        return null;
    } finally {
        busy = false;
    }
}

function applyData(data) {
    db.customers = data.customers || [];
    db.auditLogs = data.auditLogs || [];
    db.version = data.version || 0;
    if (data.operators) db.operators = data.operators;

    if (session && session.role === 'NASABAH') {
        if (db.customers.length === 0) {
            forceLogout('Rekening Anda tidak ditemukan. Hubungi Admin.');
            return;
        }
        selectedCustomerId = session.lockedCustomerId;
    } else if (!db.customers.some((c) => c.id === selectedCustomerId)) {
        selectedCustomerId = db.customers[0] ? db.customers[0].id : null;
    }

    if (session && !$('appShell').classList.contains('hidden')) renderDashboard();
}

async function refreshData(force = false) {
    if (!session) return false;
    setSync('syncing', 'Memuat...');
    try {
        const r = await api('getData', { knownVersion: force ? 0 : db.version });
        if (r.status !== 'success') {
            if (r.status !== 'unauthorized') setSync('local', 'Gagal memuat');
            return false;
        }
        if (!r.unchanged) applyData(r);
        setSync('connected', 'Terhubung • ' + timeHM());
        return true;
    } catch (err) {
        setSync('local', 'Offline');
        return false;
    }
}

async function manualSync() {
    const ok = await refreshData(true);
    toast(ok ? 'Data terbaru berhasil dimuat dari server.' : 'Gagal memuat data dari server.');
}

function startPolling() {
    stopPolling();
    pollTimer = setInterval(() => {
        if (document.hidden || !session || busy) return;
        refreshData(false);
    }, POLL_MS);
}

function stopPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
}

document.addEventListener('visibilitychange', () => {
    if (!document.hidden && session && !busy) refreshData(false);
});

/* =========================================================================
   LOGIN
========================================================================= */
function showLoginAlert(msg) {
    const box = $('loginAlertBox');
    if (!msg) {
        box.classList.add('hidden');
        return;
    }
    box.textContent = msg;
    box.classList.remove('hidden');
}

function loginFail(msg, shake = true) {
    showLoginAlert(msg);
    if (shake) {
        const card = $('loginBox');
        card.classList.remove('animate-shake');
        void card.offsetWidth;
        card.classList.add('animate-shake');
    }
}

function setLoginButtons(disabled) {
    $('btnPinSubmit').disabled = disabled;
    $('btnAccSubmit').disabled = disabled;
}

function renderOperatorSelect(list) {
    const sel = $('opSelect');
    const prev = sel.value;
    sel.innerHTML = '';
    (list || []).forEach((op) => {
        const opt = document.createElement('option');
        opt.value = op;
        opt.textContent = op;
        sel.appendChild(opt);
    });
    const custom = document.createElement('option');
    custom.value = '__CUSTOM__';
    custom.textContent = '+ Ketik Nama Operator Baru...';
    sel.appendChild(custom);
    if (prev && [...sel.options].some((o) => o.value === prev)) sel.value = prev;
    onOpSelectChange();
}

function onOpSelectChange() {
    const grp = $('customOpGroup');
    if ($('opSelect').value === '__CUSTOM__') {
        grp.classList.remove('hidden');
    } else {
        grp.classList.add('hidden');
    }
}

function switchAuthTab(tab) {
    showLoginAlert('');
    const isPin = tab === 'PIN';
    $('tabBtnPin').classList.toggle('active', isPin);
    $('tabBtnAccount').classList.toggle('active', !isPin);
    $('formPinLogin').classList.toggle('hidden', !isPin);
    $('formAccountLogin').classList.toggle('hidden', isPin);
}

function togglePinVisibility() {
    const inp = $('pinField');
    const btn = inp.nextElementSibling;
    if (inp.type === 'password') {
        inp.type = 'text';
        btn.textContent = 'Sembunyi';
    } else {
        inp.type = 'password';
        btn.textContent = 'Lihat';
    }
}

function onPinTyping(inp) {
    inp.value = inp.value.replace(/\D/g, '').slice(0, 6);
    if (inp.value.length === 6) submitPinLogin();
}

function pressPinDigit(d) {
    const inp = $('pinField');
    if (inp.value.length < 6) {
        inp.value += d;
        if (inp.value.length === 6) setTimeout(() => submitPinLogin(), 120);
    }
}

function backspacePinInput() {
    const inp = $('pinField');
    inp.value = inp.value.slice(0, -1);
}

function clearPinInput() {
    $('pinField').value = '';
}

function toggleServerSetup() {
    $('serverUrlInput').value = getApiUrl();
    $('serverSetupBox').classList.toggle('hidden');
}

async function saveServerUrl() {
    const val = $('serverUrlInput').value.trim();
    if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(val)) {
        loginFail('URL tidak valid. Harus berbentuk https://script.google.com/macros/s/.../exec');
        return;
    }
    localStorage.setItem(STORAGE_KEYS.API, val);
    $('serverSetupBox').classList.add('hidden');
    showLoginAlert('');
    await loadPublicInfo();
}

async function loadPublicInfo() {
    if (!getApiUrl()) {
        $('serverSetupBox').classList.remove('hidden');
        renderOperatorSelect([]);
        return false;
    }
    try {
        const r = await api('publicInfo');
        if (r.status === 'success') {
            renderOperatorSelect(r.operators || []);
            return true;
        }
        loginFail(r.message || 'Server menolak permintaan.', false);
    } catch (err) {
        loginFail(err.message, false);
    }
    renderOperatorSelect([]);
    return false;
}

async function doLogin(action, payload) {
    loginBusy = true;
    setLoginButtons(true);
    showLoginAlert('');
    try {
        const r = await api(action, payload);
        if (r.status === 'success') {
            await finalizeLogin(r.session);
        } else {
            loginFail(r.message || 'Login gagal.', r.status !== 'locked');
        }
    } catch (err) {
        loginFail(err.message, false);
    } finally {
        loginBusy = false;
        setLoginButtons(false);
    }
}

async function submitPinLogin(e) {
    if (e && e.preventDefault) e.preventDefault();
    if (loginBusy) return;

    let op = $('opSelect').value;
    if (op === '__CUSTOM__') op = $('customOpInput').value.trim();
    if (!op) {
        clearPinInput();
        loginFail('Harap pilih atau ketik nama operator bertugas.');
        return;
    }
    const pin = $('pinField').value.trim();
    if (!/^\d{6}$/.test(pin)) {
        loginFail('PIN harus 6 digit angka.');
        return;
    }
    await doLogin('loginPin', { operator: op, pin });
    clearPinInput();
}

async function submitAccountLogin(e) {
    e.preventDefault();
    if (loginBusy) return;
    const uid = $('loginUserId').value.trim();
    const pwd = $('loginUserPass').value;
    if (!uid || !pwd) {
        loginFail('Isi User ID dan kata sandi.');
        return;
    }
    await doLogin('loginAccount', { userId: uid, password: pwd });
    $('loginUserPass').value = '';
}

async function finalizeLogin(sess) {
    session = {
        token: sess.token,
        role: sess.role,
        actorName: sess.actorName,
        method: sess.method,
        lockedCustomerId: sess.lockedCustomerId || null
    };
    sessionStorage.setItem(STORAGE_KEYS.SESSION, JSON.stringify(session));

    const ok = await refreshData(true);
    if (!ok) {
        if (session) {
            session = null;
            sessionStorage.removeItem(STORAGE_KEYS.SESSION);
            loginFail('Berhasil masuk, tetapi gagal memuat data rekening. Coba lagi.', false);
        }
        return;
    }
    showApp();
    toast(`Selamat datang di UNTALXUNTUL BANK, ${session.actorName}!`);
}

function showApp() {
    showLoginAlert('');
    $('loginGate').classList.add('hidden');
    $('appShell').classList.remove('hidden');
    applyRolePermissions();
    renderDashboard();
    startPolling();
}

function showLoginScreen() {
    stopPolling();
    $('appShell').classList.add('hidden');
    $('loginGate').classList.remove('hidden');
    ['txModal', 'customerFormModal', 'manageCustomersModal', 'receiptModal', 'securityModal'].forEach(closeModal);
    $('customOpInput').value = '';
    $('loginUserId').value = '';
    $('loginUserPass').value = '';
    clearPinInput();
}

function forceLogout(msg) {
    session = null;
    sessionStorage.removeItem(STORAGE_KEYS.SESSION);
    db = { customers: [], auditLogs: [], version: 0, operators: [] };
    showLoginScreen();
    if (msg) showLoginAlert(msg);
    loadPublicInfo();
}

function logoutUser() {
    if (session) api('logout').catch(() => { /* abaikan */ });
    session = null;
    sessionStorage.removeItem(STORAGE_KEYS.SESSION);
    db = { customers: [], auditLogs: [], version: 0, operators: [] };
    showLoginScreen();
    showLoginAlert('');
    loadPublicInfo();
}

function applyRolePermissions() {
    const isAdmin = session && session.role === 'ADMIN_UTAMA';
    const pill = $('activeSessionBadge');
    const label = $('activeSessionLabel');

    if (isAdmin) {
        pill.className = 'session-pill admin';
        label.textContent = `Admin Utama • ${session.actorName} (${session.method})`;
    } else {
        const cust = getActiveCustomer();
        pill.className = 'session-pill customer';
        label.textContent = `Nasabah • ${cust ? cust.fullName : session.actorName} (Lihat Saja)`;
    }

    ['adminPortfolioBar', 'btnNavManageCustomers', 'btnNavSecurity', 'btnAddCr', 'btnAddDb', 'btnRecalc', 'btnBackupJson']
        .forEach((id) => $(id).classList.toggle('hidden', !isAdmin));
}

function ensureAdmin() {
    if (!session || session.role !== 'ADMIN_UTAMA') {
        toast('Akses khusus Admin Utama.');
        return false;
    }
    return true;
}

/* =========================================================================
   PERHITUNGAN SALDO
========================================================================= */
function getActiveCustomer() {
    if (session && session.role === 'NASABAH') {
        return db.customers.find((c) => c.id === session.lockedCustomerId) || db.customers[0];
    }
    return db.customers.find((c) => c.id === selectedCustomerId) || db.customers[0];
}

function computeCustomerStats(cust) {
    let runningSystem = Number(cust.auditBaseStart) || 0;
    let lastRecorded = 0;
    let totalCr = 0;
    let totalDb = 0;
    let countCr = 0;
    let countDb = 0;

    const enrichedRows = cust.transactions.map((tx, idx) => {
        const amt = Number(tx.amount) || 0;
        if (tx.flow === 'CR') {
            runningSystem += amt;
            totalCr += amt;
            countCr++;
        } else {
            runningSystem -= amt;
            totalDb += amt;
            countDb++;
        }

        if (tx.recordedBalance !== null && tx.recordedBalance !== undefined && tx.recordedBalance !== '') {
            lastRecorded = Number(tx.recordedBalance);
        } else {
            lastRecorded = runningSystem;
        }

        const prevRecorded = idx > 0 ? cust.transactions[idx - 1].recordedBalance : null;
        const isUnpostedCr = tx.flow === 'CR' && idx > 0 && prevRecorded !== null && Number(tx.recordedBalance) === Number(prevRecorded);

        return {
            ...tx,
            rowNum: idx + 1,
            refNumber: `UB-${String(cust.accountNumber).replace(/\s+/g, '').slice(-4)}-${String(tx.id).padStart(3, '0')}`,
            systemBalance: runningSystem,
            effectiveRecorded: lastRecorded,
            isUnpostedCr
        };
    });

    const last = enrichedRows.length > 0 ? enrichedRows[enrichedRows.length - 1] : null;
    return {
        enrichedRows,
        totalCr,
        totalDb,
        countCr,
        countDb,
        finalRecorded: last ? last.effectiveRecorded : 0,
        finalSystem: last ? last.systemBalance : 0
    };
}

function balanceBefore(cust, txs, index) {
    if (index <= 0) return Number(cust.auditBaseStart) || 0;
    const rows = computeCustomerStats({ ...cust, transactions: txs }).enrichedRows;
    return rows[index - 1].effectiveRecorded;
}

/** Menghitung ulang kolom "Sisa" mulai baris startIndex sampai akhir (pada salinan txs). */
function cascadeBalances(cust, txs, startIndex) {
    if (startIndex >= txs.length) return;
    let running = balanceBefore(cust, txs, startIndex);
    for (let i = startIndex; i < txs.length; i++) {
        const amt = Number(txs[i].amount) || 0;
        running += txs[i].flow === 'CR' ? amt : -amt;
        txs[i].recordedBalance = running;
    }
}

function makeStamp() {
    return { actorName: session.actorName, method: session.method, time: getWIBTimestamp() };
}

function aud(actionType, cust, detail) {
    return { actionType, customerId: cust ? cust.id : '', customerName: cust ? cust.bookTitle : '', detail };
}

function saveTxs(cust, txs, auditEntries, okMsg) {
    return runWrite('saveTransactions', {
        customerId: cust.id,
        baseRev: cust.rev,
        transactions: txs,
        audit: auditEntries
    }, okMsg);
}

/* =========================================================================
   TAMPILAN DASHBOARD
========================================================================= */
function renderAdminPortfolioHeader() {
    if (!session || session.role !== 'ADMIN_UTAMA') return;
    const sel = $('customerSwitcherSelect');
    sel.innerHTML = '';

    let consolidated = 0;
    db.customers.forEach((c) => {
        const st = computeCustomerStats(c);
        consolidated += st.finalRecorded;
        const opt = document.createElement('option');
        opt.value = c.id;
        opt.textContent = `${c.bookTitle} (${c.accountNumber}) — ${formatRupiah(st.finalRecorded, false)}`;
        sel.appendChild(opt);
    });

    sel.value = selectedCustomerId;
    $('totalCustCount').textContent = db.customers.length;
    $('consolidatedTotalDisplay').textContent = formatRupiah(consolidated);
}

function switchActiveCustomer(custId) {
    selectedCustomerId = custId;
    renderDashboard();
    const c = getActiveCustomer();
    if (c) toast(`Beralih ke rekening: ${c.bookTitle}`);
}

function setCalcMode(mode) {
    calcMode = mode;
    $('segOriginalBtn').classList.toggle('active', mode === 'original');
    $('segAuditBtn').classList.toggle('active', mode === 'audit');
    renderDashboard();
}

function toggleBalanceMask() {
    isBalanceMasked = !isBalanceMasked;
    $('btnToggleMask').textContent = isBalanceMasked ? 'Tampilkan Saldo' : 'Sembunyikan Saldo';
    renderDashboard();
}

function copyCurrentAccount() {
    const c = getActiveCustomer();
    if (!c) return;
    copyString(String(c.accountNumber).replace(/\s+/g, ''), `Nomor rekening ${c.accountNumber} disalin!`);
}

function renderDashboard() {
    const cust = getActiveCustomer();
    if (!cust) return;
    renderAdminPortfolioHeader();
    const stats = computeCustomerStats(cust);
    const isAdmin = session && session.role === 'ADMIN_UTAMA';

    $('vcBookTitle').textContent = `UNTALXUNTUL BANK • ${cust.bookTitle.toUpperCase()}`;
    $('vcAccountNumber').textContent = cust.accountNumber;
    $('vcCustomerOwner').textContent = cust.fullName;
    $('vcTxCountBadge').textContent = `AKTIF • ${cust.transactions.length} Mutasi`;

    const activeFinalBal = calcMode === 'original' ? stats.finalRecorded : stats.finalSystem;
    $('vcBalanceAmount').textContent = formatRupiah(activeFinalBal);
    $('vcBalanceCaption').textContent = calcMode === 'original'
        ? 'Sisa Saldo Akhir (Catatan Buku Asli)'
        : 'Sisa Saldo Akhir (Audit Kalkulasi Sistem)';

    $('printCustomerLine').textContent = `Nasabah: ${cust.fullName} | Buku: ${cust.bookTitle} | No. Rek: ${cust.accountNumber}`;
    $('printTimestampLine').textContent = `Dicetak oleh ${session ? session.actorName : '-'} pada ${getWIBTimestamp()}`;

    $('kpiCrTotal').textContent = formatRupiah(stats.totalCr);
    $('kpiCrCount').textContent = `${stats.countCr} transaksi setoran`;
    $('kpiDbTotal').textContent = formatRupiah(stats.totalDb);
    $('kpiDbCount').textContent = `${stats.countDb} transaksi penarikan`;

    const diff = stats.finalSystem - stats.finalRecorded;
    $('kpiAuditDiff').textContent = formatRupiah(diff);
    $('kpiAuditHint').textContent = diff === 0
        ? 'Sinkron 100% dengan kalkulasi sistem'
        : 'Setoran CR buku asli yang belum menambah sisa';

    $('calcModeDesc').textContent = calcMode === 'original'
        ? `Menampilkan kolom Sisa sesuai buku catatan asli (Akhir: ${formatRupiah(stats.finalRecorded, false)}).`
        : `Menampilkan kalkulasi matematis otomatis (Akhir: ${formatRupiah(stats.finalSystem, false)}).`;

    $('chartPanelTitle').textContent = `Grafik Pergerakan Saldo — ${cust.bookTitle}`;
    $('ledgerPanelTitle').textContent = `Mutasi Rekening Koran — ${cust.bookTitle}`;
    $('colBalanceTitle').textContent = calcMode === 'original' ? 'Sisa Saldo' : 'Saldo Sistem';

    if (!isAdmin) {
        const lbl = $('activeSessionLabel');
        if (lbl) lbl.textContent = `Nasabah • ${cust.fullName} (Lihat Saja)`;
    }

    renderSVGChart(stats.enrichedRows);
    renderLedgerTable(cust, stats.enrichedRows, isAdmin);
    renderAuditLog();
}

function renderSVGChart(rows) {
    const container = $('svgChartContainer');
    if (!rows || rows.length === 0) {
        container.innerHTML = '<div style="padding:18px; text-align:center; color:#64748b; font-size:12.5px;">Belum ada data transaksi untuk ditampilkan di grafik.</div>';
        return;
    }

    const points = rows.map((r) => ({
        label: r.displayDate,
        val: calcMode === 'original' ? r.effectiveRecorded : r.systemBalance
    }));

    const width = 960;
    const height = 175;
    const padLeft = 72;
    const padRight = 22;
    const padTop = 18;
    const padBottom = 28;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    const vals = points.map((p) => p.val);
    const minVal = Math.min(...vals);
    const maxVal = Math.max(...vals);
    const span = maxVal - minVal || 1000000;

    const coords = points.map((p, i) => {
        const x = padLeft + (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
        const y = padTop + plotH - ((p.val - minVal) / span) * plotH;
        return { x, y, ...p };
    });

    const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
    const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${padTop + plotH} L ${coords[0].x.toFixed(1)} ${padTop + plotH} Z`;

    const strokeColor = calcMode === 'original' ? '#0f294a' : '#059669';
    const fillColor = calcMode === 'original' ? 'rgba(15, 41, 74, 0.12)' : 'rgba(16, 185, 129, 0.15)';

    const yTicks = [maxVal, minVal + span / 2, minVal];
    const gridHtml = yTicks.map((v) => {
        const y = padTop + plotH - ((v - minVal) / span) * plotH;
        const shortRp = isBalanceMasked ? '•••' : Math.round(v / 1000).toLocaleString('id-ID') + 'k';
        return `
            <line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke="#e2e8f0" stroke-dasharray="4 4"/>
            <text x="${padLeft - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10.5" fill="#64748b" font-family="monospace">${shortRp}</text>
        `;
    }).join('');

    const dotsHtml = coords.map((c, i) => {
        const showLabel = i === 0 || i === coords.length - 1 || i === Math.floor(coords.length / 2);
        return `
            <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="3.6" fill="${strokeColor}" stroke="#ffffff" stroke-width="1.5">
                <title>${esc(c.label)}: ${esc(formatRupiah(c.val))}</title>
            </circle>
            ${showLabel ? `<text x="${c.x.toFixed(1)}" y="${height - 7}" text-anchor="middle" font-size="10" fill="#64748b">${esc(c.label)}</text>` : ''}
        `;
    }).join('');

    container.innerHTML = `
        <svg viewBox="0 0 ${width} ${height}" style="width:100%; height:auto; display:block;">
            ${gridHtml}
            <path d="${areaPath}" fill="${fillColor}"></path>
            <path d="${linePath}" fill="none" stroke="${strokeColor}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></path>
            ${dotsHtml}
        </svg>
    `;
}

function renderLedgerTable(cust, rows, isAdmin) {
    const q = $('txSearchInput').value.trim().toLowerCase();
    const flowF = $('txFlowFilter').value;

    const filtered = rows.filter((r) => {
        if (flowF !== 'ALL' && r.flow !== flowF) return false;
        if (q) {
            const hay = `${r.displayDate} ${r.desc} ${r.refNumber} ${r.updatedBy ? r.updatedBy.actorName : ''}`.toLowerCase();
            if (!hay.includes(q)) return false;
        }
        return true;
    });

    const tbody = $('ledgerTableBody');
    tbody.innerHTML = '';

    if (filtered.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" class="center" style="padding:20px; color:#64748b;">Tidak ada transaksi yang cocok dengan pencarian.</td></tr>';
        return;
    }

    filtered.forEach((item) => {
        const tr = document.createElement('tr');
        tr.onclick = (e) => {
            if (e.target.closest('button')) return;
            openReceiptModal(cust, item);
        };

        const txId = Number(item.id);
        const crCell = item.flow === 'CR' ? `<span class="cr-val mono">+${esc(formatRupiah(item.amount))}</span>` : '<span style="color:#cbd5e1;">-</span>';
        const dbCell = item.flow === 'DB' ? `<span class="db-val mono">-${esc(formatRupiah(item.amount))}</span>` : '<span style="color:#cbd5e1;">-</span>';

        let balCell = '';
        if (calcMode === 'original') {
            balCell = `<span class="mono" style="font-weight:800;">${esc(formatRupiah(item.effectiveRecorded))}</span>`;
            if (item.isUnpostedCr) {
                balCell += '<span class="discrepancy-note">Sisa buku tetap (belum ditambah)</span>';
            }
        } else {
            balCell = `<span class="mono" style="font-weight:800; color:var(--emerald-600);">${esc(formatRupiah(item.systemBalance))}</span>`;
        }

        const stampHtml = item.updatedBy
            ? `<div class="audit-chip">Diperbarui: ${esc(item.updatedBy.actorName)} (${esc(item.updatedBy.method)}) • ${esc(item.updatedBy.time)}</div>`
            : '';

        const realIndex = cust.transactions.findIndex((t) => t.id === item.id);
        const actionsHtml = isAdmin ? `
            <div class="tbl-actions">
                <button type="button" class="mini-btn" onclick="openReceiptById(${txId})" title="Bukti Resi">Resi</button>
                <button type="button" class="mini-btn" ${realIndex <= 0 ? 'disabled' : ''} onclick="moveTransaction(${txId}, -1)" title="Naik">↑</button>
                <button type="button" class="mini-btn" ${realIndex >= cust.transactions.length - 1 ? 'disabled' : ''} onclick="moveTransaction(${txId}, 1)" title="Turun">↓</button>
                <button type="button" class="mini-btn edit" onclick="openEditTransactionModal(${txId})">Edit</button>
                <button type="button" class="mini-btn del" onclick="deleteTransaction(${txId})">Hapus</button>
            </div>
        ` : `
            <button type="button" class="mini-btn" onclick="openReceiptById(${txId})">Resi Digital</button>
        `;

        tr.innerHTML = `
            <td class="col-no mono" style="color:#64748b; font-weight:700;">${item.rowNum}</td>
            <td class="col-date" style="white-space:nowrap; font-weight:600;">${esc(item.displayDate)}</td>
            <td class="col-desc">
                <div class="tx-title">${esc(item.desc)}</div>
                <div class="tx-meta mono">${esc(item.refNumber)}</div>
                ${stampHtml}
            </td>
            <td class="col-cr ${item.flow !== 'CR' ? 'col-empty-flow' : ''} right">${crCell}</td>
            <td class="col-db ${item.flow !== 'DB' ? 'col-empty-flow' : ''} right">${dbCell}</td>
            <td class="col-bal right" style="background:var(--slate-50);">Sisa: ${balCell}</td>
            <td class="col-act center no-print">${actionsHtml}</td>
        `;
        tbody.appendChild(tr);
    });
}

function renderAuditLog() {
    const isAdmin = session && session.role === 'ADMIN_UTAMA';
    const filterSel = $('auditCustomerFilter');
    const currentFilter = filterSel.value;

    if (isAdmin) {
        filterSel.classList.remove('hidden');
        filterSel.innerHTML = '<option value="ALL">Semua Rekening Nasabah</option>';
        db.customers.forEach((c) => {
            const opt = document.createElement('option');
            opt.value = c.id;
            opt.textContent = c.bookTitle;
            filterSel.appendChild(opt);
        });
        if ([...filterSel.options].some((o) => o.value === currentFilter)) filterSel.value = currentFilter;
    } else {
        filterSel.classList.add('hidden');
    }

    const q = $('auditSearchInput').value.trim().toLowerCase();
    const logs = db.auditLogs.filter((log) => {
        if (isAdmin && filterSel.value !== 'ALL' && log.customerId !== filterSel.value) return false;
        if (q) {
            const hay = `${log.actorName} ${log.method} ${log.customerName} ${log.actionType} ${log.detail}`.toLowerCase();
            if (!hay.includes(q)) return false;
        }
        return true;
    });

    const tbody = $('auditTableBody');
    tbody.innerHTML = '';

    if (logs.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="center" style="padding:20px; color:#64748b;">Belum ada riwayat aktivitas audit yang tercatat.</td></tr>';
        return;
    }

    const badgeMap = { LOGIN: 'log-login', TAMBAH: 'log-add', EDIT: 'log-edit', HAPUS: 'log-delete', NASABAH: 'log-customer', CLOUD: 'log-cloud' };

    logs.forEach((l) => {
        const badgeClass = badgeMap[l.actionType] || 'log-system';
        const tr = document.createElement('tr');
        tr.style.cursor = 'default';
        tr.innerHTML = `
            <td class="mono" style="white-space:nowrap; font-size:11px;">${esc(l.time)}</td>
            <td style="font-weight:800; color:var(--navy-900);">${esc(l.actorName)}</td>
            <td class="mono" style="font-size:11px; color:var(--slate-600);">${esc(l.method)}</td>
            <td style="font-weight:700; color:var(--slate-700);">${esc(l.customerName)}</td>
            <td><span class="log-badge ${badgeClass}">${esc(l.actionType)}</span></td>
            <td style="font-size:12px; color:var(--slate-700);">${esc(l.detail)}</td>
        `;
        tbody.appendChild(tr);
    });
}

/* =========================================================================
   TRANSAKSI (HANYA ADMIN UTAMA)
========================================================================= */
function syncDisplayDateFromIso() {
    const iso = $('txIsoDate').value;
    if (!iso) return;
    $('txDisplayDateInput').value = displayDateFromIso(iso);
}

function openTransactionModal(defaultFlow = 'CR') {
    if (!ensureAdmin()) return;
    const cust = getActiveCustomer();
    $('txModalHeader').textContent = `Tambah Mutasi — ${cust.bookTitle}`;
    $('txEditId').value = '';
    $('txFlowSelect').value = defaultFlow;
    $('txIsoDate').value = todayIsoWIB();
    syncDisplayDateFromIso();
    $('txInsertPosGroup').classList.remove('hidden');
    $('txInsertPosSelect').value = 'END';
    $('txDescInput').value = '';
    $('txAmountInput').value = '';
    $('txRecordedInput').value = '';
    $('txCascadeCheck').checked = true;
    $('txModal').classList.remove('hidden');
}

function openEditTransactionModal(txId) {
    if (!ensureAdmin()) return;
    const cust = getActiveCustomer();
    const tx = cust.transactions.find((t) => t.id === txId);
    if (!tx) return;

    $('txModalHeader').textContent = `Edit Mutasi — ${cust.bookTitle}`;
    $('txEditId').value = tx.id;
    $('txFlowSelect').value = tx.flow;
    $('txIsoDate').value = tx.date;
    $('txDisplayDateInput').value = tx.displayDate;
    $('txInsertPosGroup').classList.add('hidden');
    $('txDescInput').value = tx.desc;
    $('txAmountInput').value = tx.amount;
    $('txRecordedInput').value = tx.recordedBalance !== null ? tx.recordedBalance : '';
    $('txCascadeCheck').checked = false;
    $('txModal').classList.remove('hidden');
}

async function saveTransactionForm(e) {
    e.preventDefault();
    if (!ensureAdmin()) return;

    const cust = getActiveCustomer();
    const editId = $('txEditId').value;
    const flow = $('txFlowSelect').value;
    const date = $('txIsoDate').value;
    const displayDate = $('txDisplayDateInput').value.trim();
    const insertPos = $('txInsertPosSelect').value;
    const desc = $('txDescInput').value.trim();
    const amount = Number($('txAmountInput').value);
    const rawRec = $('txRecordedInput').value;
    const manualRec = rawRec !== '' ? Number(rawRec) : null;
    const cascade = $('txCascadeCheck').checked;

    if (!desc || !displayDate || !date) {
        toast('Tanggal dan keterangan wajib diisi.');
        return;
    }
    if (!isFinite(amount) || amount < 0) {
        toast('Nominal tidak valid.');
        return;
    }

    const txs = clone(cust.transactions);
    const stamp = makeStamp();
    let auditEntry;

    if (editId) {
        const idx = txs.findIndex((t) => t.id === Number(editId));
        if (idx === -1) {
            toast('Mutasi tidak ditemukan (mungkin sudah dihapus).');
            return;
        }
        const prev = { ...txs[idx] };
        txs[idx] = { ...prev, date, displayDate, desc, flow, amount, updatedBy: stamp };

        if (manualRec !== null) {
            txs[idx].recordedBalance = manualRec;
            if (cascade) cascadeBalances(cust, txs, idx + 1);
        } else if (cascade) {
            cascadeBalances(cust, txs, idx);
        }

        auditEntry = aud('EDIT', cust,
            `Mengedit "${prev.desc}" (${prev.flow} ${formatRupiah(prev.amount, false)}) → "${desc}" (${flow} ${formatRupiah(amount, false)}).`);
    } else {
        const newId = Math.max(0, ...txs.map((t) => t.id)) + 1;
        const pos = insertPos === 'START' ? 0 : txs.length;
        const base = balanceBefore(cust, txs, pos);
        const rec = manualRec !== null ? manualRec : base + (flow === 'CR' ? amount : -amount);

        txs.splice(pos, 0, {
            id: newId, date, displayDate, desc, flow, amount, recordedBalance: rec, updatedBy: stamp
        });
        if (cascade) cascadeBalances(cust, txs, pos + 1);

        auditEntry = aud('TAMBAH', cust,
            `Menambah ${flow === 'CR' ? 'Setoran (CR)' : 'Penarikan (DB)'} "${desc}" sebesar ${formatRupiah(amount, false)} pada ${displayDate}.`);
    }

    const r = await saveTxs(cust, txs, [auditEntry], editId ? `Mutasi diperbarui oleh ${session.actorName}.` : `Transaksi baru ditambahkan oleh ${session.actorName}.`);
    if (r) closeModal('txModal');
}

async function deleteTransaction(txId) {
    if (!ensureAdmin()) return;
    const cust = getActiveCustomer();
    const txs = clone(cust.transactions);
    const idx = txs.findIndex((t) => t.id === txId);
    if (idx === -1) return;

    const target = txs[idx];
    const ok = confirm(
        `Hapus mutasi "${target.desc}" (${target.displayDate}, ${target.flow} ${formatRupiah(target.amount, false)})?\n\n` +
        'Sisa saldo pada baris sesudahnya akan dihitung ulang otomatis. Tindakan ini dicatat di jejak audit.'
    );
    if (!ok) return;

    txs.splice(idx, 1);
    cascadeBalances(cust, txs, idx);

    await saveTxs(cust, txs, [aud('HAPUS', cust,
        `Menghapus mutasi "${target.desc}" (${target.displayDate}, ${target.flow} ${formatRupiah(target.amount, false)}).`)],
        `Mutasi "${target.desc}" telah dihapus.`);
}

async function moveTransaction(txId, direction) {
    if (!ensureAdmin()) return;
    const cust = getActiveCustomer();
    const txs = clone(cust.transactions);
    const idx = txs.findIndex((t) => t.id === txId);
    const to = idx + direction;
    if (idx < 0 || to < 0 || to >= txs.length) return;

    const item = txs[idx];
    item.updatedBy = makeStamp();
    txs[idx] = txs[to];
    txs[to] = item;

    await saveTxs(cust, txs, [aud('EDIT', cust, `Menggeser urutan transaksi "${item.desc}" (${item.displayDate}).`)]);
}

async function recalculateCustomerBalances() {
    if (!ensureAdmin()) return;
    const cust = getActiveCustomer();
    const ok = confirm(
        `Rekalkulasi akan MENIMPA seluruh kolom "Sisa" pada ${cust.bookTitle} dengan hitungan matematis murni dari awal.\n\n` +
        'Angka catatan buku asli yang berbeda akan hilang. Lanjutkan?'
    );
    if (!ok) return;

    const txs = clone(cust.transactions);
    cascadeBalances(cust, txs, 0);
    await saveTxs(cust, txs, [aud('SISTEM', cust, `Menjalankan rekalkulasi saldo berurutan penuh pada ${cust.bookTitle}.`)],
        'Sisa saldo berhasil direkalkulasi!');
}

/* =========================================================================
   NASABAH (HANYA ADMIN UTAMA)
========================================================================= */
function generateAccountNumber() {
    const r1 = Math.floor(1000 + Math.random() * 9000);
    const r2 = Math.floor(1000 + Math.random() * 9000);
    return `8802 ${r1} ${r2}`;
}

function openAddCustomerModal() {
    if (!ensureAdmin()) return;
    $('custFormTitle').textContent = '+ Tambah Nasabah Baru';
    $('custEditId').value = '';
    $('custFullNameInput').value = '';
    $('custBookTitleInput').value = '';
    $('custAccountNumInput').value = generateAccountNumber();
    $('custInitialBalanceGroup').classList.remove('hidden');
    $('custInitialBalInput').value = '0';
    $('custUserIdInput').value = '';
    $('custPasswordInput').value = '';
    $('custPasswordInput').required = true;
    $('custPasswordHint').textContent = 'Wajib diisi untuk nasabah baru (minimal 6 karakter).';
    $('customerFormModal').classList.remove('hidden');
}

function openEditCustomerModal(custId) {
    if (!ensureAdmin()) return;
    const c = db.customers.find((x) => x.id === custId);
    if (!c) return;
    $('custFormTitle').textContent = `Edit Nasabah — ${c.fullName}`;
    $('custEditId').value = c.id;
    $('custFullNameInput').value = c.fullName;
    $('custBookTitleInput').value = c.bookTitle;
    $('custAccountNumInput').value = c.accountNumber;
    $('custInitialBalanceGroup').classList.add('hidden');
    $('custUserIdInput').value = c.userId;
    $('custPasswordInput').value = '';
    $('custPasswordInput').required = false;
    $('custPasswordHint').textContent = 'Kosongkan jika password tidak ingin diganti.';
    $('customerFormModal').classList.remove('hidden');
}

async function saveCustomerForm(e) {
    e.preventDefault();
    if (!ensureAdmin()) return;

    const editId = $('custEditId').value;
    const fullName = $('custFullNameInput').value.trim();
    const bookTitle = $('custBookTitleInput').value.trim();
    const accountNumber = $('custAccountNumInput').value.trim();
    const userId = $('custUserIdInput').value.trim().toLowerCase();
    const password = $('custPasswordInput').value;

    if (password && password.length < 6) {
        toast('Password minimal 6 karakter.');
        return;
    }

    const payload = {
        customer: { id: editId, fullName, bookTitle, accountNumber, userId, password }
    };

    if (editId) {
        payload.audit = [aud('NASABAH', { id: editId, bookTitle },
            `Memperbarui profil nasabah "${fullName}" (${accountNumber})${password ? ' dan mengganti password' : ''}.`)];
    } else {
        const initBal = Number($('custInitialBalInput').value) || 0;
        const txs = [];
        if (initBal > 0) {
            txs.push({
                id: 1,
                date: todayIsoWIB(),
                displayDate: displayDateFromIso(todayIsoWIB()),
                desc: 'Setoran Pembukaan Rekening',
                flow: 'CR',
                amount: initBal,
                recordedBalance: initBal,
                updatedBy: makeStamp()
            });
        }
        payload.transactions = txs;
        payload.audit = [aud('NASABAH', { id: '', bookTitle },
            `Mendaftarkan nasabah baru "${fullName}" (No. Rek: ${accountNumber}, User ID: ${userId}, Saldo Awal: ${formatRupiah(initBal, false)}).`)];
    }

    const r = await runWrite('saveCustomer', payload,
        editId ? `Data nasabah "${fullName}" diperbarui.` : `Nasabah "${fullName}" berhasil ditambahkan!`);
    if (r) {
        if (!editId && r.customerId) {
            selectedCustomerId = r.customerId;
            renderDashboard();
        }
        closeModal('customerFormModal');
    }
}

async function deleteCustomerAccount(custId) {
    if (!ensureAdmin()) return;
    const c = db.customers.find((x) => x.id === custId);
    if (!c) return;
    if (c.isDefault) {
        toast('Rekening utama default tidak dapat dihapus.');
        return;
    }
    const ok = confirm(`Hapus nasabah "${c.fullName}" (${c.accountNumber}) beserta SEMUA mutasinya?\n\nTindakan ini tidak dapat dibatalkan.`);
    if (!ok) return;

    const r = await runWrite('deleteCustomer', {
        customerId: custId,
        audit: [aud('NASABAH', c, `Menghapus rekening nasabah "${c.fullName}" (${c.accountNumber}).`)]
    }, `Nasabah "${c.fullName}" dihapus.`);
    if (r) openManageCustomersModal();
}

function openManageCustomersModal() {
    if (!ensureAdmin()) return;
    let consolidated = 0;
    const listBox = $('customersListContainer');
    listBox.innerHTML = '';

    db.customers.forEach((c) => {
        const st = computeCustomerStats(c);
        consolidated += st.finalRecorded;
        const isSelected = c.id === selectedCustomerId;

        const card = document.createElement('div');
        card.className = `cust-item-card ${isSelected ? 'active-cust' : ''}`;
        card.innerHTML = `
            <div>
                <div style="font-weight:800; font-size:13.5px; color:var(--navy-900);">
                    ${esc(c.fullName)} <span style="font-size:11px; color:var(--slate-500);">(${esc(c.bookTitle)})</span>
                    ${c.isDefault ? '<span style="background:#fef3c7; color:#b45309; font-size:10px; padding:2px 6px; border-radius:6px; margin-left:4px;">UTAMA</span>' : ''}
                </div>
                <div class="mono" style="font-size:11px; color:var(--slate-600); margin-top:2px;">
                    No. Rek: <strong>${esc(c.accountNumber)}</strong> • User ID: <strong>${esc(c.userId)}</strong>
                </div>
                <div class="mono" style="font-size:12px; font-weight:800; color:var(--emerald-600); margin-top:3px;">
                    Saldo: ${esc(formatRupiah(st.finalRecorded, false))} (${c.transactions.length} mutasi)
                </div>
            </div>
            <div style="display:flex; gap:5px; flex-wrap:wrap;">
                <button type="button" class="mini-btn" data-act="open">Buka Buku</button>
                <button type="button" class="mini-btn edit" data-act="edit">Edit / Reset Password</button>
                ${!c.isDefault ? '<button type="button" class="mini-btn del" data-act="del">Hapus</button>' : ''}
            </div>
        `;
        card.querySelector('[data-act="open"]').onclick = () => { switchActiveCustomer(c.id); closeModal('manageCustomersModal'); };
        card.querySelector('[data-act="edit"]').onclick = () => { closeModal('manageCustomersModal'); openEditCustomerModal(c.id); };
        const delBtn = card.querySelector('[data-act="del"]');
        if (delBtn) delBtn.onclick = () => deleteCustomerAccount(c.id);
        listBox.appendChild(card);
    });

    $('modalConsolidatedTotal').textContent = formatRupiah(consolidated);
    $('manageCustomersModal').classList.remove('hidden');
}

/* =========================================================================
   BUKTI TRANSAKSI DIGITAL
========================================================================= */
function openReceiptById(txId) {
    const cust = getActiveCustomer();
    const row = computeCustomerStats(cust).enrichedRows.find((r) => r.id === txId);
    if (row) openReceiptModal(cust, row);
}

function openReceiptModal(cust, row) {
    $('rcpNominal').textContent = formatRupiah(row.amount, false);
    $('rcpFlowText').textContent = row.flow === 'CR' ? 'Setoran Dana Masuk (CR)' : 'Penarikan Dana Keluar (DB)';
    $('rcpRefId').textContent = row.refNumber;
    $('rcpCustInfo').textContent = `${cust.fullName} (${cust.accountNumber})`;
    $('rcpDateText').textContent = row.displayDate;
    $('rcpDescText').textContent = row.desc;
    $('rcpBalText').textContent = formatRupiah(row.effectiveRecorded, false);

    const auditStr = row.updatedBy
        ? `${row.updatedBy.actorName} (${row.updatedBy.method}) • ${row.updatedBy.time}`
        : 'Catatan Buku Kas Asli 2026';
    $('rcpAuditText').textContent = auditStr;

    currentReceiptCopy = [
        '=== UNTALXUNTUL BANK — BUKTI TRANSAKSI DIGITAL ===',
        `No. Referensi : ${row.refNumber}`,
        `Nasabah       : ${cust.fullName} (${cust.accountNumber})`,
        `Tanggal       : ${row.displayDate}`,
        `Keterangan    : ${row.desc}`,
        `Jenis Mutasi  : ${row.flow === 'CR' ? 'Dana Masuk (CR)' : 'Dana Keluar (DB)'}`,
        `Nominal       : ${formatRupiah(row.amount, false)}`,
        `Sisa Saldo    : ${formatRupiah(row.effectiveRecorded, false)}`,
        `Verifikasi    : ${auditStr}`
    ].join('\n');

    $('receiptModal').classList.remove('hidden');
}

function copyReceiptToClipboard() {
    copyString(currentReceiptCopy, 'Bukti transaksi digital berhasil disalin!');
}

/* =========================================================================
   KEAMANAN & OPERATOR
========================================================================= */
function openSecurityModal() {
    if (!ensureAdmin()) return;
    renderOperatorChips();
    $('secPinInput').value = '';
    $('secAltPinInput').value = '';
    $('secAdminPassInput').value = '';
    $('newOperatorField').value = '';
    $('securityModal').classList.remove('hidden');
}

function renderOperatorChips() {
    const box = $('operatorChipList');
    box.innerHTML = '';
    (db.operators || []).forEach((op, idx) => {
        const span = document.createElement('span');
        span.style.cssText = 'display:inline-flex; align-items:center; gap:6px; background:var(--slate-100); border:1px solid var(--slate-300); padding:4px 9px; border-radius:999px; font-size:11.5px; font-weight:700;';
        span.appendChild(document.createTextNode(op));
        if (idx > 0) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = '✕';
            btn.style.cssText = 'border:none; background:none; color:var(--rose-600); font-weight:900; cursor:pointer;';
            btn.onclick = () => removeOperatorOption(idx);
            span.appendChild(btn);
        }
        box.appendChild(span);
    });
}

async function addOperatorOption() {
    if (!ensureAdmin()) return;
    const inp = $('newOperatorField');
    const name = inp.value.trim();
    if (!name) return;
    const list = [...(db.operators || [])];
    if (list.some((o) => o.toLowerCase() === name.toLowerCase())) {
        toast('Nama operator sudah ada.');
        return;
    }
    list.push(name);
    const r = await runWrite('saveSecurity', { operators: list }, `Operator "${name}" ditambahkan.`);
    if (r) {
        inp.value = '';
        renderOperatorChips();
    }
}

async function removeOperatorOption(idx) {
    if (!ensureAdmin() || idx <= 0) return;
    const list = [...(db.operators || [])];
    const removed = list[idx];
    list.splice(idx, 1);
    const r = await runWrite('saveSecurity', { operators: list }, `Operator "${removed}" dihapus.`);
    if (r) renderOperatorChips();
}

async function saveSecuritySettings(e) {
    e.preventDefault();
    if (!ensureAdmin()) return;

    const p1 = $('secPinInput').value.trim();
    const p2 = $('secAltPinInput').value.trim();
    const pwd = $('secAdminPassInput').value;

    if (!p1 && !p2 && !pwd) {
        toast('Tidak ada yang diubah. Isi minimal satu kolom.');
        return;
    }
    if ((p1 && !/^\d{6}$/.test(p1)) || (p2 && !/^\d{6}$/.test(p2))) {
        toast('PIN harus berupa 6 digit angka.');
        return;
    }
    if (pwd && pwd.length < 6) {
        toast('Password Admin minimal 6 karakter.');
        return;
    }

    const r = await runWrite('saveSecurity', { primaryPin: p1, secondaryPin: p2, adminPassword: pwd },
        'Pengaturan keamanan berhasil diperbarui!');
    if (r) closeModal('securityModal');
}

/* =========================================================================
   EKSPOR (CSV & JSON)
========================================================================= */
function triggerDownload(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

/** Mencegah "CSV injection" saat dibuka di Excel/Sheets. */
function csvCell(v) {
    let s = String(v === null || v === undefined ? '' : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
}

function exportCustomerCSV() {
    const cust = getActiveCustomer();
    const stats = computeCustomerStats(cust);
    const lines = ['No,Tanggal,Keterangan,Masuk_CR,Keluar_DB,Sisa_Buku,Saldo_Sistem,Stempel_Operator'];

    stats.enrichedRows.forEach((r) => {
        const op = r.updatedBy ? `${r.updatedBy.actorName} (${r.updatedBy.time})` : 'Catatan Asli 2026';
        lines.push([
            r.rowNum,
            csvCell(r.displayDate),
            csvCell(r.desc),
            r.flow === 'CR' ? r.amount : 0,
            r.flow === 'DB' ? r.amount : 0,
            r.effectiveRecorded,
            r.systemBalance,
            csvCell(op)
        ].join(','));
    });

    const safeName = cust.bookTitle.replace(/[^a-zA-Z0-9]/g, '_');
    triggerDownload('\uFEFF' + lines.join('\n'), `UNTALXUNTUL_BANK_${safeName}.csv`, 'text/csv;charset=utf-8;');
    toast(`CSV ${cust.bookTitle} berhasil diunduh!`);
}

function exportAuditLogCSV() {
    const lines = ['Waktu_WIB,Operator_Pengguna,Role,Metode_Login,Rekening_Nasabah,Aksi,Detail'];
    db.auditLogs.forEach((l) => {
        lines.push([
            csvCell(l.time),
            csvCell(l.actorName),
            csvCell(l.role),
            csvCell(l.method),
            csvCell(l.customerName),
            csvCell(l.actionType),
            csvCell(l.detail)
        ].join(','));
    });
    triggerDownload('\uFEFF' + lines.join('\n'), 'UNTALXUNTUL_BANK_Audit_Trail.csv', 'text/csv;charset=utf-8;');
    toast('File Jejak Audit CSV berhasil diunduh!');
}

function exportFullBackupJSON() {
    if (!ensureAdmin()) return;
    const payload = {
        system: 'UNTALXUNTUL BANK MULTI-CUSTOMER DATABASE',
        exportedAt: getWIBTimestamp(),
        note: 'Password dan PIN tidak disertakan. Cadangan utama ada di Google Sheet (menu File > Riwayat versi).',
        data: { customers: db.customers, auditLogs: db.auditLogs }
    };
    triggerDownload(JSON.stringify(payload, null, 2), 'Backup_UNTALXUNTUL_BANK_Full.json', 'application/json');
    toast('Backup semua nasabah & log audit diunduh!');
}

/* =========================================================================
   BOOTSTRAP
========================================================================= */
window.addEventListener('load', async () => {
    if (!getApiUrl()) {
        $('serverSetupBox').classList.remove('hidden');
        renderOperatorSelect([]);
        return;
    }

    const raw = sessionStorage.getItem(STORAGE_KEYS.SESSION);
    if (raw) {
        try { session = JSON.parse(raw); } catch (e) { session = null; }
    }

    if (session && session.token) {
        const ok = await refreshData(true);
        if (ok && session) {
            showApp();
            return;
        }
        session = null;
        sessionStorage.removeItem(STORAGE_KEYS.SESSION);
    }

    await loadPublicInfo();
});
