/**
 * What the panel draws, without Pi: a session as terminal lines and the places a
 * click acts on. `panel.ts` holds the state, takes the keys and gives the styles.
 *
 * Words, scores and the setup come from the Claude Code sidebar's own helpers, so
 * both say the same.
 */
import {
  bar,
  type Brief,
  clockTime,
  endText,
  type Experiment,
  fmt,
  metricName,
  phaseText,
  setupLines,
  startedAt,
  type Status,
  useText,
  vsBaseline,
} from "../plugins/autofit/hooks/register.ts";

export type { Brief, Experiment, Status };
export type Changes = { against: string; diff: string; more: boolean };
/** An experiment's change: read, still being read, `none` without a script, or `failed`. */
export type Diff = Changes | "reading" | "none" | "failed";
export type Said = { ts: number; who: string; text: string; state?: string };
export type PageName = "main" | "detail" | "log" | "setup" | "sessions";
type Tone = "accent" | "warning" | "success" | "error" | "dim" | "text";

/** The terminal's side: colors, and text measured in cells. */
export type Paint = {
  fg(tone: Tone, text: string): string;
  bold(text: string): string;
  /** A whole diff line, `width` cells wide; `code` is what follows its `+`, `-` or space. */
  diff(sign: string, code: string, width: number): string;
  picked(text: string): string;
  width(text: string): number;
  clip(text: string, width: number): string;
  wrap(text: string, width: number): string[];
};

export type Look = {
  page: PageName;
  /** The experiment picked in the list; null follows what waits, runs or came last. */
  selected: string | null;
  scroll: number;
  /** It has the keys. */
  focused: boolean;
  /** Beside the chat, not over it. */
  docked: boolean;
  /** An open text field or question, already drawn. */
  prompt: { label: string; line: string } | null;
  notice: { text: string; bad: boolean; at: number } | null;
  /** What is being sent, while it is. */
  busy: string | null;
  diffOf: (experiment: string) => Diff;
  log: Said[] | null;
  sessions: Brief[] | null;
  /** The row picked on the sessions page. */
  picked: number;
  /** The key that opens and leaves the panel. */
  key: string;
};

/** A click on `from`..`to` (exclusive) of `row` acts as `act`: a key, or `select:<experiment>`. */
export type Hit = { row: number; from: number; to: number; act: string };
export type Drawn = { lines: string[]; hits: Hit[]; maxScroll: number };

/** From this width on, the change shows beside the list. */
export const WIDE = 110;
const LIST_COLUMNS = 58;
const LABEL = 10;

/** Text from files, scripts and models, safe on a terminal and on one line. */
export const plain = (text: string | null | undefined) =>
  (text ?? "")
    .replace(/\x1b(\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(\x07|\x1b\\)?|.)/g, "")
    .replace(/\s+/g, " ")
    .replace(/[\x00-\x1f\x7f-\x9f]/g, "")
    .trim();
/** The same for a line of code: its spaces stay. */
export const plainCode = (text: string) =>
  text
    .replace(/\t/g, "    ")
    .replace(/[\x00-\x1f\x7f-\x9f]/g, "");

