export interface ScannerOptions {
  enabled: boolean;
  rowColumn: boolean;
  intervalMs: number;
  sound: boolean;
}

interface Group {
  el: HTMLElement;
  label: string;
  items: HTMLElement[];
}

/**
 * Custom single-switch scanning loop.
 * - Row/column mode: groups highlight in turn, select opens the group, items
 *   highlight in turn, select activates. Like ACAT's grid scan.
 * - Linear mode: every visible item highlights in DOM order.
 * Space / Enter / a camera gesture / a click on the highlighted item selects.
 */
export class Scanner {
  private opts: ScannerOptions;
  private groups: Group[] = [];
  private flat: HTMLElement[] = [];
  private phase: "group" | "item" = "group";
  private groupIndex = 0;
  private itemIndex = 0;
  private flatIndex = 0;
  private timer: number | null = null;
  private audio: AudioContext | null = null;
  private onStatus: (text: string) => void;

  constructor(onStatus: (text: string) => void, options: Partial<ScannerOptions> = {}) {
    this.onStatus = onStatus;
    this.opts = { enabled: false, rowColumn: true, intervalMs: 1200, sound: true, ...options };
    window.addEventListener("keydown", (event) => {
      if (!this.opts.enabled) return;
      if (event.code !== "Space" && event.code !== "Enter") return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      event.preventDefault();
      if (event.repeat) return;
      this.select();
    });
  }

  setOptions(next: Partial<ScannerOptions>): void {
    const wasEnabled = this.opts.enabled;
    this.opts = { ...this.opts, ...next };
    if (!this.opts.enabled) {
      this.clearHighlights();
      this.clearTimer();
      this.onStatus("Scanning off");
    } else if (!wasEnabled) {
      this.elbow();
      this.reset();
    } else if (wasEnabled && !this.opts.rowColumn) {
      this.phase = "item";
      this.flatIndex = 0;
      this.arm();
      this.apply();
    }
  }

  get enabled(): boolean {
    return this.opts.enabled;
  }

  /** Rebuild groups from the DOM. Resets the highlight to the first group/item. */
  refresh(): void {
    this.clearHighlights();
    this.groups = [];
    this.flat = [];
    document.querySelectorAll<HTMLElement>("[data-scan-group]").forEach((groupEl) => {
      if (!this.visible(groupEl)) return;
      const items: HTMLElement[] = [];
      groupEl.querySelectorAll<HTMLElement>("[data-scan-item]").forEach((item) => {
        if (this.visible(item) && !(item as HTMLButtonElement).disabled) items.push(item);
      });
      if (!items.length) return;
      this.groups.push({
        el: groupEl,
        label: groupEl.dataset.scanLabel || "Section",
        items,
      });
      this.flat.push(...items);
    });
    this.reset();
  }

  private visible(el: HTMLElement): boolean {
    return el.offsetParent !== null || el.getClientRects().length > 0;
  }

  private reset(): void {
    this.phase = this.opts.rowColumn ? "group" : "item";
    this.groupIndex = 0;
    this.itemIndex = 0;
    this.flatIndex = 0;
    if (!this.opts.enabled) return;
    this.arm();
    this.apply();
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private arm(): void {
    this.clearTimer();
    if (!this.opts.enabled || !this.groups.length) return;
    this.timer = window.setTimeout(() => {
      this.advance();
      this.arm();
    }, this.opts.intervalMs);
  }

  private clearHighlights(): void {
    document.querySelectorAll(".scan-highlight").forEach((el) => el.classList.remove("scan-highlight"));
    document.querySelectorAll(".scan-group-active").forEach((el) => el.classList.remove("scan-group-active"));
    document.querySelectorAll(".scan-group-chosen").forEach((el) => el.classList.remove("scan-group-chosen"));
  }

  private currentGroup(): Group | undefined {
    return this.groups[this.groupIndex];
  }

  private advance(): void {
    if (!this.groups.length) return;
    if (!this.opts.rowColumn) {
      this.flatIndex = (this.flatIndex + 1) % this.flat.length;
    } else if (this.phase === "group") {
      this.groupIndex = (this.groupIndex + 1) % this.groups.length;
      this.itemIndex = 0;
    } else {
      const group = this.currentGroup();
      if (!group) return;
      this.itemIndex = (this.itemIndex + 1) % group.items.length;
    }
    this.apply();
  }

  private apply(): void {
    this.clearHighlights();
    if (!this.opts.enabled || !this.groups.length) return;
    if (!this.opts.rowColumn) {
      const item = this.flat[this.flatIndex];
      if (!item) return;
      item.classList.add("scan-highlight");
      item.scrollIntoView({ block: "nearest" });
      this.speakStatus(item);
      return;
    }
    const group = this.currentGroup();
    if (!group) return;
    if (this.phase === "group") {
      group.el.classList.add("scan-group-active");
      group.el.scrollIntoView({ block: "nearest" });
      this.onStatus(`Scan: ${group.label}. Select to open.`);
    } else {
      group.el.classList.add("scan-group-chosen");
      const item = group.items[this.itemIndex];
      if (!item) return;
      item.classList.add("scan-highlight");
      item.scrollIntoView({ block: "nearest" });
      this.speakStatus(item);
    }
  }

  private labelFor(el: HTMLElement): string {
    return (
      el.dataset.scanLabel ||
      el.getAttribute("aria-label") ||
      (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60)
    );
  }

  private speakStatus(item: HTMLElement): void {
    this.onStatus(`Scan: ${this.labelFor(item)}`);
  }

  private beep(freq: number, duration = 0.04): void {
    if (!this.opts.sound) return;
    try {
      if (!this.audio) {
        const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        this.audio = new Ctor();
      }
      const ctx = this.audio;
      if (ctx.state === "suspended") void ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      osc.type = "sine";
      gain.gain.value = 0.05;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + duration);
    } catch {
      // Audio feedback is optional.
    }
  }

  private elbow(): void {
    this.beep(660, 0.03);
  }

  /** Activate the highlighted group or item (switch press). */
  select(): void {
    if (!this.opts.enabled || !this.groups.length) return;
    if (!this.opts.rowColumn) {
      const item = this.flat[this.flatIndex];
      if (!item) return;
      this.beep(1180, 0.06);
      item.click();
      this.refresh();
      return;
    }
    if (this.phase === "group") {
      this.phase = "item";
      this.itemIndex = 0;
      this.beep(980, 0.05);
      this.apply();
      this.arm();
      return;
    }
    const group = this.currentGroup();
    const item = group?.items[this.itemIndex];
    if (!item) return;
    this.beep(1180, 0.06);
    item.click();
    // The click may have re-rendered the view; rebuild and resume at the top.
    this.refresh();
  }

  /** Called by camera gestures / external switches. */
  trigger(): void {
    this.select();
  }

  destroy(): void {
    this.clearTimer();
    this.clearHighlights();
  }
}
