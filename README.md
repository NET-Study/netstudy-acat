# NET Study ACAT

A switch-accessible NET Bible reader for the NET Study suite. Built on Tauri 2
and reusing the cross-platform ACAT ideas without the Windows-only stack:

| ACAT feature | How NET Study ACAT does it |
| --- | --- |
| UI & layout | HTML/CSS Grid, high-contrast themes, large controls, adjustable text size |
| Switch scanning | Custom JS scanning loop: row/column or linear, timer highlight, Space/Enter/click/switch selects |
| Camera / blink input | MediaPipe Face Landmarker in the webview: blink, brow raise, or head turn as a switch |
| Text-to-speech | Web Speech API (`speechSynthesis`), with a native `say` / PowerShell / `espeak-ng` fallback |

## What it does

- Reads the NET Bible chapter by chapter through `labs.bible.org` (fetched by
  the Rust side and cached in the app data directory, so rereading works offline).
- Opens at John 3. The toolbar has Books, Chapters, Previous, Next, Read aloud,
  Stop, Scan, Camera, Settings, and Reader; all are scan targets.
- Verses are large grid rows: select a verse to hear it read; the active verse
  is outlined. Read aloud plays the whole chapter.
- **Scanning**: on by default. In row/column mode the groups (toolbar, verses,
  tests, settings rows) highlight in turn; Space/Enter opens the group, then
  items highlight in turn; Space/Enter activates. Linear mode skips the group
  step. A click on a highlighted item also activates it, and the camera gesture
  switch calls the same select function. Scan speed, mode, and tick sound are
  in Settings.
- **Camera switch**: open the Camera panel, press Start camera. MediaPipe loads
  from bundled assets (`public/mediapipe/`) and runs fully on-device. Blink
  (eyes held closed), brow raise, and head turn can each be toggled on, with
  sensitivity, hold time (400/600/900 ms), and a brow-calibration button. Live
  EAR / brow / head meters make tuning visible.
- **Settings**: text size 18–72 px, Black/White/Yellow contrast themes, scan
  mode and speed, tick sound, speech rate 0.6–1.6×, voice cycling, and gesture
  toggles. Preferences and the current chapter persist locally.

## Text

Scripture quotations are from the NET Bible®, copyright ©1996–2017 by Biblical
Studies Press, L.L.C., [netbible.com](https://netbible.com). All rights reserved.
Text is free for non-commercial use.

## Build

```sh
npm install
npm run smoke          # headless UI/scanning/camera-model checks
npm run tauri build    # .app and .dmg in src-tauri/target/release/bundle
```

The macOS bundle is ad-hoc signed and not notarized, like the other NET Study
apps. Camera access requires the `NSCameraUsageDescription` in
`src-tauri/Info.plist`; on first use macOS will ask for camera permission.

## Layout

```
index.html          shell, toolbar, status bar, persistent <video>
src/main.ts         state, rendering, actions, camera/scanner/tts wiring
src/books.ts        66-book canon with chapter counts
src/api.ts          Tauri invoke wrapper for passage + native TTS
src/scanner.ts      row/column and linear single-switch scanner
src/camera.ts       MediaPipe Face Landmarker + blink/brow/head gestures
src/tts.ts          Web Speech API with chunking and native fallback
src/styles.css      grid layout, high-contrast themes, scan highlights
src-tauri/          Rust passage fetch + cache, TTS fallback, Tauri config
public/mediapipe/   bundled WASM runtime + face_landmarker.task model
scripts/            smoke.mjs, shot.mjs
```
