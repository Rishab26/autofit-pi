# Autofit for Pi

**[Autofit](https://github.com/PriorLabs/autofit), Prior Labs' data science agent
for tables, built to run in the [Pi coding agent](https://github.com/earendil-works/pi).**

Give Pi a CSV and say what to predict. An agent then runs experiments to beat plain
[TabPFN](https://docs.priorlabs.ai/overview), and you follow, steer and approve them
from a panel in Pi. Both your chat and the agent run in Pi, on the model you choose:
Claude Code is not needed.

> This is an unofficial port. It is not made or endorsed by Prior Labs, who wrote
> Autofit and TabPFN. Report problems with the Pi version here, not to them.

![The Autofit panel in Pi, on example data: the scores, the experiment that waits for approval, every experiment so far, and the code change of the picked one](pi/panel.png)

## Install

You need:

- [Pi](https://github.com/earendil-works/pi) 1.1 or newer, signed in to a model
  provider with a model picked
- [uv](https://docs.astral.sh/uv/getting-started/installation/) 0.11 or newer
- macOS, Linux or WSL2
- a [Prior Labs](https://priorlabs.ai) account for the TabPFN API, or a TabPFN
  endpoint of your own

```bash
pi install git:github.com/Rishab26/autofit-pi
```

Start `pi` in the folder with your data. The first start installs Autofit's Python
package, about a minute. Then, in Pi:

1. `/af login` signs in to TabPFN.
2. `/af doctor` checks the setup.
3. Ask: `run Autofit on churn.csv, predict churn, with a budget of 5 experiments`

To update, run `pi update --extensions` and restart Pi.

**Before you start:** the agent runs commands on your machine without asking and
without a sandbox. Your table's rows go to the TabPFN API, and previews of them to
your model's provider. See
[What runs on your machine](plugins/autofit/README.md#what-runs-on-your-machine).

## How it works

Autofit sets up the metric and the validation with you and scores plain TabPFN as a
baseline. Then the agent tries one idea at a time: features from what you know about
the data, lookups into other tables, target transformations and TabPFN settings.
Every experiment is scored on the same validation rows, fixed before the first one
runs. The best are blended into an ensemble, and you get a model you can use, a
report and commands to predict new rows.

It runs in the background. Press **F6** or type `/af` for the panel: approve or skip
an experiment, read its code change, tell the agent something, pause or stop.
[pi/README.md](pi/README.md) has every key and command, how to pick the agent's
model, and what is not there yet.

## What this adds to Autofit

- **A Pi agent backend** (`plugins/autofit/src/autofit/agents/pi.py`): Pi writes and
  runs the experiments, on any model it can use.
- **A Pi package** (`package.json`, `pi/`): the install, the `/af` commands, the
  panel, and Autofit's tools and skill in Pi.

The rest is Prior Labs' code, with small changes where Autofit chooses and names its
agent. The scoring, the validation and TabPFN's side are theirs, unchanged.

## In Claude Code

For Claude Code, use Prior Labs' original plugin:

```text
/plugin marketplace add PriorLabs/autofit
/plugin install autofit@priorlabs
```

Its [README](plugins/autofit/README.md) is kept here for the parts both share, such
as cost and where your data goes. Autofit's documentation is at
[docs.priorlabs.ai/autofit](https://docs.priorlabs.ai/autofit).

## This repository

| Path | Contents |
| --- | --- |
| `package.json`, `pi/` | The Pi package |
| `plugins/autofit/` | Autofit itself, with the Pi agent backend |
| `tests/`, `qa/` | Tests and live test scenarios |

[CONTRIBUTING.md](CONTRIBUTING.md) covers development.

## License

[Apache 2.0](LICENSE), as Autofit. Autofit is copyright 2026 Prior Labs GmbH.