const basename = (path: string) => path.split("/").pop() || path;
const bare = (x: Pick<Experiment, "name" | "experiment">) => plain(x.name || x.experiment.replace(/^\d+_/, ""));
const seconds = (s: number) => (s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`);
const about = (s: number) => {
  if (s < 60) return `~${Math.round(s)}s`;
  const min = Math.round(s / 60);
  return min < 60 ? `~${min} min` : `~${Math.floor(min / 60)} h ${min % 60} min`;
};

/** The agent is at work: pause, approval and the budget still change something. */
export const isLive = (s: Status) => s.running && s.state === "fitting" && !s.stopping && s.phase !== "retrain" && s.phase !== "done";
const isFitting = (s: Status) => s.running && s.state === "fitting";
const waits = (s: Status) => (s.running ? s.pending : []);
const runs = (s: Status) => (s.running ? s.running_experiments : []);

/** The list's rows, oldest first: what finished, then what runs, then what waits. */
export function rowsOf(s: Status): string[] {
  const done = [...(s.experiments ?? [])].sort((a, b) => a.number - b.number).map((x) => x.experiment);
  const ids = [...done, ...runs(s).map((r) => r.experiment), ...waits(s).map((w) => w.experiment)];
  return [...new Set(ids)];
}

/** The experiment the detail shows. */
export function shownOf(s: Status, selected: string | null): string | null {
  const rows = rowsOf(s);
  if (selected && rows.includes(selected)) return selected;
  return waits(s)[0]?.experiment ?? runs(s)[0]?.experiment ?? rows.at(-1) ?? null;
}

/** What `c` does once the agent is done. */
export function continueLabel(s: Status): string {
  if (s.continue?.mode === "rebuild") return "Rebuild the model";
  if (s.continue?.mode === "resume" || s.resumable) return s.budget.left ? `Resume (${s.budget.left} left)` : "Resume";
  return `Continue +${s.continue?.iterations ?? 5}`;
}

export function badge(s: Status): [Tone, string] {
  if (isFitting(s)) {
    if (s.stopping) return ["warning", "■ stopping"];
    if (waits(s).length || s.control.question) return ["warning", "◇ your turn"];
    if (s.phase === "retrain") return ["accent", "◆ final model"];
    return s.control.paused ? ["warning", "‖ paused"] : ["success", "● fitting"];
  }
  if (s.use?.running) return ["accent", s.use.kind === "predict" ? "◆ predicting" : "◆ scoring"];
  if (s.state === "fitted") return ["accent", "✓ finished"];
  if (s.state === "failed") return ["error", "✗ failed"];
  if (s.state === "interrupted") return ["warning", "■ interrupted"];
  if (s.state === "fitting") return ["warning", "■ not running"];
  return ["dim", `○ ${s.state}`];
}

/** Lines of one column, with what a click on them does. */
class Column {
  lines: string[] = [];
  hits: Hit[] = [];
  readonly p: Paint;
  readonly width: number;
  constructor(p: Paint, width: number) {
    this.p = p;
    this.width = width;
  }

  add(line = "", act?: string): void {
    if (act) this.hits.push({ row: this.lines.length, from: 0, to: this.width, act });
    this.lines.push(this.p.clip(line, this.width));
  }
  /** `left`, cut to what `right` leaves, and `right` at the edge. */
  pair(left: string, right: string, act?: string): void {
    const room = this.width - this.p.width(right) - (right ? 1 : 0);
    const cut = this.p.clip(left, Math.max(room, 0));
    this.add(cut + " ".repeat(Math.max(this.width - this.p.width(cut) - this.p.width(right), 0)) + right, act);
  }
  text(tone: Tone, text: string, indent = 0, most = Number.POSITIVE_INFINITY): void {
    const lines = this.p.wrap(text, Math.max(this.width - indent, 8));
    lines.slice(0, most).forEach((line, i) => {
      const cut = i === most - 1 && lines.length > most ? `${this.p.clip(line, this.width - indent - 1)}…` : line;
      this.add(" ".repeat(indent) + this.p.fg(tone, cut));
    });
  }
  section(title: string, tail = ""): void {
    this.pair(this.p.bold(this.p.fg("accent", title)), this.p.fg("dim", tail));
  }
  stat(label: string, value: string): void {
    this.add(this.p.fg("dim", label.padEnd(LABEL)) + value);
  }
  rule(): void {
    this.add(this.p.fg("dim", "─".repeat(this.width)));
  }
  /** `[key, label, enabled]` in rows; one that does nothing now is dim. */
  buttons(all: [string, string, boolean?][]): void {
    let line = "";
    let at = 0;
    let hits: Hit[] = [];
    const flush = () => {
      if (!line) return;
      this.hits.push(...hits.map((h) => ({ ...h, row: this.lines.length })));
      this.add(line);
      [line, at, hits] = ["", 0, []];
    };
    for (const [key, label, on = true] of all) {
      const cells = this.p.width(`${key} ${label}`);
      if (at && at + 3 + cells > this.width) flush();
      if (at) [line, at] = [`${line}   `, at + 3];
      line += on ? `${this.p.bold(this.p.fg("accent", key))} ${label}` : this.p.fg("dim", `${key} ${label}`);
      if (on) hits.push({ row: 0, from: at, to: at + cells, act: key });
      at += cells;
    }
    flush();
  }
}

/**
 * The scores in `rows` lines, one column an experiment: a dot for each, the line
 * is the best so far, the dashes the baseline. Better is up, for any metric. What
 * is far below the baseline is cut to the bottom (▾), so gains stay visible.
 */
export function chart(scores: number[], baseline: number | null, up: boolean, width: number, rows: number): [string, string][] {
  const step = Math.max(1, Math.min(4, Math.floor(width / Math.max(scores.length, 1))));
  const first = Math.max(0, scores.length - Math.floor(width / step));
  const good = scores.map((v) => (up ? v : -v));
  const base = baseline == null ? null : up ? baseline : -baseline;
  const best = Math.max(...good, base ?? Number.NEGATIVE_INFINITY);
  let low = Math.min(...good, base ?? Number.POSITIVE_INFINITY);
  if (base != null && best > base) low = Math.max(low, base - (best - base));
  const rowOf = (v: number) => (best > low ? rows - 1 - Math.round(((Math.max(v, low) - low) / (best - low)) * (rows - 1)) : Math.floor(rows / 2));
  const cells = (scores.length - first) * step;
  // Each cell: its glyph and its mark (d dot, l line, b baseline, space).
  const grid = Array.from({ length: rows }, (_, r) => Array.from({ length: cells }, () => (base != null && r === rowOf(base) ? ["┄", "b"] : [" ", " "])));
  let top = Math.max(...good.slice(0, first), Number.NEGATIVE_INFINITY);
  for (let i = first; i < good.length; i++) {
    top = Math.max(top, good[i]);
    const x = (i - first) * step;
    for (let k = 0; k < step; k++) grid[rowOf(top)][x + k] = ["─", "l"];
    grid[rowOf(good[i])][x] = [good[i] < low ? "▾" : "●", good[i] === top ? "l" : "d"];
  }
  return grid.map((row) => [row.map((c) => c[0]).join(""), row.map((c) => c[1]).join("")]);
}

const MARK_TONES: Record<string, Tone> = { b: "dim", d: "text", l: "accent", " ": "text" };

function drawChart(c: Column, s: Status, rows: number): void {
  const scores = [...(s.experiments ?? [])]
    .sort((a, b) => a.number - b.number)
    .flatMap((x) => (x.status === "success" && x.score != null ? [x.score] : []));
  if (scores.length < 2) return;
  for (const [glyphs, marks] of chart(scores, s.baseline_score, s.greater_is_better !== false, c.width - LABEL, rows)) {
    const runsOf = marks.match(/(.)\1*/g) ?? [];
    let at = 0;
    let line = " ".repeat(LABEL);
    for (const run of runsOf) {
      line += c.p.fg(MARK_TONES[run[0]], glyphs.slice(at, at + run.length));
      at += run.length;
    }
    c.add(line);
  }
}

function header(c: Column, s: Status): void {
  const { p } = c;
  const [tone, word] = badge(s);
  c.pair(`${p.bold(p.fg("accent", "◆ Autofit"))} ${p.fg("dim", s.session_id + (s.name ? ` "${plain(s.name)}"` : ""))}`, p.bold(p.fg(tone, word)));
  const task = [s.data && plain(basename(s.data)), s.target && `→ ${plain(s.target)}`].filter(Boolean).join(" ");
  const metric = s.metric ? `${metricName(s.metric)} ${s.greater_is_better === false ? "↓" : "↑"}` : "";
  c.add(p.fg("dim", [task, metric, s.created ? `started ${startedAt(s.created)}` : ""].filter(Boolean).join(" · ")));
}

/** `━━━━────` for the budget used. */
export function progressBar(p: Paint, s: Status, width: number): string {
  const total = s.budget.max_iterations ?? 0;
  const filled = total ? Math.min(Math.round((s.budget.done / total) * width), width) : 0;
  return p.fg("accent", "━".repeat(filled)) + p.fg("dim", "─".repeat(width - filled));
}

const countOf = (s: Status) => `${s.budget.done}/${s.budget.max_iterations ?? "?"}`;

function numbers(c: Column, s: Status, chartRows: number): void {
  const { p } = c;
  const count = ` ${countOf(s)} experiments`;
  c.add(p.fg("dim", "progress".padEnd(LABEL)) + progressBar(p, s, Math.max(c.width - LABEL - count.length, 4)) + count);
  if (s.pace && isFitting(s)) {
    c.stat("time", `${about(s.pace.seconds_each)} each${s.pace.seconds_left ? p.fg("dim", `  ${about(s.pace.seconds_left)} left for the budget`) : ""}`);
  }
  if (s.agent_account === "plan") c.stat("cost", `$${s.llm_cost_usd.toFixed(2)}${p.fg("dim", "  at API prices; counts toward your plan")}`);
  else c.stat("cost", `${isFitting(s) ? "~" : ""}$${s.llm_cost_usd.toFixed(2)}${p.fg("dim", "  the agent's model")}`);
  const t = s.tabpfn_left;
  if (t?.left != null) {
    const n = t.left >= 1e6 ? `${(t.left / 1e6).toFixed(1)}M` : t.left >= 1e3 ? `${Math.round(t.left / 1e3)}k` : String(t.left);
    c.stat("TabPFN", `${n} tokens left${p.fg("dim", `  ${[t.period, t.resets && `resets ${t.resets}`].filter(Boolean).join(", ")}`)}`);
  }
  c.rule();
  c.section("SCORES", `${metricName(s.metric)} · ${s.greater_is_better === false ? "lower" : "higher"} is better`);
  const gain = (score: number | null | undefined) => {
    const change = vsBaseline(score, s);
    return change ? `  ${p.fg(change.startsWith("+") ? "success" : change.startsWith("-") ? "error" : "dim", change)}` : "";
  };
  c.stat("baseline", `${fmt(s.baseline_score)}${p.fg("dim", "  plain TabPFN")}`);
  c.stat("best", `${p.bold(p.fg("warning", fmt(s.best?.score)))}${gain(s.best?.score)}${s.best ? p.fg("dim", `  #${s.best.number} ${bare(s.best)}`) : ""}`);
  const members = (s.experiments ?? []).filter((x) => x.ensemble_weight != null).length;
  const blend = s.control.ensemble?.single ? "not used: the best alone" : members ? `blend of ${members}` : "";
  c.stat("ensemble", `${p.bold(p.fg("accent", fmt(s.ensemble_score)))}${gain(s.ensemble_score)}${p.fg("dim", `  ${blend}`)}`);
  if (chartRows) drawChart(c, s, chartRows);
}

function diffStat(p: Paint, d: Changes): string {
  const lines = d.diff.split("\n");
  const count = (sign: string) => lines.filter((l) => l.startsWith(sign)).length;
  return `${p.fg("success", `+${count("+")}`)} ${p.fg("error", `−${count("-")}`)}${p.fg("dim", ` vs ${plain(d.against)}`)}`;
}

/** What it does now, or how it ended, with the actions that apply. */
function now(c: Column, s: Status, look: Look): void {
  const { p } = c;
  const live = isLive(s);
  if (!isFitting(s)) {
    c.section("RESULT");
    const bad = s.state !== "fitted" || s.stop_reason === "error";
    c.text(bad ? "error" : "text", plain(endText(s)), 0, 3);
    if (s.use) c.text(s.use.error ? "error" : "dim", plain(useText(s.use)), 0, 2);
    c.buttons([["c", continueLabel(s)], ["s", "Note for the next round"]]);
    return;
  }
  c.section("NOW", s.control.approval ? "you review each experiment" : "");
  const [first, ...more] = waits(s);
  if (look.busy) c.add(p.fg("dim", `${look.busy}…`));
  if (first) {
    c.pair(p.fg("warning", "◇ ") + p.bold(plain(first.experiment)), p.fg("warning", "waits for you"), `select:${first.experiment}`);
    if (first.revises) c.add(p.fg("dim", `  your edit of ${plain(first.revises)}`));
    if (first.description) c.text("text", plain(first.description), 2, 3);
    if (first.rationale) c.text("dim", `why: ${plain(first.rationale)}`, 2, 3);
    if (first.changes) c.add(`  ${diffStat(p, first.changes)}`);
    if (more.length) c.add(p.fg("dim", `  and ${more.length} more after it`));
  }
  for (const r of runs(s)) {
    c.pair(p.fg("success", "▸ ") + p.bold(plain(r.experiment)), p.fg("success", seconds(r.running_s)), `select:${r.experiment}`);
    if (r.description) c.text("dim", plain(r.description), 2, 2);
  }
  if (s.control.question) {
    c.add(p.bold(p.fg("warning", "◇ the agent asks you:")));
    c.text("text", plain(s.control.question), 2, 5);
    c.add(p.fg("dim", "  s answers it, p resumes without an answer"));
  } else if (s.control.data_issue) {
    c.text("warning", `the agent flagged the data: ${plain(s.control.data_issue)}`, 0, 3);
  } else if (!first && !runs(s).length) {
    c.text(s.stopping ? "warning" : "dim", plain(phaseText(s)), 0, 2);
  }
  if (s.control.limit) c.text("warning", plain(s.control.limit.reason), 0, 3);
  c.add();
  if (first) c.buttons([["1", "Approve", !look.busy], ["2", "Skip", !look.busy], ["e", "Edit", !look.busy]]);
  c.buttons([
    ["p", s.control.paused ? "Resume" : "Pause", live],
    ["a", s.control.approval ? "Stop reviewing" : "Review each", live],
    ["s", s.control.question ? "Answer" : "Steer", live],
    ["+", "5 more", live],
    ["t", "Stop", live],
  ]);
}

function list(c: Column, s: Status, look: Look, height: number): void {
  const { p } = c;
  const rows = rowsOf(s);
  const shown = shownOf(s, look.selected);
  const byId = new Map((s.experiments ?? []).map((x) => [x.experiment, x]));
  const scores = [...byId.values()].flatMap((x) => (x.status === "success" && x.score != null ? [x.score] : []));
  const [lo, hi] = [Math.min(...scores), Math.max(...scores)];
  const pins = new Set(s.control.ensemble?.pin ?? []);
  const out = new Set(s.control.ensemble?.exclude ?? []);
  const room = Math.max(height - 1, 1);
  // The picked row stays in view, else the newest.
  const at = Math.max(rows.indexOf(shown ?? ""), 0);
  const first = Math.max(0, Math.min(rows.length - room, Math.max(0, at - Math.floor(room / 2))));
  const part = rows.length > room ? `${first + 1}-${Math.min(first + room, rows.length)} of ${rows.length}` : String(rows.length || "");
  c.section("EXPERIMENTS", part);
  if (!rows.length) return c.add(p.fg("dim", "none yet"));
  const barCells = c.width >= 46 ? 8 : 0;
  for (const id of rows.slice(first, first + room)) {
    const x = byId.get(id);
    const picked = id === shown && (look.focused || look.selected === id);
    const number = String(x?.number ?? (Number.parseInt(id, 10) || "")).padStart(3);
    const isBest = x != null && x.number === s.best?.number;
    let name = plain(id.replace(/^\d+_/, ""));
    let tail: string;
    if (x) {
      const ok = x.status === "success" && x.score != null;
      const share = ok && hi > lo ? (x.score! - lo) / (hi - lo) : 1;
      const cells = !barCells ? "" : ok ? ` ${bar(s.greater_is_better !== false ? share : 1 - share, barCells)}` : " ".repeat(barCells + 1);
      const word = ok ? fmt(x.score) : x.status === "skipped" ? "skipped" : "error";
      const mark = out.has(id) ? p.fg("error", "✕") : pins.has(id) ? p.fg("warning", "●") : x.ensemble_weight != null ? p.fg("accent", "◆") : " ";
      const tone: Tone = isBest ? "warning" : ok ? "text" : x.status === "skipped" ? "dim" : "error";
      tail = `${p.fg(tone, word.padStart(7))}${p.fg(isBest ? "warning" : "accent", cells)} ${mark}`;
      name = x.setup ? p.fg("dim", bare(x)) : bare(x);
      if (x.requested_by_user) name = `${p.fg("warning", "you: ")}${name}`;
    } else {
      const running = runs(s).find((r) => r.experiment === id);
      tail = running ? p.fg("success", `running ${seconds(running.running_s)}`) : p.fg("warning", "waits for you");
    }
    const lead = `${isBest ? p.fg("warning", "★") : " "}${picked ? p.fg("accent", "›") : " "}${p.fg("dim", number)}  `;
    const from = c.lines.length;
    c.pair(lead + (picked ? p.bold(name) : name), tail, `select:${id}`);
    if (picked) c.lines[from] = p.picked(c.lines[from]);
  }
}

function change(c: Column, d: Diff): void {
  const { p } = c;
  if (d === "reading") return c.add(p.fg("dim", "reading its change…"));
  if (d === "none") return c.add(p.fg("dim", "no script of its own"));
  if (d === "failed") return c.add(p.fg("error", "its change could not be read"));
  if (!d.diff) return c.add(p.fg("dim", `same script as ${plain(d.against)}`));
  c.pair(p.fg("dim", "CHANGE"), diffStat(p, d));
  for (const line of d.diff.split("\n")) {
    if (/^(---|\+\+\+) /.test(line)) continue;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
    if (hunk) c.add(p.fg("dim", `── line ${hunk[1]} ${"─".repeat(Math.max(c.width - 9 - hunk[1].length, 0))}`));
    else c.add(p.diff(line[0] ?? " ", plainCode(line.slice(1)), c.width));
  }
  if (d.more) c.add(p.fg("dim", "… cut here; the script has the rest"));
}

function detail(c: Column, s: Status, look: Look): void {
  const { p } = c;
  const id = shownOf(s, look.selected);
  if (!id) return c.add(p.fg("dim", "No experiment yet: the baseline comes first."));
  const x = s.experiments?.find((e) => e.experiment === id);
  const waiting = waits(s).find((w) => w.experiment === id);
  if (!x) {
    const running = runs(s).find((r) => r.experiment === id);
    c.pair(p.bold(p.fg("accent", plain(id))), waiting ? p.fg("warning", "waits for you") : p.fg("success", `running ${seconds(running?.running_s ?? 0)}`));
    const what = waiting?.description ?? running?.description;
    if (what) c.text("text", plain(what));
    if (waiting?.rationale) c.text("dim", `why: ${plain(waiting.rationale)}`);
    if (waiting && waiting === waits(s)[0]) c.buttons([["1", "Approve", !look.busy], ["2", "Skip", !look.busy], ["e", "Edit", !look.busy]]);
    c.add();
    return change(c, waiting?.changes ?? look.diffOf(id));
  }
  const pinned = (s.control.ensemble?.pin ?? []).includes(id);
  const excluded = (s.control.ensemble?.exclude ?? []).includes(id);
  const ok = x.status === "success" && x.score != null;
  const vs = ok ? vsBaseline(x.score, s) : "";
  c.pair(p.bold(p.fg("accent", `#${x.number} ${bare(x)}`)), ok ? `${p.bold(fmt(x.score))} ${vs}` : p.fg("error", x.status));
  if (x.description) c.text("text", plain(x.description));
  const facts = [
    x.number === s.best?.number && "best so far",
    x.runtime_s != null && `ran ${seconds(x.runtime_s)}`,
    x.ensemble_weight != null && `ensemble ${Math.round(x.ensemble_weight * 100)}%`,
    x.requested_by_user && "you asked for it",
    pinned && "pinned",
    excluded && "excluded",
  ].filter(Boolean);
  if (facts.length) c.add(p.fg("dim", facts.join(" · ")));
  if (x.error) c.text("error", plain(x.error), 0, 12);
  c.buttons([["b", "Build on it", ok], ["i", pinned ? "Unpin" : "Pin", ok], ["x", excluded ? "Include" : "Exclude", ok || excluded]]);
  c.add();
  change(c, look.diffOf(id));
}

