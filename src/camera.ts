import type { FaceLandmarker } from "@mediapipe/tasks-vision";

export interface CameraMetrics {
  face: boolean;
  ear: number;
  browDelta: number;
  head: number;
}

export interface CameraStatus {
  state: "idle" | "starting" | "active" | "error";
  message: string;
  metrics: CameraMetrics;
}

export interface GestureSettings {
  blink: boolean;
  brow: boolean;
  head: boolean;
  /** 0 gentle, 1 medium, 2 easy. */
  sensitivity: number;
  holdMs: number;
}

const ZERO: CameraMetrics = { face: false, ear: 0, browDelta: 0, head: 0 };

// Thresholds per sensitivity level. For eyes, a higher EAR threshold fires
// earlier (easier). For brow and head, a lower threshold fires earlier.
const SENSITIVITY = [
  { ear: 0.13, brow: 0.14, head: 0.4, label: "Gentle" },
  { ear: 0.16, brow: 0.1, head: 0.32, label: "Medium" },
  { ear: 0.2, brow: 0.07, head: 0.24, label: "Easy" },
];

export function sensitivityLabel(level: number): string {
  return SENSITIVITY[Math.max(0, Math.min(2, level))].label;
}

function friendlyError(error: unknown): string {
  const err = error as { name?: string; message?: string };
  const name = err?.name || "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Camera permission was denied. Allow camera access in System Settings, then try again.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "No camera was found.";
  }
  if (name === "NotReadableError") {
    return "The camera is already in use by another app.";
  }
  return err?.message ? `Camera unavailable: ${err.message}` : "Camera unavailable.";
}

/**
 * Webcam gesture switch powered by MediaPipe Face Landmarker.
 * Blink (eyes held closed), brow raise, and head turn can each act as the switch.
 */
export class CameraInput {
  private landmarker: FaceLandmarker | null = null;
  private stream: MediaStream | null = null;
  private running = false;
  private frame = 0;
  private startedAt = 0;
  private lastDetect = 0;
  private lastEmit = 0;
  private settings: GestureSettings = {
    blink: true,
    brow: false,
    head: false,
    sensitivity: 1,
    holdMs: 600,
  };

  private browBaseline: number | null = null;
  private lastBrow = 0;
  private heldSince = { blink: 0, brow: 0, head: 0 };
  private consumed = { blink: false, brow: false, head: false };
  private lastFire = 0;
  private latest: CameraMetrics = { ...ZERO };
  private status: CameraStatus = { state: "idle", message: "Camera off", metrics: { ...ZERO } };

  private wasmBase = "/mediapipe/wasm";
  private modelUrl = "/mediapipe/face_landmarker.task";

  constructor(
    private video: HTMLVideoElement,
    private onSwitch: () => void,
    private onStatus: (status: CameraStatus) => void,
  ) {}

  updateSettings(next: Partial<GestureSettings>): void {
    this.settings = { ...this.settings, ...next };
  }

  get currentStatus(): CameraStatus {
    return this.status;
  }

  /** Reset the neutral brow height to whatever the face is doing right now. */
  calibrate(): void {
    if (this.latest.face && this.lastBrow > 0) {
      this.browBaseline = this.lastBrow;
      this.latest = { ...this.latest, browDelta: 0 };
      this.publish(performance.now(), true);
    }
  }

  private setStatus(state: CameraStatus["state"], message: string, metrics = this.latest): void {
    this.status = { state, message, metrics };
    this.onStatus(this.status);
  }

