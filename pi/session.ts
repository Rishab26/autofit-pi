/**
 * What the extension shows and runs, without Pi: `/af`'s words as arguments of
 * `autofit`, the lines above the editor, and which session a tool result started.
 */

type Experiment = { number: number; name: string; score: number | null };
export type Status = {
  session_id: string;
  state: string;
  running: boolean;
  phase: string;
  metric: string | null;
  baseline_score: number | null;
  best: Experiment | null;
  ensemble_score: number | null;
  llm_cost_usd: number;
  agent_account?: string | null;
  budget: { max_iterations: number | null; done: number };
  control: { paused: boolean; question?: string | null; limit?: { reason: string } | null };
  pending: { experiment: string; description: string | null }[];
  running_experiments: { experiment: string; description: string | null; running_s: number }[];
  last_error: string | null;
  finished?: boolean;
  round?: number;
  use?: { background?: boolean; told?: boolean } | null;
};

/** How each `/af` command's words become arguments of `autofit`. */
type Takes = "nothing" | "words" | "text";
export const COMMANDS: Record<string, { takes: Takes; about: string; needs?: string; via?: boolean; anySession?: boolean }> = {
  status: { takes: "nothing", about: "the session in full" },
  approve: { takes: "nothing", about: "run the experiment that waits", via: true },
  skip: { takes: "text", about: "skip the waiting experiment [why]", via: true },
  edit: { takes: "text", about: "send the waiting experiment back <what to change>", needs: "what to change", via: true },
  steer: { takes: "text", about: "tell the agent something <text>", needs: "what the agent should know", via: true },
  pause: { takes: "nothing", about: "hold the next experiment", via: true },
  resume: { takes: "nothing", about: "let a paused session go on", via: true },
  stop: { takes: "nothing", about: "stop early, keeping the best model", via: true },
  approval: { takes: "words", about: "review each experiment: on [rule] | off", needs: "on or off", via: true },
  budget: { takes: "words", about: "experiments in all <n>", needs: "a number", via: true },
  continue: { takes: "words", about: "run more experiments [n]" },
  pin: { takes: "words", about: "keep experiments in the ensemble <n...>", needs: "an experiment", via: true },
  exclude: { takes: "words", about: "keep experiments out of it <n...>", needs: "an experiment", via: true },
  unpin: { takes: "words", about: "drop a pin or an exclusion <n...>", needs: "an experiment", via: true },
  single: { takes: "words", about: "the best experiment alone: on | off", needs: "on or off", via: true },
  base: { takes: "words", about: "build the next experiments on this one <n>", needs: "an experiment" },
  diff: { takes: "words", about: "what an experiment changed <n>", needs: "an experiment" },
  log: { takes: "nothing", about: "what the agent and you said" },
  results: { takes: "nothing", about: "the best experiment, the ensemble and the files" },
  recap: { takes: "nothing", about: "the session in brief" },
  name: { takes: "text", about: "name the session <text>" },
  sessions: { takes: "nothing", about: "every session", anySession: true },
  doctor: { takes: "nothing", about: "check the setup", anySession: true },
  configure: { takes: "nothing", about: "which TabPFN is in use", anySession: true },
};
/** Those this file answers itself. */
export const OWN: Record<string, string> = {
  login: "sign in to TabPFN [--force]",
  watch: "follow a session here <id>",
  detach: "stop following it",
};

/** `/af <name> <rest>` as arguments of `autofit`; a string says what is wrong. */
export function argsOf(name: string, rest: string, session: string | null): string[] | string {
  const command = COMMANDS[name];
  if (!command) return `No such command: /af ${name}. Type /af help.`;
  if (command.needs && !rest) return `/af ${name} needs ${command.needs}.`;
  if (command.takes === "nothing" && rest) return `/af ${name} takes nothing after it.`;
  if (name === "configure") return ["configure", "--show"];
  if (command.anySession) return [name];
  const args = [name, ...(session ? ["-s", session] : []), ...(command.via ? ["--via", "command"] : [])];
  if (name === "continue") return rest ? [...args, "-n", rest] : args;
  if (name === "approval") {
    const [mode, ...rule] = rest.split(/\s+/);
    // `--rule=`: a rule may start with a dash.
    return [...args, ...(rule.length ? [`--rule=${rule.join(" ")}`] : []), "--", mode];
  }
  if (!rest) return args;
  return [...args, "--", ...(command.takes === "text" ? [rest] : rest.split(/\s+/))];
}

