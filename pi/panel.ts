/**
 * The panel's state and its place on the screen: `Board` holds what is known of
 * the session, `Panel` shows it (beside the chat or over it) and takes keys and
 * clicks, `Dock` puts one beside the chat. What is drawn is in `view.ts`.
 */
import { highlightCode, type Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  type Focusable,
  HStack,
  Input,
  isViewportTUI,
  matchesKey,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import {
  type Brief,
  continueLabel,
  type Diff,
  draw,
  type Hit,
  isLive,
  type Look,
  type PageName,
  type Paint,
  rowsOf,
  type Said,
  shownOf,
  type Status,
  WIDE,
} from "./view.ts";

/** Gives the panel the keys, and takes them back. */
export const KEY = "f6";
export const DOCK_COLUMNS = 60;
/** Docked by itself from this width on; `/af` docks it from the second. */
export const DOCK_UNASKED = 140;
const DOCK_ASKED = 112;

export function paintOf(theme: Theme): Paint {
  const clip = (text: string, width: number) => truncateToWidth(text, Math.max(width, 0), "…");
  return {
    fg: (tone, text) => (text ? theme.fg(tone, text) : ""),
    bold: (text) => theme.bold(text),
    picked: (text) => theme.bg("selectedBg", text),
    width: visibleWidth,
    clip,
    wrap: (text, width) => wrapTextWithAnsi(text, width),
    diff: (sign, code, width) => {
      const cut = clip(code, width - 2);
      const mark = sign === "+" ? theme.fg("toolDiffAdded", "+") : sign === "-" ? theme.fg("toolDiffRemoved", "-") : " ";
      const line = `${theme.bold(mark)} ${highlightCode(cut, "python").join("")}`;
      const full = line + " ".repeat(Math.max(width - visibleWidth(line), 0));
      if (sign === "+") return theme.bg("toolSuccessBg", full);
      return sign === "-" ? theme.bg("toolErrorBg", full) : full;
    },
  };
}

export type Answer = { ok: boolean; text: string };
/** What the extension does for the panel. */
export type Host = {
  /** Runs `autofit <args>` on the followed session and reads its status again. */
  act(args: string[]): Promise<Answer>;
  read<T>(args: string[]): Promise<T | null>;
  watch(id: string): void;
};

/** What is known of the followed session, shared by every place that shows it. */
export class Board {
  status: Status | null = null;
  /** The experiment picked, in either place that shows the list. */
  selected: string | null = null;
  log: Said[] | null = null;
  /** The log is open: read again with each status. */
  follows = false;
  sessions: Brief[] | null = null;
  busy: string | null = null;
  notice: Look["notice"] = null;
  /** Something changed: draw again. */
  changed: () => void = () => {};
  readonly host: Host;
  private diffs = new Map<string, Diff>();

  constructor(host: Host) {
    this.host = host;
  }

  set(status: Status | null): void {
    if (status?.session_id !== this.status?.session_id) {
      this.diffs.clear();
      this.log = null;
      this.notice = null;
      this.selected = null;
    }
    this.status = status;
    if (this.follows && status) void this.readLog();
    this.changed();
  }

  say(text: string, bad = false): void {
    this.notice = { text, bad, at: Date.now() };
    this.changed();
  }

  /** An experiment's change, read once when first shown. */
  diffOf(id: string): Diff {
    const known = this.diffs.get(id);
    if (known) return known;
    this.diffs.set(id, "reading");
    const session = this.status?.session_id;
    void this.host.read<{ changes: Diff | null }>(["diff", "--json", "--", id]).then((out) => {
      if (session !== this.status?.session_id) return;
      this.diffs.set(id, out ? (out.changes ?? "none") : "failed");
      // One that runs may not be written yet, and a failed read may pass: again later.
      if (!out || !this.status?.experiments?.some((x) => x.experiment === id)) setTimeout(() => this.diffs.delete(id), 5_000).unref();
      this.changed();
    });
    return "reading";
  }

  async readLog(): Promise<void> {
    const out = await this.host.read<{ log: Said[] }>(["log", "--json"]);
    if (out) this.log = out.log;
    this.changed();
  }

  async readSessions(): Promise<void> {
    this.sessions = (await this.host.read<Brief[]>(["sessions", "--json"])) ?? [];
    this.changed();
  }

  async act(doing: string, args: string[]): Promise<void> {
    if (this.busy) return;
    this.busy = doing;
    this.changed();
    const { ok, text } = await this.host.act(args);
    this.busy = null;
    this.say(text || "Done.", !ok);
  }
}

/** Scrolled to the end, however long it gets. */
const END = Number.MAX_SAFE_INTEGER;

type Prompt = { label: string; input: Input | null; send: (text: string) => void };
const KEYS = ["up", "down", "k", "j", "home", "end", "pageUp", "pageDown", "space", "enter", "right", "left", "escape", "ctrl+c", KEY, "1", "2", "e", "p", "a", "s", "+", "t", "c", "b", "i", "x", "l", "u", "w", "z", "h", "y", "n"];

export class Panel implements Component, Focusable {
  /** Page keys scroll it, not the chat, while it has the keys. */
  capturesViewportInput = true;
  private has = false;
  private page: PageName = "main";
  private picked = 0;
  private scroll = 0;
  private maxScroll = 0;
  private prompt: Prompt | null = null;
  /** It took the keys only for the prompt. */
  private borrowed = false;
  private hits: Hit[] = [];
  private cache: { width: number; height: number; lines: string[] } | null = null;
  private wide = false;

  private readonly board: Board;
  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly place: { docked: boolean; leave(): void; zoom?(): void; hide?(): void; focus?(): void };
  constructor(board: Board, tui: TUI, theme: Theme, place: { docked: boolean; leave(): void; zoom?(): void; hide?(): void; focus?(): void }) {
    this.board = board;
    this.tui = tui;
    this.theme = theme;
    this.place = place;
  }

  get focused(): boolean {
    return this.has;
  }
  set focused(on: boolean) {
    this.has = on;
    if (this.prompt?.input) this.prompt.input.focused = on;
    this.invalidate();
  }

  invalidate(): void {
    this.cache = null;
  }

  /** Beside the chat a rule on its left separates them. */
  private get inset(): number {
    return this.place.docked ? 2 : 0;
  }

  render(width: number): string[] {
    const height = Math.max(this.tui.terminal.rows, 1);
    if (this.cache?.width === width && this.cache.height === height) return this.cache.lines;
    const inner = Math.max(width - this.inset - (this.place.docked ? 0 : 1), 10);
    this.wide = inner >= WIDE;
    const { board, prompt } = this;
    const paint = paintOf(this.theme);
    const drawn = draw(
      paint,
      board.status,
      {
        page: this.page,
        selected: this.board.selected,
        scroll: this.scroll,
        focused: this.has,
        docked: this.place.docked,
        prompt: prompt && { label: prompt.label, line: prompt.input?.render(inner)[0] ?? "" },
        notice: board.notice,
        busy: board.busy,
        diffOf: (id) => board.diffOf(id),
        log: board.log,
        sessions: board.sessions,
        picked: this.picked,
        key: KEY.toUpperCase(),
      },
      inner,
      height,
    );
    this.hits = drawn.hits;
    this.maxScroll = drawn.maxScroll;
    // At the end it stays there while more comes.
    if (this.scroll !== END) this.scroll = Math.min(this.scroll, drawn.maxScroll);
    const edge = this.place.docked ? this.theme.fg(this.has ? "accent" : "dim", this.has ? "┃ " : "│ ") : "";
    // Padded: over the chat nothing may show through.
    const lines = drawn.lines.map((l) => edge + l + " ".repeat(Math.max(width - this.inset - visibleWidth(l), 0)));
    this.cache = { width, height, lines };
    return lines;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === "wheel") {
      this.scrollBy(event.wheelDelta ?? 0);
      return { handled: true };
    }
    if (event.type !== "click" || event.button !== "left") return undefined;
    const x = event.x - this.inset;
    const hit = this.hits.find((h) => h.row === event.y && x >= h.from && x < h.to);
    if (hit) this.do(hit.act);
    return { handled: true };
  }

  handleInput(data: string): void {
    const key = data === "+" ? "+" : KEYS.find((k) => matchesKey(data, k as Parameters<typeof matchesKey>[1]));
    if (this.prompt?.input) {
      if (key === "escape" || key === "ctrl+c") this.ask(null);
      else this.prompt.input.handleInput(data);
      return this.redraw();
    }
    if (this.prompt) {
      const { send } = this.prompt;
      this.ask(null);
      if (key === "y") send("");
      return;
    }
    if (key) this.do(key);
  }

  private redraw(): void {
    this.invalidate();
    this.tui.requestRender();
  }

  private scrollBy(lines: number): void {
    const to = Math.max(0, Math.min(Math.min(this.scroll, this.maxScroll) + lines, this.maxScroll));
    this.scroll = this.page === "log" && to === this.maxScroll ? END : to;
    this.redraw();
  }

  private go(page: PageName): void {
    this.page = page;
    // A log opens at its end, where the news is.
    this.scroll = page === "log" ? END : 0;
    this.board.follows = page === "log";
    if (page === "log") void this.board.readLog();
    if (page === "sessions") {
      this.picked = 0;
      void this.board.readSessions();
    }
    this.redraw();
  }

  private ask(prompt: Prompt | null): void {
    this.prompt = prompt;
    if (!prompt && this.borrowed) {
      // A click opened it: the keys go back to the chat.
      this.borrowed = false;
      this.place.leave();
    }
    if (prompt) {
      this.borrowed = !this.has;
      this.place.focus?.();
      if (prompt.input) {
        prompt.input.focused = true;
        prompt.input.onSubmit = (text) => {
          this.ask(null);
          if (text.trim()) prompt.send(text.trim());
        };
      }
    }
    this.redraw();
  }

  private move(by: number): void {
    const { status, sessions } = this.board;
    if (this.page === "sessions") {
      this.picked = Math.max(0, Math.min(this.picked + by, (sessions?.length ?? 1) - 1));
    } else if (!this.wide && (this.page === "log" || this.page === "setup")) {
      return this.scrollBy(by);
    } else if (status) {
      const rows = rowsOf(status);
      const at = rows.indexOf(shownOf(status, this.board.selected) ?? "");
      this.board.selected = rows[Math.max(0, Math.min(at + by, rows.length - 1))] ?? null;
      if (this.wide) this.page = "main";
      this.scroll = 0;
    }
    this.redraw();
  }

  private back(): void {
    if (this.page !== "main") return this.go("main");
    this.place.leave();
  }

  /** A key, or a click on what stands for it. */
  private do(act: string): void {
    const { board } = this;
    const [verb, id] = act.split(/:(.*)/s);
    if (verb === "select") {
      const again = this.board.selected === id;
      this.board.selected = id;
      this.scroll = 0;
      // Beside the list the change shows at once; in one column a second click opens it.
      if (this.wide) this.page = "main";
      else if (again && this.page === "main") return this.go("detail");
      return this.redraw();
    }
    if (verb === "watch") {
      board.host.watch(id);
      return this.go("main");
    }
    const jump = Math.max(this.tui.terminal.rows - 12, 5);
    switch (act) {
      case "up":
      case "k":
        return this.move(-1);
      case "down":
      case "j":
        return this.move(1);
      case "home":
        return this.scrollBy(-END);
      case "end":
        return this.scrollBy(END);
      case "pageUp":
        return this.scrollBy(-jump);
      case "pageDown":
      case "space":
        return this.scrollBy(jump);
      case "enter":
      case "right": {
        const picked = this.page === "sessions" ? board.sessions?.[this.picked] : null;
        if (picked) return this.do(`watch:${picked.session_id}`);
        return this.page === "main" && !this.wide ? this.go("detail") : undefined;
      }
      case "left":
      case "escape":
      case "esc":
        return this.back();
      case KEY:
      case "ctrl+c":
        return this.place.leave();
      case "l":
        return this.go(this.page === "log" ? "main" : "log");
      case "u":
        return this.go(this.page === "setup" ? "main" : "setup");
      case "w":
        return this.go(this.page === "sessions" ? "main" : "sessions");
      case "z":
        return this.place.zoom?.();
      case "h":
        return this.place.hide?.();
    }
    if (board.status) this.control(act, board.status);
  }

  /** The keys that change the session. */
  private control(key: string, s: Status): void {
    const { board } = this;
    const run = (doing: string, args: string[]) => void board.act(doing, args);
    const type = (label: string, send: (text: string) => void) =>
      this.ask({ label: `${label} Enter sends, Esc drops it.`, input: new Input({ prompt: "> " }), send });
    // The one on the screen, by name: another may wait by the time this arrives.
    const waiting = s.running ? s.pending[0]?.experiment : undefined;
    if (waiting && !board.busy) {
      const on = ["--via", "sidebar", "--experiment", waiting];
      if (key === "1") return run(`approving ${waiting}`, ["approve", ...on]);
      if (key === "2") return run(`skipping ${waiting}`, ["skip", ...on]);
      if (key === "e") return type(`What should change in ${waiting}?`, (text) => run(`sending ${waiting} back`, ["edit", ...on, "--", text]));
    }
    const via = ["--via", "sidebar"];
    const live = isLive(s);
    if (key === "s" && (live || !s.running)) {
      const label = s.control.question ? "Your answer to the agent:" : live ? "What should the agent know or try?" : "What should the next round know?";
      return type(label, (text) => run("sending it", ["steer", ...via, "--", text]));
    }
    if (live) {
      if (key === "p") return s.control.paused ? run("resuming", ["resume", ...via]) : run("pausing", ["pause", ...via]);
      if (key === "a") return run("changing the review", ["approval", ...via, "--", s.control.approval ? "off" : "on"]);
      if (key === "+" && s.budget.max_iterations) return run("raising the budget", ["budget", ...via, "--", String(s.budget.max_iterations + 5)]);
      if (key === "t") {
        return this.ask({ label: "Stop now? What runs is dropped, and the final model uses the best so far. y stops, any other key goes on.", input: null, send: () => run("stopping", ["stop", ...via]) });
      }
    }
    if (key === "c" && !s.running) return run(continueLabel(s).toLowerCase(), ["continue"]);
    const id = shownOf(s, this.board.selected);
    const x = s.experiments?.find((e) => e.experiment === id);
    if (!x) return;
    const ok = x.status === "success" && x.score != null;
    const ref = String(x.number);
    const pinned = s.control.ensemble?.pin.includes(x.experiment);
    const excluded = s.control.ensemble?.exclude.includes(x.experiment);
    if (key === "b" && ok) return run(`building on #${ref}`, ["base", "--", ref]);
    if (key === "i" && ok) return run(pinned ? `unpinning #${ref}` : `pinning #${ref}`, [pinned ? "unpin" : "pin", ...via, "--", ref]);
    if (key === "x" && (ok || excluded)) return run(excluded ? `including #${ref}` : `excluding #${ref}`, [excluded ? "unpin" : "exclude", ...via, "--", ref]);
  }
}

