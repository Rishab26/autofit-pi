"""The Pi package (`package.json`, `pi/`): what it names is there, and its logic."""

from __future__ import annotations

import json
import re
import shutil
import subprocess

import pytest

from autofit.session import cli
from tests.plugin_install import ROOT

SESSION_TS = ROOT / "pi" / "session.ts"
VIEW_TS = ROOT / "pi" / "view.ts"


def _node(body: str) -> object:
    """What `body` returns: `s` is `pi/session.ts` in it, and `v` `pi/view.ts`."""
    code = (
        f"import * as s from {json.dumps(SESSION_TS.as_uri())}\n"
        f"import * as v from {json.dumps(VIEW_TS.as_uri())}\n"
        f"console.log(JSON.stringify((() => {{ {body} }})()))"
    )
    out = subprocess.run(
        ["node", "--experimental-strip-types", "--input-type=module", "-e", code],
        capture_output=True,
        text=True,
        check=False,
    )
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


def _strips_types() -> bool:
    node = shutil.which("node")
    if node is None:
        return False
    out = subprocess.run([node, "--version"], capture_output=True, text=True)
    found = re.match(r"v(\d+)\.(\d+)", out.stdout)
    return found is not None and tuple(map(int, found.groups())) >= (22, 6)


needs_node = pytest.mark.skipif(not _strips_types(), reason="needs Node 22.6 or newer")


def test__pi_package__names_files_that_exist() -> None:
    package = json.loads((ROOT / "package.json").read_text())

    for path in (*package["pi"]["extensions"], *package["pi"]["skills"]):
        assert (ROOT / path).exists(), path
    skill = ROOT / "pi" / "skills" / "autofit" / "SKILL.md"
    (shared,) = re.findall(r"\]\((\S+SKILL\.md)\)", skill.read_text())
    assert (skill.parent / shared).is_file()


@needs_node
def test__af_commands__each_parsed_by_the_command_line() -> None:
    # What each needs after it; the others are typed alone.
    words = {
        "edit": "--use bins -- of 5",
        "steer": "-1 means missing",
        "approval": "on --only features",
        "budget": "30",
        "pin": "3 5",
        "exclude": "4",
        "unpin": "3",
        "single": "on",
        "base": "2",
        "diff": "2",
    }
    body = (
        f"const words = {json.dumps(words)}\n"
        "return Object.keys(s.COMMANDS).map((name) =>"
        " s.argsOf(name, words[name] ?? '', 'abc123'))"
    )

    parsed = {}
    for args in _node(body):
        got = cli._parser().parse_args(args)
        parsed[got.command] = got

    assert parsed["steer"].text == "-1 means missing"
    assert parsed["edit"].text == ["--use bins -- of 5"]
    assert (parsed["approval"].mode, parsed["approval"].rule) == (
        "on",
        "--only features",
    )
    assert parsed["pin"].experiments == ["3", "5"]
    assert parsed["pause"].via == "command" and parsed["pause"].session == "abc123"


@needs_node
def test__af_commands__wrong_use__says_so_without_running() -> None:
    body = (
        "return [s.argsOf('nope', '', null), s.argsOf('steer', '', null),"
        " s.argsOf('stop', 'now', null)]"
    )

    unknown, bare, extra = _node(body)

    assert "No such command" in unknown
    assert bare == "/af steer needs what the agent should know."
    assert extra == "/af stop takes nothing after it."


@needs_node
def test__lines__what_waits_and_what_it_cost() -> None:
    status = {
        "session_id": "abc123",
        "state": "fitting",
        "running": True,
        "phase": "agent",
        "metric": "roc_auc",
        "baseline_score": 0.8,
        "best": {"score": 0.91234567},
        "ensemble_score": None,
        "llm_cost_usd": 0.5,
        "agent_account": "api_key",
        "budget": {"max_iterations": 20, "done": 4},
        "control": {"paused": False},
        "pending": [{"experiment": "005_bins", "description": "Tenure\nin bins"}],
        "running_experiments": [],
        "last_error": None,
    }
    body = (
        f"const st = {json.dumps(status)}\n"
        "const plan = { ...st, agent_account: 'plan' }\n"
        "return [s.linesOf(st), s.linesOf(plan), s.holds(st)]"
    )

    lines, on_plan, holds = _node(body)

    assert lines[0] == (
        "Autofit abc123 · agent · 4/20 experiments · roc_auc: best 0.91235, "
        "baseline 0.80000, ensemble - · $0.50"
    )
    assert lines[1] == "waiting 005_bins: Tenure in bins"
    # On a plan the figure is not what they pay.
    assert "$" not in on_plan[0]
    assert holds is True


