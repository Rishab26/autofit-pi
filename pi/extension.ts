/**
 * Autofit in Pi: its install, its MCP server, `/af`, the panel, the lines above
 * the editor, and what a session has to tell the model.
 *
 * Everything Autofit does stays in its Python package (`plugins/autofit`), which
 * the plugin's own scripts install and start. This file only runs its commands.
 * It is the Pi side of `plugins/autofit/hooks/register.ts`.
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { Text, type TUI } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { Board, Dock, KEY, Panel, paintOf } from "./panel.ts";
import { agentOf, argsOf, COMMANDS, endOf, holds, isOver, isPiDefault, linesOf, onPi, OWN, savedModel, startedIn, type Status } from "./session.ts";
import { glance, type Status as Full } from "./view.ts";

const PLUGIN = fileURLToPath(new URL("../plugins/autofit", import.meta.url));
const DATA = join(homedir(), ".autofit", "pi");
const HOOKS = join(PLUGIN, "hooks");
const STATUS_EVERY_MS = 3_000;
const WAIT_S = 600;
const SETUP_TIMEOUT_MS = 600_000;
/** The custom entry that keeps which session this conversation follows. */
const FOLLOWS = "autofit-session";
const NEWS = "autofit";
const OTHER = "Something else (type it)";
const NO_START = "Do not start; I will choose the model in Pi first";
const SAVE_MODEL = "in Pi, /model, highlight a model and press Ctrl+S, which saves it as the default";

type Ran = { stdout: string; stderr: string; code: number };

