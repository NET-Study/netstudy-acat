// Headless smoke test: serves the built frontend, shims the Tauri bridge,
// mocks speechSynthesis, and drives the real UI in Chrome.
//
//   npm run smoke

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";

const ROOT = path.resolve(import.meta.dirname, "..");
const DIST = path.join(ROOT, "dist");

const CHROME =
  process.env.CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".task": "application/octet-stream",
  ".woff2": "font/woff2",
};

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://localhost");
      let file = path.join(DIST, decodeURIComponent(url.pathname));
      if (url.pathname === "/" || !path.extname(file)) file = path.join(DIST, "index.html");
      if (!file.startsWith(DIST) || !fs.existsSync(file)) {
        res.writeHead(404);
        res.end("not found");
        return;
      }
      res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function passageFixture(reference) {
  const match = reference.match(/^(.*?)\s+(\d+)$/);
  if (!match) throw new Error(`bad reference: ${reference}`);
  const book = match[1];
  const chapter = Number(match[2]);
  const count = book === "John" && chapter === 3 ? 8 : 5;
  const verses = [];
  for (let v = 1; v <= count; v += 1) {
    verses.push({
      book,
      chapter,
      verse: v,
      text: `Verse ${v} of ${book} ${chapter}: the NET Bible text for the accessible reader test.`,
    });
  }
  return verses;
}