@needs_node
def test__started_in__only_a_start_or_a_continue() -> None:
    out = json.dumps({"session_id": "abc123"})
    calls = [
        ("mcp__autofit__start_session", {}),
        ("mcp__autofit__continue_session", {}),
        ("bash", {"command": "autofit start x.csv --target y --json"}),
        ("mcp__autofit__session_status", {}),
        ("bash", {"command": "autofit status --json"}),
    ]

    got = _node(
        f"return {json.dumps(calls)}.map(([t, i]) => s.startedIn(t, i, {out!r}))"
    )

    assert got == ["abc123"] * 3 + [None] * 2


@needs_node
def test__is_over__once_its_end_was_told_until_more_can_come() -> None:
    done = {"session_id": "abc123", "finished": True, "round": 1}
    cases = [
        (done, None),
        (done, "abc123:1"),
        ({**done, "round": 2}, "abc123:1"),
        ({**done, "finished": False}, "abc123:1"),
        ({**done, "use": {"background": True}}, "abc123:1"),
        ({**done, "use": {"background": True, "told": True}}, "abc123:1"),
    ]

    got = _node(f"return {json.dumps(cases)}.map(([st, told]) => s.isOver(st, told))")

    assert got == [False, True, False, False, False, True]


@needs_node
def test__agent_of__the_model_a_start_or_a_continue_names() -> None:
    start, more = "mcp__autofit__start_session", "mcp__autofit__continue_session"
    calls = [
        (start, {"data_path": "x.csv"}),
        (start, {"agent_model": "claude-opus-5-6"}),
        (more, {"agent_model": "pi/a/b"}),
        ("bash", {"command": "cd d && autofit start x.csv --json; echo --model z"}),
        ("bash", {"command": "autofit start x.csv \\\n  --model 'pi/a/b:c' --json"}),
        ("bash", {"command": "autofit continue --model=codex"}),
        # These keep the session's model, or start none.
        (more, {}),
        ("bash", {"command": "autofit continue -n 3"}),
        ("bash", {"command": "autofit start --help"}),
        ("mcp__autofit__session_status", {}),
    ]

    got = _node(f"return {json.dumps(calls)}.map(([t, i]) => s.agentOf(t, i))")

    named = [None, "claude-opus-5-6", "pi/a/b", None, "pi/a/b:c", "codex"]
    assert got == [{"model": m} for m in named] + [None] * 4


@needs_node
def test__saved_model__and_which_models_are_pis() -> None:
    settings = [
        json.dumps({"defaultProvider": "hf", "defaultModel": "org/kimi"}),
        json.dumps({"defaultModel": "kimi"}),
        "",
    ]
    names = [None, "pi", "pi/default", "pi/a/b", "claude-opus-5-6", "pixtral"]

    saved, on_pi, default = _node(
        f"const n = {json.dumps(names)}\n"
        f"return [{json.dumps(settings)}.map(s.savedModel),"
        " n.map(s.onPi), n.map(s.isPiDefault)]"
    )

    assert saved == ["pi/hf/org/kimi", None, None]
    assert on_pi == [True] * 4 + [False] * 2
    assert default == [True] * 3 + [False] * 3


# The panel, drawn without a terminal: no colors, one cell a character.
PLAIN = """
const p = { fg: (_, t) => t, bold: (t) => t, picked: (t) => t, width: (t) => t.length,
  clip: (t, w) => (t.length > w ? t.slice(0, Math.max(w - 1, 0)) + '…' : t),
  wrap: (t, w) => t.match(new RegExp(`.{1,${w}}`, 'g')) ?? [''],
  diff: (sign, code, w) => (sign + ' ' + code).slice(0, w) }
const look = { page: 'main', selected: null, scroll: 0, focused: true, docked: false,
  prompt: null, notice: null, busy: null, log: null, sessions: null, picked: 0,
  key: 'F6', diffOf: () => ({ against: 'baseline', diff: '-old\\n+new', more: false }) }
const acts = (d) => d.hits.map((h) => h.act)
"""


def _experiment(number: int, name: str, score: float | None, **more: object) -> dict:
    return {
        "number": number,
        "name": name,
        "experiment": f"{number:03}_{name}",
        "status": "error" if score is None else "success",
        "score": score,
        "setup": number == 1,
        "requested_by_user": False,
        "description": f"What {name} does",
        "error": None,
        "runtime_s": 3.0,
        "ensemble_weight": None,
        **more,
    }


