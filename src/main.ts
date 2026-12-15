import "./styles.css";
import { BOOKS, NEW_TESTAMENT, OLD_TESTAMENT } from "./books";
import { fetchChapter, PassageError, type Verse } from "./api";
import { Tts } from "./tts";
import { Scanner } from "./scanner";
import {
  CameraInput,
  EMPTY_METRICS,
  sensitivityLabel,
  type CameraStatus,
} from "./camera";

type View = "reader" | "books" | "chapters" | "settings" | "camera";
type Theme = "dark" | "light" | "yellow";

interface Prefs {
  bookIndex: number;
  chapter: number;
  fontSize: number;
  theme: Theme;
  rowColumn: boolean;
  scanSpeedMs: number;
  sound: boolean;
  scanEnabled: boolean;
  ttsRate: number;
  voiceURI: string;
  gestureBlink: boolean;
  gestureBrow: boolean;
  gestureHead: boolean;
  gestureSensitivity: number;
  gestureHoldMs: number;
}

const PREFS_KEY = "netstudy-acat-prefs-v1";

const DEFAULT_PREFS: Prefs = {
  bookIndex: BOOKS.findIndex((b) => b.name === "John"),
  chapter: 3,
  fontSize: 26,
  theme: "dark",
  rowColumn: true,
  scanSpeedMs: 1200,
  sound: true,
  scanEnabled: true,
  ttsRate: 1,
  voiceURI: "",
  gestureBlink: true,
  gestureBrow: false,
  gestureHead: false,
  gestureSensitivity: 1,
  gestureHoldMs: 600,
};

function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<Prefs>;
    return { ...DEFAULT_PREFS, ...parsed };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function savePrefs(): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Storage may be unavailable; preferences simply won't persist.
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const content = $<HTMLElement>("content");
const toolbar = $<HTMLElement>("toolbar");
const scanStateEl = $<HTMLElement>("scan-state");
const statusLocation = $<HTMLElement>("status-location");
const statusCamera = $<HTMLElement>("status-camera");
const statusSpeech = $<HTMLElement>("status-speech");
const video = document.getElementById("cam-video") as HTMLVideoElement;
const camParking = $<HTMLElement>("cam-parking");
const root = document.documentElement;

let prefs = loadPrefs();
let view: View = "reader";
let verses: Verse[] = [];
let loading = false;
let loadError = "";
let loadToken = 0;
let activeVerseKey: string | null = null;
let scanStatusText = "";
let camStatus: CameraStatus = { state: "idle", message: "Camera off", metrics: { ...EMPTY_METRICS } };
let lastCamState: CameraStatus["state"] = "idle";

const tts = new Tts();
tts.setRate(prefs.ttsRate);
tts.setVoice(prefs.voiceURI);
tts.onState((speaking) => {
  if (!speaking) {
    activeVerseKey = null;
    document.querySelectorAll(".verse.speaking").forEach((el) => el.classList.remove("speaking"));
  }
  updateFooter();
});

const scanner = new Scanner(
  (text) => {
    scanStatusText = text;
    updateScanBadge();
  },
  {
    enabled: prefs.scanEnabled,
    rowColumn: prefs.rowColumn,
    intervalMs: prefs.scanSpeedMs,
    sound: prefs.sound,
  },
);

const camera = new CameraInput(
  video,
  () => {
    scanner.trigger();
  },
  (status) => {
    const changedState = status.state !== lastCamState;
    lastCamState = status.state;
    camStatus = status;
    updateFooter();
    if (view === "camera") {
      if (changedState) render();
      else updateCameraPanel();
    }
  },
);

function pushGestureSettings(): void {
  camera.updateSettings({
    blink: prefs.gestureBlink,
    brow: prefs.gestureBrow,
    head: prefs.gestureHead,
    sensitivity: prefs.gestureSensitivity,
    holdMs: prefs.gestureHoldMs,
  });
}
pushGestureSettings();

