import { getSupabaseClient } from "./supabase-client.js";

(async function () {
  "use strict";

  const CLASS_ID = "7A";
  const categoriesByType = {
    in: ["Iuran kas", "Donasi", "Pengembalian dana", "Pemasukan lainnya"],
    out: ["Perlengkapan kelas", "Kegiatan kelas", "Konsumsi", "Transportasi", "Pengeluaran lainnya"]
  };
  const app = document.getElementById("app");
  const pageContent = document.getElementById("page-content");
  const toast = document.getElementById("toast");
  const authControls = document.getElementById("auth-controls");
  const loginDialog = document.getElementById("manager-login-dialog");
  const loginForm = document.getElementById("manager-login-form");
  let activePage = "dashboard";
  let editingStudentId = null;
  let state = { students: [], payments: [], transactions: [], weeklyDues: [] };
  let supabase;
  let currentUser = null;
  let isManager = false;
  let dataRevision = 0;
  let isSaving = false;
  const activeWeek = dateInputValue(weekStart(new Date()));
  let kasMonth = dateInputValue(new Date()).slice(0, 7);
  let kasWeekNumber = Math.min(4, Math.ceil(new Date().getDate() / 7));
  let reportMonth = dateInputValue(new Date()).slice(0, 7);
  let searchTerm = "";
  let transactionFilter = "all";
  let toastTimer;

  function dateInputValue(date) {
    const adjusted = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
    return adjusted.toISOString().slice(0, 10);
  }

  function weekStart(date) {
    const result = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const daysFromMonday = (result.getDay() + 6) % 7;
    result.setDate(result.getDate() - daysFromMonday);
    return result;
  }

  function weekOfMonth(value) {
    return Math.min(4, Math.floor((Number(value.slice(8, 10)) - 1) / 7) + 1);
  }

  function weekRange(month, weekNumber) {
    const parts = month.split("-").map(Number);
    const firstDay = (weekNumber - 1) * 7 + 1;
    const lastDay = new Date(parts[0], parts[1], 0).getDate();
    const finalDay = Math.min(firstDay + 6, lastDay);
    return {
      start: month + "-" + String(firstDay).padStart(2, "0"),
      end: month + "-" + String(finalDay).padStart(2, "0")
    };
  }

  function paymentMonth(payment) {
    return payment.month || payment.date.slice(0, 7);
  }

  function paymentWeekNumber(payment) {
    return Number(payment.weekNumber) || weekOfMonth(payment.date);
  }

  function dueAmountForWeek(month, weekNumber) {
    const setting = state.weeklyDues.find(function (item) {
      return item.month === month && Number(item.weekNumber) === weekNumber;
    });
    if (setting) return Number(setting.amount);
    const existingPayment = state.payments.find(function (payment) {
      return paymentMonth(payment) === month && paymentWeekNumber(payment) === weekNumber;
    });
    return existingPayment ? Number(existingPayment.amount) : null;
  }

  function paymentDateForKasWeek(weekNumber) {
    const today = dateInputValue(new Date());
    const range = weekRange(kasMonth, weekNumber);
    if (today < range.start || today > range.end) return range.start;
    return today;
  }

  function money(amount) {
    return new Intl.NumberFormat("id-ID", {
      style: "currency",
      currency: "IDR",
      maximumFractionDigits: 0
    }).format(Number(amount) || 0);
  }

  function formatDate(value, options) {
    if (!value) return "-";
    return new Intl.DateTimeFormat("id-ID", options || {
      day: "numeric",
      month: "short",
      year: "numeric"
    }).format(new Date(value + "T12:00:00"));
  }

  function monthLabel(value) {
    if (!value) return "";
    const parts = value.split("-");
    return new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric" })
      .format(new Date(Number(parts[0]), Number(parts[1]) - 1, 1));
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (char) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char];
    });
  }

  function makeId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function showToast(message, isError) {
    toast.textContent = message;
    toast.classList.toggle("error", Boolean(isError));
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.classList.remove("show"); }, 3200);
  }

  async function loadClassData() {
    const result = await supabase.from("class_data")
      .select("payload, revision")
      .eq("class_id", CLASS_ID)
      .single();
    if (result.error) throw result.error;
    if (!result.data || !result.data.payload ||
        !Array.isArray(result.data.payload.students) ||
        !Array.isArray(result.data.payload.payments) ||
        !Array.isArray(result.data.payload.transactions)) {
      throw new Error("Format data kelas di Supabase tidak valid.");
    }
    state = result.data.payload;
    if (!Array.isArray(state.weeklyDues)) state.weeklyDues = [];
    dataRevision = Number(result.data.revision);
  }

  async function refreshAuthorization(user) {
    currentUser = user || null;
    isManager = false;
    if (!currentUser) return;
    const result = await supabase.from("class_managers")
      .select("user_id")
      .eq("user_id", currentUser.id)
      .maybeSingle();
    if (result.error) throw result.error;
    isManager = Boolean(result.data);
  }

  function renderAuthControls() {
    if (!authControls) return;
    if (!currentUser) {
      authControls.innerHTML = '<button class="btn btn-secondary btn-small" type="button" data-open-login>Masuk bendahara</button>';
      return;
    }
    const status = '<span class="auth-email">' +
      (isManager ? "Bendahara: " : "Tanpa akses: ") + escapeHtml(currentUser.email || "") + '</span>';
    authControls.innerHTML = status + '<button class="btn btn-secondary btn-small" type="button" data-sign-out>Keluar</button>';
  }

  async function persistState() {
    if (!isManager) {
      showToast("Hanya bendahara terdaftar yang dapat mengubah data.", true);
      return false;
    }
    if (isSaving) return false;
    isSaving = true;
    const controls = Array.from(pageContent.querySelectorAll("button, input, select"));
    const disabledStates = controls.map(function (control) {
      const wasDisabled = control.disabled;
      control.disabled = true;
      return wasDisabled;
    });
    try {
      const result = await supabase.from("class_data")
        .update({
          payload: state,
          revision: dataRevision + 1,
          updated_at: new Date().toISOString()
        })
        .eq("class_id", CLASS_ID)
        .eq("revision", dataRevision)
        .select("revision")
        .maybeSingle();
      if (result.error) {
        showToast("Data gagal disimpan ke Supabase: " + result.error.message, true);
        console.error("Gagal menyimpan data KasKelas:", result.error);
        return false;
      }
      if (!result.data) {
        showToast("Data berubah di sesi lain. Muat ulang halaman sebelum mencoba lagi.", true);
        return false;
      }
      dataRevision = Number(result.data.revision);
      return true;
    } catch (error) {
      showToast("Tidak dapat terhubung ke Supabase. Perubahan belum tersimpan.", true);
      console.error("Gagal menyimpan data KasKelas:", error);
      return false;
    } finally {
      isSaving = false;
      controls.forEach(function (control, index) {
        if (control.isConnected) control.disabled = disabledStates[index];
      });
    }
  }

  function studentName(id) {
    const student = state.students.find(function (item) { return item.id === id; });
    return student ? student.name : "Siswa tidak ditemukan";
  }

  function activeStudents() {
    return state.students.filter(function (student) { return student.active !== false; });
  }

  function totalsFor(transactions) {
    return transactions.reduce(function (totals, transaction) {
      if (transaction.type === "in") totals.income += Number(transaction.amount) || 0;
      if (transaction.type === "out") totals.expense += Number(transaction.amount) || 0;
      return totals;
    }, { income: 0, expense: 0 });
  }

  function transactionsForMonth(value) {
    return state.transactions.filter(function (transaction) {
      return transaction.date.slice(0, 7) === value;
    }).sort(function (a, b) {
      return b.date.localeCompare(a.date);
    });
  }

  function totalsThroughMonth(value) {
    return state.transactions.reduce(function (totals, transaction) {
      if (transaction.date.slice(0, 7) <= value) {
        if (transaction.type === "in") totals.income += Number(transaction.amount) || 0;
        if (transaction.type === "out") totals.expense += Number(transaction.amount) || 0;
      }
      return totals;
    }, { income: 0, expense: 0 });
  }

  function pageTitle() {
    return {
      dashboard: "Dashboard",
      kas: "Kas mingguan",
      transaksi: "Transaksi",
      laporan: "Laporan bulanan",
      siswa: "Data siswa"
    }[activePage];
  }

  function pageHeading(title, description, action) {
    return '<div class="page-heading"><div><div class="eyebrow">KEUANGAN KELAS ' + CLASS_ID + '</div><h1>' +
      title + '</h1><p>' + description + '</p></div>' + (action || "") + '</div>';
  }

  function statCard(label, value, note, icon) {
    return '<article class="stat-card"><div class="stat-top"><span>' + label +
      '</span><span class="stat-icon">' + icon + '</span></div><div class="stat-value">' +
      value + '</div><div class="stat-note">' + note + '</div></article>';
  }

  function renderDashboard() {
    const currentMonth = dateInputValue(new Date()).slice(0, 7);
    const monthPayments = state.payments.filter(function (payment) {
      return payment.date.slice(0, 7) === currentMonth;
    });
    const allTimeTotals = totalsFor(state.transactions);
    const balance = allTimeTotals.income - allTimeTotals.expense;
    const roster = activeStudents();
    const activeStudentIds = new Set(roster.map(function (student) { return student.id; }));
    const currentWeekPayments = state.payments.filter(function (payment) {
      return payment.weekStart === activeWeek && activeStudentIds.has(payment.studentId);
    });
    const paidCount = new Set(currentWeekPayments.map(function (payment) { return payment.studentId; })).size;
    const recent = state.transactions.slice().sort(function (a, b) {
      return b.date.localeCompare(a.date);
    }).slice(0, 5);
    const monthKeys = [];
    const monthTotals = new Map();
    for (let offset = 5; offset >= 0; offset -= 1) {
      const date = new Date();
      date.setDate(1);
      date.setMonth(date.getMonth() - offset);
      const key = dateInputValue(date).slice(0, 7);
      monthKeys.push({ key: key, label: new Intl.DateTimeFormat("id-ID", { month: "short" }).format(date) });
      monthTotals.set(key, { income: 0, expense: 0, expenses: 0 });
    }
    state.transactions.forEach(function (transaction) {
      const totals = monthTotals.get(transaction.date.slice(0, 7));
      if (!totals) return;
      if (transaction.type === "in") totals.income += Number(transaction.amount) || 0;
      if (transaction.type === "out") {
        totals.expense += Number(transaction.amount) || 0;
        totals.expenses += 1;
      }
    });
    const totals = monthTotals.get(currentMonth) || { income: 0, expense: 0, expenses: 0 };
    const bars = monthKeys.map(function (month) {
      const totals = monthTotals.get(month.key);
      return { label: month.label, income: totals.income, expense: totals.expense };
    });
    const maxBar = Math.max.apply(null, bars.map(function (bar) { return Math.max(bar.income, bar.expense); }).concat([1]));
    const chart = bars.map(function (bar) {
      const incomeHeight = Math.max(3, Math.round((bar.income / maxBar) * 100));
      const expenseHeight = Math.max(3, Math.round((bar.expense / maxBar) * 100));
      return '<div class="chart-group"><span class="chart-bar" style="height:' + incomeHeight +
        '%" title="Pemasukan ' + escapeHtml(bar.label) + ': ' + money(bar.income) +
        '"></span><span class="chart-bar expense" style="height:' + expenseHeight +
        '%" title="Pengeluaran ' + escapeHtml(bar.label) + ': ' + money(bar.expense) + '"></span></div>';
    }).join("");
    const cashflowRows = bars.map(function (bar) {
      return '<tr><td>' + escapeHtml(bar.label) + '</td><td class="amount-in">' + money(bar.income) +
        '</td><td class="amount-out">' + money(bar.expense) + '</td></tr>';
    }).join("");
    const recentRows = recent.length ? recent.map(function (transaction) {
      return '<div class="quick-row"><span class="quick-icon ' + (transaction.type === "out" ? "out" : "") +
        '">' + (transaction.type === "out" ? "↗" : "↙") + '</span><div class="quick-info"><strong>' +
        escapeHtml(transaction.description) + '</strong><small>' + formatDate(transaction.date) +
        ' · ' + escapeHtml(transaction.category) + '</small></div><span class="quick-amount ' +
        (transaction.type === "out" ? "amount-out" : "amount-in") + '">' +
        (transaction.type === "out" ? "−" : "+") + money(transaction.amount) + '</span></div>';
    }).join("") : '<div class="empty-state">Belum ada transaksi.</div>';

    return pageHeading("Ringkasan keuangan", "Pantau kas kelas dalam satu tampilan.") +
      '<div class="cards-grid">' +
      statCard("Saldo kas", money(balance), "Dihitung dari seluruh transaksi", "◈") +
      statCard("Pemasukan bulan ini", money(totals.income), monthPayments.length + " pembayaran kas tercatat", "↙") +
      statCard("Pengeluaran bulan ini", money(totals.expense), "Dari " + totals.expenses + " transaksi", "↗") +
      statCard("Kas minggu ini", paidCount + " / " + roster.length + " siswa", money(currentWeekPayments.reduce(function (sum, p) { return sum + Number(p.amount); }, 0)) + " terkumpul", "▤") +
      '</div><div class="dashboard-grid"><section class="panel"><div class="panel-heading"><div><h2>Arus kas</h2><p>Ringkasan enam bulan terakhir</p></div></div>' +
      '<div class="chart-legend"><span class="legend-item"><i class="legend-dot"></i>Pemasukan</span><span class="legend-item"><i class="legend-dot expense"></i>Pengeluaran</span></div>' +
      '<div class="chart-area">' + chart + '</div><div class="chart-labels">' +
      bars.map(function (bar) { return "<span>" + escapeHtml(bar.label) + "</span>"; }).join("") +
      '</div><div class="table-wrap cashflow-table"><table class="cashflow-values"><thead><tr><th>Bulan</th><th>Pemasukan</th><th>Pengeluaran</th></tr></thead><tbody>' +
      cashflowRows + '</tbody></table></div></section><section class="panel"><div class="panel-heading"><div><h2>Transaksi terbaru</h2><p>Aktivitas keuangan kelas</p></div><button class="text-link" type="button" data-page="transaksi">Lihat semua</button></div>' +
      '<div class="quick-list">' + recentRows + '</div></section></div>';
  }

  function renderWeeklyCash() {
    const payments = state.payments.filter(function (payment) { return paymentMonth(payment) === kasMonth; });
    const roster = activeStudents();
    const paymentSlots = new Map();
    payments.forEach(function (payment) {
      const key = payment.studentId + ":" + paymentWeekNumber(payment);
      const slot = paymentSlots.get(key) || { amount: 0, latestDate: payment.date };
      slot.amount += Number(payment.amount) || 0;
      if (payment.date > slot.latestDate) slot.latestDate = payment.date;
      paymentSlots.set(key, slot);
    });
    const collected = payments.reduce(function (sum, payment) { return sum + (Number(payment.amount) || 0); }, 0);
    const paidSlots = roster.reduce(function (count, student) {
      return count + [1, 2, 3, 4].filter(function (weekNumber) {
        return paymentSlots.has(student.id + ":" + weekNumber);
      }).length;
    }, 0);
    const totalSlots = roster.length * 4;
    const weekOptions = [1, 2, 3, 4].map(function (weekNumber) {
      const range = weekRange(kasMonth, weekNumber);
      const firstDay = Number(range.start.slice(8, 10));
      const lastDay = Number(range.end.slice(8, 10));
      return '<option value="' + weekNumber + '"' + (kasWeekNumber === weekNumber ? " selected" : "") +
        '>Minggu ' + weekNumber + ' (' + firstDay + '–' + lastDay + ')</option>';
    }).join("");
    const weekHeaders = [1, 2, 3, 4].map(function (weekNumber) {
      const range = weekRange(kasMonth, weekNumber);
      const firstDay = Number(range.start.slice(8, 10));
      const lastDay = Number(range.end.slice(8, 10));
      const dueAmount = dueAmountForWeek(kasMonth, weekNumber);
      return '<th>Minggu ' + weekNumber + '<span class="table-secondary">' + firstDay + '–' + lastDay +
        ' · ' + (dueAmount ? money(dueAmount) : "Nominal belum ditetapkan") + '</span></th>';
    }).join("");
    const studentRows = roster.slice().sort(function (a, b) { return a.number - b.number; }).map(function (student) {
      const cells = [1, 2, 3, 4].map(function (weekNumber) {
        const payment = paymentSlots.get(student.id + ":" + weekNumber);
        const dueAmount = dueAmountForWeek(kasMonth, weekNumber);
        return '<td><label class="payment-check"><input type="checkbox" data-payment-toggle aria-label="Minggu ' +
          weekNumber + ', ' + escapeHtml(student.name) + ': ' + (payment ? "sudah bayar" : "belum bayar") +
          '" data-student-id="' + escapeHtml(student.id) + '" data-week-number="' + weekNumber + '"' + (payment ? " checked" : "") +
          (!isManager || (!payment && !dueAmount) ? " disabled" : "") + '><span>' + (payment ? "Sudah bayar" : "Belum bayar") +
          '</span></label>' + (payment
            ? '<span class="table-secondary">' + money(payment.amount) + ' · ' + formatDate(payment.latestDate) + '</span>'
            : !dueAmount ? '<span class="table-secondary">Atur nominal minggu ini dahulu</span>' : "") + '</td>';
      }).join("");
      return '<tr><td>' + String(student.number).padStart(2, "0") + '</td><td><span class="table-primary">' +
        escapeHtml(student.name) + '</span></td>' + cells + '</tr>';
    }).join("");
    const action = isManager
      ? '<button class="btn btn-primary" type="button" data-focus-weekly-due>＋ Atur nominal kas</button>'
      : "";
    const weeklySettings = isManager
      ? '<h3 class="section-title">Tetapkan kas untuk satu minggu</h3><p class="form-help">Nominal berlaku untuk setiap siswa di minggu yang dipilih. Setelah ditetapkan, cukup centang status pembayaran pada tabel.</p>' +
        '<form class="inline-form due-form" id="weekly-due-form"><div class="field"><label for="payment-week">Minggu</label><select id="payment-week" name="weekNumber">' +
        weekOptions + '</select></div><div class="field"><label for="weekly-due-amount">Nominal kas per siswa</label><input id="weekly-due-amount" name="amount" type="number" min="1" step="1" value="' +
        (dueAmountForWeek(kasMonth, kasWeekNumber) || "") + '" placeholder="Contoh: 10000" required></div>' +
        '<button class="btn btn-primary" type="submit">Simpan nominal</button></form>'
      : '<p class="form-help">Mode publik: hanya bendahara terdaftar yang dapat mengubah status pembayaran.</p>';
    return pageHeading("Kas mingguan", "Lihat status pembayaran setiap siswa untuk minggu 1–4.", action) +
      '<div class="cards-grid">' +
      statCard("Kas terkumpul", money(collected), "Total kas bulan " + monthLabel(kasMonth), "◈") +
      statCard("Sudah membayar", paidSlots + " sel", "Dari " + totalSlots + " pembayaran", "✓") +
      statCard("Belum membayar", (totalSlots - paidSlots) + " sel", "Status seluruh siswa dan minggu", "…") +
      statCard("Pembayaran dicatat", String(payments.length), "Transaksi pada bulan ini", "↙") +
      '</div><section class="panel"><div class="panel-heading"><div><h2>Status kas per siswa</h2><p>Minggu dihitung berdasarkan tanggal 1–7, 8–14, 15–21, dan 22–akhir bulan.</p></div><div class="toolbar"><label class="sr-only" for="kas-month">Pilih bulan kas</label><input id="kas-month" type="month" value="' +
      escapeHtml(kasMonth) + '"></div></div><div class="table-wrap"><table class="weekly-matrix"><thead><tr><th>No.</th><th>Nama siswa</th>' +
      weekHeaders + '</tr></thead><tbody>' + (studentRows || '<tr><td colspan="6"><div class="empty-state">Belum ada siswa aktif. Tambahkan siswa melalui menu Data siswa.</div></td></tr>') + '</tbody></table></div>' +
      weeklySettings + '</section>';
  }

  function renderStudents() {
    const roster = state.students.slice().sort(function (a, b) { return a.number - b.number; });
    const rows = roster.map(function (student) {
      let action;
      let nameCell;
      if (isManager && editingStudentId === student.id) {
        nameCell = '<form class="student-edit-form" data-edit-student-form="' + escapeHtml(student.id) +
          '"><input name="name" aria-label="Nama siswa" value="' + escapeHtml(student.name) +
          '" maxlength="60" required><button class="btn btn-primary btn-small" type="submit">Simpan</button>' +
          '<button class="btn btn-secondary btn-small" type="button" data-cancel-student-edit>Batal</button></form>';
        action = "";
      } else {
        nameCell = '<span class="table-primary">' + escapeHtml(student.name) + '</span>';
        action = isManager
          ? '<button class="btn btn-secondary btn-small" type="button" data-start-student-edit="' +
            escapeHtml(student.id) + '">Ubah nama</button> ' +
            '<button class="btn btn-secondary btn-small" type="button" data-delete-student="' +
            escapeHtml(student.id) + '">Hapus</button>'
          : "";
      }
      return '<tr><td>' + String(student.number).padStart(2, "0") + '</td><td>' + nameCell +
        (isManager ? '</td><td>' + action + '</td></tr>' : '</td></tr>');
    }).join("");
    const studentForm = isManager
      ? '<form class="inline-form student-form" id="student-form"><div class="field"><label for="student-name">Nama siswa</label><input id="student-name" name="name" maxlength="60" placeholder="Masukkan nama siswa" required></div>' +
        '<button class="btn btn-primary" type="submit">＋ Tambah siswa</button></form>'
      : '<p class="form-help">Mode publik: hanya bendahara terdaftar yang dapat mengelola data siswa.</p>';
    return pageHeading("Data siswa", isManager
      ? "Tambah siswa, ubah nama, atau hapus siswa secara permanen."
      : "Lihat daftar siswa kelas " + CLASS_ID + ".") +
      '<div class="cards-grid">' +
      statCard("Siswa terdaftar", String(roster.length), "Ditampilkan pada tabel kas mingguan", "♙") +
      '</div><section class="panel"><div class="panel-heading"><div><h2>' + (isManager ? "Kelola siswa" : "Data siswa") +
      '</h2><p>' + (isManager ? "Tambah siswa atau ubah daftar kelas." : "Daftar siswa kelas " + CLASS_ID) + '</p></div></div>' +
      studentForm + '<h3 class="section-title">Daftar siswa</h3>' +
      '<p class="form-help">' + (isManager
        ? "Hapus menghilangkan siswa dari daftar secara permanen. Riwayat pembayaran dan transaksi lama tetap tersimpan."
        : "Data keuangan kelas dapat dilihat publik; pengelolaan hanya untuk bendahara.") + '</p>' +
      '<div class="table-wrap"><table><thead><tr><th>No.</th><th>Nama siswa</th>' + (isManager ? '<th>Aksi</th>' : '') + '</tr></thead><tbody>' +
      (rows || '<tr><td colspan="' + (isManager ? "3" : "2") + '"><div class="empty-state">Belum ada siswa.</div></td></tr>') +
      '</tbody></table></div></section>';
  }

  function renderTransactions() {
    const visible = state.transactions.slice().sort(function (a, b) { return b.date.localeCompare(a.date); }).filter(function (transaction) {
      const matchesType = transactionFilter === "all" || transaction.type === transactionFilter;
      const query = searchTerm.toLocaleLowerCase("id-ID");
      const matchesSearch = !query || (transaction.description + " " + transaction.category).toLocaleLowerCase("id-ID").includes(query);
      return matchesType && matchesSearch;
    });
    const rows = visible.length ? visible.map(function (transaction) {
      return '<tr><td>' + formatDate(transaction.date) + '</td><td><span class="table-primary">' +
        escapeHtml(transaction.description) + '</span><span class="table-secondary">' + escapeHtml(transaction.category) +
        '</span></td><td><span class="badge ' + (transaction.type === "in" ? "badge-in" : "badge-out") + '">' +
        (transaction.type === "in" ? "Pemasukan" : "Pengeluaran") + '</span></td><td class="' +
        (transaction.type === "in" ? "amount-in" : "amount-out") + '">' +
        (transaction.type === "in" ? "+" : "−") + money(transaction.amount) +
        (isManager
          ? '</td><td><button class="text-link" type="button" data-delete-transaction="' + escapeHtml(transaction.id) +
            '" aria-label="Hapus transaksi ' + escapeHtml(transaction.description) + '">Hapus</button></td></tr>'
          : '</td></tr>');
    }).join("") : '<tr><td colspan="' + (isManager ? "5" : "4") + '"><div class="empty-state">Tidak ada transaksi yang cocok.</div></td></tr>';
    const transactionForm = isManager
      ? '<form class="inline-form" id="transaction-form"><div class="field"><label for="transaction-type">Jenis</label><select id="transaction-type" name="type"><option value="in">Pemasukan</option><option value="out">Pengeluaran</option></select></div>' +
        '<div class="field"><label for="transaction-category">Kategori</label><select id="transaction-category" name="category">' +
        categoriesByType.in.map(function (category) { return '<option>' + escapeHtml(category) + '</option>'; }).join("") +
        '</select></div><div class="field"><label for="transaction-date">Tanggal</label><input id="transaction-date" name="date" type="date" value="' + dateInputValue(new Date()) + '" required></div>' +
        '<div class="field"><label for="transaction-amount">Nominal (Rp)</label><input id="transaction-amount" name="amount" type="number" min="1" step="1" placeholder="Contoh: 25000" required></div>' +
        '<div class="field"><label for="transaction-description">Keterangan</label><input id="transaction-description" name="description" maxlength="100" placeholder="Contoh: Beli alat kebersihan" required></div>' +
        '<button class="btn btn-primary" type="submit">＋ Simpan transaksi</button></form>'
      : '<p class="form-help">Mode publik: transaksi dapat dilihat, tetapi hanya bendahara terdaftar yang dapat mengubahnya.</p>';
    return pageHeading("Transaksi", isManager
      ? "Catat dan telusuri semua uang masuk maupun keluar."
      : "Lihat transaksi pemasukan dan pengeluaran kelas.") +
      '<section class="panel"><div class="panel-heading"><div><h2>' + (isManager ? "Catat transaksi baru" : "Riwayat transaksi") +
      '</h2><p>Transaksi pemasukan dan pengeluaran kelas</p></div></div>' +
      transactionForm +
      '<div class="panel-heading panel-row"><div><h2>Riwayat transaksi</h2><p>' + visible.length + ' transaksi ditampilkan</p></div><div class="toolbar"><label class="sr-only" for="transaction-search">Cari transaksi</label><input id="transaction-search" type="search" placeholder="Cari transaksi…" value="' +
      escapeHtml(searchTerm) + '"><label class="sr-only" for="transaction-filter">Filter jenis</label><select class="filter-select" id="transaction-filter"><option value="all"' + (transactionFilter === "all" ? " selected" : "") + '>Semua jenis</option><option value="in"' +
      (transactionFilter === "in" ? " selected" : "") + '>Pemasukan</option><option value="out"' +
      (transactionFilter === "out" ? " selected" : "") + '>Pengeluaran</option></select></div></div>' +
      '<div class="table-wrap"><table><thead><tr><th>Tanggal</th><th>Keterangan</th><th>Jenis</th><th>Nominal</th>' + (isManager ? '<th>Aksi</th>' : '') + '</tr></thead><tbody>' +
      rows + '</tbody></table></div></section>';
  }

  function renderReport() {
    const monthTransactions = transactionsForMonth(reportMonth);
    const totals = totalsFor(monthTransactions);
    const balanceTotals = totalsThroughMonth(reportMonth);
    const balance = balanceTotals.income - balanceTotals.expense;
    const rows = monthTransactions.length ? monthTransactions.map(function (transaction) {
      return '<tr><td>' + formatDate(transaction.date) + '</td><td><span class="table-primary">' +
        escapeHtml(transaction.description) + '</span><span class="table-secondary">' +
        escapeHtml(transaction.category) + '</span></td><td>' +
        (transaction.type === "in" ? "Pemasukan" : "Pengeluaran") + '</td><td class="' +
        (transaction.type === "in" ? "amount-in" : "amount-out") + '">' +
        (transaction.type === "in" ? "+" : "−") + money(transaction.amount) + '</td></tr>';
    }).join("") : '<tr><td colspan="4"><div class="empty-state">Belum ada transaksi pada bulan ini.</div></td></tr>';
    return pageHeading("Laporan bulanan", "Rekap pemasukan, pengeluaran, dan saldo kelas.") +
      '<section class="panel"><div class="panel-heading"><div><h2>Rekap keuangan</h2><p id="report-month-label">Periode ' + escapeHtml(monthLabel(reportMonth)) +
      '</p></div><div class="toolbar no-print"><label class="sr-only" for="report-month">Pilih bulan laporan</label><input id="report-month" type="month" value="' +
      escapeHtml(reportMonth) + '"><button class="btn btn-secondary" type="button" data-export-pdf>Unduh PDF</button><button class="btn btn-secondary" type="button" data-export-csv>Unduh CSV</button><button class="btn btn-secondary" type="button" data-print>⎙ Cetak</button></div></div>' +
      '<div class="report-summary"><div class="report-box in"><span>Total pemasukan</span><strong>' + money(totals.income) +
      '</strong></div><div class="report-box out"><span>Total pengeluaran</span><strong>' + money(totals.expense) +
      '</strong></div><div class="report-box balance"><span>Saldo akhir bulan</span><strong>' + money(balance) +
      '</strong></div></div><p class="report-note">Saldo akhir bulan dihitung dari seluruh pemasukan dikurangi pengeluaran hingga bulan yang dipilih.</p>' +
      '<h3 class="section-title">Rincian transaksi · ' + monthTransactions.length + ' transaksi</h3><div class="table-wrap"><table><thead><tr><th>Tanggal</th><th>Keterangan</th><th>Jenis</th><th>Nominal</th></tr></thead><tbody>' +
      rows + '</tbody></table></div></section>';
  }

  function render() {
    document.getElementById("breadcrumb-current").textContent = pageTitle();
    document.getElementById("today-label").textContent = formatDate(dateInputValue(new Date()), {
      weekday: "long", day: "numeric", month: "long", year: "numeric"
    });
    app.querySelectorAll("[data-page]").forEach(function (button) {
      button.classList.toggle("active", button.dataset.page === activePage);
    });
    renderAuthControls();
    if (activePage === "dashboard") pageContent.innerHTML = renderDashboard();
    if (activePage === "kas") pageContent.innerHTML = renderWeeklyCash();
    if (activePage === "siswa") pageContent.innerHTML = renderStudents();
    if (activePage === "transaksi") pageContent.innerHTML = renderTransactions();
    if (activePage === "laporan") pageContent.innerHTML = renderReport();
  }

  async function addStudent(name) {
    const trimmedName = String(name || "").trim();
    if (!trimmedName) {
      showToast("Nama siswa tidak boleh kosong.", true);
      return false;
    }
    const highestNumber = state.students.reduce(function (highest, student) {
      return Math.max(highest, Number(student.number) || 0);
    }, 0);
    const student = {
      id: "s-" + makeId(),
      name: trimmedName,
      number: highestNumber + 1,
      active: true
    };
    state.students.push(student);
    if (!await persistState()) {
      state.students.pop();
      return false;
    }
    render();
    showToast("Siswa berhasil ditambahkan.");
    return true;
  }

  async function saveStudentName(studentId, name) {
    const student = state.students.find(function (item) { return item.id === studentId; });
    const trimmedName = String(name || "").trim();
    if (!student || !trimmedName) {
      showToast("Masukkan nama siswa yang valid.", true);
      return false;
    }
    const previousName = student.name;
    student.name = trimmedName;
    editingStudentId = null;
    if (!await persistState()) {
      student.name = previousName;
      editingStudentId = studentId;
      render();
      return false;
    }
    render();
    showToast("Nama siswa berhasil diperbarui.");
    return true;
  }

  async function deleteStudent(studentId) {
    const studentIndex = state.students.findIndex(function (item) { return item.id === studentId; });
    if (studentIndex < 0) return;
    const student = state.students.splice(studentIndex, 1)[0];
    const previousEditingStudentId = editingStudentId;
    if (editingStudentId === studentId) editingStudentId = null;
    if (!await persistState()) {
      state.students.splice(studentIndex, 0, student);
      editingStudentId = previousEditingStudentId;
      render();
      return;
    }
    render();
    showToast("Siswa dihapus dari daftar. Riwayat kas tetap disimpan.");
  }

  async function saveWeeklyDue(weekNumber, amount) {
    if (![1, 2, 3, 4].includes(weekNumber)) {
      showToast("Pilih minggu pembayaran yang valid.", true);
      return false;
    }
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      showToast("Nominal kas harus lebih besar dari nol.", true);
      return false;
    }
    const existingPayments = state.payments.filter(function (payment) {
      return paymentMonth(payment) === kasMonth && paymentWeekNumber(payment) === weekNumber;
    });
    const currentAmount = dueAmountForWeek(kasMonth, weekNumber);
    if (existingPayments.length && currentAmount !== numericAmount) {
      showToast("Nominal tidak dapat diubah karena sudah ada siswa yang membayar.", true);
      return false;
    }
    const previousDues = state.weeklyDues;
    state.weeklyDues = state.weeklyDues.filter(function (item) {
      return item.month !== kasMonth || Number(item.weekNumber) !== weekNumber;
    });
    state.weeklyDues.push({ month: kasMonth, weekNumber: weekNumber, amount: numericAmount });
    if (!await persistState()) {
      state.weeklyDues = previousDues;
      render();
      return false;
    }
    render();
    showToast("Nominal kas Minggu " + weekNumber + " berhasil ditetapkan.");
    return true;
  }

  async function addPayment(studentId, amount, date, weekNumber) {
    if (!state.students.some(function (student) { return student.id === studentId && student.active !== false; })) {
      showToast("Pilih siswa yang valid.", true);
      return false;
    }
    if (![1, 2, 3, 4].includes(weekNumber)) {
      showToast("Pilih minggu pembayaran yang valid.", true);
      return false;
    }
    if (state.payments.some(function (payment) {
      return payment.studentId === studentId && paymentMonth(payment) === kasMonth &&
        paymentWeekNumber(payment) === weekNumber;
    })) {
      showToast("Pembayaran siswa ini untuk minggu tersebut sudah tercatat.", true);
      return false;
    }
    const selectedRange = weekRange(kasMonth, weekNumber);
    if (!date || date < selectedRange.start || date > selectedRange.end) {
      showToast("Tanggal pembayaran harus berada dalam minggu dan bulan yang dipilih.", true);
      return false;
    }
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      showToast("Nominal pembayaran harus lebih besar dari nol.", true);
      return false;
    }
    const payment = {
      id: makeId(),
      studentId: studentId,
      weekStart: dateInputValue(weekStart(new Date(date + "T12:00:00"))),
      date: date,
      month: kasMonth,
      weekNumber: weekNumber,
      amount: numericAmount
    };
    state.payments.push(payment);
    state.transactions.push({
      id: "t-" + payment.id,
      date: date,
      type: "in",
      category: "Iuran kas",
      description: "Kas mingguan — " + studentName(studentId),
      amount: numericAmount
    });
    if (!await persistState()) {
      state.payments.pop();
      state.transactions.pop();
      return false;
    }
    render();
    showToast("Pembayaran kas berhasil dicatat.");
    return true;
  }

  async function setStudentPayment(studentId, weekNumber, isPaid) {
    if (isPaid) {
      const dueAmount = dueAmountForWeek(kasMonth, weekNumber);
      if (!dueAmount || dueAmount <= 0) {
        showToast("Tetapkan nominal kas minggu ini terlebih dahulu.", true);
        render();
        return;
      }
      if (!await addPayment(studentId, dueAmount, paymentDateForKasWeek(weekNumber), weekNumber)) render();
      return;
    }

    const matchingPayments = state.payments.filter(function (payment) {
      return payment.studentId === studentId && paymentMonth(payment) === kasMonth &&
        paymentWeekNumber(payment) === weekNumber;
    });
    if (!matchingPayments.length) {
      render();
      return;
    }
    const transactionIds = new Set(matchingPayments.map(function (payment) { return "t-" + payment.id; }));
    const previousPayments = state.payments;
    const previousTransactions = state.transactions;
    state.payments = state.payments.filter(function (payment) {
      return !matchingPayments.includes(payment);
    });
    state.transactions = state.transactions.filter(function (transaction) {
      return !transactionIds.has(transaction.id);
    });
    if (!await persistState()) {
      state.payments = previousPayments;
      state.transactions = previousTransactions;
      render();
      return;
    }
    render();
    showToast("Status pembayaran dibatalkan dan transaksi kas dikoreksi.");
  }

  async function deleteTransaction(transactionId) {
    const transaction = state.transactions.find(function (item) { return item.id === transactionId; });
    if (!transaction) return;
    const previousPayments = state.payments;
    const previousTransactions = state.transactions;
    const linkedPaymentId = transaction.id.indexOf("t-") === 0 ? transaction.id.slice(2) : "";
    if (state.payments.some(function (payment) { return payment.id === linkedPaymentId; })) {
      state.payments = state.payments.filter(function (payment) { return payment.id !== linkedPaymentId; });
    }
    state.transactions = state.transactions.filter(function (item) { return item.id !== transactionId; });
    if (!await persistState()) {
      state.payments = previousPayments;
      state.transactions = previousTransactions;
      render();
      return;
    }
    render();
    showToast("Transaksi berhasil dihapus.");
  }

  function downloadFile(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function exportReport() {
    const reportTransactions = transactionsForMonth(reportMonth);
    const rows = [["Tanggal", "Keterangan", "Kategori", "Jenis", "Nominal"]];
    reportTransactions.forEach(function (transaction) {
      rows.push([transaction.date, transaction.description, transaction.category,
        transaction.type === "in" ? "Pemasukan" : "Pengeluaran", transaction.amount]);
    });
    const csv = "\uFEFF" + rows.map(function (row) {
      return row.map(function (value) {
        return '"' + String(value).replace(/"/g, '""') + '"';
      }).join(",");
    }).join("\r\n");
    downloadFile(new Blob([csv], { type: "text/csv;charset=utf-8" }), "laporan-keuangan-" + reportMonth + ".csv");
    showToast("Laporan CSV berhasil diunduh.");
  }

  function pdfSafeText(value) {
    return String(value == null ? "" : value)
      .replace(/\u00a0/g, " ")
      .replace(/[—–−]/g, "-")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^\x20-\x7E]/g, "?");
  }

  function escapePdfString(value) {
    return pdfSafeText(value).replace(/[\\()]/g, "\\$&");
  }

  function wrapPdfText(value, maxLength) {
    const words = pdfSafeText(value).split(/\s+/);
    const lines = [];
    let line = "";
    words.forEach(function (rawWord) {
      let word = rawWord;
      while (word.length > maxLength) {
        if (line) {
          lines.push(line);
          line = "";
        }
        lines.push(word.slice(0, maxLength));
        word = word.slice(maxLength);
      }
      if (!word) return;
      if (!line) {
        line = word;
      } else if ((line + " " + word).length <= maxLength) {
        line += " " + word;
      } else {
        lines.push(line);
        line = word;
      }
    });
    if (line || !lines.length) lines.push(line);
    return lines;
  }

  function exportReportPdf() {
    const reportTransactions = transactionsForMonth(reportMonth);
    const totals = totalsFor(reportTransactions);
    const balanceTotals = totalsThroughMonth(reportMonth);
    const balance = balanceTotals.income - balanceTotals.expense;
    const pages = [];
    const text = function (x, y, size, value, bold) {
      return "BT /" + (bold ? "F2" : "F1") + " " + size + " Tf 1 0 0 1 " + x + " " + y +
        " Tm (" + escapePdfString(value) + ") Tj ET\n";
    };
    const line = function (x1, y1, x2, y2) {
      return "0.82 G 0.6 w " + x1 + " " + y1 + " m " + x2 + " " + y2 + " l S\n";
    };

    function startPage(pageNumber) {
      let content = text(42, 800, 16, pageNumber === 1 ? "LAPORAN KEUANGAN KELAS " + CLASS_ID : "LAPORAN KEUANGAN KELAS " + CLASS_ID + " (LANJUTAN)", true);
      content += text(42, 781, 10, "Periode: " + monthLabel(reportMonth), false);
      let headerY = 752;
      if (pageNumber === 1) {
        content += text(42, 758, 9, "Pemasukan: " + money(totals.income), false);
        content += text(225, 758, 9, "Pengeluaran: " + money(totals.expense), false);
        content += text(390, 758, 9, "Saldo akhir bulan: " + money(balance), false);
        headerY = 720;
      }
      content += "0.91 0.95 0.92 rg 42 " + (headerY - 5) + " 511 21 re f\n";
      content += "0 g\n";
      content += text(47, headerY + 2, 8, "TANGGAL", true);
      content += text(111, headerY + 2, 8, "KETERANGAN", true);
      content += text(270, headerY + 2, 8, "JENIS", true);
      content += text(353, headerY + 2, 8, "KATEGORI", true);
      content += text(478, headerY + 2, 8, "NOMINAL", true);
      return { content: content, y: headerY - 14, number: pageNumber };
    }

    let page = startPage(1);
    if (!reportTransactions.length) {
      page.content += text(47, page.y - 7, 9, "Tidak ada transaksi pada bulan ini.", false);
    } else {
      reportTransactions.forEach(function (transaction) {
        const descriptionLines = wrapPdfText(transaction.description, 32);
        const categoryLines = wrapPdfText(transaction.category, 20);
        const lineCount = Math.max(descriptionLines.length, categoryLines.length);
        const rowHeight = Math.max(26, lineCount * 11 + 8);
        if (page.y - rowHeight < 52) {
          pages.push(page);
          page = startPage(pages.length + 1);
        }
        const top = page.y;
        const typeLabel = transaction.type === "in" ? "Pemasukan" : "Pengeluaran";
        const amount = pdfSafeText(money(transaction.amount));
        page.content += text(47, top - 13, 8, formatDate(transaction.date), false);
        page.content += text(111, top - 13, 8, descriptionLines[0], false);
        page.content += text(270, top - 13, 8, typeLabel, false);
        page.content += text(353, top - 13, 8, categoryLines[0], false);
        page.content += text(Math.max(478, 548 - amount.length * 4.2), top - 13, 8, amount, false);
        for (let index = 1; index < lineCount; index += 1) {
          if (descriptionLines[index]) page.content += text(111, top - 13 - index * 11, 8, descriptionLines[index], false);
          if (categoryLines[index]) page.content += text(353, top - 13 - index * 11, 8, categoryLines[index], false);
        }
        page.content += line(42, top - rowHeight + 2, 553, top - rowHeight + 2);
        page.y -= rowHeight;
      });
    }
    pages.push(page);

    const pageIds = pages.map(function (_item, index) { return 5 + index * 2; });
    const objects = [];
    objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
    objects[2] = "<< /Type /Pages /Kids [" + pageIds.map(function (id) { return id + " 0 R"; }).join(" ") +
      "] /Count " + pages.length + " >>";
    objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
    objects[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>";
    pages.forEach(function (item, index) {
      const pageId = pageIds[index];
      const contentId = pageId + 1;
      item.content += text(42, 27, 8, "KasKelas | Laporan bulanan", false);
      item.content += text(500, 27, 8, "Halaman " + (index + 1), false);
      objects[pageId] = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents " +
        contentId + " 0 R >>";
      objects[contentId] = "<< /Length " + item.content.length + " >>\nstream\n" + item.content + "endstream";
    });

    let pdf = "%PDF-1.4\n";
    const offsets = [0];
    for (let objectId = 1; objectId < objects.length; objectId += 1) {
      offsets[objectId] = pdf.length;
      pdf += objectId + " 0 obj\n" + objects[objectId] + "\nendobj\n";
    }
    const xrefOffset = pdf.length;
    pdf += "xref\n0 " + objects.length + "\n0000000000 65535 f \n";
    for (let objectId = 1; objectId < objects.length; objectId += 1) {
      pdf += String(offsets[objectId]).padStart(10, "0") + " 00000 n \n";
    }
    pdf += "trailer\n<< /Size " + objects.length + " /Root 1 0 R >>\nstartxref\n" + xrefOffset + "\n%%EOF";

    downloadFile(new Blob([pdf], { type: "application/pdf" }), "laporan-keuangan-" + reportMonth + ".pdf");
    showToast("Laporan PDF berhasil diunduh.");
  }

  app.addEventListener("click", async function (event) {
    const target = event.target.closest("button, a");
    if (!target) return;
    if (target.hasAttribute("data-open-login")) {
      loginDialog.showModal();
      return;
    }
    if (target.hasAttribute("data-sign-out")) {
      const result = await supabase.auth.signOut();
      if (result.error) {
        showToast("Gagal keluar: " + result.error.message, true);
        return;
      }
      await refreshAuthorization(null);
      render();
      showToast("Anda telah keluar.");
      return;
    }
    if (target.dataset.page || target.dataset.pageLink) {
      event.preventDefault();
      activePage = target.dataset.page || target.dataset.pageLink;
      render();
      return;
    }
    if (target.hasAttribute("data-focus-weekly-due")) {
      document.getElementById("weekly-due-amount").focus();
      return;
    }
    if (target.dataset.startStudentEdit) {
      editingStudentId = target.dataset.startStudentEdit;
      render();
      const input = pageContent.querySelector(".student-edit-form input[name='name']");
      if (input) input.focus();
      return;
    }
    if (target.hasAttribute("data-cancel-student-edit")) {
      editingStudentId = null;
      render();
      return;
    }
    if (target.dataset.deleteStudent) {
      const student = state.students.find(function (item) { return item.id === target.dataset.deleteStudent; });
      if (student && window.confirm("Hapus " + student.name + " secara permanen dari daftar siswa? Riwayat pembayaran dan transaksi tetap disimpan, tetapi siswa ini tidak dapat diaktifkan kembali.")) {
        await deleteStudent(student.id);
      }
      return;
    }
    if (target.dataset.deleteTransaction) {
      if (window.confirm("Hapus transaksi ini?")) await deleteTransaction(target.dataset.deleteTransaction);
      return;
    }
    if (target.hasAttribute("data-export-csv")) {
      exportReport();
      return;
    }
    if (target.hasAttribute("data-export-pdf")) {
      exportReportPdf();
      return;
    }
    if (target.hasAttribute("data-print")) window.print();
  });

  pageContent.addEventListener("submit", async function (event) {
    event.preventDefault();
    const form = event.target;
    const formData = new FormData(form);
    if (form.id === "student-form") {
      await addStudent(formData.get("name"));
      return;
    }
    if (form.hasAttribute("data-edit-student-form")) {
      await saveStudentName(form.dataset.editStudentForm, formData.get("name"));
      return;
    }
    if (form.id === "weekly-due-form") {
      await saveWeeklyDue(Number(formData.get("weekNumber")), formData.get("amount"));
      return;
    }
    if (form.id === "transaction-form") {
      const amount = Number(formData.get("amount"));
      const description = String(formData.get("description") || "").trim();
      const type = String(formData.get("type"));
      const category = String(formData.get("category"));
      if (!Number.isFinite(amount) || amount <= 0 || !description ||
          !categoriesByType[type] || !categoriesByType[type].includes(category)) {
        showToast("Isi keterangan dan nominal yang valid.", true);
        return;
      }
      const newTransaction = {
        id: makeId(),
        date: formData.get("date"),
        type: type,
        category: category,
        description: description,
        amount: amount
      };
      state.transactions.push(newTransaction);
      if (!await persistState()) {
        state.transactions.pop();
        return;
      }
      render();
      showToast("Transaksi berhasil disimpan.");
    }
  });

  pageContent.addEventListener("change", async function (event) {
    if (event.target.id === "kas-month" && event.target.value) {
      kasMonth = event.target.value;
      render();
    }
    if (event.target.id === "payment-week") {
      kasWeekNumber = Number(event.target.value);
      render();
    }
    if (event.target.matches("[data-payment-toggle]")) {
      await setStudentPayment(
        event.target.dataset.studentId,
        Number(event.target.dataset.weekNumber),
        event.target.checked
      );
    }
    if (event.target.id === "report-month" && event.target.value) {
      reportMonth = event.target.value;
      render();
    }
    if (event.target.id === "transaction-filter") {
      transactionFilter = event.target.value;
      render();
    }
    if (event.target.id === "transaction-type") {
      const categorySelect = document.getElementById("transaction-category");
      categorySelect.innerHTML = categoriesByType[event.target.value].map(function (category) {
        return "<option>" + escapeHtml(category) + "</option>";
      }).join("");
    }
  });

  pageContent.addEventListener("input", function (event) {
    if (event.target.id === "transaction-search") {
      const cursorPosition = event.target.selectionStart;
      searchTerm = event.target.value;
      render();
      const search = document.getElementById("transaction-search");
      search.focus();
      search.setSelectionRange(cursorPosition, cursorPosition);
    }
  });

  loginDialog.addEventListener("click", function (event) {
    if (event.target.hasAttribute("data-close-login")) loginDialog.close();
  });

  loginForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    const formData = new FormData(loginForm);
    const result = await supabase.auth.signInWithPassword({
      email: String(formData.get("email") || "").trim(),
      password: String(formData.get("password") || "")
    });
    if (result.error) {
      showToast("Gagal masuk: " + result.error.message, true);
      return;
    }
    try {
      await refreshAuthorization(result.data.user);
      render();
      loginDialog.close();
      loginForm.reset();
      showToast(isManager
        ? "Berhasil masuk sebagai bendahara."
        : "Akun berhasil masuk, tetapi belum diberi akses bendahara.", !isManager);
    } catch (error) {
      showToast("Gagal memeriksa hak akses: " + error.message, true);
      console.error("Gagal memeriksa hak akses bendahara:", error);
    }
  });

  async function initialize() {
    try {
      pageContent.innerHTML = '<div class="empty-state">Memuat data keuangan kelas 7A…</div>';
      supabase = await getSupabaseClient();
      await loadClassData();
      const sessionResult = await supabase.auth.getSession();
      if (sessionResult.error) throw sessionResult.error;
      await refreshAuthorization(sessionResult.data.session && sessionResult.data.session.user);
      supabase.auth.onAuthStateChange(function (_event, session) {
        setTimeout(function () {
          refreshAuthorization(session && session.user)
            .then(render)
            .catch(function (error) {
              showToast("Gagal memeriksa hak akses: " + error.message, true);
              console.error("Gagal memeriksa hak akses bendahara:", error);
            });
        }, 0);
      });
      render();
    } catch (error) {
      pageContent.innerHTML = '<section class="panel"><h2>Belum dapat memuat data kelas 7A</h2><p class="form-help">' +
        escapeHtml(error.message) + '</p><p class="form-help">Periksa konfigurasi Supabase dan jalankan supabase/schema.sql.</p></section>';
      console.error("Gagal memulai KasKelas:", error);
    }
  }

  initialize();
})();