function log(c: Column, look: Look): void {
  c.section("LOG", "the agent and you");
  if (!look.log) return c.add(c.p.fg("dim", "reading…"));
  if (!look.log.length) c.add(c.p.fg("dim", "nothing said yet"));
  for (const m of look.log) {
    const you = m.who === "user";
    c.add();
    c.pair(c.p.bold(c.p.fg(you ? "warning" : "accent", you ? "you" : plain(m.who))), c.p.fg("dim", `${m.state ? `${plain(m.state)} · ` : ""}${clockTime(m.ts * 1000)}`));
    c.text("text", plain(m.text));
  }
}

function setup(c: Column, s: Status): void {
  c.section("SETUP");
  const row = (label: string, text: string, dim = false) => {
    const lines = c.p.wrap(text, Math.max(c.width - LABEL, 8));
    lines.forEach((line, i) => c.add(c.p.fg("dim", (i ? "" : label).padEnd(LABEL)) + (dim ? c.p.fg("dim", line) : line)));
  };
  for (const [label, text, dim] of s.setup ? setupLines(s.setup) : []) row(label, plain(text), dim);
  if (s.approval_rule) row("rule", plain(s.approval_rule));
  c.add();
  c.section("FILES");
  for (const [label, path] of [["live", s.live], ["report", s.report], ["model", s.model_path], ["session", s.session_dir]] as const) {
    if (path) row(label, plain(path));
  }
  if (s.live) c.add(c.p.fg("dim", "Open the live page in a browser: it updates itself."));
}

