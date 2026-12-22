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


def _node(body: str) -> object:
    """What `body` returns, with the exports of `pi/session.ts` in scope as `s`."""
    code = (
        f"import * as s from {json.dumps(SESSION_TS.as_uri())}\n"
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
