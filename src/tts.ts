import { nativeSpeak, nativeStop } from "./api";

type StateListener = (speaking: boolean) => void;

/** Splits long chapter text into utterance-sized chunks so Web Speech doesn't stall. */
function chunks(text: string): string[] {
  const parts = text.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+/);
  const out: string[] = [];
  let current = "";
  for (const part of parts) {
    if (current && (current + " " + part).length > 220) {
      out.push(current);
      current = part;
    } else {
      current = current ? current + " " + part : part;
    }
  }
  if (current) out.push(current);
  return out.length ? out : [text];
}

/** Web Speech API first, with a small native fallback (say / PowerShell / espeak-ng). */
export class Tts {
  private synth: SpeechSynthesis | null =
    typeof window !== "undefined" && "speechSynthesis" in window
      ? window.speechSynthesis
      : null;
  private voices: SpeechSynthesisVoice[] = [];
  private voiceURI = "";
  private rate = 1;
  private speaking = false;
  private useNative = false;
  private listeners = new Set<StateListener>();

  constructor() {
    if (this.synth) {
      this.voices = this.synth.getVoices();
      const refresh = () => {
        this.voices = this.synth?.getVoices() ?? [];
        if (this.voices.length) this.useNative = false;
      };
      this.synth.addEventListener?.("voiceschanged", refresh);
      window.setTimeout(refresh, 400);
    }
  }

  onState(listener: StateListener): void {
    this.listeners.add(listener);
  }

  private setSpeaking(value: boolean): void {
    if (this.speaking === value) return;
    this.speaking = value;
    this.listeners.forEach((fn) => fn(value));
  }

  get isSpeaking(): boolean {
    return this.speaking;
  }

  get webSupported(): boolean {
    return Boolean(this.synth);
  }

  setRate(rate: number): void {
    this.rate = Math.min(1.6, Math.max(0.6, Math.round(rate * 10) / 10));
  }

  getRate(): number {
    return this.rate;
  }

  setVoice(uri: string): void {
    this.voiceURI = uri;
  }

  getVoiceURI(): string {
    return this.voiceURI;
  }

  voiceLabel(): string {
    const v = this.currentVoice();
    return v ? v.name : this.webSupported ? "System default" : "Native voice";
  }

  private currentVoice(): SpeechSynthesisVoice | undefined {
    if (!this.voices.length) return undefined;
    return (
      this.voices.find((v) => v.voiceURI === this.voiceURI) ||
      this.voices.find((v) => v.default && v.lang.startsWith("en")) ||
      this.voices.find((v) => v.lang.startsWith("en")) ||
      this.voices[0]
    );
  }

  nextVoice(): string {
    if (!this.voices.length) return this.voiceLabel();
    const current = this.currentVoice();
    const index = current ? this.voices.indexOf(current) : -1;
    const next = this.voices[(index + 1) % this.voices.length];
    this.voiceURI = next.voiceURI;
    return next.name;
  }

  speak(text: string): void {
    const clean = text.trim();
    if (!clean) return;
    this.stop();

    if (this.synth && this.voices.length > 0 && !this.useNative) {
      const pieces = chunks(clean);
      const voice = this.currentVoice();
      this.setSpeaking(true);
      let remaining = pieces.length;
      const finish = () => {
        remaining -= 1;
        if (remaining <= 0) this.setSpeaking(false);
      };
      for (const piece of pieces) {
        const utter = new SpeechSynthesisUtterance(piece);
        utter.lang = voice?.lang || "en-US";
        if (voice) utter.voice = voice;
        utter.rate = this.rate;
        utter.onend = finish;
        utter.onerror = finish;
        this.synth.speak(utter);
      }
      // Chrome pauses long queues after a while; a gentle resume keeps it going.
      const keepAlive = window.setInterval(() => {
        if (!this.speaking || !this.synth) {
          window.clearInterval(keepAlive);
          return;
        }
        if (this.synth.speaking && !this.synth.paused) this.synth.resume();
      }, 5000);
      return;
    }

    this.useNative = true;
    this.setSpeaking(true);
    void nativeSpeak(clean, this.rate).finally(() => {
      // Native speech is fire-and-forget; clear after a short visual beat.
      window.setTimeout(() => this.setSpeaking(false), 600);
    });
  }

  stop(): void {
    if (this.synth) {
      try {
        this.synth.cancel();
      } catch {
        // ignore
      }
    }
    if (this.useNative) void nativeStop();
    this.setSpeaking(false);
  }
}