function sessions(c: Column, s: Status | null, look: Look): void {
  c.section("SESSIONS", "enter or click follows one");
  if (!look.sessions) return c.add(c.p.fg("dim", "reading…"));
  if (!look.sessions.length) c.add(c.p.fg("dim", "none yet"));
  look.sessions.forEach((b, i) => {
    const mark = b.session_id === s?.session_id ? c.p.fg("accent", "◆") : " ";
    const what = [b.name && `"${plain(b.name)}"`, plain(b.dataset_name ?? (b.data ? basename(b.data) : "")), b.target && `→ ${plain(b.target)}`].filter(Boolean).join(" ");
    const from = c.lines.length;
    c.pair(`${mark}${i === look.picked ? c.p.fg("accent", "›") : " "}${b.session_id}  ${what}`, `${metricName(b.metric)} ${fmt(b.best_score)}  ${b.running ? c.p.fg("success", "running") : c.p.fg("dim", b.state)}`, `watch:${b.session_id}`);
    if (i === look.picked) c.lines[from] = c.p.picked(c.lines[from]);
  });
}

function footer(c: Column, s: Status | null, look: Look, wide: boolean): void {
  const { p } = c;
  c.rule();
  if (look.notice) c.text(look.notice.bad ? "error" : "text", `${clockTime(look.notice.at)}  ${plain(look.notice.text)}`, 0, 4);
  if (look.prompt) {
    c.text("accent", look.prompt.label, 0, 3);
    if (look.prompt.line) c.add(look.prompt.line);
    return;
  }
  if (!look.focused) return c.add(p.fg("dim", `${look.key} gives this panel the keys; a click works too`));
  const away = look.page !== "main";
  c.buttons([
    ...(!s || look.page === "sessions" ? [] : wide || look.page === "detail" ? [["↑↓", "pick"], ["pgdn", "scroll"]] : away ? [["↑↓", "scroll"]] : [["↑↓", "pick"], ["enter", "Change"]]) as [string, string][],
    ["l", "Log"],
    ["u", "Setup"],
    ["w", "Sessions"],
    ...(look.docked ? [["z", "Full screen"], ["h", "Hide"]] : []) as [string, string][],
    ["esc", away ? "Back" : look.docked ? "To the chat" : "Close"],
  ]);
}

