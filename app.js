/* =========================================================================
 * 単語帳 PWA - アプリケーション本体
 * ========================================================================= */
"use strict";

/* -------------------------------------------------------------------------
 * 定数
 * ------------------------------------------------------------------------- */
const APP_NAME = "単語帳";
const APP_VERSION = "1.0.0";
const BACKUP_VERSION = 2; // バックアップ形式のバージョン（アップデート対応）

const DB_NAME = "vocab-pwa-db";
const DB_VERSION = 1;
const STORE_DECKS = "decks";
const STORE_WORDS = "words";
const STORE_META = "meta";
const STORE_TESTS = "tests";

// 暗記スコア設定
const SCORE_MIN = 0.10;
const SCORE_MAX = 5.00;
const SCORE_INIT = 1.0;

// テストタイマー（秒）
const TIME_OPEN_LIMIT = 15; // 1単語の開放制限時間
const TIME_FORCE_QUIT = 30; // これを超えたらテスト自体を強制終了

// ミス強制終了（「わからなかった」＋「一部だけわかった」の合計がこの回数に達したら終了）
const MISS_LIMIT = 10;

// 学習時間（ストップウォッチ）
const STUDY_META_KEY = "studyTime";   // metaストアの保存キー
const STUDY_HISTORY_MAX = 7;          // 履歴として保持する日数
const STUDY_FLUSH_INTERVAL = 30;      // 秒ごとにIndexedDBへ保存

const ENC_UTF8 = "utf-8";
const ENC_SHIFT_JIS = "shift-jis";

/* -------------------------------------------------------------------------
 * ユーティリティ
 * ------------------------------------------------------------------------- */
const $ = (id) => document.getElementById(id);

function uid() {
  return "d" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

// 時間（ミリ秒）を「X時間Y分Z秒」形式に整形
function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return h + "時間" + m + "分" + s + "秒";
  if (m > 0) return m + "分" + s + "秒";
  return s + "秒";
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function showToast(msg, duration = 2600) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => t.classList.add("hidden"), duration);
}

/* -------------------------------------------------------------------------
 * 発音（Web Speech API）
 * ------------------------------------------------------------------------- */
let currentUtterance = null;

function speakEnglish(text) {
  if (!text) return;
  if (!("speechSynthesis" in window)) {
    showToast("このブラウザでは発音に対応していません");
    return;
  }
  // 直前の発音を中断して重なりを防ぐ
  window.speechSynthesis.cancel();
  currentUtterance = new SpeechSynthesisUtterance(String(text));
  currentUtterance.lang = "en-US";
  // 英語音声を優先して選択（なければ既定音声にフォールバック）
  const voices = window.speechSynthesis.getVoices();
  const enVoice = voices.find((v) => v.lang.startsWith("en"));
  if (enVoice) currentUtterance.voice = enVoice;
  currentUtterance.rate = 1.0;
  currentUtterance.pitch = 1.0;
  window.speechSynthesis.speak(currentUtterance);
}

/* -------------------------------------------------------------------------
 * IndexedDB データ層
 * ------------------------------------------------------------------------- */
const db = {
  _conn: null,

  open() {
    if (this._conn) return Promise.resolve(this._conn);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains(STORE_DECKS)) {
          d.createObjectStore(STORE_DECKS, { keyPath: "id" });
        }
        if (!d.objectStoreNames.contains(STORE_WORDS)) {
          const s = d.createObjectStore(STORE_WORDS, { keyPath: "id", autoIncrement: true });
          s.createIndex("deckId", "deckId", { unique: false });
        }
        if (!d.objectStoreNames.contains(STORE_META)) {
          d.createObjectStore(STORE_META, { keyPath: "key" });
        }
        if (!d.objectStoreNames.contains(STORE_TESTS)) {
          const s = d.createObjectStore(STORE_TESTS, { keyPath: "id", autoIncrement: true });
          s.createIndex("deckId", "deckId", { unique: false });
          s.createIndex("date", "date", { unique: false });
        }
      };
      req.onsuccess = () => {
        this._conn = req.result;
        resolve(this._conn);
      };
      req.onerror = () => reject(req.error);
    });
  },

  getAll(store) {
    return this.open().then((conn) =>
      new Promise((res, rej) => {
        const tx = conn.transaction(store, "readonly");
        const r = tx.objectStore(store).getAll();
        r.onerror = () => rej(r.error);
        r.onsuccess = () => res(r.result);
      })
    );
  },

  getAllByIndex(store, indexName, value) {
    return this.open().then((conn) =>
      new Promise((res, rej) => {
        const tx = conn.transaction(store, "readonly");
        const r = tx.objectStore(store).index(indexName).getAll(IDBKeyRange.only(value));
        r.onerror = () => rej(r.error);
        r.onsuccess = () => res(r.result);
      })
    );
  },

  get(store, key) {
    return this.open().then((conn) =>
      new Promise((res, rej) => {
        const tx = conn.transaction(store, "readonly");
        const r = tx.objectStore(store).get(key);
        r.onerror = () => rej(r.error);
        r.onsuccess = () => res(r.result);
      })
    );
  },

  put(store, value) {
    return this.open().then((conn) =>
      new Promise((res, rej) => {
        const tx = conn.transaction(store, "readwrite");
        const r = tx.objectStore(store).put(value);
        r.onerror = () => rej(r.error);
        r.onsuccess = () => res(r.result);
      })
    );
  },

  del(store, key) {
    return this.open().then((conn) =>
      new Promise((res, rej) => {
        const tx = conn.transaction(store, "readwrite");
        tx.objectStore(store).delete(key);
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      })
    );
  },

  delByIndex(store, indexName, value) {
    return this.open().then((conn) =>
      new Promise((res, rej) => {
        const tx = conn.transaction(store, "readwrite");
        const storeObj = tx.objectStore(store);
        const keysReq = storeObj.index(indexName).getAllKeys(IDBKeyRange.only(value));
        keysReq.onsuccess = () => {
          keysReq.result.forEach((k) => storeObj.delete(k));
        };
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      })
    );
  },
};

/* -------------------------------------------------------------------------
 * アプリ状態
 * ------------------------------------------------------------------------- */
const App = {
  decks: [],           // 単語帳一覧
  currentDeck: null,   // 表示中の単語帳
  currentWords: [],    // 表示中の単語帳の単語
  cachedWords: {},     // deckId -> words（テスト中の一時取得用にも）
  sortMode: "order",
};

/* -------------------------------------------------------------------------
 * 画面遷移
 * ------------------------------------------------------------------------- */
const SCREENS = { home: "homeScreen", deck: "deckScreen", backup: "backupScreen", study: "studyScreen" };

