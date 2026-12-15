// Screenshot: serves the built frontend, shims the Tauri bridge with real NET
// Bible text, opens John 3 and captures the window.
//
//   node scripts/shot.mjs /path/to/net-acat.png

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";

const ROOT = path.resolve(import.meta.dirname, "..");
const DIST = path.join(ROOT, "dist");
const OUT = process.argv[2] || path.join(ROOT, "shot.png");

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
};

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, "http://localhost");
      if (url.pathname === "/__passage") {
        try {
          const verses = await passage(url.searchParams.get("ref"));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(verses));
        } catch (error) {
          res.writeHead(500);
          res.end(String(error));
        }
        return;
      }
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

const cache = new Map();
async function passage(reference) {
  if (cache.has(reference)) return cache.get(reference);
  const url = `https://labs.bible.org/api/?passage=${encodeURIComponent(reference)}&type=json&formatting=plain`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`bible.org ${res.status} for ${reference}`);
  const raw = await res.json();
  const verses = raw.map((v) => ({
    book: v.bookname,
    chapter: Number(v.chapter),
    verse: Number(v.verse),
    text: String(v.text)
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim(),
  }));
  cache.set(reference, verses);
  return verses;
}

async function main() {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox"],
    defaultViewport: { width: 1280, height: 860, deviceScaleFactor: 2 },
  });
  const page = await browser.newPage();
  await page.evaluateOnNewDocument(() => {
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      unregisterCallback: () => {},
      convertFileSrc: (p) => p,
      invoke: async (cmd, args = {}) => {
        if (cmd === "passage") {
          const res = await fetch(`/__passage?ref=${encodeURIComponent(args.reference)}`);
          if (!res.ok) throw new Error(await res.text());
          return res.json();
        }
        return null;
      },
    };
  });
  await page.goto(base, { waitUntil: "networkidle0" });
  await page.waitForSelector("#verses .verse");
  // Pause scanning highlight for a clean screenshot.
  await page.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem("netstudy-acat-prefs-v1") || "{}");
    prefs.scanEnabled = false;
    localStorage.setItem("netstudy-acat-prefs-v1", JSON.stringify(prefs));
  });
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector("#verses .verse");
  await new Promise((r) => setTimeout(r, 300));
  await page.screenshot({ path: OUT, fullPage: false });
  console.log(`wrote ${OUT}`);
  await browser.close();
  server.close();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