/** A page's lines from `scroll` on, in `height` rows; how far it can scroll. */
function windowOf(c: Column, scroll: number, height: number): { lines: string[]; hits: Hit[]; max: number } {
  const max = Math.max(c.lines.length - height, 0);
  const from = Math.max(0, Math.min(scroll, max));
  const lines = c.lines.slice(from, from + height);
  // Only the rows shown can be clicked.
  const hits = c.hits.flatMap((h) => (h.row >= from && h.row < from + height ? [{ ...h, row: h.row - from }] : []));
  if (from < max && lines.length > 1) {
    // Its own row, which the next scroll shows.
    const last = lines.length - 1;
    lines[last] = c.p.fg("dim", `↓ ${max - from + 1} more`);
    return { lines, hits: hits.filter((h) => h.row !== last), max };
  }
  return { lines, hits, max };
}

/** The panel, exactly `height` lines of at most `width` cells. */
export function draw(p: Paint, s: Status | null, look: Look, width: number, height: number): Drawn {
  const wide = width >= WIDE;
  const foot = new Column(p, width);
  footer(foot, s, look, wide);
  const room = Math.max(height - foot.lines.length, 1);

  const page = (columns: number): Column => {
    const c = new Column(p, columns);
    if (look.page === "sessions") sessions(c, s, look);
    else if (!s) c.add(p.fg("dim", "No session. Ask: run Autofit on churn.csv, predict churn"));
    else if (look.page === "log") log(c, look);
    else if (look.page === "setup") setup(c, s);
    else detail(c, s, look);
    return c;
  };
  const main = (columns: number): Column => {
    const c = new Column(p, columns);
    if (!s) {
      c.add(p.bold(p.fg("accent", "◆ Autofit")));
      c.add(p.fg("dim", "No session. Ask: run Autofit on churn.csv, predict churn"));
      return c;
    }
    header(c, s);
    c.rule();
    // The chart only where the list keeps enough rows.
    numbers(c, s, room >= 44 ? 5 : room >= 34 ? 3 : 0);
    c.rule();
    now(c, s, look);
    c.rule();
    list(c, s, look, Math.max(room - c.lines.length, 4));
    // In one column, what is left shows the start of the picked one's change.
    const left = room - c.lines.length - 1;
    if (!wide && left >= 6 && rowsOf(s).length) {
      c.rule();
      const more = new Column(p, columns);
      detail(more, s, look);
      const from = c.lines.length;
      const part = windowOf(more, 0, left);
      c.lines.push(...part.lines);
      c.hits.push(...part.hits.map((h) => ({ ...h, row: h.row + from })));
    }
    return c;
  };

  const lines: string[] = [];
  let hits: Hit[] = [];
  let maxScroll = 0;
  if (wide && s) {
    const left = windowOf(main(LIST_COLUMNS), 0, room);
    const right = windowOf(page(width - LIST_COLUMNS - 3), look.scroll, room);
    maxScroll = right.max;
    for (let i = 0; i < room; i++) {
      const l = left.lines[i] ?? "";
      lines.push(`${l}${" ".repeat(Math.max(LIST_COLUMNS - p.width(l), 0))} ${p.fg("dim", "│")} ${right.lines[i] ?? ""}`);
    }
    hits = [...left.hits, ...right.hits.map((h) => ({ ...h, from: h.from + LIST_COLUMNS + 3, to: h.to + LIST_COLUMNS + 3 }))];
  } else if (look.page === "main") {
    // Too short a terminal scrolls as a whole.
    const w = windowOf(main(width), look.scroll, room);
    ({ hits, max: maxScroll } = w);
    lines.push(...w.lines);
  } else {
    const top = new Column(p, width);
    if (s) {
      header(top, s);
      top.rule();
    }
    const w = windowOf(page(width), look.scroll, Math.max(room - top.lines.length, 1));
    maxScroll = w.max;
    lines.push(...top.lines, ...w.lines);
    hits = w.hits.map((h) => ({ ...h, row: h.row + top.lines.length }));
  }
  while (lines.length < room) lines.push("");
  hits.push(...foot.hits.map((h) => ({ ...h, row: h.row + room })));
  lines.push(...foot.lines);
  return { lines: lines.slice(0, height), hits: hits.filter((h) => h.row < height), maxScroll };
}

