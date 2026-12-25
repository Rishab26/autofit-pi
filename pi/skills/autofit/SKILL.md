---
name: autofit
description: Run Autofit on a table and steer it with the user. Autofit is an agent loop that writes feature-engineering experiments on top of TabPFN, scores each on locked cross-validation folds through the TabPFN API, and ensembles the best. Use when the user wants a better predictive model for a tabular dataset (a CSV, or a main table with lookup tables) than plain TabPFN, wants to try feature ideas on a table, or asks to "run Autofit".
---

# Autofit in Pi

Autofit's instructions are shared with its Claude Code plugin. Read all of
[the Autofit skill](../../../plugins/autofit/skills/autofit/SKILL.md) now (it is
long: read on until its end) and follow it, with these differences. Where the two
disagree, this file holds.

- **Tools.** The MCP tools are `mcp__autofit__start_session` and so on. They load
  on demand: find them with `tool_search`. The `autofit` command line (the table at
  the end of the skill; add `--json`) does the same and is on PATH, with
  `autofit-python`. If neither is there, Autofit is still installing, about a
  minute: the line above the editor says so.
- **Questions.** `ask_user_question` stands for AskUserQuestion. Without it, or
  when it says there is no one to ask, write the question in your message and stop.
- **Following a session.** Never start `autofit wait` or call `wait_for_session`.
  Pi waits for you: once a session starts, end your turn. Each time the wait would
  have returned, a message that starts with `[autofit wait]` brings you its JSON
  (`woke`, `since`, `pending`, `answers`, ...). It comes from Autofit, not from the
  user. Handle it as the skill says for a wait that returned, then end your turn
  again. It is not permission to decide anything for the user.
- **Sign-in.** Do not run `autofit login` yourself: ask the user to type
  `/af login`, which opens the browser and shows the code.
- **What the user sees.** There is no sidebar and no approval card. A few lines
  above the editor show the session, the scores and what waits. Typed commands:
  `/af` (the session in full), `/af approve`, `/af skip [why]`,
  `/af edit <what to change>`, `/af pause`, `/af resume`, `/af stop`,
  `/af approval on [rule]` or `off`, `/af budget <n>`, `/af continue [n]`,
  `/af steer <text>`, `/af log`, `/af diff <n>`, `/af results`, `/af sessions`,
  `/af watch <id>`, `/af detach`, `/af doctor`, `/af login`. The short forms
  (`/af p`, `/af 1`) are not there. An endpoint's key goes into
  `autofit configure` in a terminal of the user's, never in the chat.
- **The agent.** Autofit's agent runs in a Pi of its own, not in Claude Code, on
  the model the user's Pi starts with. Say so where the skill says Claude Code,
  and call its use their model provider's. `check_setup` shows it as `pi_login`,
  and `agents.pi.account` says who pays; there is no typical cost per experiment
  to give. Only when the user asks, pass another `agent_model`:
  `pi/<provider>/<model>` as `pi --list-models` shows them, or a model the skill
  names to run Claude Code or Codex instead. The agent needs a strong model: when
  theirs is a small or local one, say in one line that experiments may fail or
  help little. A spending cap does not hold on a model Pi has no price for.
  When `pi_login` is not ok, never pick Claude Code, Codex or another model for
  them: say what is wrong and ask. Starting then also asks them which model to
  use, and may change `agent_model`: report the model in the result's `config`. A
  start they did not confirm is blocked; do not try it another way.
