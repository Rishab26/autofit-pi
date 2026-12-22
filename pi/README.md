# Autofit in Pi

Autofit as a [Pi](https://github.com/earendil-works/pi) package. Both sides run in
Pi: you talk to your own Pi, and Autofit's agent, which writes the experiments, is
a second, headless Pi on the same model. Claude Code is not needed.

## Install

You need Pi 1.1 or newer with a model picked and signed in, [uv](https://docs.astral.sh/uv/)
0.11 or newer, and macOS, Linux or WSL2. From a checkout of this repository:

```bash
pi install /path/to/autofit
```

The first start installs Autofit's Python package, about a minute. Then, in Pi:

1. `/af login` signs in to the TabPFN API (or run `autofit configure` for your own
   endpoint).
2. `/af doctor` checks the setup.
3. Ask: `run Autofit on churn.csv, predict churn`.

## While it runs

Lines above the editor show the session, its scores and what waits for you. Pi
comes back to you by itself when an experiment waits, sets a new best score or the
run ends; each of those is a turn of your model. `/af help` lists the commands:
`/af approve`, `/af skip`, `/af steer <text>`, `/af pause`, `/af budget 30`,
`/af stop` and more. `/af watch <id>` follows a session started elsewhere, and
`/af detach` stops following one.

## The agent's model

By default the agent uses the model your Pi starts with, taken when the session
starts. Ask for another as `pi/<provider>/<model>`, as `pi --list-models` shows
them, such as `pi/openai/gpt-6.3-astra` or `pi/ollama/qwen3:8b`. Weak models tend
to write experiments that fail.

The agent runs commands without asking you and without a sandbox; see
[How the agent runs on Pi](../plugins/autofit/README.md#how-the-agent-runs-on-pi).
Your data goes to the TabPFN API and, as previews, to your model's provider.

## Not there

The sidebar, the approval card, the live diffs and the key field of the Claude Code
plugin. `/af diff <n>` prints an experiment's change.