function showScreen(name) {
  Object.values(SCREENS).forEach((id) => $(id).classList.remove("active"));
  $(SCREENS[name]).classList.add("active");

  const label = $("screenLabel");
  const title = $("screenTitle");
  const backBtn = $("backButton");
  if (name === "home") {
    label.textContent = "Library";
    title.textContent = APP_NAME;
    $("openMenuButton").classList.remove("hidden");
    backBtn.classList.add("hidden");
  } else if (name === "deck") {
    label.textContent = "単語帳";
    title.textContent = App.currentDeck ? App.currentDeck.name : "";
    $("openMenuButton").classList.remove("hidden");
    backBtn.classList.remove("hidden");
  } else if (name === "backup") {
    label.textContent = "設定";
    title.textContent = "バックアップ / 設定";
    $("openMenuButton").classList.remove("hidden");
    backBtn.classList.remove("hidden");
  } else if (name === "study") {
    label.textContent = "Study";
    title.textContent = "学習時間";
    $("openMenuButton").classList.remove("hidden");
    backBtn.classList.remove("hidden");
  }
  window.scrollTo(0, 0);
}

function closeMenu(force = false) {
  $("menuBackdrop").classList.add("hidden");
  $("drawer").classList.remove("open");
  if (force) document.body.style.overflow = "";
}

function openMenu() {
  $("menuBackdrop").classList.remove("hidden");
  $("drawer").classList.add("open");
  document.body.style.overflow = "hidden";
}

/* -------------------------------------------------------------------------
 * ホーム（単語帳一覧）
 * ------------------------------------------------------------------------- */
async function loadDecks() {
  App.decks = await db.getAll(STORE_DECKS);
  App.decks.sort((a, b) => (a.order || 0) - (b.order || 0));
  renderDeckList();
}

function renderDeckList() {
  const list = $("deckList");
  $("deckCount").textContent = App.decks.length + "件";
  if (App.decks.length === 0) {
    list.className = "deck-grid empty-state";
    list.textContent = "まだ単語帳がありません。「CSVを追加」から読み込んでください。";
    return;
  }
  list.className = "deck-grid";
  list.innerHTML = App.decks.map((deck) => {
    const avg = deck.avgScore != null ? Number(deck.avgScore).toFixed(2) : "-";
    const wc = deck.wordCount != null ? deck.wordCount : "-";
    return `
      <div class="deck-card" data-id="${esc(deck.id)}">
        <div class="deck-main">
          <button class="deck-open" type="button">${esc(deck.name)}
            <span class="deck-count">${esc(wc)}単語</span>
          </button>
          <div class="deck-actions">
            <button class="mini-button" data-act="rename" type="button">名前変更</button>
            <button class="mini-button danger" data-act="delete" type="button">削除</button>
          </div>
        </div>
        <div class="deck-meta">平均スコア ${avg}</div>
      </div>`;
  }).join("");
}

function bindDeckList() {
  $("deckList").addEventListener("click", (e) => {
    const card = e.target.closest(".deck-card");
    if (!card) return;
    const deckId = card.dataset.id;
    const btn = e.target.closest("button");
    if (btn) {
      const act = btn.dataset.act;
      if (act === "rename") return renameDeck(deckId);
      if (act === "delete") return deleteDeck(deckId);
      if (btn.classList.contains("deck-open")) return openDeck(deckId);
      return;
    }
    openDeck(deckId);
  });
}

async function openDeck(deckId) {
  const deck = App.decks.find((d) => String(d.id) === String(deckId));
  if (!deck) return;
  if (Test.running) finishTest(false); // 別デッキへ移動時はテストを終了
  App.currentDeck = deck;
  App.currentWords = await db.getAllByIndex(STORE_WORDS, "deckId", deck.id);
  Test.reviewList = []; // 単語帳ごとに復習リストをリセット
  showScreen("deck");
  switchPanel(true); // 常に一覧タブから開く
  renderDeckStats();
  renderWordList();
}

async function renameDeck(deckId) {
  const deck = App.decks.find((d) => String(d.id) === String(deckId));
  if (!deck) return;
  const name = prompt("新しい単語帳名を入力してください", deck.name);
  if (name == null || name.trim() === "") return;
  deck.name = name.trim();
  await db.put(STORE_DECKS, deck);
  loadDecks();
  showToast("名前を変更しました");
}

async function deleteDeck(deckId) {
  if (!confirm("この単語帳と、含まれる単語をすべて削除しますか？")) return;
  const deck = App.decks.find((d) => String(d.id) === String(deckId));
  const realId = deck ? deck.id : deckId;
  await db.del(STORE_DECKS, realId);
  await db.delByIndex(STORE_WORDS, "deckId", realId);
  await db.delByIndex(STORE_TESTS, "deckId", realId);
  delete App.cachedWords[String(realId)];
  loadDecks();
  showToast("単語帳を削除しました");
}

/* -------------------------------------------------------------------------
 * CSV インポート
 * ------------------------------------------------------------------------- */
function parseCSV(text) {
  const rows = [];
  let row = [];
  let cur = "";
  let inQuote = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuote) {
      if (c === '"') {
        if (text[i + 1] === '"') { cur += '"'; i++; }
        else inQuote = false;
      } else cur += c;
    } else if (c === '"') {
      inQuote = true;
    } else if (c === ",") {
      row.push(cur); cur = "";
    } else if (c === "\n") {
      row.push(cur); cur = ""; rows.push(row); row = [];
    } else if (c === "\r") {
      // 無視
    } else {
      cur += c;
    }
  }
  if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

function decodeBuffer(buffer) {
  // BOM付きUTF-8
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(buffer.subarray(3));
  }
  // まずUTF-8でフォールトレスデコード（無効バイトはU+FFFDへ）
  const utf8 = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
  // U+FFFD(=不正バイト)が含まれないならそのままUTF-8
  if (utf8.indexOf("\uFFFD") === -1) return utf8;
  // 不正バイトあり → Shift_JISとして再デコード
  try {
    return new TextDecoder(ENC_SHIFT_JIS).decode(buffer);
  } catch (e) {
    return utf8;
  }
}

let pendingImports = [];

// ファイルを文字列として安全に読み込む（.text() を優先し、失敗時は arrayBuffer+decodeBuffer へフォールバック）
function readFileAsText(file) {
  // 1) file.text() は UTF-8 としてデコードする（BOM は手動除去）。
  //    無効バイト(U+FFFD)が含まれれば Shift_JIS 等の可能性があるので arrayBuffer へフォールバック。
  if (typeof file.text === "function") {
    return file.text().then((text) => {
      if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
      if (text.indexOf("\uFFFD") === -1) return text; // 合法 UTF-8
      return file.arrayBuffer().then((buf) => decodeBuffer(new Uint8Array(buf)));
    }).catch((e) => {
      // file.text() 未対応/失敗 → arrayBuffer へフォールバック
      return file.arrayBuffer().then((buf) => decodeBuffer(new Uint8Array(buf)));
    });
  }
  // 2) フォールバック: arrayBuffer -> decode
  return file.arrayBuffer().then((buf) => decodeBuffer(new Uint8Array(buf)));
}

