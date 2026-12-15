import { invoke } from "@tauri-apps/api/core";

export interface Verse {
  book: string;
  chapter: number;
  verse: number;
  text: string;
}

export class PassageError extends Error {}

const memory = new Map<string, Verse[]>();
const pending = new Map<string, Promise<Verse[]>>();

function normalize(text: string): string {
  return text.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

/** Fetch one chapter, e.g. "John 3", through the Rust side, which caches it on disk. */
export async function fetchChapter(book: string, chapter: number): Promise<Verse[]> {
  const reference = `${book} ${chapter}`;
  const hit = memory.get(reference);
  if (hit) return hit;
  const inflight = pending.get(reference);
  if (inflight) return inflight;

  const request = invoke<Verse[]>("passage", { reference })
    .then((verses) => {
      if (!Array.isArray(verses) || verses.length === 0) {
        throw new PassageError("No verses came back for that chapter.");
      }
      const clean = verses.map((v) => ({
        book: v.book,
        chapter: v.chapter,
        verse: v.verse,
        text: normalize(v.text),
      }));
      memory.set(reference, clean);
      return clean;
    })
    .catch((error: unknown) => {
      const message =
        typeof error === "string"
          ? error
          : error instanceof Error
            ? error.message
            : "Couldn't load this chapter.";
      throw new PassageError(message);
    })
    .finally(() => pending.delete(reference));

  pending.set(reference, request);
  return request;
}

/** Native text-to-speech fallback for webviews without the Web Speech API. */
export async function nativeSpeak(text: string, rate: number): Promise<void> {
  try {
    await invoke("speak_tts", { text, rate });
  } catch {
    // No speech available anywhere; the reader stays silent.
  }
}

export async function nativeStop(): Promise<void> {
  try {
    await invoke("stop_tts");
  } catch {
    // Nothing to stop.
  }
}
