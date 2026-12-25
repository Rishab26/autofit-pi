# Autofit in Pi

Autofit as a [Pi](https://github.com/earendil-works/pi) package. Both sides run in
Pi: you talk to your own Pi, and Autofit's agent, which writes the experiments, is
a second, headless Pi on the same model. Claude Code is not needed.

## Install

You need Pi 1.1 or newer with a model picked and signed in, [uv](https://docs.astral.sh/uv/)
0.11 or newer, and macOS, Linux or WSL2. Install this repository by its address, or
a checkout by its path:

```bash
pi install git:github.com/Rishab26/autofit-pi
```

The first start installs Autofit's Python package, about a minute. Then, in Pi:

1. `/af login` signs in to the TabPFN API (or run `autofit configure` for your own
   endpoint).
2. `/af doctor` checks the setup.
3. Ask: `run Autofit on churn.csv, predict churn`.

## While it runs

![The panel in full screen, on example data: scores, what waits and an experiment's change](panel.png)

In a terminal at least 140 columns wide, the panel docks beside the chat by itself.
From 112 columns `/af` docks it, and in a smaller one it opens over the whole
screen. **F6** gives it the keys and takes them back; a click works without that.

| Key | |
|---|---|
| `1` `2` `e` | approve, skip or edit the experiment that waits |
| `s` | tell the agent something, or answer its question |
| `p` `a` `+` `t` | pause, review each experiment, 5 more, stop |
| `↑` `↓` `Enter` | pick an experiment and read its change |
| `b` `i` `x` | build on the picked one, pin it in the ensemble, keep it out |
| `c` | run more experiments once it is done |
| `l` `u` `w` | the agent's log, the setup and files, every session |
| `z` `h` `Esc` | full screen with the change beside the list, hide, back |

While it is not docked, lines above the editor show the scores and what waits for
you, with its change. `/af help` lists the same as commands: `/af approve`,
`/af steer <text>`, `/af budget 30` and more. `/af watch <id>` follows a session
started elsewhere, and `/af detach` stops following one.

Pi comes back to you by itself when an experiment waits, sets a new best score or
the run ends; each of those is a turn of your model.

The dock needs Pi's fullscreen mode, its default. Pi has no public way to add a
sidebar, so a later Pi may break the dock; the panel then opens over the chat.

## The agent's model

By default the agent uses the model your Pi starts with, taken when the session
starts. Ask for another as `pi/<provider>/<model>`, as `pi --list-models` shows
them, such as `pi/openai/gpt-6.3-astra` or `pi/ollama/qwen3:8b`. Weak models tend
to write experiments that fail.

To save a default, type `/model` in Pi, highlight a model and press `Ctrl+S`
(`Enter` picks it for the current chat only). Before a session starts, Autofit
checks that its agent has a Pi model that works. If not, or if the chat's model
picked Claude Code or Codex instead, it asks you which one to use and starts
nothing until you answer. The agent's Pi loads no extensions, so a sign-in that
comes from one does not work there: use an API key or `pi auth login`.

The agent runs commands without asking you and without a sandbox; see
[How the agent runs on Pi](../plugins/autofit/README.md#how-the-agent-runs-on-pi).
Your data goes to the TabPFN API and, as previews, to your model's provider.

## Not there

The key field of the Claude Code plugin (use `autofit configure`), its feedback
bundle and its tooltips.