function updateScanBadge(): void {
  scanStateEl.textContent = prefs.scanEnabled ? scanStatusText || "Scanning on" : "Scanning off";
  scanStateEl.classList.toggle("on", prefs.scanEnabled);
}

function updateFooter(): void {
  const book = BOOKS[prefs.bookIndex];
  if (view === "reader") {
    statusLocation.textContent = `${book.name} ${prefs.chapter}${
      verses.length && !loading ? ` · ${verses.length} verses` : ""
    }`;
  } else if (view === "books") {
    statusLocation.textContent = "Book picker";
  } else if (view === "chapters") {
    statusLocation.textContent = `${book.name} · choose a chapter`;
  } else if (view === "camera") {
    statusLocation.textContent = "Camera switch";
  } else {
    statusLocation.textContent = "Settings";
  }
  const camLabel =
    camStatus.state === "active"
      ? camStatus.metrics.face
        ? "face found"
        : "no face"
      : camStatus.state;
  statusCamera.textContent = `Camera: ${camLabel}`;
  statusSpeech.textContent = tts.isSpeaking ? "Speaking…" : `Speech: ${tts.voiceLabel()}`;
}

function mountVideo(): void {
  if (view === "camera") {
    const mount = document.getElementById("cam-mount");
    if (mount && video.parentElement !== mount) mount.appendChild(video);
    video.classList.add("show");
  } else {
    if (video.parentElement !== camParking) camParking.appendChild(video);
    video.classList.remove("show");
  }
}