const score = (value: number | null | undefined) => (value == null ? "-" : value.toPrecision(5));
const oneLine = (text: string | null | undefined, most = 110) => {
  const line = (text ?? "").replace(/\s+/g, " ").trim();
  return line.length > most ? `${line.slice(0, most - 1)}…` : line;
};

/** The lines above the editor. */
export function linesOf(s: Status): string[] {
  const parts = [
    `Autofit ${s.session_id}`,
    s.control.paused ? "paused" : s.running ? s.phase : s.state,
    `${s.budget.done}/${s.budget.max_iterations ?? "?"} experiments`,
    `${s.metric ?? "score"}: best ${score(s.best?.score)}, baseline ${score(s.baseline_score)}, ensemble ${score(s.ensemble_score)}`,
  ];
  // On a plan it is the use at API prices, not what they pay.
  if (s.agent_account !== "plan" && s.llm_cost_usd > 0) parts.push(`$${s.llm_cost_usd.toFixed(2)}`);
  const lines = [parts.join(" · ")];
  for (const e of s.running_experiments) lines.push(`running ${e.experiment}: ${oneLine(e.description)}`);
  for (const e of s.pending) {
    lines.push(`waiting ${e.experiment}: ${oneLine(e.description)}`);
    lines.push("  /af approve · /af skip [why] · /af edit <what to change>");
  }
  if (s.control.question) lines.push(`asks: ${oneLine(s.control.question)} (answer with /af steer, or in the chat)`);
  else if (s.control.limit) lines.push(`limit: ${oneLine(s.control.limit.reason)} (/af resume once it reset)`);
  else if (s.control.paused) lines.push("/af resume goes on");
  if (!s.running && s.last_error) lines.push(`error: ${oneLine(s.last_error)}`);
  return lines;
}

/** Whether a wait would return at once: something waits for the user. */
export const holds = (s: Status) => s.pending.length > 0 || s.control.paused;
/** Which end of a session its status shows, or null while it still fits. */
export const endOf = (s: Status) => (s.finished ? `${s.session_id}:${s.round ?? 1}` : null);
/**
 * Whether nothing more can come of a session whose end `told` was told. Its host
 * runs on for a minute, and a wait on it returns at once, each time. A prediction
 * in the background is news still.
 */
export const isOver = (s: Status, told: string | null) => endOf(s) !== null && endOf(s) === told && !(s.use?.background && !s.use.told);

/** The session a tool result says was started or continued, or null. */
export function startedIn(tool: string, input: unknown, text: string): string | null {
  const command = tool === "bash" ? String((input as { command?: unknown })?.command ?? "") : "";
  const starts = /^mcp__autofit__(start|continue)_session$/.test(tool) || /\bautofit\s+(start|continue)\b/.test(command);
  if (!starts) return null;
  return /"session_id"\s*:\s*"([\w-]+)"/.exec(text)?.[1] ?? /\bsession\s+([0-9a-f]{6,})\b/i.exec(text)?.[1] ?? null;
}

/**
 * The agent's model a call starts or continues a session with: `model` is null
 * when it names none. Null for any other call, and for a continue that keeps the
 * session's own model.
 */
export function agentOf(tool: string, input: unknown): { model: string | null } | null {
  const mcp = /^mcp__autofit__(start|continue)_session$/.exec(tool);
  if (mcp) {
    const model = (input as { agent_model?: string | null } | null)?.agent_model || null;
    return model || mcp[1] === "start" ? { model } : null;
  }
  if (tool !== "bash") return null;
  const command = String((input as { command?: unknown } | null)?.command ?? "");
  const shell = /\bautofit\s+(start|continue)\b((?:\\\n|[^\n;|&])*)/.exec(command);
  if (!shell || /\s(--help|-h)\b/.test(shell[2])) return null;
  const model = /\s--model(?:\s+|=)["']?([^\s"']+)/.exec(shell[2])?.[1] ?? null;
  return model || shell[1] === "start" ? { model } : null;
}

/** Whether an agent's model is one of Pi's; none named is Pi's default here. */
export const onPi = (model: string | null) => model === null || /^pi(\/|$)/i.test(model.trim());
/** Whether it means the model saved as Pi's default. */
export const isPiDefault = (model: string | null) => model === null || /^pi(\/default)?$/i.test(model.trim());

/** The default model in the text of Pi's `settings.json` as `pi/<provider>/<model>`, or null. */
export function savedModel(settings: string): string | null {
  try {
    const { defaultProvider, defaultModel } = JSON.parse(settings);
    return defaultProvider && defaultModel ? `pi/${defaultProvider}/${defaultModel}` : null;
  } catch {
    return null;
  }
}