/** The lines above the editor while the panel is not beside the chat; next to it, only what waits. */
export function glance(p: Paint, s: Status, width: number, docked: boolean, key: string): string[] {
  const c = new Column(p, width);
  const [first] = waits(s);
  if (!docked) {
    const [tone, word] = badge(s);
    const gain = vsBaseline(s.best?.score, s);
    const facts = [
      `${countOf(s)}`,
      `best ${p.bold(fmt(s.best?.score))}${gain ? ` ${gain}` : ""}`,
      `ensemble ${fmt(s.ensemble_score)}`,
      ...(s.agent_account !== "plan" && s.llm_cost_usd > 0 ? [`$${s.llm_cost_usd.toFixed(2)}`] : []),
    ];
    c.pair(`${p.bold(p.fg("accent", "◆ Autofit"))} ${p.fg(tone, word)}  ${progressBar(p, s, 10)} ${facts.join(p.fg("dim", " · "))}`, p.fg("dim", `${key} opens`));
    const running = runs(s)[0];
    if (!first && running) c.add(`${p.fg("success", "▸")} ${plain(running.experiment)}${p.fg("dim", `: ${plain(running.description)}`)}`);
    if (!isFitting(s) && s.last_error) c.text("error", plain(s.last_error), 0, 2);
  }
  if (first) {
    c.add(`${p.fg("warning", "◇")} ${p.bold(plain(first.experiment))}${p.fg("dim", `: ${plain(first.description)}`)}`);
    if (!docked && first.changes?.diff) {
      const lines = first.changes.diff.split("\n").filter((l) => /^[+-]/.test(l) && !/^(---|\+\+\+) /.test(l));
      for (const line of lines.slice(0, 6)) c.add(`  ${p.diff(line[0], plainCode(line.slice(1)), width - 2)}`);
      if (lines.length > 6) c.add(p.fg("dim", `  … ${lines.length - 6} more changed lines`));
    }
    c.add(p.fg("dim", `  ${key}, then 1 approves, 2 skips, e edits (or /af approve, /af skip)`));
  }
  if (s.running && s.control.question) c.text("warning", `◇ the agent asks: ${plain(s.control.question)}`, 0, 3);
  else if (s.running && s.control.limit) c.text("warning", `limit: ${plain(s.control.limit.reason)} (/af resume once it reset)`, 0, 2);
  return c.lines;
}
