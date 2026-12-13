"use strict";

/**
 * @file Pengingat Kedaluwarsa Stok — logika aplikasi (JavaScript murni).
 *
 * Empat konsep utama yang diterapkan:
 *   1. Bubble sort      -> fungsi `bubbleSort()` mengurutkan daftar stok.
 *   2. Try / exception  -> `ValidationError`, `StorageError`, dan blok
 *                          try...catch...finally pada penyimpanan & formulir.
 *   3. Validasi regex   -> `REGEX_PATTERNS` dan fungsi `validate...()`.
 *   4. Fungsi terpisah  -> setiap fitur punya fungsi sendiri (lihat daftar isi).
 *
 * Pedoman penamaan:
 *   - UPPER_SNAKE_CASE : konstanta (mis. `STORAGE_KEY`)
 *   - camelCase        : variabel dan fungsi (mis. `calculateDaysLeft`)
 *   - PascalCase       : kelas (mis. `ValidationError`)
 *   - Fungsi diawali kata kerja; boolean diawali is/has.
 *
 * Daftar isi:
 *   A. Konstanta            F. Bubble sort
 *   B. Kelas error          G. Filter & ringkasan
 *   C. Utilitas tanggal     H. Tampilan (render)
 *   D. Validasi regex       I. Penangan event
 *   E. Penyimpanan data     J. Inisialisasi
 */

/* ==========================================================================
   A. KONSTANTA
   ========================================================================== */

/** Kunci localStorage tempat daftar stok disimpan. */
const STORAGE_KEY = "pengingatExpStok.items";

/** Jumlah milidetik dalam satu hari, untuk menghitung selisih tanggal. */
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

/** Lama tombol "Yakin hapus?" menunggu klik kedua sebelum batal. */
const DELETE_CONFIRM_TIMEOUT_MS = 3000;

/** Batas pengingat bawaan: barang ditandai "segera" sejak H-7. */
const DEFAULT_REMINDER_DAYS = 7;

/** Kategori barang yang boleh dipilih di formulir. */
const CATEGORY_OPTIONS = Object.freeze([
  "Makanan",
  "Minuman",
  "Obat & Kesehatan",
  "Kosmetik",
  "Lainnya",
]);

/**
 * Pola regex untuk validasi input.
 * - itemCode   : 3 huruf kapital, tanda hubung, 3 angka. Contoh: MKN-001
 * - itemName   : 3–50 karakter, diawali huruf/angka, simbol terbatas
 * - quantity   : bilangan bulat 1–99999 tanpa nol di depan
 * - expiryDate : format TTTT-BB-HH dengan bulan 01–12 dan hari 01–31
 */