  private publish(now: number, force = false): void {
    if (!force && now - this.lastEmit < 100) return;
    this.lastEmit = now;
    const metrics = { ...this.latest };
    const message =
      this.status.state === "active"
        ? metrics.face
          ? "Camera active: face detected"
          : "Camera active: no face in view"
        : this.status.message;
    this.status = { state: this.status.state, message, metrics };
    this.onStatus(this.status);
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.setStatus("starting", "Starting camera…", { ...ZERO });
    try {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
        throw new Error("Camera access is not available in this webview.");
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 320 }, height: { ideal: 240 }, facingMode: "user" },
        audio: false,
      });
      this.stream = stream;
      this.video.srcObject = stream;
      this.video.muted = true;
      await this.video.play().catch(() => undefined);

      this.setStatus("starting", "Loading face detector…", { ...ZERO });
      const vision = await import("@mediapipe/tasks-vision");
      const fileset = await vision.FilesetResolver.forVisionTasks(this.wasmBase);
      const options = {
        baseOptions: { modelAssetPath: this.modelUrl, delegate: "GPU" as const },
        runningMode: "VIDEO" as const,
        numFaces: 1,
      };
      try {
        this.landmarker = await vision.FaceLandmarker.createFromOptions(fileset, options);
      } catch {
        this.landmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
          ...options,
          baseOptions: { modelAssetPath: this.modelUrl, delegate: "CPU" as const },
        });
      }

      this.running = true;
      this.startedAt = performance.now();
      this.browBaseline = null;
      this.heldSince = { blink: 0, brow: 0, head: 0 };
      this.consumed = { blink: false, brow: false, head: false };
      this.setStatus("active", "Camera active: looking for a face…", { ...ZERO });
      this.frame = requestAnimationFrame(this.tick);
    } catch (error) {
      this.stopStream();
      this.setStatus("error", friendlyError(error), { ...ZERO });
    }
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.frame);
    this.stopStream();
    if (this.landmarker) {
      try {
        this.landmarker.close();
      } catch {
        // ignore
      }
      this.landmarker = null;
    }
    this.latest = { ...ZERO };
    this.setStatus("idle", "Camera off", { ...ZERO });
  }

  private stopStream(): void {
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }
    try {
      this.video.pause();
    } catch {
      // ignore
    }
    this.video.srcObject = null;
  }

  private tick = (): void => {
    if (!this.running) return;
    this.frame = requestAnimationFrame(this.tick);
    const now = performance.now();
    if (!this.landmarker || this.video.readyState < 2) return;
    if (now - this.lastDetect < 33) return;
    this.lastDetect = now;

    let face: { x: number; y: number; z: number }[] | undefined;
    try {
      const result = this.landmarker.detectForVideo(this.video, now);
      face = result.faceLandmarks?.[0] as typeof face;
    } catch {
      return;
    }

    if (!face || face.length < 468) {
      this.latest = { face: false, ear: 0, browDelta: 0, head: 0 };
      this.heldSince = { blink: 0, brow: 0, head: 0 };
      this.consumed = { blink: false, brow: false, head: false };
      this.publish(now);
      return;
    }

    const d = (a: number, b: number) =>
      Math.hypot(face[a].x - face[b].x, face[a].y - face[b].y);

    // Eye aspect ratio: eye opening height / eye width.
    const eyeHeight = (d(159, 145) + d(386, 374)) / 2;
    const eyeWidth = (d(33, 133) + d(362, 263)) / 2;
    const ear = eyeWidth > 0 ? eyeHeight / eyeWidth : 0;

    // Brow height above the eye centre, normalised by inter-ocular distance.
    const inter = Math.max(0.001, d(33, 263));
    const eyeLeft = { x: (face[33].x + face[133].x) / 2, y: (face[33].y + face[133].y) / 2 };
    const eyeRight = { x: (face[362].x + face[263].x) / 2, y: (face[362].y + face[263].y) / 2 };
    const browLeft = Math.hypot(face[105].x - eyeLeft.x, face[105].y - eyeLeft.y);
    const browRight = Math.hypot(face[334].x - eyeRight.x, face[334].y - eyeRight.y);
    const brow = (browLeft + browRight) / 2 / inter;

    // Nose offset from eye midpoint, normalised by inter-ocular distance.
    const midX = (face[33].x + face[263].x) / 2;
    const head = Math.abs(face[1].x - midX) / inter;

    this.lastBrow = brow;
    if (this.browBaseline === null) {
      this.browBaseline = brow;
    }
    const browDelta = brow - this.browBaseline;

    const sens = SENSITIVITY[Math.max(0, Math.min(2, this.settings.sensitivity))];
    // Only slowly track the neutral brow when it is clearly not raised.
    if (Math.abs(browDelta) < sens.brow * 0.4) {
      this.browBaseline += (brow - this.browBaseline) * 0.01;
    }

    this.latest = { face: true, ear, browDelta, head };
    this.processGestures(now, ear, browDelta, head, sens);
    this.publish(now);
  };

  private processGestures(
    now: number,
    ear: number,
    browDelta: number,
    head: number,
    sens: (typeof SENSITIVITY)[number],
  ): void {
    const active = {
      blink: this.settings.blink && ear > 0 && ear < sens.ear,
      brow: this.settings.brow && browDelta > sens.brow,
      head: this.settings.head && head > sens.head,
    };
    const names: (keyof typeof active)[] = ["blink", "brow", "head"];
    for (const name of names) {
      if (active[name]) {
        if (!this.settings[name]) {
          this.heldSince[name] = 0;
          this.consumed[name] = false;
          continue;
        }
        if (this.heldSince[name] === 0) {
          this.heldSince[name] = Math.max(now, this.startedAt);
        }
        const held = now - this.heldSince[name];
        if (!this.consumed[name] && held >= this.settings.holdMs && now - this.lastFire >= 900) {
          this.consumed[name] = true;
          this.lastFire = now;
          this.onSwitch();
        }
      } else {
        this.heldSince[name] = 0;
        this.consumed[name] = false;
      }
    }
  }
}

export { ZERO as EMPTY_METRICS };