def _status(**more: object) -> dict:
    rows = [
        _experiment(1, "baseline", 0.8),
        _experiment(2, "bins", 0.84),
        _experiment(3, "worse", 0.5),
    ]
    return {
        "session_id": "abc123",
        "session_dir": "/s/abc123",
        "state": "fitting",
        "running": True,
        "stopping": False,
        "phase": "agent",
        "stop_reason": None,
        "last_error": None,
        "data": "/d/churn.csv",
        "target": "churn",
        "metric": "roc_auc",
        "greater_is_better": True,
        "baseline_score": 0.8,
        "best": rows[1],
        "ensemble_score": 0.85,
        "llm_cost_usd": 0.5,
        "experiments": rows,
        "budget": {"max_iterations": 20, "done": 3, "left": 17},
        "control": {
            "paused": False,
            "approval": True,
            "ensemble": {"pin": [], "exclude": [], "single": False},
        },
        "pending": [
            {
                "experiment": "004_ratio",
                "description": "A \x1b[31mratio\x1b]0;title\x07 of charges",
                "changes": {"against": "bins", "diff": "+x = 1", "more": False},
            }
        ],
        "running_experiments": [],
        **more,
    }


@needs_node
def test__panel__fits_every_size() -> None:
    body = (
        f"{PLAIN}const st = {json.dumps(_status())}\n"
        "const sizes = [[20, 6], [58, 24], [58, 54], [99, 40], [150, 50]]\n"
        "const pages = ['main', 'detail', 'log', 'setup', 'sessions']\n"
        "return sizes.flatMap(([w, h]) => pages.flatMap((page) =>"
        " [st, null].map((s) => {"
        " const d = v.draw(p, s, { ...look, page }, w, h)\n"
        " return [d.lines.length === h, d.lines.every((l) => l.length <= w),"
        "  d.hits.every((x) => x.row < h && x.from < x.to && x.to <= w)] })))"
    )

    assert all(all(checks) for checks in _node(body))


@needs_node
def test__panel__approval_only_while_one_waits() -> None:
    body = (
        f"{PLAIN}const st = {json.dumps(_status())}\n"
        "const over = { ...st, running: false, state: 'fitted' }\n"
        "const at = (s) => acts(v.draw(p, s, look, 58, 54))\n"
        "return [at(st), at({ ...st, pending: [] }), at(over),"
        " v.draw(p, st, look, 150, 50).lines.join('\\n')]"
    )

    waiting, free, over, wide = _node(body)

    assert {"1", "2", "e", "p", "t"} <= set(waiting)
    assert not {"1", "2", "e"} & set(free) and "p" in free
    assert "c" in over and not {"1", "p", "t"} & set(over)
    # Its text is data: no escape sequence of it reaches the terminal.
    assert "A ratio of charges" in wide and "\x1b" not in wide
    assert "+ x = 1" in wide


@needs_node
def test__panel__click_lands_on_the_row_it_shows() -> None:
    body = (
        f"{PLAIN}const st = {json.dumps(_status())}\n"
        "return [[58, 54], [150, 50]].map(([w, h]) => {"
        " const d = v.draw(p, st, look, w, h)\n"
        " return d.hits.filter((x) => /^(select:00[123]|[12]$)/.test(x.act))"
        ".map((x) => [x.act, d.lines[x.row].slice(x.from, x.to)]) })"
    )

    for hits in _node(body):
        assert hits
        for act, text in hits:
            expected = {"1": "1 Approve", "2": "2 Skip"}.get(act)
            assert text == expected if expected else act.split("_")[1] in text


@needs_node
def test__chart__better_is_up_for_any_metric() -> None:
    body = (
        "const rows = (s, b, up) => v.chart(s, b, up, 12, 3).map(([g]) => g)\n"
        "return [rows([0.5, 0.4, 0.7], 0.5, true), rows([5, 6, 3], 5, false)]"
    )

    auc, rmse = _node(body)

    # The last is the best in both; the middle one is worse than the baseline.
    for rows in (auc, rmse):
        assert rows[0][8] == "●" and rows[0][:8].strip() == ""
        assert rows[2].strip() != "" or "●" in rows[1]


@needs_node
def test__glance__next_to_the_panel_only_what_waits() -> None:
    body = (
        f"{PLAIN}const st = {json.dumps(_status())}\n"
        "const g = (s, docked) => v.glance(p, s, 100, docked, 'F6')\n"
        "return [g(st, false), g(st, true), g({ ...st, pending: [] }, true)]"
    )

    alone, beside, nothing = _node(body)

    assert "3/20" in alone[0] and any("+ x = 1" in line for line in alone)
    assert beside[0].startswith("◇ 004_ratio") and not any("3/20" in x for x in beside)
    assert nothing == []