const REGEX_PATTERNS = Object.freeze({
  itemCode: /^[A-Z]{3}-\d{3}$/,
  itemName: /^[A-Za-z0-9][A-Za-z0-9 .,'()&/-]{2,49}$/,
  quantity: /^[1-9]\d{0,4}$/,
  expiryDate: /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/,
});

/** Label status yang ditampilkan ke admin. */
const STATUS_LABELS = Object.freeze({
  expired: "Kedaluwarsa",
  soon: "Segera kedaluwarsa",
  safe: "Aman",
});

/** Format tanggal Indonesia untuk daftar stok dan header. */
const SHORT_DATE_FORMATTER = new Intl.DateTimeFormat("id-ID", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

const LONG_DATE_FORMATTER = new Intl.DateTimeFormat("id-ID", {
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/* ==========================================================================
   B. KELAS ERROR (EXCEPTION KHUSUS)
   ========================================================================== */

/**
 * Error yang dilempar saat input formulir tidak lolos validasi.
 * Membawa pesan per kolom agar bisa ditampilkan di bawah input terkait.
 */
class ValidationError extends Error {
  /**
   * @param {string} message - Ringkasan kesalahan untuk admin.
   * @param {Object<string, string>} fieldErrors - Pesan error per nama kolom.
   */
  constructor(message, fieldErrors) {
    super(message);
    this.name = "ValidationError";
    this.fieldErrors = fieldErrors;
  }
}

/**
 * Error yang dilempar saat data gagal dibaca dari / ditulis ke localStorage.
 */
class StorageError extends Error {
  /**
   * @param {string} message - Penjelasan untuk admin.
   * @param {unknown} [cause] - Error asli dari peramban, untuk keperluan debug.
   */
  constructor(message, cause) {
    super(message);
    this.name = "StorageError";
    this.cause = cause;
  }
}

/* ==========================================================================
   STATE APLIKASI & REFERENSI ELEMEN
   ========================================================================== */

/**
 * @typedef {Object} StockItem
 * @property {string} code - Kode unik barang, mis. "MKN-001".
 * @property {string} name - Nama barang.
 * @property {string} category - Salah satu dari CATEGORY_OPTIONS.
 * @property {number} quantity - Jumlah stok.
 * @property {string} expiryDate - Tanggal kedaluwarsa (TTTT-BB-HH).
 */

/** Seluruh data yang berubah selama aplikasi berjalan. */
const appState = {
  /** @type {StockItem[]} */
  stockItems: [],
  searchKeyword: "",
  statusFilter: "all",
  sortKey: "expiryAsc",
  reminderDays: DEFAULT_REMINDER_DAYS,
};

/** Referensi elemen DOM; diisi sekali oleh `cacheElements()`. */
const elements = {};

/* ==========================================================================
   C. UTILITAS TANGGAL
   ========================================================================== */

/**
 * Mengubah teks tanggal TTTT-BB-HH menjadi timestamp UTC.
 * UTC dipakai supaya selisih hari tidak terpengaruh zona waktu.
 * @param {string} isoDate
 * @returns {number} Timestamp dalam milidetik.
 */
function parseIsoDate(isoDate) {
  const [year, month, day] = isoDate.split("-").map(Number);
  return Date.UTC(year, month - 1, day);
}

/**
 * Mengubah timestamp UTC menjadi teks tanggal TTTT-BB-HH.
 * @param {number} timestamp
 * @returns {string}
 */
function formatIsoDate(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

/**
 * Mengambil tanggal hari ini (tanpa jam) sebagai timestamp UTC.
 * @returns {number}
 */
function getTodayTimestamp() {
  const now = new Date();
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
}

/**
 * Menghitung sisa hari menuju tanggal kedaluwarsa.
 * @param {string} expiryDate - Tanggal kedaluwarsa (TTTT-BB-HH).
 * @returns {number} Negatif jika sudah lewat, 0 jika hari ini.
 */
function calculateDaysLeft(expiryDate) {
  const differenceMs = parseIsoDate(expiryDate) - getTodayTimestamp();
  return Math.round(differenceMs / MILLISECONDS_PER_DAY);
}

/**
 * Menentukan status barang dari sisa harinya.
 * @param {number} daysLeft
 * @param {number} reminderDays - Batas pengingat (H-berapa).
 * @returns {"expired"|"soon"|"safe"}
 */
function getExpiryStatus(daysLeft, reminderDays) {
  if (daysLeft < 0) {
    return "expired";
  }
  if (daysLeft <= reminderDays) {
    return "soon";
  }
  return "safe";
}

/**
 * Jalan pintas: status sebuah barang berdasarkan batas pengingat.
 * @param {StockItem} stockItem
 * @param {number} reminderDays
 * @returns {"expired"|"soon"|"safe"}
 */
function getItemStatus(stockItem, reminderDays) {
  return getExpiryStatus(calculateDaysLeft(stockItem.expiryDate), reminderDays);
}

/* ==========================================================================
   D. VALIDASI REGEX
   Setiap fungsi mengembalikan pesan error, atau "" bila nilainya valid.
   ========================================================================== */

/**
 * Memvalidasi kode barang, mis. "MKN-001".
 * @param {string} code
 * @returns {string}
 */
function validateItemCode(code) {
  return REGEX_PATTERNS.itemCode.test(code)
    ? ""
    : "Kode harus 3 huruf, tanda hubung, lalu 3 angka. Contoh: MKN-001.";
}

/**
 * Memvalidasi nama barang.
 * @param {string} name
 * @returns {string}
 */
function validateItemName(name) {
  return REGEX_PATTERNS.itemName.test(name)
    ? ""
    : "Nama harus 3–50 karakter, diawali huruf atau angka, tanpa simbol khusus.";
}

/**
 * Memvalidasi kategori terhadap daftar yang diizinkan.
 * @param {string} category
 * @returns {string}
 */
function validateCategory(category) {
  return CATEGORY_OPTIONS.includes(category) ? "" : "Pilih salah satu kategori.";
}

/**
 * Memvalidasi jumlah stok.
 * @param {string} quantity - Teks dari input, belum diubah ke angka.
 * @returns {string}
 */
function validateQuantity(quantity) {
  return REGEX_PATTERNS.quantity.test(quantity)
    ? ""
    : "Jumlah harus bilangan bulat 1–99999, tanpa titik atau koma.";
}

/**
 * Memeriksa apakah tanggal benar-benar ada di kalender.
 * Regex meloloskan "2026-02-30"; fungsi ini menolaknya.
 * @param {string} isoDate
 * @returns {boolean}
 */
function isRealCalendarDate(isoDate) {
  return formatIsoDate(parseIsoDate(isoDate)) === isoDate;
}

/**
 * Memvalidasi tanggal kedaluwarsa: format dulu, lalu keberadaan di kalender.
 * @param {string} expiryDate
 * @returns {string}
 */
function validateExpiryDate(expiryDate) {
  if (!REGEX_PATTERNS.expiryDate.test(expiryDate)) {
    return "Isi tanggal kedaluwarsa dengan lengkap.";
  }
  if (!isRealCalendarDate(expiryDate)) {
    return "Tanggal tersebut tidak ada di kalender.";
  }
  return "";
}

/** Pasangan nama kolom formulir dengan fungsi validasinya. */
const FIELD_VALIDATORS = Object.freeze({
  code: validateItemCode,
  name: validateItemName,
  category: validateCategory,
  quantity: validateQuantity,
  expiryDate: validateExpiryDate,
});

/**
 * Memvalidasi semua kolom formulir sekaligus.
 * @param {Object<string, string>} formValues - Nilai mentah dari formulir.
 * @returns {StockItem} Data barang yang sudah bersih.
 * @throws {ValidationError} Jika ada satu atau lebih kolom yang tidak valid.
 */
function validateStockForm(formValues) {
  const fieldErrors = {};

  for (const [fieldName, validateField] of Object.entries(FIELD_VALIDATORS)) {
    const errorMessage = validateField(formValues[fieldName]);
    if (errorMessage) {
      fieldErrors[fieldName] = errorMessage;
    }
  }

  const errorCount = Object.keys(fieldErrors).length;
  if (errorCount > 0) {
    throw new ValidationError(
      `Periksa kembali ${errorCount} kolom yang belum valid.`,
      fieldErrors
    );
  }

  return {
    code: formValues.code,
    name: formValues.name,
    category: formValues.category,
    quantity: Number(formValues.quantity),
    expiryDate: formValues.expiryDate,
  };
}

/**
 * Memastikan kode barang belum dipakai barang lain.
 * @param {string} code
 * @param {StockItem[]} stockItems
 * @throws {ValidationError} Jika kode sudah ada.
 */
function assertUniqueCode(code, stockItems) {
  const hasDuplicate = stockItems.some((stockItem) => stockItem.code === code);
  if (hasDuplicate) {
    throw new ValidationError("Kode barang sudah terdaftar.", {
      code: `Kode ${code} sudah dipakai barang lain.`,
    });
  }
}

/**
 * Memeriksa bentuk data hasil baca dari penyimpanan, supaya data rusak
 * tidak ikut ditampilkan.
 * @param {unknown} candidate
 * @returns {boolean}
 */
function isStoredItemValid(candidate) {
  if (typeof candidate !== "object" || candidate === null) {
    return false;
  }
  return (
    validateItemCode(String(candidate.code)) === "" &&
    validateItemName(String(candidate.name)) === "" &&
    validateCategory(String(candidate.category)) === "" &&
    validateQuantity(String(candidate.quantity)) === "" &&
    validateExpiryDate(String(candidate.expiryDate)) === ""
  );
}

/* ==========================================================================
   E. PENYIMPANAN DATA (TRY / EXCEPTION)
   ========================================================================== */

/**
 * Membuat data contoh dengan tanggal relatif terhadap hari ini,
 * supaya ketiga status langsung terlihat saat aplikasi pertama dibuka.
 * @returns {StockItem[]}
 */
function createSampleItems() {
  const todayTimestamp = getTodayTimestamp();
  const sampleRows = [
    ["MKN-001", "Roti Tawar Gandum", "Makanan", 12, -2],
    ["MNM-014", "Susu UHT Cokelat 1L", "Minuman", 24, 3],
    ["OBT-007", "Paracetamol 500mg Strip", "Obat & Kesehatan", 40, 6],
    ["MKN-040", "Kecap Manis 275ml", "Makanan", 30, 12],
    ["MKN-023", "Mi Instan Goreng", "Makanan", 120, 21],
    ["KSM-005", "Sabun Cuci Muka 100ml", "Kosmetik", 18, 45],
    ["MNM-031", "Air Mineral 600ml", "Minuman", 96, 180],
  ];

  return sampleRows.map(([code, name, category, quantity, dayOffset]) => ({
    code,
    name,
    category,
    quantity,
    expiryDate: formatIsoDate(todayTimestamp + dayOffset * MILLISECONDS_PER_DAY),
  }));
}

/**
 * Membaca daftar stok dari localStorage.
 * @returns {StockItem[]} Data tersimpan, atau data contoh jika belum ada.
 * @throws {StorageError} Jika penyimpanan tidak bisa diakses atau datanya rusak.
 */
function loadStockItems() {
  try {
    const rawData = localStorage.getItem(STORAGE_KEY);
    if (rawData === null) {
      return createSampleItems();
    }

    const parsedData = JSON.parse(rawData);
    if (!Array.isArray(parsedData)) {
      throw new TypeError("Data tersimpan bukan berupa daftar.");
    }
    return parsedData.filter(isStoredItemValid);
  } catch (error) {
    throw new StorageError(
      "Data tersimpan tidak bisa dibaca, jadi daftar dimulai dari kosong.",
      error
    );
  }
}

/**
 * Menyimpan daftar stok ke localStorage.
 * @param {StockItem[]} stockItems
 * @throws {StorageError} Jika peramban menolak menyimpan (penuh / diblokir).
 */
function saveStockItems(stockItems) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stockItems));
  } catch (error) {
    throw new StorageError(
      "Perubahan tampil di layar, tetapi gagal disimpan di peramban ini.",
      error
    );
  }
}

/* ==========================================================================
   F. BUBBLE SORT
   ========================================================================== */

/**
 * @typedef {Object} BubbleSortResult
 * @property {Array} sortedItems - Salinan array yang sudah terurut.
 * @property {number} comparisonCount - Banyaknya perbandingan.
 * @property {number} swapCount - Banyaknya pertukaran posisi.
 */

/**
 * Mengurutkan array dengan algoritma bubble sort.
 *
 * Cara kerja: bandingkan dua elemen bertetangga, tukar jika urutannya salah.
 * Setelah satu putaran, elemen "terbesar" sudah berada di ujung kanan,
 * sehingga putaran berikutnya cukup memeriksa bagian yang belum terurut.
 * Jika satu putaran berjalan tanpa pertukaran, array sudah terurut dan
 * perulangan dihentikan lebih awal.
 *
 * Kompleksitas: O(n²) kasus terburuk, O(n) jika data sudah terurut.
 * Array asli tidak diubah.
 *
 * @param {Array} items - Data yang akan diurutkan.
 * @param {(first: *, second: *) => number} compareItems - Mengembalikan angka
 *   positif jika `first` harus berada setelah `second`.
 * @returns {BubbleSortResult}
 */
function bubbleSort(items, compareItems) {
  const sortedItems = [...items];
  const itemCount = sortedItems.length;
  let comparisonCount = 0;
  let swapCount = 0;

  for (let passIndex = 0; passIndex < itemCount - 1; passIndex += 1) {
    let hasSwapped = false;
    const lastUnsortedIndex = itemCount - 1 - passIndex;

    for (let index = 0; index < lastUnsortedIndex; index += 1) {
      comparisonCount += 1;

      if (compareItems(sortedItems[index], sortedItems[index + 1]) > 0) {
        const temporaryItem = sortedItems[index];
        sortedItems[index] = sortedItems[index + 1];
        sortedItems[index + 1] = temporaryItem;
        swapCount += 1;
        hasSwapped = true;
      }
    }

    if (!hasSwapped) {
      break;
    }
  }

  return { sortedItems, comparisonCount, swapCount };
}

/**
 * Fungsi pembanding untuk setiap pilihan urutan di menu "Urutkan".
 * Kuncinya sama dengan nilai <option> pada #sort-select.
 */
const SORT_COMPARATORS = Object.freeze({
  expiryAsc: (first, second) =>
    parseIsoDate(first.expiryDate) - parseIsoDate(second.expiryDate),
  expiryDesc: (first, second) =>
    parseIsoDate(second.expiryDate) - parseIsoDate(first.expiryDate),
  nameAsc: (first, second) => first.name.localeCompare(second.name, "id"),
  quantityAsc: (first, second) => first.quantity - second.quantity,
  quantityDesc: (first, second) => second.quantity - first.quantity,
});

/* ==========================================================================
   G. FILTER & RINGKASAN
   ========================================================================== */

/**
 * Menyaring daftar stok berdasarkan kata kunci dan status.
 * @param {StockItem[]} stockItems
 * @param {string} searchKeyword - Dicocokkan dengan nama atau kode.
 * @param {string} statusFilter - "all", "expired", "soon", atau "safe".
 * @param {number} reminderDays
 * @returns {StockItem[]}
 */
function filterStockItems(stockItems, searchKeyword, statusFilter, reminderDays) {
  const normalizedKeyword = searchKeyword.trim().toLowerCase();

  return stockItems.filter((stockItem) => {
    const isKeywordMatch =
      normalizedKeyword === "" ||
      stockItem.name.toLowerCase().includes(normalizedKeyword) ||
      stockItem.code.toLowerCase().includes(normalizedKeyword);
    const isStatusMatch =
      statusFilter === "all" ||
      getItemStatus(stockItem, reminderDays) === statusFilter;

    return isKeywordMatch && isStatusMatch;
  });
}

/**
 * Menghitung jumlah barang pada setiap status.
 * @param {StockItem[]} stockItems
 * @param {number} reminderDays
 * @returns {{all: number, expired: number, soon: number, safe: number}}
 */
function countItemsByStatus(stockItems, reminderDays) {
  const statusCounts = { all: stockItems.length, expired: 0, soon: 0, safe: 0 };

  for (const stockItem of stockItems) {
    statusCounts[getItemStatus(stockItem, reminderDays)] += 1;
  }
  return statusCounts;
}

/* ==========================================================================
   H. TAMPILAN (RENDER)
   ========================================================================== */

/**
 * Menampilkan atau menyembunyikan kotak pesan umpan balik.
 * @param {HTMLElement} targetElement
 * @param {string} message - Kosongkan untuk menyembunyikan.
 * @param {"success"|"error"|"warning"} [type="success"]
 */
function showFeedback(targetElement, message, type = "success") {
  targetElement.textContent = message;
  targetElement.dataset.type = type;
  targetElement.hidden = message === "";
}

/** Menulis tanggal hari ini di header. */
function renderToday() {
  const todayTimestamp = getTodayTimestamp();
  elements.todayLabel.textContent = LONG_DATE_FORMATTER.format(todayTimestamp);
  elements.todayLabel.dateTime = formatIsoDate(todayTimestamp);
}

/**
 * Menampilkan pengingat utama: berapa barang yang perlu ditindak.
 * @param {{all: number, expired: number, soon: number, safe: number}} statusCounts
 */
function renderReminderBanner(statusCounts) {
  const urgentCount = statusCounts.expired + statusCounts.soon;
  let level = "safe";
  let title = `Semua stok aman sampai ${appState.reminderDays} hari ke depan`;
  let detail = "Tidak ada barang yang perlu ditarik atau didiskon saat ini.";

  if (statusCounts.all === 0) {
    level = "empty";
    title = "Belum ada stok yang dipantau";
    detail = "Tambahkan barang agar pengingat kedaluwarsa mulai berjalan.";
  } else if (urgentCount > 0) {
    level = statusCounts.expired > 0 ? "expired" : "soon";
    title = `${urgentCount} barang perlu ditindak`;
    detail =
      `${statusCounts.expired} sudah kedaluwarsa, ` +
      `${statusCounts.soon} akan kedaluwarsa dalam ${appState.reminderDays} hari.`;
  }

  elements.reminderBanner.dataset.level = level;
  elements.reminderTitle.textContent = title;
  elements.reminderDetail.textContent = detail;
}

/**
 * Memperbarui angka dan keadaan aktif pada tombol filter status.
 * @param {{all: number, expired: number, soon: number, safe: number}} statusCounts
 */
function renderStatusFilter(statusCounts) {
  for (const filterButton of elements.statusFilterButtons) {
    const statusKey = filterButton.dataset.statusFilter;
    const countElement = filterButton.querySelector(".status-filter__count");

    countElement.textContent = String(statusCounts[statusKey]);
    filterButton.setAttribute(
      "aria-pressed",
      String(statusKey === appState.statusFilter)
    );
  }
}

/**
 * Menyusun teks hitung mundur untuk blok berwarna di kiri setiap barang.
 * @param {number} daysLeft
 * @returns {{daysText: string, unitText: string}}
 */
function describeCountdown(daysLeft) {
  if (daysLeft < 0) {
    return { daysText: String(Math.abs(daysLeft)), unitText: "hari lewat" };
  }
  if (daysLeft === 0) {
    return { daysText: "0", unitText: "hari ini" };
  }
  return { daysText: String(daysLeft), unitText: "hari lagi" };
}

/**
 * Membuat satu baris daftar stok dari <template>.
 * Teks diisi lewat `textContent` sehingga input admin tidak pernah
 * dieksekusi sebagai HTML.
 * @param {StockItem} stockItem
 * @returns {HTMLLIElement}
 */
function createStockItemElement(stockItem) {
  const templateContent = elements.itemTemplate.content.cloneNode(true);
  const itemElement = templateContent.querySelector(".stock-item");
  const daysLeft = calculateDaysLeft(stockItem.expiryDate);
  const status = getExpiryStatus(daysLeft, appState.reminderDays);
  const { daysText, unitText } = describeCountdown(daysLeft);
  const dateElement = itemElement.querySelector(".stock-item__expiry");
  const deleteButton = itemElement.querySelector(".stock-item__delete");

  itemElement.dataset.status = status;
  itemElement.querySelector(".stock-item__days").textContent = daysText;
  itemElement.querySelector(".stock-item__unit").textContent = unitText;
  itemElement.querySelector(".stock-item__name").textContent = stockItem.name;
  itemElement.querySelector(".stock-item__code").textContent = stockItem.code;
  itemElement.querySelector(".stock-item__category").textContent = stockItem.category;
  itemElement.querySelector(".stock-item__quantity").textContent =
    `Stok ${stockItem.quantity}`;
  itemElement.querySelector(".stock-item__status").textContent = STATUS_LABELS[status];

  dateElement.textContent = SHORT_DATE_FORMATTER.format(parseIsoDate(stockItem.expiryDate));
  dateElement.dateTime = stockItem.expiryDate;

  deleteButton.dataset.code = stockItem.code;
  deleteButton.setAttribute("aria-label", `Hapus ${stockItem.name}`);

  return itemElement;
}

/**
 * Menampilkan daftar stok yang sudah difilter dan diurutkan.
 * @param {StockItem[]} visibleItems
 */
function renderStockList(visibleItems) {
  const listFragment = document.createDocumentFragment();

  for (const stockItem of visibleItems) {
    listFragment.appendChild(createStockItemElement(stockItem));
  }
  elements.stockList.replaceChildren(listFragment);
}

/**
 * Menampilkan keterangan saat daftar kosong.
 * @param {number} visibleCount - Jumlah barang yang lolos filter.
 */
function renderEmptyState(visibleCount) {
  const hasNoItems = appState.stockItems.length === 0;

  elements.emptyState.hidden = visibleCount > 0;
  elements.emptyMessage.textContent = hasNoItems
    ? "Belum ada barang. Tambahkan lewat formulir, atau muat data contoh."
    : "Tidak ada barang yang cocok dengan pencarian atau filter.";
  elements.loadSampleButton.hidden = !hasNoItems;
}

/**
 * Menampilkan catatan kerja bubble sort di atas daftar.
 * @param {number} visibleCount
 * @param {number} comparisonCount
 * @param {number} swapCount
 */
function renderSortInfo(visibleCount, comparisonCount, swapCount) {
  elements.sortInfo.hidden = visibleCount === 0;
  elements.sortInfo.textContent =
    `Bubble sort: ${visibleCount} barang, ` +
    `${comparisonCount} perbandingan, ${swapCount} pertukaran`;
}

/**
 * Menggambar ulang seluruh tampilan dari `appState`.
 * Alur: hitung ringkasan -> filter -> bubble sort -> tampilkan.
 */
function renderApp() {
  const statusCounts = countItemsByStatus(appState.stockItems, appState.reminderDays);
  const filteredItems = filterStockItems(
    appState.stockItems,
    appState.searchKeyword,
    appState.statusFilter,
    appState.reminderDays
  );
  const { sortedItems, comparisonCount, swapCount } = bubbleSort(
    filteredItems,
    SORT_COMPARATORS[appState.sortKey]
  );

  renderReminderBanner(statusCounts);
  renderStatusFilter(statusCounts);
  renderStockList(sortedItems);
  renderEmptyState(sortedItems.length);
  renderSortInfo(sortedItems.length, comparisonCount, swapCount);
}

/* --- Tampilan error formulir --------------------------------------------- */

/**
 * Menghapus pesan error satu kolom formulir.
 * @param {string} fieldName
 */
function clearFieldError(fieldName) {
  const inputElement = elements.stockForm.elements[fieldName];
  const errorElement = elements.stockForm.querySelector(
    `[data-error-for="${fieldName}"]`
  );

  inputElement.removeAttribute("aria-invalid");
  errorElement.textContent = "";
}

/** Menghapus semua pesan error formulir. */
function clearAllFieldErrors() {
  Object.keys(FIELD_VALIDATORS).forEach(clearFieldError);
}

/**
 * Menampilkan pesan error di bawah kolom yang salah, lalu memindahkan
 * fokus ke kolom salah yang pertama.
 * @param {Object<string, string>} fieldErrors
 */
function showFieldErrors(fieldErrors) {
  const invalidFieldNames = Object.keys(fieldErrors);

  for (const fieldName of invalidFieldNames) {
    const inputElement = elements.stockForm.elements[fieldName];
    const errorElement = elements.stockForm.querySelector(
      `[data-error-for="${fieldName}"]`
    );

    inputElement.setAttribute("aria-invalid", "true");
    errorElement.textContent = fieldErrors[fieldName];
  }

  if (invalidFieldNames.length > 0) {
    elements.stockForm.elements[invalidFieldNames[0]].focus();
  }
}

/* ==========================================================================
   I. PENANGAN EVENT
   ========================================================================== */

/**
 * Membaca dan merapikan nilai formulir sebelum divalidasi.
 * Kode dijadikan huruf kapital; spasi ganda pada nama dijadikan satu.
 * @returns {Object<string, string>}
 */
function readFormValues() {
  const formData = new FormData(elements.stockForm);
  const readText = (fieldName) => String(formData.get(fieldName) ?? "").trim();

  return {
    code: readText("code").toUpperCase(),
    name: readText("name").replace(/\s+/g, " "),
    category: readText("category"),
    quantity: readText("quantity"),
    expiryDate: readText("expiryDate"),
  };
}

/**
 * Menangani pengiriman formulir "Tambah barang".
 * try     : validasi, cek kode ganda, simpan.
 * catch   : bedakan kesalahan input, kesalahan penyimpanan, dan lainnya.
 * finally : tampilan selalu digambar ulang, apa pun hasilnya.
 * @param {SubmitEvent} event
 */
function handleFormSubmit(event) {
  event.preventDefault();
  clearAllFieldErrors();

  try {
    const newItem = validateStockForm(readFormValues());
    assertUniqueCode(newItem.code, appState.stockItems);

    appState.stockItems.push(newItem);
    elements.stockForm.reset();
    showFeedback(elements.formFeedback, `${newItem.name} ditambahkan ke daftar.`);
    elements.stockForm.elements.code.focus();

    saveStockItems(appState.stockItems);
  } catch (error) {
    if (error instanceof ValidationError) {
      showFieldErrors(error.fieldErrors);
      showFeedback(elements.formFeedback, error.message, "error");
    } else if (error instanceof StorageError) {
      showFeedback(elements.formFeedback, error.message, "warning");
    } else {
      console.error("Kesalahan tak terduga saat menambah barang:", error);
      showFeedback(
        elements.formFeedback,
        "Terjadi kesalahan tak terduga. Muat ulang halaman lalu coba lagi.",
        "error"
      );
    }
  } finally {
    renderApp();
  }
}

/**
 * Menghapus pesan error sebuah kolom begitu admin mulai memperbaikinya.
 * @param {Event} event
 */
function handleFormInput(event) {
  const fieldName = event.target.name;
  if (fieldName in FIELD_VALIDATORS) {
    clearFieldError(fieldName);
  }
}

/**
 * Menghapus satu barang berdasarkan kodenya.
 * @param {string} code
 */
function deleteStockItem(code) {
  const deletedItem = appState.stockItems.find((stockItem) => stockItem.code === code);
  if (!deletedItem) {
    return;
  }

  appState.stockItems = appState.stockItems.filter(
    (stockItem) => stockItem.code !== code
  );

  try {
    saveStockItems(appState.stockItems);
    showFeedback(elements.listFeedback, `${deletedItem.name} dihapus dari daftar.`);
  } catch (error) {
    if (!(error instanceof StorageError)) {
      throw error;
    }
    showFeedback(elements.listFeedback, error.message, "warning");
  } finally {
    renderApp();
  }
}

/**
 * Menangani klik tombol "Hapus" di daftar (event delegation).
 * Klik pertama meminta konfirmasi; klik kedua benar-benar menghapus.
 * @param {MouseEvent} event
 */
function handleListClick(event) {
  const deleteButton = event.target.closest(".stock-item__delete");
  if (!deleteButton) {
    return;
  }

  if (deleteButton.dataset.confirming === "true") {
    deleteStockItem(deleteButton.dataset.code);
    return;
  }

  deleteButton.dataset.confirming = "true";
  deleteButton.textContent = "Yakin hapus?";

  window.setTimeout(() => {
    if (deleteButton.isConnected) {
      deleteButton.dataset.confirming = "false";
      deleteButton.textContent = "Hapus";
    }
  }, DELETE_CONFIRM_TIMEOUT_MS);
}

/**
 * Menangani klik tombol filter status.
 * @param {MouseEvent} event
 */
function handleStatusFilterClick(event) {
  const filterButton = event.target.closest("[data-status-filter]");
  if (!filterButton) {
    return;
  }
  appState.statusFilter = filterButton.dataset.statusFilter;
  renderApp();
}

/** Menangani ketikan di kolom pencarian. */
function handleSearchInput() {
  appState.searchKeyword = elements.searchInput.value;
  renderApp();
}

/** Menangani perubahan pilihan urutan. */
function handleSortChange() {
  const selectedSortKey = elements.sortSelect.value;
  if (selectedSortKey in SORT_COMPARATORS) {
    appState.sortKey = selectedSortKey;
    renderApp();
  }
}

/** Menangani perubahan batas pengingat (H-7, H-14, H-30). */
function handleReminderChange() {
  const selectedDays = Number(elements.reminderSelect.value);
  if (Number.isInteger(selectedDays) && selectedDays > 0) {
    appState.reminderDays = selectedDays;
    renderApp();
  }
}

/** Mengisi ulang daftar dengan data contoh saat daftar kosong. */
function handleLoadSampleClick() {
  appState.stockItems = createSampleItems();

  try {
    saveStockItems(appState.stockItems);
    showFeedback(elements.listFeedback, "Data contoh dimuat.");
  } catch (error) {
    if (!(error instanceof StorageError)) {
      throw error;
    }
    showFeedback(elements.listFeedback, error.message, "warning");
  } finally {
    renderApp();
  }
}

/* ==========================================================================
   J. INISIALISASI
   ========================================================================== */

/** Menyimpan referensi elemen DOM agar tidak dicari berulang kali. */
function cacheElements() {
  elements.todayLabel = document.getElementById("today-label");
  elements.reminderBanner = document.getElementById("reminder-banner");
  elements.reminderTitle = document.getElementById("reminder-title");
  elements.reminderDetail = document.getElementById("reminder-detail");
  elements.statusFilter = document.getElementById("status-filter");
  elements.statusFilterButtons = elements.statusFilter.querySelectorAll(
    "[data-status-filter]"
  );
  elements.searchInput = document.getElementById("search-input");
  elements.sortSelect = document.getElementById("sort-select");
  elements.reminderSelect = document.getElementById("reminder-select");
  elements.sortInfo = document.getElementById("sort-info");
  elements.listFeedback = document.getElementById("list-feedback");
  elements.stockList = document.getElementById("stock-list");
  elements.emptyState = document.getElementById("empty-state");
  elements.emptyMessage = document.getElementById("empty-message");
  elements.loadSampleButton = document.getElementById("load-sample-button");
  elements.stockForm = document.getElementById("stock-form");
  elements.formFeedback = document.getElementById("form-feedback");
  elements.itemTemplate = document.getElementById("stock-item-template");
}

/** Mengisi pilihan kategori di formulir dari CATEGORY_OPTIONS. */
function renderCategoryOptions() {
  const categorySelect = elements.stockForm.elements.category;

  for (const categoryName of CATEGORY_OPTIONS) {
    categorySelect.appendChild(new Option(categoryName, categoryName));
  }
}

/** Menghubungkan setiap elemen interaktif dengan penangan event-nya. */
function bindEvents() {
  elements.stockForm.addEventListener("submit", handleFormSubmit);
  elements.stockForm.addEventListener("input", handleFormInput);
  elements.stockList.addEventListener("click", handleListClick);
  elements.statusFilter.addEventListener("click", handleStatusFilterClick);
  elements.searchInput.addEventListener("input", handleSearchInput);
  elements.sortSelect.addEventListener("change", handleSortChange);
  elements.reminderSelect.addEventListener("change", handleReminderChange);
  elements.loadSampleButton.addEventListener("click", handleLoadSampleClick);
}

/**
 * Titik masuk aplikasi: siapkan elemen, muat data, lalu tampilkan.
 * Kegagalan membaca data tidak menghentikan aplikasi; daftar dimulai kosong.
 */
function initApp() {
  cacheElements();
  renderCategoryOptions();
  bindEvents();
  renderToday();

  try {
    appState.stockItems = loadStockItems();
  } catch (error) {
    if (!(error instanceof StorageError)) {
      throw error;
    }
    console.error("Gagal memuat data stok:", error.cause);
    appState.stockItems = [];
    showFeedback(elements.listFeedback, error.message, "warning");
  } finally {
    renderApp();
  }
}

document.addEventListener("DOMContentLoaded", initApp);