async function main() {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: [
      "--no-sandbox",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
    ],
    defaultViewport: { width: 1360, height: 900 },
  });

  const page = await browser.newPage();
  const errors = [];
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    // MediaPipe logs harmless C++ INFO lines at error level on CPU fallback.
    if (text.startsWith("INFO: Created TensorFlow Lite")) return;
    if (text.includes("StartGraph failed") && text.includes("emscripten_webgl_create_context")) return;
    errors.push(text);
  });
  page.on("pageerror", (err) => errors.push(String(err)));

  await page.evaluateOnNewDocument(() => {
    const callbacks = new Map();
    let nextId = 1;
    window.__TAURI_INTERNALS__ = {
      transformCallback: (cb) => {
        const id = nextId++;
        callbacks.set(id, cb);
        return id;
      },
      unregisterCallback: (id) => callbacks.delete(id),
      convertFileSrc: (p) => p,
      invoke: async (cmd, args = {}) => {
        if (cmd === "passage") return window.__PASSAGE__(args.reference);
        if (cmd === "speak_tts") {
          window.__NATIVE_SPOKEN__.push(args.text);
          return null;
        }
        if (cmd === "stop_tts") return null;
        throw new Error(`unexpected command: ${cmd}`);
      },
    };

    window.__NATIVE_SPOKEN__ = [];
    window.__PASSAGE__ = (reference) => {
      const match = reference.match(/^(.*?)\s+(\d+)$/);
      if (!match) throw new Error(`bad reference: ${reference}`);
      const book = match[1];
      const chapter = Number(match[2]);
      const count = book === "John" && chapter === 3 ? 8 : 5;
      const verses = [];
      for (let v = 1; v <= count; v += 1) {
        verses.push({
          book,
          chapter,
          verse: v,
          text: `Verse ${v} of ${book} ${chapter}: the NET Bible text for the accessible reader test.`,
        });
      }
      return verses;
    };

    // Web Speech API mock.
    window.__SPOKEN__ = [];
    const synth = {
      speaking: false,
      paused: false,
      getVoices: () => [{ name: "Mock Voice", lang: "en-US", voiceURI: "mock", default: true }],
      speak: (utterance) => {
        window.__SPOKEN__.push(utterance.text);
        synth.speaking = true;
        window.setTimeout(() => {
          synth.speaking = false;
          if (utterance.onend) utterance.onend();
        }, 40);
      },
      cancel: () => {
        synth.speaking = false;
      },
      pause() {},
      resume() {},
      addEventListener() {},
      removeEventListener() {},
    };
    Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
    window.SpeechSynthesisUtterance = function (text) {
      this.text = text;
    };

    try {
      if (!localStorage.getItem("netstudy-acat-prefs-v1")) {
        localStorage.setItem(
          "netstudy-acat-prefs-v1",
          JSON.stringify({ scanSpeedMs: 700, sound: false }),
        );
      }
    } catch {
      // ignore
    }
  });

  const checks = [];
  const check = (name, condition, detail = "") => {
    checks.push({ name, ok: Boolean(condition), detail });
  };

  await page.goto(base, { waitUntil: "networkidle0" });
  await page.waitForSelector("#verses .verse");

  const title = await page.$eval(".location", (el) => el.textContent.trim());
  check("opens at John 3", title === "John 3", title);

  const verseCount = await page.$$eval("#verses .verse", (els) => els.length);
  check("renders all verses in the chapter", verseCount === 8, `got ${verseCount}`);

  inspectVerse: {
    const grid = await page.$eval(".verses", (el) => getComputedStyle(el).display);
    check("verses use CSS Grid layout", grid === "grid", grid);
  }

  // Row/column scanning: groups highlight, Space opens the group, Space selects.
  await page.waitForSelector(".scan-group-active");
  const firstGroup = await page.$eval(".scan-group-active", (el) => el.dataset.scanLabel);
  check("scanning highlights the first row group", firstGroup === "Toolbar", String(firstGroup));
  await page.keyboard.press("Space");
  await page.waitForSelector(".scan-highlight");
  const firstItem = await page.$eval(".scan-highlight", (el) => el.dataset.action);
  check("Space enters the highlighted group at its first item", firstItem === "books", String(firstItem));
  await page.keyboard.press("Space");
  await page.waitForSelector(".book-btn");
  const pickerTitle = await page.$eval(".picker-title", (el) => el.textContent.trim());
  check("Space selects the scanned item and opens the book picker", pickerTitle === "Choose a book", pickerTitle);

  const bookCount = await page.$$eval(".book-btn", (els) => els.length);
  check("book picker lists 66 books", bookCount === 66, `got ${bookCount}`);

  // Pick John by clicking, then chapter 3.
  await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll(".book-btn")).find((b) =>
      b.textContent.includes("John"),
    );
    btn.click();
  });
  await page.waitForFunction(() => document.querySelector(".location")?.textContent === "John 1");
  await page.waitForSelector("#verses .verse");

  await page.click('[data-action="chapters"]');
  await page.waitForSelector(".chapter-btn");
  const chapterCount = await page.$$eval(".chapter-btn", (els) => els.length);
  check("chapter picker lists John's 21 chapters", chapterCount === 21, `got ${chapterCount}`);
  await page.click('.chapter-btn[data-chapter="3"]');
  await page.waitForFunction(() => document.querySelector(".location")?.textContent === "John 3");
  await page.waitForSelector("#verses .verse");

  // Previous/next chapter navigation.
  await page.click('[data-action="next"]');
  await page.waitForFunction(() => document.querySelector(".location")?.textContent === "John 4");
  await page.waitForSelector("#verses .verse");
  await page.click('[data-action="prev"]');
  await page.waitForFunction(() => document.querySelector(".location")?.textContent === "John 3");
  await page.waitForSelector("#verses .verse");
  check("previous and next chapter navigation works", true);

  // Verse TTS.
  await page.click("#verses .verse");
  await page.waitForFunction(() => window.__SPOKEN__.length > 0);
  const spoken = await page.evaluate(() => window.__SPOKEN__[window.__SPOKEN__.length - 1]);
  check("clicking a verse reads it aloud with Web Speech", spoken.includes("John 3:1."), spoken.slice(0, 60));
  const speakingClass = await page.$$eval(".verse.speaking", (els) => els.length);
  check("the verse being read is highlighted", speakingClass === 1, `got ${speakingClass}`);
  await page.click('[data-action="stop"]');
  await page.waitForFunction(() => !document.querySelector(".verse.speaking"));

  // Read chapter aloud.
  const beforeRead = await page.evaluate(() => window.__SPOKEN__.length);
  await page.click('[data-action="read"]');
  await page.waitForFunction((n) => window.__SPOKEN__.length > n, {}, beforeRead);
  await page.click('[data-action="stop"]');
  check("Read aloud speaks the chapter", true);

  // Settings: font size, contrast, scan mode, speed.
  await page.click('[data-action="settings"]');
  await page.waitForSelector(".settings-list");
  const sizeBefore = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--verse-size").trim());
  await page.click('[data-action="font-up"]');
  const sizeAfter = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--verse-size").trim());
  check("text size control adjusts verse font size", sizeBefore === "26px" && sizeAfter === "28px", `${sizeBefore} -> ${sizeAfter}`);

  await page.click('[data-action="theme-light"]');
  const themeLight = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.click('[data-action="theme-yellow"]');
  const themeYellow = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.click('[data-action="theme-dark"]');
  const themeDark = await page.evaluate(() => document.documentElement.dataset.theme);
  check("contrast themes switch", themeLight === "light" && themeYellow === "yellow" && themeDark === "dark", `${themeLight}/${themeYellow}/${themeDark}`);

  await page.click('[data-action="speed-up"]');
  const speedText = await page.$eval('[data-scan-group="scan-speed"] .setting-value', (el) => el.textContent.trim());
  check("scan speed control changes the interval", speedText === "0.5 s", speedText);

  // Linear scanning mode.
  await page.click('[data-action="mode-linear"]');
  await page.waitForSelector(".scan-highlight");
  const groupActive = await page.$$eval(".scan-group-active", (els) => els.length);
  const linearHighlight = await page.$$eval(".scan-highlight", (els) => els.length);
  check("linear mode highlights a single item without group steps", groupActive === 0 && linearHighlight === 1, `groups=${groupActive} items=${linearHighlight}`);
  await page.keyboard.press("Space");
  await page.waitForSelector(".book-btn");
  check("Space selects in linear mode", true);
  await page.click('[data-action="reader"]');
  await page.waitForSelector("#verses .verse");
  await page.click('[data-action="settings"]');
  await page.click('[data-action="mode-rowcolumn"]');
  await page.waitForSelector(".settings-list");

  // Camera panel: starts with fake device and loads MediaPipe Face Landmarker.
  await page.click('[data-action="camera"]');
  await page.waitForSelector(".camera-view");
  await page.click('[data-action="camera-start"]');
  await page.waitForFunction(
    () => (document.getElementById("cam-status")?.textContent || "").includes("Camera active"),
    { timeout: 30000 },
  );
  const camState = await page.$eval("#cam-status", (el) => el.textContent.trim());
  const videoMounted = await page.evaluate(() => {
    const video = document.getElementById("cam-video");
    return Boolean(video && video.parentElement?.id === "cam-mount" && video.classList.contains("show"));
  });
  check("camera switch starts and loads the face landmarker", camState.includes("Camera active") && videoMounted, camState);

  await page.click('[data-action="toggle-brow"]');
  const browLabel = await page.$eval('[data-action="toggle-brow"]', (el) => el.textContent.trim());
  check("camera gesture toggles respond", browLabel.includes("On"), browLabel);

  await page.click('[data-action="camera-stop"]');
  await page.waitForFunction(() => document.getElementById("cam-status")?.textContent === "Camera off");
  check("camera switch stops cleanly", true);

  // Persistence across reload.
  await page.click('[data-action="reader"]');
  await page.waitForSelector("#verses .verse");
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector("#verses .verse");
  const restoredLoc = await page.$eval(".location", (el) => el.textContent.trim());
  const restoredSize = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--verse-size").trim());
  check("chapter and text size survive a reload", restoredLoc === "John 3" && restoredSize === "28px", `${restoredLoc} ${restoredSize}`);

  check("no console errors", errors.length === 0, errors.join(" | "));

  await browser.close();
  server.close();

  let failed = 0;
  for (const c of checks) {
    console.log(`${c.ok ? "  ok" : "FAIL"}  ${c.name}${c.ok || !c.detail ? "" : `  (${c.detail})`}`);
    if (!c.ok) failed += 1;
  }
  console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