/**
 * The panel beside the chat. Pi has no slot for one: this puts Pi's fullscreen
 * layout and the panel side by side in a stack of its own. `layoutRoot` is not
 * public API, so whatever is not as expected means no dock, and the panel opens
 * over the chat instead.
 */
export class Dock {
  /** null: by the terminal's width; true or false once the user chose. */
  wanted: boolean | null = null;
  private panel: Panel | null = null;
  private stack: HStack | null = null;
  private root: Component | null = null;
  private before: Component | null = null;
  private tui: TUI | null = null;

  /** Whether it shows at this width. */
  private fits(columns: number): boolean {
    return this.wanted !== false && columns >= (this.wanted ? DOCK_ASKED : DOCK_UNASKED);
  }
  get shown(): boolean {
    return this.stack !== null && this.tui !== null && this.layoutOf(this.tui) === this.stack && this.fits(this.tui.terminal.columns);
  }
  get focused(): boolean {
    return this.panel?.focused ?? false;
  }

  private layoutOf(tui: TUI): Component | undefined {
    return isViewportTUI(tui) ? (tui as unknown as { layoutRoot?: Component }).layoutRoot : undefined;
  }

  /** Put it there, or back after Pi laid out anew (a change of its screen mode). */
  attach(tui: TUI, make: () => Panel): void {
    this.tui = tui;
    const root = this.layoutOf(tui);
    if (!root || !isViewportTUI(tui) || root === this.stack) return;
    this.panel ??= make();
    this.root = root;
    this.stack = new HStack([
      { component: root, basis: 0, grow: 1, minSize: 40 },
      { component: this.panel, basis: DOCK_COLUMNS, shrink: 0, visible: ({ width }) => this.fits(width) },
    ]);
    tui.setLayoutRoot(this.stack);
  }

  detach(): void {
    this.leave();
    const { tui, stack, root } = this;
    if (tui && stack && root && isViewportTUI(tui) && this.layoutOf(tui) === stack) tui.setLayoutRoot(root);
    [this.stack, this.root, this.panel] = [null, null, null];
  }

  /** Whether the user asking for it would show it. */
  canShow(): boolean {
    return this.stack !== null && (this.tui?.terminal.columns ?? 0) >= DOCK_ASKED;
  }

  focus(): void {
    if (!this.tui || !this.panel || this.panel.focused) return;
    this.before = (this.tui as unknown as { getFocusedComponent?(): Component | null }).getFocusedComponent?.() ?? null;
    this.tui.setFocus(this.panel);
    this.tui.requestRender();
  }

  /** The keys go back to where they were. */
  leave(): void {
    if (!this.tui || !this.panel?.focused) return;
    this.tui.setFocus(this.before);
    this.tui.requestRender();
  }

  redraw(): void {
    // Too narrow now: it must not keep keys it does not show.
    if (this.focused && !this.shown) this.leave();
    this.panel?.invalidate();
  }
}