export default function (pi: ExtensionAPI) {
  let ctx: ExtensionContext | null = null;
  let bin: string | null = null; // once installed
  let session: string | null = null;
  let timer: NodeJS.Timeout | null = null;
  let polling = false;
  let waiting: AbortController | null = null;
  let told = false; // the hold it is in was told; the next wait starts once it ends
  let ended: string | null = null; // the end of a session that was told
  let closed = new AbortController();
  let tui: TUI | null = null; // once the lines above the editor were drawn
  let closePanel: (() => void) | null = null; // while it is open over the chat
  let redrawOpen: () => void = () => {};
  let dock = new Dock();

  /** One of the plugin's scripts, told where the plugin and its data are. */
  const script = (name: string, ...args: string[]): Promise<Ran> =>
    pi.exec("env", [`CLAUDE_PLUGIN_ROOT=${PLUGIN}`, `CLAUDE_PLUGIN_DATA=${DATA}`, "sh", join(HOOKS, name), ...args], {
      timeout: SETUP_TIMEOUT_MS,
      signal: closed.signal,
    });
  const autofit = (args: string[], signal: AbortSignal = closed.signal): Promise<Ran> => {
    if (!bin) return Promise.resolve({ stdout: "", stderr: "Autofit is not installed yet (see the line above the editor).", code: 1 });
    return pi.exec(join(bin, "autofit"), args, { signal });
  };
  const said = (ran: Ran) => (ran.stdout.trim() || ran.stderr.trim()).replaceAll("restart Claude Code", "restart Pi");
  const notify = (text: string, kind: "info" | "warning" | "error" = "info") => ctx?.hasUI && ctx.ui.notify(text, kind);
  const show = (lines: string[] | undefined) => ctx?.hasUI && ctx.ui.setWidget("autofit", lines);

  const board = new Board({
    async act(args) {
      const id = session;
      const [verb, ...rest] = args;
      const ran = await autofit([verb, ...(id ? ["-s", id] : []), ...rest]);
      if (id && id === session) refollow(id);
      return { ok: ran.code === 0, text: said(ran) };
    },
    async read(args) {
      const [verb, ...rest] = args;
      const ran = await autofit([verb, ...(session && verb !== "sessions" ? ["-s", session] : []), ...rest]);
      try {
        return ran.code === 0 ? JSON.parse(ran.stdout) : null;
      } catch {
        return null;
      }
    },
    watch: (id) => follow(id),
  });
  board.changed = () => {
    dock.redraw();
    redrawOpen();
    tui?.requestRender();
  };

  const dockPanel = (): Panel =>
    new Panel(board, tui!, ctx!.ui.theme, { docked: true, leave: () => dock.leave(), focus: () => dock.focus(), zoom: openPanel, hide: hideDock });

  /** The lines above the editor, in the terminal; the dock is put up with them. */
  function showGlance(): void {
    if (!ctx?.hasUI) return;
    ctx.ui.setWidget("autofit", (at, theme) => {
      tui = at;
      dock.attach(at, dockPanel);
      return {
        render: (width) => (board.status ? glance(paintOf(theme), board.status, width, dock.shown, KEY.toUpperCase()) : []),
        invalidate() {},
      };
    });
  }

  function hideDock(): void {
    dock.leave();
    dock.wanted = false;
    notify("The Autofit panel is hidden; /af shows it again.");
    tui?.requestRender();
  }

  /** Over the whole screen, until it is closed. */
  function openPanel(): void {
    if (closePanel || !ctx) return;
    dock.leave();
    void ctx.ui
      .custom<void>(
        (at, theme, _keys, done) => {
          closePanel = () => done();
          const panel = new Panel(board, at, theme, { docked: false, leave: () => done() });
          redrawOpen = () => panel.invalidate();
          return panel;
        },
        { overlay: true, overlayOptions: { width: "100%", maxHeight: "100%", anchor: "top-left", margin: 0 } },
      )
      .catch((e) => notify(`The Autofit panel could not open: ${e}`, "error"))
      .finally(() => {
        closePanel = null;
        redrawOpen = () => {};
      });
  }

  /** `/af` and the key: the panel beside the chat with the keys, else over it. */
  async function togglePanel(byKey: boolean): Promise<void> {
    if (!session) {
      const latest = await board.host.read<Full>(["status", "--json"]);
      if (latest?.session_id) follow(latest.session_id);
      else if (!bin) return void notify("Autofit is still installing.");
      else return void notify("No Autofit session yet. Ask: run Autofit on <your file>.csv, predict <column>");
    }
    if (!byKey && !dock.shown && dock.canShow()) dock.wanted = true;
    if (dock.shown) dock.focus();
    else openPanel();
  }

  async function install(): Promise<void> {
    const { signal } = closed;
    const ready = (ran: Ran) => ran.stdout.includes('"ready": true');
    if (!ready(await script("setup.sh", "--check"))) {
      show(["Autofit: installing, about a minute; its tools connect when it is done"]);
      const done = ready(await script("setup.sh"));
      if (signal.aborted) return;
      show(undefined);
      if (!done) {
        const log = await pi.exec("sh", ["-c", 'root=$1 data=$2; . "$3"; tail -n 3 "$install/setup.log" 2>/dev/null || echo "is uv installed? https://docs.astral.sh/uv/"', "sh", PLUGIN, DATA, join(HOOKS, "install.sh")]);
        notify(`Autofit could not be installed: ${said(log)}\nFix it, then /reload.`, "error");
        return;
      }
    }
    const where = await pi.exec("sh", ["-c", 'root=$1 data=$2; . "$3"; printf %s "$bin"', "sh", PLUGIN, DATA, join(HOOKS, "install.sh")]);
    if (signal.aborted) return;
    bin = where.stdout;
    // For the model's shell commands: this install's `autofit`, its agent in Pi.
    const path = process.env.PATH ?? "";
    if (!path.split(":").includes(bin)) process.env.PATH = `${bin}:${path}`;
    pi.registerMcpServer("autofit", {
      command: "sh",
      args: [join(HOOKS, "mcp_server.sh"), PLUGIN, DATA],
      env: { AUTOFIT_AGENT: "pi" },
      exposure: "deferred",
      timeout: WAIT_S + 60,
      description: "Autofit: start, follow and steer sessions that build a better model for a table on TabPFN",
    });
    if (session) follow(session);
  }

  function follow(id: string | null): void {
    if (id !== session) pi.appendEntry(FOLLOWS, { session: id });
    session = id;
    told = false;
    waiting?.abort();
    waiting = null;
    if (timer) clearInterval(timer);
    timer = null;
    if (board.status?.session_id !== id) board.set(null);
    if (!id) {
      dock.detach();
      return void show(undefined);
    }
    if (ctx?.mode === "tui") showGlance();
    timer = setInterval(() => void poll(), STATUS_EVERY_MS);
    void poll();
  }

  /** After a change to the session: news again, also of one that was over. */
  function refollow(id: string): void {
    if (timer) void poll();
    else follow(id);
  }

  /** Read the session's status: the lines, and whether to wait for news. */
  async function poll(): Promise<void> {
    if (polling || !session || !bin) return;
    polling = true;
    const id = session;
    try {
      const ran = await autofit(["status", "-s", id, "--all", "--json"]);
      if (id !== session || closed.signal.aborted) return;
      if (ran.code !== 0) return;
      const status = JSON.parse(ran.stdout) as Status;
      if (ctx?.mode === "tui") {
        if (tui) dock.attach(tui, dockPanel);
        board.set(status as Full);
      } else show(linesOf(status));
      if (!holds(status)) told = false;
      if (!status.finished) ended = null;
      if (status.running && !waiting && !told && !isOver(status, ended)) void wait(id);
      if (!status.running && !waiting && timer) {
        clearInterval(timer); // over: the lines stay, nothing changes them
        timer = null;
      }
    } catch {
      // Not JSON or gone: the next poll looks again.
    } finally {
      polling = false;
    }
  }

  /** One `autofit wait`; what it returns goes to the model as a turn. */
  async function wait(id: string): Promise<void> {
    const mine = new AbortController();
    waiting = mine;
    try {
      const signal = AbortSignal.any([mine.signal, closed.signal]);
      const ran = await autofit(["wait", "-s", id, "--timeout", String(WAIT_S), "--json"], signal);
      if (signal.aborted || ran.code !== 0) return;
      const news = JSON.parse(ran.stdout) as Status & { woke: string; since?: unknown[] };
      if (holds(news)) told = true;
      if (news.woke === "finished") ended = endOf(news);
      if (news.woke === "timeout" && !news.since?.length) return;
      pi.sendMessage(
        { customType: NEWS, content: `[autofit wait] ${ran.stdout.trim()}`, display: true, details: { woke: news.woke, id } },
        { triggerTurn: true, deliverAs: "followUp" },
      );
    } catch {
      // The next poll starts another.
    } finally {
      if (waiting === mine) waiting = null;
      if (session === id && !closed.signal.aborted) void poll();
    }
  }

  async function login(force: boolean): Promise<void> {
    const started = await autofit(["login", "--start", "--json", ...(force ? ["--force"] : [])]);
    let out: { already?: boolean; verification_uri?: string; user_code?: string; error?: string } = {};
    try {
      out = JSON.parse(started.stdout);
    } catch {
      // said below
    }
    if (out.already) return void notify("Already signed in to TabPFN. /af login --force signs in again.");
    if (!out.verification_uri) return void notify(`Could not start the sign-in: ${out.error ?? said(started)}`, "error");
    notify(`Approve the sign-in to TabPFN in your browser: ${out.verification_uri}\nCheck that the code is ${out.user_code}`);
    const ended = await autofit(["login", "--finish"]);
    if (!closed.signal.aborted) notify(said(ended), ended.code === 0 ? "info" : "error");
  }

  /** Why Pi cannot run the agent on `pi/<provider>/<model>`, or null. The agent's
   *  Pi loads no extensions, so a sign-in that comes from one does not count. */
  async function notReady(model: string): Promise<string | null> {
    const [, provider, ...name] = model.split("/");
    const ran = await pi.exec("pi", ["auth", "check", "--json", "--provider", provider, "--model", name.join("/")], { timeout: 30_000, signal: closed.signal });
    try {
      const found = JSON.parse(ran.stdout) as { status?: string; reason?: string };
      return found.status === "ready" ? null : (found.reason ?? found.status ?? "not ready").replaceAll("_", " ");
    } catch {
      return null; // no answer: the run says what is wrong
    }
  }

  /**
   * Before a session starts: when its agent would not run on a Pi model that
   * works, the user picks one. The model in the chat cannot decide it for them.
   */
  async function confirmAgent(tool: string, input: Record<string, unknown>, at: ExtensionContext): Promise<string | null> {
    const asked = agentOf(tool, input);
    if (!asked || !at.hasUI) return null;
    const saved = savedModel(await readFile(join(getAgentDir(), "settings.json"), "utf8").catch(() => ""));
    const wanted = isPiDefault(asked.model) ? saved : asked.model;
    let why: string;
    if (!wanted) why = "Pi has no default model saved for Autofit's agent, which writes the experiments.";
    else if (!onPi(wanted)) why = `This would run Autofit's agent, which writes the experiments, on ${wanted}, not on Pi.${saved ? "" : " Pi has no default model saved."}`;
    else {
      const broken = await notReady(wanted);
      if (!broken) return null;
      why = `Pi cannot run Autofit's agent on ${wanted} (${broken}).`;
    }
    const picks = new Map<string, string>(); // what is shown, and the model it means
    const chat = at.model ? `pi/${at.model.provider}/${at.model.id}` : null;
    for (const [model, what] of [[saved, "Pi's default"], [chat, "this chat's model"]] as const) {
      if (!model || model === wanted || [...picks.values()].includes(model)) continue;
      const broken = await notReady(model);
      if (!broken) picks.set(`Run it on ${model} (${what})`, model);
      else why += `\n${what[0].toUpperCase()}${what.slice(1)}, ${model}, cannot run it: ${broken}. A sign-in from a Pi extension does not work there.`;
    }
    if (wanted && !onPi(wanted)) picks.set(`Run it on ${wanted}`, wanted);
    closePanel?.(); // it would hide the question
    const picked = await at.ui.select(`${why}\nWhich model should it use?`, [...picks.keys(), NO_START]);
    const model = picks.get(picked ?? "");
    if (!model) {
      return `Nothing was started: the user did not confirm a model for Autofit's agent. Do not start it on another model. Tell them how to set one: ${SAVE_MODEL}; then ask again. Reason: ${why}`;
    }
    if (model === asked.model) return null;
    if (tool === "bash") return `Nothing was started yet: the user chose ${model} for Autofit's agent. Run the command again with --model '${model}'.`;
    input.agent_model = model;
    return null;
  }

  pi.registerCommand("af", {
    description: "Autofit: the session, and its controls (/af help)",
    getArgumentCompletions: (prefix) => {
      const all = [...Object.entries(COMMANDS).map(([name, c]) => [name, c.about]), ...Object.entries(OWN)];
      const items = all.filter(([name]) => name.startsWith(prefix)).map(([name, about]) => ({ value: name, label: name, description: about }));
      return items.length ? items : null;
    },
    handler: async (typed, at) => {
      ctx = at;
      const [, name = "", rest = ""] = /^\s*(\S*)\s*([\s\S]*?)\s*$/.exec(typed) ?? [];
      if (name === "help") {
        const all = [...Object.entries(COMMANDS).map(([n, c]) => [n, c.about]), ...Object.entries(OWN)];
        return void notify([`/af alone or ${KEY.toUpperCase()} opens the panel.`, ...all.map(([n, about]) => `/af ${n}: ${about}`)].join("\n"));
      }
      if (name === "login") {
        if (rest && rest !== "--force") return void notify("/af login [--force]", "warning");
        return void login(rest === "--force");
      }
      if (name === "detach") return follow(null);
      if (name === "watch") {
        const found = rest ? await autofit(["status", "-s", rest, "--json"]) : null;
        if (!found || found.code !== 0) return void notify(found ? (/"error":\s*"((?:[^"\\]|\\.)*)"/.exec(said(found))?.[1] ?? said(found)) : "/af watch <session id> (/af sessions lists them)", "warning");
        return follow((JSON.parse(found.stdout) as Status).session_id);
      }
      if (!name && at.mode === "tui") return togglePanel(false);
      const args = argsOf(name || "status", rest, session);
      if (typeof args === "string") return void notify(args, "warning");
      const ran = await autofit(args);
      notify(said(ran) || "Done.", ran.code === 0 ? "info" : "error");
      // A continued or resumed session is news again.
      if (session && ran.code === 0 && COMMANDS[name] && !COMMANDS[name].anySession) {
        refollow(session);
      }
    },
  });
  pi.registerShortcut(KEY, {
    description: "Autofit: the panel",
    handler: async (at) => {
      ctx = at;
      if (at.mode === "tui") await togglePanel(true);
    },
  });

  pi.registerTool({
    name: "ask_user_question",
    label: "Ask",
    description:
      "Ask the user one to four multiple-choice questions, shown one after another. They can always type an answer of their own. Use it when Autofit's skill says to ask.",
    parameters: Type.Object({
      questions: Type.Array(
        Type.Object({
          header: Type.Optional(Type.String({ description: "A few words that name it" })),
          question: Type.String(),
          options: Type.Array(Type.Object({ label: Type.String(), description: Type.Optional(Type.String()) }), { minItems: 2, maxItems: 4 }),
        }),
        { minItems: 1, maxItems: 4 },
      ),
    }),
    executionMode: "sequential",
    async execute(_id, { questions }, signal, _update, at) {
      if (!at.hasUI) throw new Error("No one can answer here: ask in your message and stop.");
      closePanel?.(); // it would hide the question
      const answers: string[] = [];
      for (const { question, options } of questions) {
        const shown = options.map((o) => (o.description ? `${o.label} — ${o.description}` : o.label));
        const picked = await at.ui.select(question, [...shown, OTHER], { signal });
        const typed = picked === OTHER ? await at.ui.input(question, "", { signal }) : undefined;
        const answer = picked === OTHER ? typed?.trim() : options[shown.indexOf(picked ?? "")]?.label;
        if (!answer) {
          answers.push(`${question}\n→ (dismissed: they did not answer this or what follows. Ask in your message what they want instead.)`);
          break;
        }
        answers.push(`${question}\n→ ${answer}`);
      }
      return { content: [{ type: "text", text: answers.join("\n\n") }], details: undefined };
    },
  });

  pi.registerMessageRenderer(NEWS, (message, { expanded, outputPad }, theme) => {
    const { woke, id } = (message.details ?? {}) as { woke?: string; id?: string };
    const line = theme.fg("accent", `Autofit ${id}: ${(woke ?? "news").replace("_", " ")}`);
    return new Text(expanded ? `${line}\n${theme.fg("dim", String(message.content))}` : line, outputPad, 0);
  });

  pi.on("tool_call", async (event, at) => {
    const reason = await confirmAgent(event.toolName, event.input as Record<string, unknown>, at);
    if (reason) return { block: true, reason };
  });

  // The model started or continued a session: follow it.
  pi.on("tool_result", (event) => {
    if (event.isError) return;
    const text = event.content.map((c) => (c.type === "text" ? c.text : "")).join("");
    const id = startedIn(event.toolName, event.input, text);
    if (id) follow(id);
  });

  pi.on("session_start", (_event, at) => {
    ctx = at;
    closed = new AbortController();
    // Autofit runs on Pi here, also from the model's shell commands.
    process.env.AUTOFIT_AGENT = "pi";
    process.env.AUTOFIT_VIA_PLUGIN = "1"; // its fixes then name /af login
    session = null;
    for (const entry of at.sessionManager.getBranch()) {
      if (entry.type === "custom" && entry.customType === FOLLOWS) session = (entry.data as { session: string | null }).session;
    }
    // In the background: Pi starts without waiting for it.
    install().catch((e) => closed.signal.aborted || notify(`Autofit could not start: ${e}`, "error"));
  });

  pi.on("session_shutdown", () => {
    closed.abort();
    closePanel?.();
    dock.detach();
    dock = new Dock();
    tui = null;
    if (timer) clearInterval(timer);
    timer = null;
    waiting = null;
  });
}