function updateCameraPanel(): void {
  const statusEl = document.getElementById("cam-status");
  if (statusEl) statusEl.textContent = camStatus.message;
  const m = camStatus.metrics;
  const setText = (id: string, text: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  const setBar = (id: string, pct: number) => {
    const el = document.getElementById(id);
    if (el) el.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  };
  setText("cam-ear", m.face ? m.ear.toFixed(2) : "—");
  setText("cam-brow", m.face ? `${m.browDelta >= 0 ? "+" : ""}${m.browDelta.toFixed(3)}` : "—");
  setText("cam-head", m.face ? m.head.toFixed(2) : "—");
  setBar("cam-ear-bar", (m.ear / 0.35) * 100);
  setBar("cam-brow-bar", (Math.max(0, m.browDelta) / 0.25) * 100);
  setBar("cam-head-bar", (m.head / 0.6) * 100);
}

// ---- rendering -------------------------------------------------------------

interface ToolDef {
  action: string;
  label: string;
  aria: string;
}

const TOOLBAR: ToolDef[] = [
  { action: "books", label: "Books", aria: "Choose a book" },
  { action: "chapters", label: "Chapters", aria: "Choose a chapter" },
  { action: "prev", label: "◀ Previous", aria: "Previous chapter" },
  { action: "next", label: "Next ▶", aria: "Next chapter" },
  { action: "read", label: "Read aloud", aria: "Read this chapter aloud" },
  { action: "stop", label: "Stop", aria: "Stop reading aloud" },
  { action: "scan", label: "Scan", aria: "Toggle switch scanning" },
  { action: "camera", label: "Camera", aria: "Camera gesture input" },
  { action: "settings", label: "Settings", aria: "Settings" },
  { action: "reader", label: "Reader", aria: "Back to the reader" },
];

function renderToolbar(): void {
  const activeView = view;
  toolbar.innerHTML = TOOLBAR.map((tool) => {
    let label = tool.label;
    if (tool.action === "scan") label = prefs.scanEnabled ? "Scan: On" : "Scan: Off";
    const active = tool.action === activeView ? " active" : "";
    const pressed =
      tool.action === "scan"
        ? ` aria-pressed="${prefs.scanEnabled}"`
        : tool.action === activeView
          ? ` aria-current="page"`
          : "";
    return `<button class="tool-btn${active}" data-action="${tool.action}" data-scan-item data-scan-label="${escapeAttr(
      tool.aria,
    )}"${pressed}>${escapeHtml(label)}</button>`;
  }).join("");
}

function verseKey(v: Verse): string {
  return `${v.chapter}:${v.verse}`;
}

function renderReader(): void {
  const book = BOOKS[prefs.bookIndex];
  const location = `${book.name} ${prefs.chapter}`;
  if (loading) {
    content.innerHTML = `<section class="reader"><div class="reader-head"><h1 class="location">${escapeHtml(
      location,
    )}</h1><p class="reader-sub">Loading…</p></div></section>`;
    return;
  }
  if (loadError) {
    content.innerHTML = `<section class="reader">
      <div class="reader-head"><h1 class="location">${escapeHtml(location)}</h1><p class="reader-sub error">${escapeHtml(
        loadError,
      )}</p></div>
      <div data-scan-group="reader-error" data-scan-label="Reader error">
        <button class="big-btn" data-action="retry" data-scan-item data-scan-label="Try loading this chapter again">Try again</button>
      </div>
    </section>`;
    return;
  }
  const rows = verses
    .map((v, index) => {
      const key = verseKey(v);
      const speaking = activeVerseKey === key ? " speaking" : "";
      const label = `${location}:${v.verse}. ${v.text.slice(0, 90)}`;
      return `<button class="verse${speaking}" data-action="verse" data-index="${index}" data-scan-item data-scan-label="${escapeAttr(
        label,
      )}" role="listitem">
        <span class="vnum">${v.verse}</span>
        <span class="vtext">${escapeHtml(v.text)}</span>
      </button>`;
    })
    .join("");
  content.innerHTML = `<section class="reader">
    <div class="reader-head">
      <h1 class="location">${escapeHtml(location)}</h1>
      <p class="reader-sub">${verses.length} verses · NET Bible · press a verse to hear it</p>
    </div>
    <div id="verses" class="verses" data-scan-group="verses" data-scan-label="${escapeAttr(
      location,
    )} verses" role="list">${rows}</div>
  </section>`;
}

function bookButton(index: number): string {
  const b = BOOKS[index];
  const current = index === prefs.bookIndex ? " current" : "";
  return `<button class="book-btn${current}" data-action="pick-book" data-book="${index}" data-scan-item data-scan-label="${escapeAttr(
    `${b.name}, ${b.chapters} chapters`,
  )}">
    <span class="book-name">${escapeHtml(b.name)}</span>
    <span class="book-chapters">${b.chapters} ch</span>
  </button>`;
}

function renderBooks(): void {
  const ot = OLD_TESTAMENT.map((b) => bookButton(BOOKS.indexOf(b))).join("");
  const nt = NEW_TESTAMENT.map((b) => bookButton(BOOKS.indexOf(b))).join("");
  content.innerHTML = `<section class="picker">
    <h1 class="picker-title">Choose a book</h1>
    <div class="testament">
      <h2 class="testament-title">Old Testament</h2>
      <div class="book-grid" data-scan-group="ot" data-scan-label="Old Testament books">${ot}</div>
    </div>
    <div class="testament">
      <h2 class="testament-title">New Testament</h2>
      <div class="book-grid" data-scan-group="nt" data-scan-label="New Testament books">${nt}</div>
    </div>
  </section>`;
}

function renderChapters(): void {
  const book = BOOKS[prefs.bookIndex];
  const buttons = Array.from({ length: book.chapters }, (_, i) => i + 1)
    .map((n) => {
      const current = n === prefs.chapter ? " current" : "";
      return `<button class="chapter-btn${current}" data-action="pick-chapter" data-chapter="${n}" data-scan-item data-scan-label="${escapeAttr(
        `${book.name} chapter ${n}`,
      )}">${n}</button>`;
    })
    .join("");
  content.innerHTML = `<section class="picker">
    <h1 class="picker-title">${escapeHtml(book.name)}: choose a chapter</h1>
    <div class="chapter-grid" data-scan-group="chapters" data-scan-label="${escapeAttr(
      `${book.name} chapters`,
    )}">${buttons}</div>
  </section>`;
}

function settingRow(label: string, controls: string, group?: string): string {
  const id = group || label.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return `<div class="setting-row" data-scan-group="${id}" data-scan-label="${escapeAttr(label)}">
    <div class="setting-label">${escapeHtml(label)}</div>
    <div class="setting-controls">${controls}</div>
  </div>`;
}

function ctrl(
  action: string,
  label: string,
  aria: string,
  extra = "",
): string {
  return `<button class="ctrl-btn${extra}" data-action="${action}" data-scan-item data-scan-label="${escapeAttr(
    aria,
  )}">${escapeHtml(label)}</button>`;
}

function renderSettings(): void {
  const font = settingRow(
    "Text size",
    ctrl("font-down", "A−", "Smaller text") +
      `<span class="setting-value">${prefs.fontSize} px</span>` +
      ctrl("font-up", "A+", "Larger text") +
      ctrl("font-reset", "Reset", "Reset text size"),
  );
  const theme = settingRow(
    "Contrast",
    ctrl("theme-dark", "Black", "Black background, white text", prefs.theme === "dark" ? " current" : "") +
      ctrl("theme-light", "White", "White background, black text", prefs.theme === "light" ? " current" : "") +
      ctrl("theme-yellow", "Yellow", "Black background, yellow text", prefs.theme === "yellow" ? " current" : ""),
  );
  const mode = settingRow(
    "Scanning mode",
    ctrl(
      "mode-rowcolumn",
      "Row & column",
      "Scan by row then item",
      prefs.rowColumn ? " current" : "",
    ) + ctrl("mode-linear", "Linear", "Scan one item at a time", !prefs.rowColumn ? " current" : ""),
  );
  const speed = settingRow(
    "Scan speed",
    ctrl("speed-down", "Slower", "Slow down scanning") +
      `<span class="setting-value">${(prefs.scanSpeedMs / 1000).toFixed(1)} s</span>` +
      ctrl("speed-up", "Faster", "Speed up scanning"),
  );
  const sound = settingRow(
    "Scan tick sound",
    ctrl("sound-on", "On", "Turn scan sounds on", prefs.sound ? " current" : "") +
      ctrl("sound-off", "Off", "Turn scan sounds off", !prefs.sound ? " current" : ""),
  );
  const speech = settingRow(
    "Speech rate",
    ctrl("rate-down", "Slower", "Slow down speech") +
      `<span class="setting-value">${prefs.ttsRate.toFixed(1)}×</span>` +
      ctrl("rate-up", "Faster", "Speed up speech") +
      ctrl("voice", `Voice: ${tts.voiceLabel()}`, "Switch to the next voice"),
  );
  const gestures = settingRow(
    "Camera switch",
    ctrl("camera", "Open camera", "Open the camera gesture panel") +
      ctrl("toggle-blink", `Blink: ${prefs.gestureBlink ? "On" : "Off"}`, "Toggle blink switch", prefs.gestureBlink ? " current" : "") +
      ctrl("toggle-brow", `Brow raise: ${prefs.gestureBrow ? "On" : "Off"}`, "Toggle brow raise switch", prefs.gestureBrow ? " current" : "") +
      ctrl("toggle-head", `Head turn: ${prefs.gestureHead ? "On" : "Off"}`, "Toggle head turn switch", prefs.gestureHead ? " current" : "") +
      ctrl("sensitivity", `Sensitivity: ${sensitivityLabel(prefs.gestureSensitivity)}`, "Cycle gesture sensitivity") +
      ctrl("hold-cycle", `Hold: ${(prefs.gestureHoldMs / 1000).toFixed(1)} s`, "Cycle gesture hold time"),
  );
  const back = settingRow("Navigation", ctrl("reader", "Back to reader", "Return to the Bible reader"));
  content.innerHTML = `<section class="settings">
    <h1 class="picker-title">Settings</h1>
    <div class="settings-list">${font}${theme}${mode}${speed}${sound}${speech}${gestures}${back}</div>
  </section>`;
}

function renderCamera(): void {
  const running = camStatus.state === "active" || camStatus.state === "starting";
  const power = `<div class="setting-row" data-scan-group="camera-power" data-scan-label="Camera power">
    ${
      running
        ? ctrl("camera-stop", "Stop camera", "Stop the camera switch", " big")
        : ctrl("camera-start", "Start camera", "Start the camera switch", " big")
    }
  </div>`;
  const gestures = `<div class="setting-row" data-scan-group="camera-gestures" data-scan-label="Gesture switches">
    <div class="setting-label">Gesture switches</div>
    <div class="setting-controls">
      ${ctrl("toggle-blink", `Blink: ${prefs.gestureBlink ? "On" : "Off"}`, "Toggle blink switch", prefs.gestureBlink ? " current" : "")}
      ${ctrl("toggle-brow", `Brow raise: ${prefs.gestureBrow ? "On" : "Off"}`, "Toggle brow raise switch", prefs.gestureBrow ? " current" : "")}
      ${ctrl("toggle-head", `Head turn: ${prefs.gestureHead ? "On" : "Off"}`, "Toggle head turn switch", prefs.gestureHead ? " current" : "")}
    </div>
  </div>`;
  const tuning = `<div class="setting-row" data-scan-group="camera-tuning" data-scan-label="Gesture tuning">
    <div class="setting-label">Gesture tuning</div>
    <div class="setting-controls">
      ${ctrl("sensitivity", `Sensitivity: ${sensitivityLabel(prefs.gestureSensitivity)}`, "Cycle gesture sensitivity")}
      ${ctrl("hold-cycle", `Hold: ${(prefs.gestureHoldMs / 1000).toFixed(1)} s`, "Cycle gesture hold time")}
      ${ctrl("calibrate", "Calibrate brow", "Calibrate neutral brow height")}
    </div>
  </div>`;
  content.innerHTML = `<section class="camera-view">
    <h1 class="picker-title">Camera switch</h1>
    <div class="camera-layout">
      <div class="camera-preview">
        <div id="cam-mount"></div>
        <div id="cam-status" class="cam-status">${escapeHtml(camStatus.message)}</div>
      </div>
      <div class="camera-controls">
        ${power}
        ${gestures}
        ${tuning}
        <div class="cam-metrics">
          <div class="metric">
            <span class="metric-name">Eye opening (EAR)</span>
            <b id="cam-ear">—</b>
            <div class="meter"><i id="cam-ear-bar"></i></div>
          </div>
          <div class="metric">
            <span class="metric-name">Brow raise (delta)</span>
            <b id="cam-brow">—</b>
            <div class="meter"><i id="cam-brow-bar"></i></div>
          </div>
          <div class="metric">
            <span class="metric-name">Head turn (ratio)</span>
            <b id="cam-head">—</b>
            <div class="meter"><i id="cam-head-bar"></i></div>
          </div>
        </div>
        <p class="hint">Look at the camera and hold a gesture to do the same thing as pressing Space. Video is processed on this device and never leaves it.</p>
      </div>
    </div>
  </section>`;
}

function render(): void {
  root.dataset.theme = prefs.theme;
  root.style.setProperty("--verse-size", `${prefs.fontSize}px`);
  renderToolbar();
  switch (view) {
    case "reader":
      renderReader();
      break;
    case "books":
      renderBooks();
      break;
    case "chapters":
      renderChapters();
      break;
    case "settings":
      renderSettings();
      break;
    case "camera":
      renderCamera();
      break;
  }
  mountVideo();
  updateFooter();
  if (view === "camera") updateCameraPanel();
  scanner.refresh();
  updateScanBadge();
}

// ---- actions ---------------------------------------------------------------

async function loadChapter(): Promise<void> {
  const token = ++loadToken;
  const book = BOOKS[prefs.bookIndex];
  loading = true;
  loadError = "";
  verses = [];
  activeVerseKey = null;
  tts.stop();
  render();
  try {
    const loaded = await fetchChapter(book.name, prefs.chapter);
    if (token !== loadToken) return;
    verses = loaded;
    loading = false;
    render();
  } catch (error) {
    if (token !== loadToken) return;
    loading = false;
    verses = [];
    loadError =
      error instanceof PassageError
        ? error.message
        : "Couldn't load this chapter. Check your connection and try again.";
    render();
  }
}

function goToChapter(bookIndex: number, chapter: number): void {
  const book = BOOKS[Math.max(0, Math.min(BOOKS.length - 1, bookIndex))];
  prefs.bookIndex = BOOKS.indexOf(book);
  prefs.chapter = Math.max(1, Math.min(book.chapters, chapter));
  view = "reader";
  savePrefs();
  void loadChapter();
}

function stepChapter(delta: number): void {
  let index = prefs.bookIndex;
  let chapter = prefs.chapter + delta;
  if (chapter < 1) {
    if (index > 0) {
      index -= 1;
      chapter = BOOKS[index].chapters;
    } else {
      chapter = 1;
    }
  } else if (chapter > BOOKS[index].chapters) {
    if (index < BOOKS.length - 1) {
      index += 1;
      chapter = 1;
    } else {
      chapter = BOOKS[index].chapters;
    }
  }
  goToChapter(index, chapter);
}

function speakVerse(index: number): void {
  const verse = verses[index];
  if (!verse) return;
  const book = BOOKS[prefs.bookIndex];
  const key = verseKey(verse);
  if (activeVerseKey === key && tts.isSpeaking) {
    tts.stop();
    return;
  }
  document.querySelectorAll(".verse.speaking").forEach((el) => el.classList.remove("speaking"));
  activeVerseKey = key;
  const button = content.querySelectorAll<HTMLElement>(".verse")[index];
  if (button) button.classList.add("speaking");
  tts.speak(`${book.name} ${verse.chapter}:${verse.verse}. ${verse.text}`);
  updateFooter();
}

function speakChapter(): void {
  if (!verses.length) return;
  const book = BOOKS[prefs.bookIndex];
  document.querySelectorAll(".verse.speaking").forEach((el) => el.classList.remove("speaking"));
  activeVerseKey = null;
  tts.speak(`${book.name} chapter ${prefs.chapter}. ${verses.map((v) => v.text).join(" ")}`);
  updateFooter();
}

const HOLD_STEPS = [400, 600, 900];

function handleAction(action: string, el: HTMLElement): void {
  switch (action) {
    case "books":
      view = "books";
      render();
      break;
    case "chapters":
      view = "chapters";
      render();
      break;
    case "prev":
      stepChapter(-1);
      break;
    case "next":
      stepChapter(1);
      break;
    case "read":
      view = "reader";
      speakChapter();
      break;
    case "stop":
      tts.stop();
      break;
    case "scan":
      prefs.scanEnabled = !prefs.scanEnabled;
      savePrefs();
      scanner.setOptions({
        enabled: prefs.scanEnabled,
        rowColumn: prefs.rowColumn,
        intervalMs: prefs.scanSpeedMs,
        sound: prefs.sound,
      });
      render();
      break;
    case "camera":
      view = "camera";
      render();
      break;
    case "settings":
      view = "settings";
      render();
      break;
    case "reader":
      view = "reader";
      render();
      break;
    case "retry":
      void loadChapter();
      break;
    case "pick-book": {
      const index = Number(el.dataset.book);
      if (Number.isFinite(index) && BOOKS[index]) goToChapter(index, 1);
      break;
    }
    case "pick-chapter": {
      const chapter = Number(el.dataset.chapter);
      if (Number.isFinite(chapter)) goToChapter(prefs.bookIndex, chapter);
      break;
    }
    case "verse":
      speakVerse(Number(el.dataset.index));
      break;
    case "font-down":
      prefs.fontSize = Math.max(18, prefs.fontSize - 2);
      savePrefs();
      render();
      break;
    case "font-up":
      prefs.fontSize = Math.min(72, prefs.fontSize + 2);
      savePrefs();
      render();
      break;
    case "font-reset":
      prefs.fontSize = DEFAULT_PREFS.fontSize;
      savePrefs();
      render();
      break;
    case "theme-dark":
      prefs.theme = "dark";
      savePrefs();
      render();
      break;
    case "theme-light":
      prefs.theme = "light";
      savePrefs();
      render();
      break;
    case "theme-yellow":
      prefs.theme = "yellow";
      savePrefs();
      render();
      break;
    case "mode-rowcolumn":
      prefs.rowColumn = true;
      savePrefs();
      scanner.setOptions({ rowColumn: true });
      render();
      break;
    case "mode-linear":
      prefs.rowColumn = false;
      savePrefs();
      scanner.setOptions({ rowColumn: false });
      render();
      break;
    case "speed-down":
      prefs.scanSpeedMs = Math.min(4000, prefs.scanSpeedMs + 200);
      savePrefs();
      scanner.setOptions({ intervalMs: prefs.scanSpeedMs });
      render();
      break;
    case "speed-up":
      prefs.scanSpeedMs = Math.max(400, prefs.scanSpeedMs - 200);
      savePrefs();
      scanner.setOptions({ intervalMs: prefs.scanSpeedMs });
      render();
      break;
    case "sound-on":
      prefs.sound = true;
      savePrefs();
      scanner.setOptions({ sound: true });
      render();
      break;
    case "sound-off":
      prefs.sound = false;
      savePrefs();
      scanner.setOptions({ sound: false });
      render();
      break;
    case "rate-down":
      prefs.ttsRate = Math.max(0.6, Math.round((prefs.ttsRate - 0.1) * 10) / 10);
      tts.setRate(prefs.ttsRate);
      savePrefs();
      render();
      break;
    case "rate-up":
      prefs.ttsRate = Math.min(1.6, Math.round((prefs.ttsRate + 0.1) * 10) / 10);
      tts.setRate(prefs.ttsRate);
      savePrefs();
      render();
      break;
    case "voice":
      tts.nextVoice();
      prefs.voiceURI = tts.getVoiceURI();
      savePrefs();
      updateFooter();
      render();
      break;
    case "toggle-blink":
      prefs.gestureBlink = !prefs.gestureBlink;
      savePrefs();
      pushGestureSettings();
      render();
      break;
    case "toggle-brow":
      prefs.gestureBrow = !prefs.gestureBrow;
      savePrefs();
      pushGestureSettings();
      render();
      break;
    case "toggle-head":
      prefs.gestureHead = !prefs.gestureHead;
      savePrefs();
      pushGestureSettings();
      render();
      break;
    case "sensitivity":
      prefs.gestureSensitivity = (prefs.gestureSensitivity + 1) % 3;
      savePrefs();
      pushGestureSettings();
      render();
      break;
    case "hold-cycle": {
      const index = HOLD_STEPS.indexOf(prefs.gestureHoldMs);
      prefs.gestureHoldMs = HOLD_STEPS[(index + 1) % HOLD_STEPS.length];
      savePrefs();
      pushGestureSettings();
      render();
      break;
    }
    case "calibrate":
      camera.calibrate();
      break;
    case "camera-start":
      void camera.start();
      break;
    case "camera-stop":
      camera.stop();
      break;
  }
}

document.addEventListener("click", (event) => {
  const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-action]");
  if (!target) return;
  const action = target.dataset.action;
  if (!action) return;
  event.preventDefault();
  handleAction(action, target);
});

window.addEventListener("beforeunload", () => {
  tts.stop();
  camera.stop();
});

function init(): void {
  root.classList.toggle("tauri", Boolean((window as unknown as Record<string, unknown>).__TAURI_INTERNALS__));
  prefs.bookIndex = Math.max(0, Math.min(BOOKS.length - 1, prefs.bookIndex));
  prefs.chapter = Math.max(1, Math.min(BOOKS[prefs.bookIndex].chapters, prefs.chapter));
  tts.setRate(prefs.ttsRate);
  tts.setVoice(prefs.voiceURI);
  scanner.setOptions({
    enabled: prefs.scanEnabled,
    rowColumn: prefs.rowColumn,
    intervalMs: prefs.scanSpeedMs,
    sound: prefs.sound,
  });
  void loadChapter();
}

init();