// CSVの列構成を自動判定して単語データを取り出す
// ・ヘッダー行（単語/英単語/意味/番号 など）があれば列位置を判定
// ・ヘッダーがなくても先頭列が数値のみ（番号列）ならずらす
const TERM_HEADER = /^(英単語|単語|term|word|vocab|vocabulary|表\d*)$/i;
const MEANING_HEADER = /^(意味|meaning|和訳|日本語|定義|訳|gloss)$/i;
const NUM_HEADER = /^(番号|no\.?|number|id|#|順番|index)$/i;

function extractTerms(rows) {
  if (!rows.length) return [];
  const header = rows[0].map((c) => (c || "").trim());
  const isHeaderRow = header.some((c) => TERM_HEADER.test(c) || MEANING_HEADER.test(c) || NUM_HEADER.test(c));

  let termIdx = 0;
  let meaningIdx = 1;
  let startRow = 0;

  if (isHeaderRow) {
    startRow = 1;
    const t = header.findIndex((c) => TERM_HEADER.test(c));
    const m = header.findIndex((c) => MEANING_HEADER.test(c));
    if (t >= 0) termIdx = t;
    if (m >= 0) meaningIdx = m;
    if (t < 0 && m >= 0) termIdx = m === 0 ? 1 : 0;
    if (m < 0 && t >= 0) meaningIdx = t === 0 ? 1 : 0;
  } else {
    // ヘッダーなし: 上位行の先頭列がすべて数値なら番号列とみなす
    const sample = rows.slice(0, 10).filter((r) => r.length > 2);
    if (sample.length >= 3 && sample.every((r) => /^\d+$/.test((r[0] || "").trim()))) {
      termIdx = 1;
      meaningIdx = 2;
    }
  }

  const terms = [];
  for (let i = startRow; i < rows.length; i++) {
    const r = rows[i];
    const term = (r[termIdx] || "").trim();
    const meaning = (r[meaningIdx] || "").trim();
    if (!term) continue;
    terms.push({ term, meaning });
  }
  return terms;
}

function handleCsvFiles(files) {
  if (!files || files.length === 0) return;
  closeMenu(true);
  // FileList には forEach が無いため、必ずここで配列化する
  const fileList = Array.from(files);
  const reads = fileList.map((file) =>
    readFileAsText(file).catch((e) => {
      throw new Error("ファイル '" + (file && file.name) + "' の読み込み失敗: " + (e && e.message ? e.message : e));
    })
  );
  Promise.all(reads).then((texts) => {
    const result = [];
    fileList.forEach((file, idx) => {
      const rows = parseCSV(texts[idx]);
      const name = file.name.replace(/\.csv$/i, "") || "単語帳";
      const terms = extractTerms(rows);
      if (terms.length) result.push({ deckName: name, terms });
    });
    if (result.length === 0) { showToast("読み込める単語がありません"); return; }
    pendingImports = result;
    showScreen("home");
    renderImportPreview();
    $("importPreviewPanel").classList.remove("hidden");
    $("importPreviewPanel").scrollIntoView({ behavior: "smooth", block: "start" });
    }).catch((e) => {
    console.error("CSV読み込みエラー:", e);
    showToast("CSVの読み込みに失敗しました: " + (e && e.message ? e.message : e));
    $("csvInput").value = "";
  });
}

function renderImportPreview() {
  const list = $("importPreviewList");
  list.innerHTML = pendingImports.map((imp) => `
    <div class="preview-card">
      <div class="section-head">
        <strong>${esc(imp.deckName)}</strong>
        <span class="muted">${imp.terms.length}語</span>
      </div>
      <div class="preview-samples">
        ${imp.terms.slice(0, 4).map((t) => `<div><b>${esc(t.term)}</b> — ${esc(t.meaning)}</div>`).join("")}
        ${imp.terms.length > 4 ? `<div class="muted">...ほか ${imp.terms.length - 4}語</div>` : ""}
      </div>
    </div>`).join("");
}

async function confirmImport() {
  try {
    for (const imp of pendingImports) {
      const deckId = uid();
      const deck = { id: deckId, name: imp.deckName, order: Date.now(), wordCount: imp.terms.length, avgScore: SCORE_INIT };
      await db.put(STORE_DECKS, deck);
      for (const t of imp.terms) {
        await db.put(STORE_WORDS, { deckId, term: t.term, meaning: t.meaning, score: SCORE_INIT, tested: false });
      }
    }
    const total = pendingImports.reduce((s, x) => s + x.terms.length, 0);
    pendingImports = [];
    $("importPreviewPanel").classList.add("hidden");
    $("csvInput").value = "";
    await loadDecks();
    showToast(total + "語をインポートしました");
  } catch (e) {
    console.error("インポート保存エラー:", e);
    showToast("保存に失敗しました: " + (e && e.message ? e.message : e));
  }
}

/* -------------------------------------------------------------------------
 * 単語一覧（カードUI）
 * ------------------------------------------------------------------------- */
function filteredWords() {
  const q = ($("searchInput").value || "").trim().toLowerCase();
  let words = App.currentWords;
  if (q) {
    words = words.filter((w) =>
      (w.term || "").toLowerCase().includes(q) || (w.meaning || "").toLowerCase().includes(q)
    );
  }
  if (App.sortMode === "scoreAsc") words = words.slice().sort((a, b) => (a.score||0) - (b.score||0));
  else if (App.sortMode === "scoreDesc") words = words.slice().sort((a, b) => (b.score||0) - (a.score||0));
  else if (App.sortMode === "term") words = words.slice().sort((a, b) => String(a.term).localeCompare(String(b.term)));
  return words;
}

function renderWordList() {
  const list = $("cardList");
  const words = filteredWords();
  if (words.length === 0) {
    list.className = "word-grid empty-state";
    list.innerHTML = "<div>条件に一致する単語がありません</div>";
    return;
  }
  list.className = "word-grid";
  list.innerHTML = words.map((w) => `
    <div class="flip-card" data-id="${w.id}">
      <div class="flip-inner">
        <div class="flip-face flip-front">
          <span class="flip-term">${esc(w.term)}</span>
          <button class="speaker-button" type="button" data-term="${esc(w.term)}" title="発音">🔊</button>
          <button class="lookup-button" type="button" data-term="${esc(w.term)}" data-meaning="${esc(w.meaning || "")}" title="由来・語源・用法を調べる">🔍</button>
          <span class="flip-score">score ${(w.score||SCORE_INIT).toFixed(2)}</span>
        </div>
        <div class="flip-face flip-back">
          <span class="flip-meaning">${w.meaning ? esc(w.meaning) : "<i>（意味なし）</i>"}</span>
          <span class="flip-score">score ${(w.score||SCORE_INIT).toFixed(2)}</span>
          <button class="mini-button" data-act="edit" type="button">編集</button>
        </div>
      </div>
    </div>`).join("");
}

function bindWordList() {
  document.body.addEventListener("click", (e) => {
    const card = e.target.closest(".flip-card");
    if (!card) return;
    const speakerBtn = e.target.closest(".speaker-button");
    if (speakerBtn) {
      e.stopPropagation();
      speakEnglish(speakerBtn.dataset.term || "");
      return;
    }
    const lookupBtn = e.target.closest(".lookup-button");
    if (lookupBtn) {
      e.stopPropagation();
      const term = lookupBtn.dataset.term || "";
      const meaning = lookupBtn.dataset.meaning || "";
      openChatGPT(term, meaning);
      return;
    }
    const editBtn = e.target.closest('[data-act="edit"]');
    if (editBtn) return addNewWord(card.dataset.id);
    card.classList.toggle("flipped");
  });
  $("searchInput").addEventListener("input", renderWordList);
  $("sortSelect").addEventListener("change", (e) => {
    App.sortMode = e.target.value;
    renderWordList();
  });
}

/* -------------------------------------------------------------------------
 * ChatGPT 連携（Web版 へ遷移 + 定型文コピー）
 * ------------------------------------------------------------------------- */
function openChatGPT(term, meaning) {
  const text = `英単語「${term}」について教えてください。

この単語帳に登録されている意味は以下の通りです：
${meaning || "（意味未登録）"}

上記のすべての意味について、以下を日本語で教えてください。

1. 由来・語源
どの言語から来た言葉か、どのように意味が変遷してきたかを教えてください。

2. 用法
品詞や、どんな文脈・場面で使われるか、上記のそれぞれの意味に応じた使い分けや注意点があれば教えてください。

3. 用例
上記のそれぞれの意味に沿った例文を1〜2文ずつと、その和訳を教えてください。`;

  navigator.clipboard
    .writeText(text)
    .then(() => {
      window.open("https://chat.openai.com/", "_blank");
      showToast("定型文をコピーし、ChatGPTを開きました");
    })
    .catch(() => {
      window.open("https://chat.openai.com/", "_blank");
      showToast("ChatGPTを開きました（コピーに失敗しました）");
    });
}

async function addNewWord(wordId) {
  if (wordId) {
    const w = App.currentWords.find((x) => String(x.id) === String(wordId));
    if (!w) return;
    const term = prompt("用語を編集", w.term);
    if (term == null) return;
    const meaning = prompt("意味を編集", w.meaning);
    if (meaning == null) return;
    w.term = term.trim();
    w.meaning = meaning.trim();
    await db.put(STORE_WORDS, w);
    App.currentWords = await db.getAllByIndex(STORE_WORDS, "deckId", App.currentDeck.id);
    renderWordList();
    showToast("編集しました");
  }
}

function renderDeckStats() {
  const stats = $("deckStats");
  const words = App.currentWords;
  const avg = words.length
    ? (words.reduce((s, w) => s + (w.score || SCORE_INIT), 0) / words.length).toFixed(2)
    : "-";
  stats.innerHTML = `
    <div class="stat"><b>${words.length}</b><span>単語数</span></div>
    <div class="stat"><b>${avg}</b><span>平均スコア</span></div>`;
}

/* -------------------------------------------------------------------------
 * バックアップ / 復元
 * ------------------------------------------------------------------------- */
async function exportBackup() {
  const decks = await db.getAll(STORE_DECKS);
  const words = await db.getAll(STORE_WORDS);
  const tests = await db.getAll(STORE_TESTS);
  const meta = await db.getAll(STORE_META); // 学習時間などのメタ情報を含める
  const payload = {
    app: "vocab-pwa",
    backupVersion: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    decks,
    words,
    tests,
    meta,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `単語帳_backup_${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast("JSONバックアップを書き出しました");
}

async function restoreBackup(file) {
  if (!file) return;
  const text = await file.text();
  let data;
  try { data = JSON.parse(text); } catch (e) { showToast("JSONとして読み込めません"); return; }

  // バージョンチェック（アップデート対応）
  if (data.app !== "vocab-pwa") { showToast("このアプリのバックアップではありません"); return; }
  const v = Number(data.backupVersion || 0);
  if (v > BACKUP_VERSION) { showToast("新しいバージョンのバックアップです"); return; }

  if (!confirm("現在のデータをすべて置き換えて復元します。よろしいですか？")) { return; }

  for (const store of [STORE_DECKS, STORE_WORDS, STORE_TESTS]) {
    const conn = await db.open();
    await new Promise((res, rej) => {
      const tx = conn.transaction(store, "readwrite");
      tx.objectStore(store).clear();
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
  }
  const decks = data.decks || [];
  const words = data.words || [];
  const tests = data.tests || [];
  const meta = data.meta || []; // 旧バージョンのバックアップには meta がないため || [] で互換維持
  for (const item of decks) await db.put(STORE_DECKS, item);
  for (const item of words) await db.put(STORE_WORDS, item);
  for (const item of tests) await db.put(STORE_TESTS, item);
  for (const item of meta) await db.put(STORE_META, item);

  await loadDecks();
  showToast(`復元しました（単語帳${decks.length}件 / 単語${words.length}語）`);
}

/* -------------------------------------------------------------------------
 * 学習時間（ストップウォッチ）
 * - アプリをフォアグラウンドで開いている間のみ計測する
 * - 毎日0時にリセット（日付が変わったら保存して0から計測し直す）
 * - 30秒ごと、および画面が非表示/クローズされる直前にIndexedDBへ保存する
 * ------------------------------------------------------------------------- */
const StudyTimer = {
  date: "",        // 現在計測中の日付キー（YYYY-M-D）
  ms: 0,           // 当日の累積ミリ秒（メモリ上）
  history: [],     // 過去の記録 [{ date, ms }] 直近7日
  running: false,
  lastTickAt: 0,
  tickId: null,    // 1秒毎の加算タイマー
  flushId: null,   // 定期保存タイマー

  // IndexedDBから復元して開始
  async init() {
    let rec = null;
    try {
      rec = await db.get(STORE_META, STUDY_META_KEY);
    } catch (e) {
      console.warn("学習時間の読み込みに失敗しました:", e);
    }
    this.date = rec && rec.date ? rec.date : todayKey();
    this.ms = rec && typeof rec.ms === "number" ? rec.ms : 0;
    this.history = rec && Array.isArray(rec.history) ? rec.history : [];

    // 前回終了時から日付が変わっていたらリセット（0時を跨いだ場合もここで捕捉）
    if (this.date !== todayKey()) {
      this.rollDate();
    }

    this.start();
  },

  // フォアグラウンド表示中なら計測開始
  start() {
    if (this.running) return;
    if (document.visibilityState !== "visible") return;
    this.running = true;
    this.lastTickAt = Date.now();
    this.tickId = setInterval(() => this.tick(), 1000);
    this.flushId = setInterval(() => this.flush(), STUDY_FLUSH_INTERVAL * 1000);
  },

  // 計測停止（バックグラウンド/画面ロック時）。停止前に保存する。
  stop() {
    if (!this.running) return;
    this.tick();
    this.running = false;
    clearInterval(this.tickId);
    clearInterval(this.flushId);
    this.tickId = null;
    this.flushId = null;
    this.flush();
  },

  // 経過時間を加算し、日付ローリングをチェック
  tick() {
    const now = Date.now();
    if (this.running) {
      this.ms += Math.max(0, now - this.lastTickAt);
    }
    this.lastTickAt = now;
    if (this.date !== todayKey()) {
      this.rollDate();
      this.flush();
    }
    // 学習時間画面が開いていたら表示を更新
    if (SCREENS.study && $(SCREENS.study).classList.contains("active")) {
      this.renderToday();
    }
  },

  // 日付が変わったら現在の記録を履歴へ退避し、0から計測し直す
  rollDate() {
    if (this.ms > 0) {
      this.history.unshift({ date: this.date, ms: this.ms });
      this.history = this.history.slice(0, STUDY_HISTORY_MAX);
    }
    this.date = todayKey();
    this.ms = 0;
  },

  // IndexedDBへ保存（fire-and-forget）
  flush() {
    const record = {
      key: STUDY_META_KEY,
      date: this.date,
      ms: this.ms,
      history: this.history.slice(0, STUDY_HISTORY_MAX),
      updatedAt: new Date().toISOString(),
    };
    db.put(STORE_META, record).catch((e) => console.warn("学習時間の保存に失敗しました:", e));
  },

  // 学習時間画面の「今日」表示を更新
  renderToday() {
    const el = $("studyTodayTime");
    if (el) el.textContent = formatDuration(this.ms);
    const d = $("studyDateLabel");
    if (d) d.textContent = this.date;
  },

  // 学習時間画面全体を描画
  render() {
    this.renderToday();
    const list = $("studyHistoryList");
    if (!list) return;
    const items = this.history.filter((h) => h && h.ms > 0);
    if (!items.length) {
      list.className = "study-history empty-state";
      list.innerHTML = "まだ記録がありません。";
      return;
    }
    list.className = "study-history";
    list.innerHTML = items
      .map((h) => `<div class="study-history-item"><span class="study-history-date">${esc(h.date)}</span><b>${formatDuration(h.ms)}</b></div>`)
      .join("");
  },
};

function renderStudyScreen() {
  StudyTimer.render();
}

/* -------------------------------------------------------------------------
 * 単語テスト
 * ------------------------------------------------------------------------- */
const Test = {
  running: false,
  seq: [],          // 出題オブジェクト列 { word, elapsed }
  index: 0,
  revealed: false,
  startTime: 0,
  timerId: null,
  results: [],      // { wordId, result, elapsed }
  partialList: [],
  unknownList: [],
  filter: "all",
  reviewList: [],   // 前回のテストで「一部/わからなかった」単語（復習モード用）
  partialCount: 0,  // 「一部だけわかった」押下回数（通常テストのみカウント）
  unknownCount: 0,  // 「わからなかった」押下回数（通常テストのみカウント）
  missLimit: MISS_LIMIT, // 合計（わからなかった＋一部だけわかった）がこの回数に達したら強制終了
  paused: false,    // 一時停止中か
  pausedAt: 0       // 一時停止した時刻（performance.now基準）
};

// 重み付きランダムシャッフル（非復元抽出）
// weightFn で各アイテムの重みを返す。重みが大きいほど先に選ばれやすく、
// 毎回異なる順序になる（タスクキル後も同じ出題順にならない）。
function weightedRandomShuffle(items, weightFn) {
  const pool = items.map((item) => ({ item, weight: weightFn(item) }));
  const result = [];
  while (pool.length > 0) {
    let total = 0;
    for (const p of pool) total += p.weight;
    let r = Math.random() * total;
    let idx = 0;
    for (let i = 0; i < pool.length; i++) {
      r -= pool[i].weight;
      if (r <= 0) { idx = i; break; }
    }
    result.push(pool.splice(idx, 1)[0].item);
  }
  return result;
}

function buildTestSequence() {
  let seq;
  if (Test.filter === "review") {
    // 前回テストでできなかった単語のみ出題（重複排除、ランダム順）
    const seen = new Set();
    seq = Test.reviewList.filter((w) => {
      const k = String(w.id);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    for (let i = seq.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [seq[i], seq[j]] = [seq[j], seq[i]];
    }
  } else {
    seq = App.currentWords.slice();
    switch (Test.filter) {
      case "low": {
        // スコア帯別・重み付きランダム出題（合計20語を目指す）
        // 帯A: score <= 1.0（最大14語）、帯B: 1.0 < score <= 2.5（最大4語）、帯C: score > 2.5（最大2語）
        // 不足分は A → B → C の順で補う（重複なし）
        const BAND_A_MAX = 1.0;
        const BAND_B_MAX = 2.5;
        const BAND_A_TARGET = 14;
        const BAND_B_TARGET = 4;
        const BAND_C_TARGET = 2;
        const TOTAL_TARGET = 20;

        const bands = { A: [], B: [], C: [] };
        for (const w of seq) {
          const s = w.score || SCORE_INIT;
          if (s <= BAND_A_MAX) bands.A.push(w);
          else if (s <= BAND_B_MAX) bands.B.push(w);
          else bands.C.push(w);
        }

        const weight = (w) => SCORE_MAX - (w.score || SCORE_INIT) + SCORE_MIN;

        const pickedA = weightedRandomShuffle(bands.A, weight).slice(0, BAND_A_TARGET);
        const pickedB = weightedRandomShuffle(bands.B, weight).slice(0, BAND_B_TARGET);
        const pickedC = weightedRandomShuffle(bands.C, weight).slice(0, BAND_C_TARGET);

        let combined = [...pickedA, ...pickedB, ...pickedC];
        const pickedIds = new Set(combined.map((w) => String(w.id)));

        // 不足分を A → B → C の順で補う（既に選ばれた単語は除外）
        if (combined.length < TOTAL_TARGET) {
          for (const band of [bands.A, bands.B, bands.C]) {
            if (combined.length >= TOTAL_TARGET) break;
            const remaining = band.filter((w) => !pickedIds.has(String(w.id)));
            const shuffled = weightedRandomShuffle(remaining, weight);
            const need = TOTAL_TARGET - combined.length;
            const take = Math.min(need, shuffled.length);
            combined.push(...shuffled.slice(0, take));
            shuffled.slice(0, take).forEach((w) => pickedIds.add(String(w.id)));
          }
        }

        // 帯の境目がわからないよう、全体を再シャッフル
        seq = weightedRandomShuffle(combined, () => 1.0);
        break;
      }
      case "untested":
        seq.sort((a, b) => {
          const au = a.tested ? 1 : 0;
          const bu = b.tested ? 1 : 0;
          return au - bu;
        });
        break;
      default: {
        // ② 全単語（all）はランダム順（Fisher–Yates）
        for (let i = seq.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [seq[i], seq[j]] = [seq[j], seq[i]];
        }
        break;
      }
    }
  }
  Test.seq = seq.map((w) => ({ word: JSON.parse(JSON.stringify(w)), elapsed: 0 }));
}

function startTest() {
  Test.filter = $("testModeSelect").value;
  if (!App.currentWords.length) { showToast("単語がありません"); return; }
  if (Test.filter === "review" && !Test.reviewList.length) {
    showToast("復習する単語がありません。先にテストを行ってください。");
    return;
  }
  // テスト別画面へ遷移
  $("deckScreen").classList.remove("active");
  $("testScreen").classList.add("active");
  // testRunning / testSummary を testScreen に移動
  const testScreenContent = $("testScreenContent");
  const testRunning = $("testRunning");
  const testSummary = $("testSummary");
  if (testRunning.parentElement !== testScreenContent) testScreenContent.appendChild(testRunning);
  if (testSummary.parentElement !== testScreenContent) testScreenContent.appendChild(testSummary);
  Test.running = true;
  setPaused(false); // 前回の停止状態が残っていないようにリセット
  switchPanel(false); // テスト開始時に必ずテスト画面へ切り替え
  Test.index = 0;
  Test.results = [];
  Test.partialList = [];
  Test.unknownList = [];
  Test.partialCount = 0;
  Test.unknownCount = 0;
  updateMissCounter();
  buildTestSequence();
  if (!Test.seq.length) {
    Test.running = false;
    showToast("テスト対象の単語がありません");
    return;
  }

  $("testIdle").classList.add("hidden");
  $("testRunning").classList.remove("hidden");
  $("testSummary").classList.add("hidden");
  renderTestQuestion();
}

function renderTestQuestion() {
  const item = Test.seq[Test.index];
  if (!item) { finishTest(false); return; }
  Test.revealed = false;
  $("testProgress").textContent = `${Test.index + 1} / ${Test.seq.length}`;
  $("testTerm").textContent = item.word.term;
  $("testMeaning").textContent = item.word.meaning || "（意味なし）";
  $("answerPanel").classList.add("hidden");
  $("revealButton").disabled = false;
  // 意味確認前のみ発音ボタンを表示・有効化
  const speakBtn = $("testSpeakButton");
  speakBtn.dataset.term = item.word.term;
  speakBtn.disabled = false;
  speakBtn.classList.remove("hidden");
  speakBtn.onclick = (e) => {
    e.stopPropagation();
    speakEnglish(speakBtn.dataset.term || "");
  };
  Test.startTime = performance.now();
  startTimer();
  updateMissCounter();
  // 単語切り替わり時に自動読み上げ（毎回）
  speakEnglish(item.word.term);
}

// テスト中の「わからなかった／一部」カウンタ表示を更新
// ミスは合計（わからなかった＋一部だけわかった）でカウントし、合計10回で強制終了する
function updateMissCounter() {
  const counter = $("missCounter");
  if (!counter) return;
  const isReview = Test.filter === "review";
  counter.style.display = isReview ? "none" : "flex";
  const total = Test.unknownCount + Test.partialCount;
  const t = $("missTotalCount");
  const u = $("missUnknownCount");
  const p = $("missPartialCount");
  if (t) t.textContent = String(total);
  if (u) u.textContent = String(Test.unknownCount);
  if (p) p.textContent = String(Test.partialCount);
}

/* 一時停止 / 再開
 * ・タイマー（15秒表示・30秒強制終了）を完全停止する
 * ・再開時に経過時間を補正し、続きから計測する
 * ・一時停止中は単語タップ・回答操作を無効化する
 */
function setPaused(paused) {
  if (!Test.running) return;
  if (paused && !Test.paused) {
    Test.paused = true;
    Test.pausedAt = performance.now();
    stopTimer();
    const p = $("pauseTestButton");
    if (p) p.textContent = "▶ 再開";
    $("testRunning").classList.add("is-paused");
  } else if (!paused && Test.paused) {
    const dur = performance.now() - Test.pausedAt;
    Test.startTime += dur; // 停止時間ぶんだけ開始時刻をずらして経過時間を補正
    Test.paused = false;
    Test.pausedAt = 0;
    const p = $("pauseTestButton");
    if (p) p.textContent = "⏸ 一時停止";
    $("testRunning").classList.remove("is-paused");
    startTimer(); // 補正後の startTime で続きから再開
  }
}

function startTimer() {
  cancelAnimationFrame(Test.timerId);
  const start = Test.startTime;
  const bar = $("timerBar");
  const text = $("timerText");

  const tick = (now) => {
    const elapsed = (now - start) / 1000;
    Test.seq[Test.index].elapsed = elapsed;

    if (elapsed >= TIME_FORCE_QUIT) { finishTest(true); return; }

    const remain = Math.max(0, TIME_OPEN_LIMIT - elapsed);
    const pct = clamp(remain / TIME_OPEN_LIMIT, 0, 1);
    bar.style.transform = "scaleX(" + pct + ")";
    text.textContent = remain.toFixed(1) + "秒";
    text.classList.toggle("warning", remain <= 10);

    if (remain <= 10 && !Test.revealed) revealAnswer();

    Test.timerId = requestAnimationFrame(tick);
  };
  Test.timerId = requestAnimationFrame(tick);
}

function stopTimer() {
  if (Test.timerId) { cancelAnimationFrame(Test.timerId); Test.timerId = null; }
}

function revealAnswer() {
  if (Test.revealed) return;
  if (Test.paused) return; // 一時停止中は操作不可
  Test.revealed = true;
  $("answerPanel").classList.remove("hidden");
  // 意味確認後も発音ボタンは表示し続ける
}

/* -------------------------------------------------------------------------
 * 回答処理・スコア・終了・結果表示
 * ------------------------------------------------------------------------- */
function onAnswer(result) {
  if (!Test.running || !Test.revealed) return;
  if (Test.paused) return; // 一時停止中は操作不可
  const item = Test.seq[Test.index];
  const elapsed = item.elapsed;
  Test.results.push({ wordId: item.word.id, result, elapsed });

  if (result === "partial") Test.partialList.push(item.word);
  else if (result === "unknown") Test.unknownList.push(item.word);

  applyScore(item.word, result, elapsed);

  stopTimer();
  $("answerPanel").classList.add("hidden");
  $("revealButton").disabled = true;

  // 通常テスト（復習以外）では「一部」「わからなかった」の押下回数をカウントし、
  // 合計が missLimit(10) 回に達したらその回答を記録した上でテストを強制終了する
  if (Test.filter !== "review" && (result === "partial" || result === "unknown")) {
    if (result === "partial") Test.partialCount++;
    else Test.unknownCount++;
    updateMissCounter();
    if (Test.partialCount + Test.unknownCount >= Test.missLimit) {
      finishTest(true, "missLimit");
      return;
    }
  }

  Test.index++;
  if (Test.index < Test.seq.length) {
    renderTestQuestion();
  } else {
    finishTest(false);
  }
}

/* スコア変動
 * base: known +0.10 / partial -0.05 / unknown -0.10
 * 0~5秒: 一律2倍 / 5~15秒: 通常 / 15秒以上: known通常、partial・unknown2倍
 * ・復習モードではスコアを変動させない
 * ・同一単語のスコア変動は1日1回のみ（同日中は変動しない）
 */
function todayKey(ms) {
  const d = new Date(ms || Date.now());
  return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
}

function applyScore(word, result, elapsed) {
  // ① 復習モードではスコアを変動させない（testedフラグのみ）
  if (Test.filter === "review") {
    word.tested = true;
    db.put(STORE_WORDS, word); // fire-and-forget
    return;
  }
  // ③ 同一単語のスコア変動は1日1回のみ
  const key = todayKey();
  if (word.lastScoreDate === key) {
    if (!word.tested) {
      word.tested = true;
      db.put(STORE_WORDS, word); // fire-and-forget
    }
    return;
  }

  const base = result === "known" ? 0.10 : result === "partial" ? -0.05 : -0.10;
  let factor = 1;
  if (elapsed <= 5) factor = 2;
  else if (elapsed >= TIME_OPEN_LIMIT && result !== "known") factor = 2;
  const delta = base * factor;
  word.score = round2(clamp(round2((word.score || SCORE_INIT) + delta), SCORE_MIN, SCORE_MAX));
  word.tested = true;
  word.lastScoreDate = key;
  db.put(STORE_WORDS, word); // fire-and-forget
}

function finishTest(forced, reason) {
  stopTimer();
  setPaused(false); // 一時停止中でも終了処理は行う（状態を戻してから）
  const wasRunning = Test.running;
  Test.running = false;
  $("testRunning").classList.remove("is-paused");
  const pauseBtn = $("pauseTestButton");
  if (pauseBtn) pauseBtn.textContent = "⏸ 一時停止";
  $("testRunning").classList.add("hidden");
  if (!wasRunning) return;

  // 強制終了時、未回答の現項目があれば「わからなかった」として保存
  // ただし missLimit（ミス合計10回到達）による終了の場合は、10回目の回答は既に記録済みなのでスキップ
  if (forced && reason !== "missLimit" && Test.index < Test.seq.length) {
    const item = Test.seq[Test.index];
    applyScore(item.word, "unknown", TIME_FORCE_QUIT);
    Test.results.push({ wordId: item.word.id, result: "unknown", elapsed: TIME_FORCE_QUIT });
    Test.unknownList.push(item.word);
  }

  // 復習リストを更新: 今回できなかった単語（一部 + わからなかった）
  // 復習モード中は、まだ「わかった」になった単語を除外した残りを保持
  const isReviewSession = Test.filter === "review";
  const merged = new Map();
  if (isReviewSession) {
    // 復習前のリストを引き継ぎ、わかった単語は除外
    const masteredIds = new Set(
      Test.results.filter((r) => r.result === "known").map((r) => String(r.wordId))
    );
    App.currentWords.forEach((w) => {
      if (masteredIds.has(String(w.id))) return;
      if (Test.reviewList.some((r) => String(r.id) === String(w.id))) merged.set(String(w.id), w);
    });
  }
  Test.partialList.concat(Test.unknownList).forEach((w) => merged.set(String(w.id), w));
  Test.reviewList = Array.from(merged.values());

  let note = "";
  if (forced) {
    note = reason === "missLimit"
      ? "（わからなかった・一部だけわかったの合計が10回に達したため自動終了）"
      : "（30秒超過のため自動終了）";
  }
  const today = new Date().toISOString();
  db.put(STORE_TESTS, {
    deckId: App.currentDeck.id,
    date: today,
    total: Test.seq.length,
    results: Test.results,
    mode: Test.filter,
  });

  updateDeckAvg().then(() => {
    db.getAllByIndex(STORE_WORDS, "deckId", App.currentDeck.id).then((ws) => {
      App.currentWords = ws;
      renderWordList();
      renderDeckStats();
      $("testIdle").classList.remove("hidden");
      renderSummary(note);
    });
  });
}

async function updateDeckAvg() {
  const words = await db.getAllByIndex(STORE_WORDS, "deckId", App.currentDeck.id);
  const avg = words.length
    ? round2(words.reduce((s, w) => s + (w.score || SCORE_INIT), 0) / words.length)
    : SCORE_INIT;
  App.currentDeck.avgScore = avg;
  await db.put(STORE_DECKS, App.currentDeck);
}

function renderSummary(note) {
  $("testSummary").classList.remove("hidden");
  const n = Test.results.length;
  const known = Test.results.filter((r) => r.result === "known").length;
  const partial = Test.partialList;   // 配列（単語オブジェクト）
  const unknown = Test.unknownList;   // 配列（単語オブジェクト）
  const reviewCount = Test.reviewList.length;
  let html = `<h3>テスト結果${note ? " " + esc(note) : ""}</h3>
    <div class="summary-grid">
      <div class="summary-stat"><b>${n}</b><span>出題</span></div>
      <div class="summary-stat good"><b>${known}</b><span>わかった</span></div>
      <div class="summary-stat mid"><b>${partial.length}</b><span>一部</span></div>
      <div class="summary-stat bad"><b>${unknown.length}</b><span>わからなかった</span></div>
    </div>`;
  const continueButtonHtml = `<button id="startContinueButton" class="primary-button" type="button">続けてテストする</button>`;
  if (reviewCount) {
    html += `<div class="button-row">${continueButtonHtml}<button id="startReviewButton" class="primary-button" type="button">できなかった単語を復習する（${reviewCount}語）</button></div>`;
  } else {
    html += `<div class="button-row">${continueButtonHtml}</div>`;
  }
  if (partial.length) {
    html += `<div class="summary-section"><h4>一部だけわかった（${partial.length}）</h4><div class="word-grid">${partial.map((w) => `<div class="flip-card" data-id="${esc(w.id)}"><div class="flip-inner"><div class="flip-face flip-front"><span class="flip-term">${esc(w.term)}</span><button class="speaker-button" type="button" data-term="${esc(w.term)}" title="発音">🔊</button><button class="lookup-button" type="button" data-term="${esc(w.term)}" data-meaning="${esc(w.meaning || "")}" title="由来・語源・用法を調べる">🔍</button><span class="flip-score">score ${(w.score||SCORE_INIT).toFixed(2)}</span></div><div class="flip-face flip-back"><span class="flip-meaning">${w.meaning ? esc(w.meaning) : "<i>（意味なし）</i>"}</span><span class="flip-score">score ${(w.score||SCORE_INIT).toFixed(2)}</span></div></div></div>`).join("")}</div></div>`;
  }
  if (unknown.length) {
    html += `<div class="summary-section"><h4>わからなかった（${unknown.length}）</h4><div class="word-grid">${unknown.map((w) => `<div class="flip-card" data-id="${esc(w.id)}"><div class="flip-inner"><div class="flip-face flip-front"><span class="flip-term">${esc(w.term)}</span><button class="speaker-button" type="button" data-term="${esc(w.term)}" title="発音">🔊</button><button class="lookup-button" type="button" data-term="${esc(w.term)}" data-meaning="${esc(w.meaning || "")}" title="由来・語源・用法を調べる">🔍</button><span class="flip-score">score ${(w.score||SCORE_INIT).toFixed(2)}</span></div><div class="flip-face flip-back"><span class="flip-meaning">${w.meaning ? esc(w.meaning) : "<i>（意味なし）</i>"}</span><span class="flip-score">score ${(w.score||SCORE_INIT).toFixed(2)}</span></div></div></div>`).join("")}</div></div>`;
  }
  html += `<p class="muted">一覧タブからスコアを確認できます。</p>`;
  $("testSummary").innerHTML = html;

  const continueBtn = $("startContinueButton");
  if (continueBtn) {
    continueBtn.addEventListener("click", () => {
      // 現在選択されているテストモードを維持してテスト開始
      startTest();
    });
  }

  const reviewBtn = $("startReviewButton");
  if (reviewBtn) {
    reviewBtn.addEventListener("click", () => {
      $("testModeSelect").value = "review";
      switchPanel(false);
      startTest();
    });
  }
}

/* -------------------------------------------------------------------------
 * 初期化・イベント登録
 * ------------------------------------------------------------------------- */
function switchPanel(showList) {
  var listTab = document.getElementById("listTab");
  var testTab = document.getElementById("testTab");
  listTab.classList.toggle("active", showList);
  testTab.classList.toggle("active", !showList);
  document.getElementById("listPanel").classList.toggle("active", showList);
  document.getElementById("testPanel").classList.toggle("active", !showList);
}

function bindTabs() {
  document.getElementById("listTab").addEventListener("click", function(){ switchPanel(true); });
  document.getElementById("testTab").addEventListener("click", function(){ switchPanel(false); });
}
function bindGlobalEvents() {
  // ハンバーガーメニュー
  $("openMenuButton").addEventListener("click", openMenu);
  $("closeMenuButton").addEventListener("click", closeMenu);
  $("menuBackdrop").addEventListener("click", () => closeMenu(true));
  $("menuHome").addEventListener("click", () => {
    closeMenu(true);
    if (Test.running) finishTest(false); // テスト中に離脱したら終了処理
    $("testScreen").classList.remove("active");
    showScreen("home");
    loadDecks();
  });
  $("menuBackup").addEventListener("click", () => { closeMenu(true); $("testScreen").classList.remove("active"); showScreen("backup"); });
  $("menuStudyTime").addEventListener("click", () => {
    closeMenu(true);
    if (Test.running) finishTest(false); // テスト中に離脱したら終了処理
    $("testScreen").classList.remove("active");
    showScreen("study");
    renderStudyScreen();
  });
  window.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(true); });

  // 戻る
  const backBtn = $("backButton");
  if (backBtn) backBtn.addEventListener("click", () => {
    closeMenu(true);
    if (Test.running) finishTest(false); // テスト中に離脱したら終了処理
    $("testScreen").classList.remove("active");
    showScreen("home");
    loadDecks();
  });

  // CSVインポート
  $("csvInput").addEventListener("change", (e) => handleCsvFiles(e.target.files));
  $("cancelImportButton").addEventListener("click", () => {
    pendingImports = [];
    $("importPreviewPanel").classList.add("hidden");
    $("csvInput").value = "";
  });
  $("confirmImportButton").addEventListener("click", confirmImport);

  // バックアップ
  $("exportBackupButton").addEventListener("click", exportBackup);
  $("restoreInput").addEventListener("change", (e) => {
    restoreBackup(e.target.files[0]);
    e.target.value = "";
  });

  // テスト（別画面へ遷移）
  $("startTestButton").addEventListener("click", () => {
    startTest();
  });

  // テスト画面の「戻る」
  $("testBackButton").addEventListener("click", () => {
    if (Test.running) finishTest(false);
    $("testScreen").classList.remove("active");
    $("deckScreen").classList.add("active");
    const testPanel = $("testPanel");
    const testScreenContent = $("testScreenContent");
    const testRunning = $("testRunning");
    const testSummary = $("testSummary");
    if (testRunning.parentElement === testScreenContent) testPanel.appendChild(testRunning);
    if (testSummary.parentElement === testScreenContent) testPanel.appendChild(testSummary);
  });
  $("revealButton").addEventListener("click", () => { if (Test.running) revealAnswer(); });
  $("finishTestButton").addEventListener("click", () => {
    if (confirm("テストを終了しますか？")) finishTest(false);
  });
  $("pauseTestButton").addEventListener("click", () => {
    if (!Test.running) return;
    setPaused(!Test.paused);
  });
  document.querySelectorAll(".answer-button").forEach((btn) => {
    btn.addEventListener("click", () => onAnswer(btn.dataset.result));
  });

  // 通知を閉じる
  $("dismissNotice").addEventListener("click", () => {
    $("updateNotice").classList.add("hidden");
    localStorage.setItem("noticeDismissed", "1");
  });
}

async function init() {
  try {
    await db.open();
  } catch (e) {
    showToast("データベースを開けませんでした");
    return;
  }
  bindGlobalEvents();
  bindDeckList();
  bindWordList();
  bindTabs();

  if (!localStorage.getItem("noticeDismissed")) {
    $("updateNotice").classList.remove("hidden");
  }

  showScreen("home");
  await loadDecks();

  // 学習時間ストップウォッチを開始（フォアグラウンド表示中のみ計測）
  StudyTimer.init();

  // バックグラウンド/画面ロック中は計測を止め、復帰時に再開する
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") StudyTimer.start();
    else StudyTimer.stop();
  });
  window.addEventListener("pagehide", () => StudyTimer.stop());

  // Service Worker 登録（オフライン対応・更新配信）
  if ("serviceWorker" in navigator) {
    try {
      await navigator.serviceWorker.register("./sw.js");
    } catch (e) {
      console.warn("Service Worker 登録に失敗しました:", e);
    }
  }
}

document.addEventListener("DOMContentLoaded", init);
/* END APP */
