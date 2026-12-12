<div align="center">

<img src="public/favicon.svg" alt="Agent Office 3D logo" width="88" height="88" />

# Agent Office 3D

**Your AI agents. Your virtual office.**

Watch your AI coding agents work as characters in a 3D office, in real time —
driven by real Claude Code hook events, entirely on your own machine.

[![License: MIT](https://img.shields.io/badge/license-MIT-77DD77.svg)](LICENSE)
[![Node >= 20.19](https://img.shields.io/badge/node-%3E%3D20.19-77DD77?logo=node.js&logoColor=white)](https://nodejs.org/)
[![CI](https://github.com/vitormenoli/agent-office-3d/actions/workflows/ci.yml/badge.svg)](https://github.com/vitormenoli/agent-office-3d/actions/workflows/ci.yml)
[![Live demo](https://img.shields.io/badge/demo-GitHub%20Pages-77DD77)](https://vitormenoli.github.io/agent-office-3d/)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-77DD77.svg)](CONTRIBUTING.md)

**English** · [Português (BR)](README.pt-BR.md)

[Live demo](https://vitormenoli.github.io/agent-office-3d/) ·
[Quick start](#quick-start) ·
[Claude Code integration](docs/claude-code-integration.md) ·
[Troubleshooting](docs/troubleshooting.md)

</div>

---

![The Agent Office 3D office in demo mode with several Claude Code agents and a subagent](docs/screenshots/office.png)

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/agent-panel.png" alt="Agent detail panel with state, current tool and recent activity" /></td>
    <td width="50%"><img src="docs/screenshots/landing.png" alt="Agent Office 3D landing page" /></td>
  </tr>
</table>

<p align="center"><img src="docs/screenshots/live-claude-code.jpg" alt="Live mode with a real Claude Code session and three subagents" /><br /><sub><b>Live mode, real data:</b> a real Claude Code 2.1.336 session (main agent + 3 parallel <code>Explore</code> subagents) captured during testing — Portuguese UI.</sub></p>

## Why

A terminal is great for one agent. When you run several Claude Code sessions, each spawning
subagents, it gets hard to know who is working, who finished and — most importantly — who is
**waiting for you**. Agent Office 3D turns every session and subagent into a character in a cozy
isometric office, so you can tell at a glance.

- **Free and open source** (MIT). Uses **no AI tokens** — it only reads hook events.
- **Local-first.** No telemetry, no cloud, no account. Nothing leaves your machine.
- **Never slows Claude Code down.** Hooks are async, always exit `0` and never print anything.

## Features

- **Real-time from real hooks** — sessions, prompts, tool calls, permission prompts, notifications,
  subagents and failures, streamed over a local WebSocket.
- **A character per agent and subagent** — each session gets a desk and a color; subagents join
  linked to their parent, with their task title, and leave when they finish.
- **Honest states** — `available`, `working`, `waiting`, `done`, `error`, `disconnected`,
  `unknown`. Errors only come from real failure events; silence becomes `unknown`, never `error`.
- **Many sessions and projects** — filter by project or session, see who needs attention first.
- **Camera controls** — orbit, zoom, pan, focus a character, follow it around.
- **Demo mode** — a fully client-side simulator, always labeled
  **“DEMO MODE — SIMULATED DATA”**. The hosted site runs demo mode only.
- **English and Português (BR)** across the whole interface.
- **Jenkins builds** — set `AGENT_OFFICE_JENKINS_URL` and every running build shows up as a
  subagent of a "Jenkins" character, named after its job. See
  [docs/jenkins-integration.md](docs/jenkins-integration.md).
- **T3 Code threads** — every unsettled T3 Code thread (Claude, OpenCode, Codex) is a character
  named after the thread title, merged with the Claude Code hooks of the same session. See
  [docs/t3-integration.md](docs/t3-integration.md).
- **Docker containers** — every running container is a character grouped by compose project:
  available when healthy, error when unhealthy or exited with an error. See
  [docs/docker-integration.md](docs/docker-integration.md).
- **Provider-agnostic core** — a small adapter interface; Codex, OpenCode, Gemini CLI and
  OpenClaw adapters are on the roadmap.

## Quick start

Requirements: **Node.js >= 20.19**, **Git**, and **Claude Code >= 2.1** for live mode
(demo mode needs nothing but a browser with WebGL). Running the test suite (`npm test`,
`npm run check`) needs **Node.js 22.22.2+ or 24.15+**.

```bash
git clone https://github.com/vitormenoli/agent-office-3d.git
cd agent-office-3d
npm install
npm run setup
npm start
```

Then open a **new** Claude Code session in any project (`claude`). Your agent walks into the office.

> **Windows:** everything works in PowerShell, Windows Terminal and Git Bash. If PowerShell says
> `npm.ps1 cannot be loaded because running scripts is disabled`, use `npm.cmd` instead
> (`npm.cmd run setup`). See [docs/installation.md](docs/installation.md).

### What `npm run setup` does

1. Checks your Node.js version (>= 20.19).
2. Builds the app and the local service.
3. Creates `~/.agent-office-3d/config.json` with a **random local token** (never printed).
4. Detects Claude Code and **asks** where to install the hooks:
   - **All projects** — your user settings, `~/.claude/settings.json`
   - **One project** — `<project>/.claude/settings.local.json` (personal settings, normally
     git-ignored; the installer does not edit `.gitignore`, so check `git status` if the file is new)
   - **Skip** — install later with `npm run hooks:install`, or only use demo mode
5. **Backs up** the settings file to `~/.agent-office-3d/backups/` before changing anything, and
   only adds entries marked `--agent-office-3d`. Your other settings and hooks keep their values
   and order (the file is rewritten as 2-space JSON, so custom whitespace is normalized).

Non-interactive: `npm run setup -- --yes --scope project --project ../my-app`.

## Usage

| Command | What it does |
| --- | --- |
| `npm start` | Start the local service on `http://127.0.0.1:4317` (loopback only) and open `#/office` |
| `npm run dev` | Development: service with auto-restart + Vite with hot reload on `http://127.0.0.1:5173` |
| `npm run hooks:status` | Where hooks are installed, config path, whether the service answers |
| `npm run hooks:install` | Install hooks (`--scope user\|project`, `--project <dir>`, `--yes`, `--dry-run`) |
| `npm run hooks:uninstall` | Remove only the Agent Office hooks, with backups |
| `npm run uninstall` | Remove everything Agent Office installed (`--purge-data` also deletes `~/.agent-office-3d`) |
| `npm run simulate` | Send clearly **simulated** events to a running service (for testing the UI) |
| `npm test` · `npm run lint` · `npm run typecheck` | Quality checks |
| `npm run build` · `npm run build:pages` | Local build (`dist/`) · GitHub Pages demo build (`dist-pages/`) |
| `npm run check` | Everything above, as CI runs it |

In the office: drag to orbit, scroll to zoom, click a character for details, and use the sidebar to
filter by project or session. The top bar switches between **live** and **demo** mode and holds the
settings (quality, animations, labels, language).

## Claude Code integration

Agent Office registers one **async command hook** per lifecycle event (14 events) that runs
`~/.agent-office-3d/bin/claude-code-hook.mjs`. The hook keeps only whitelisted fields and POSTs them
to `http://127.0.0.1:4317/api/events/claude-code` with your local token.

| Hook event | State |
| --- | --- |
| `SessionStart` | available — a character takes a desk |
| `UserPromptSubmit`, `PreToolUse`, `PostToolUse` | working (tool name shown) |
| `SubagentStart` | a new linked character, working |
| `PermissionRequest`, `Notification` (permission / question) | waiting — needs you |
| `Stop`, `SubagentStop` | done → available (finished subagents leave) |
| `PostToolUseFailure` | brief red "tool failed" badge |
| `StopFailure` | error (rate limit, auth, billing, server error) |
| `SessionEnd` | disconnected |
| no events for 5 min while working | unknown — never error |

Full details — events, exact fields, scopes, backups, limitations — in
**[docs/claude-code-integration.md](docs/claude-code-integration.md)**.

## Demo mode

Open **[the hosted demo](https://vitormenoli.github.io/agent-office-3d/)** or, locally,
`http://127.0.0.1:4317/#/office?demo=1`. The simulator runs entirely in your browser using the same
state engine as the service, and every screen shows **DEMO MODE — SIMULATED DATA**. The GitHub Pages
build has no backend and never connects to anything.

## Privacy & security

- **Nothing leaves your machine.** No telemetry, no analytics, no external requests at runtime
  (fonts are bundled, all 3D models are procedural code).
- **Never sent, not even locally:** prompts, tool inputs (commands, file contents, edits, search
  patterns, URLs), tool outputs, assistant/notification messages, transcript paths, raw error texts.
- **Sent to `127.0.0.1` only:** event name, session id, project folder path (the UI shows only the
  folder name), subagent id/type, tool name and tool-use id, category words (source, reason,
  notification type, permission mode), the interrupt flag, the model name, the session title if
  Claude Code provides one (max 80 chars), the subagent task title (max 100 chars), and a coarse
  error category.
- The service binds to **127.0.0.1**, requires the **random token** to post events, checks
  **Host** and **Origin** on every request (DNS-rebinding and drive-by protection) and only accepts
  `ping` over the WebSocket.

See [docs/privacy.md](docs/privacy.md) and [SECURITY.md](SECURITY.md).

## Configuration

`~/.agent-office-3d/config.json` (setup writes `version`, `host`, `port` and `token`; add
`shareFileNames` yourself to opt in):

```json
{
  "version": 1,
  "host": "127.0.0.1",
  "port": 4317,
  "token": "<random, generated by npm run setup>",
  "shareFileNames": false
}
```

`shareFileNames: true` (opt-in) also sends the **base name** of files touched by `Read`, `Edit`,
`MultiEdit`, `Write` and `NotebookEdit` (e.g. `app.ts`, never the folder).

| Environment variable | Effect |
| --- | --- |
| `AGENT_OFFICE_PORT` | Override the port (hook and service — set it where Claude Code is launched too) |
| `AGENT_OFFICE_HOME` | Use another data folder instead of `~/.agent-office-3d` (keep it inside your user profile) |
| `AGENT_OFFICE_DISABLED=1` | The hook does nothing — a temporary off switch without uninstalling |
| `AGENT_OFFICE_DEBUG=1` | The hook prints short diagnostics to stderr (never payload contents) |
| `CLAUDE_CONFIG_DIR` | Claude Code's config folder (where user-scope settings live) |

## Uninstall

```bash
npm run uninstall                  # removes Agent Office hooks (with backups) and the hook script
npm run uninstall -- --purge-data  # also deletes ~/.agent-office-3d (config, token, backups)
```

Then delete the cloned folder. Details: [docs/uninstall.md](docs/uninstall.md).

## Troubleshooting

- **Nothing appears:** is `npm start` running? Did you open a **new** Claude Code session? Run
  `npm run hooks:status` and `/hooks` inside Claude Code.
- **Port 4317 in use:** another instance is running, or change `port` in
  `~/.agent-office-3d/config.json` (the hook, the service and the dev proxy all read it).
  `AGENT_OFFICE_PORT` also works, but it must be set in the environment that launches Claude Code
  too — otherwise the hook keeps posting to 4317.
- **Hooks fire but nothing arrives:** `node` must be on the `PATH` of the shell Claude Code uses
  for hooks. Debug with `AGENT_OFFICE_DEBUG=1`.
- **Black screen:** WebGL is disabled — enable hardware acceleration.

More in [docs/troubleshooting.md](docs/troubleshooting.md).

## Architecture

```
Claude Code ──hook (async)──► claude-code-hook.mjs ──POST + token──► local service (127.0.0.1:4317)
                                                                          │ adapter → OfficeEngine
                                                                          ▼
                                       3D office (React Three Fiber) ◄── WebSocket /ws
```

| Path | Role |
| --- | --- |
| `integrations/claude-code/hook.mjs` | Zero-dependency hook script (whitelist + sanitize + POST) |
| `server/` | Local Node service: `node:http` + `ws`, security checks, adapters |
| `server/adapters/` | Provider adapters → `NormalizedEvent` |
| `shared/engine.ts` | `OfficeEngine` state machine, shared by service and browser demo |
| `shared/protocol.ts` | Event, snapshot and WebSocket message types |
| `src/` | React app: landing page, office UI, 3D scene, data sources, i18n |
| `scripts/` | setup, start, dev, hooks installer, uninstall, simulator |

Deep dive: [docs/architecture.md](docs/architecture.md) · adapters: [docs/adapters.md](docs/adapters.md).

## Roadmap

- [x] Claude Code adapter with subagents, 3D office, demo mode, EN/PT-BR (v0.1)
- [ ] Codex, OpenCode, Gemini CLI and OpenClaw adapters
- [ ] Custom office layouts and character customization
- [ ] Session replay / timeline
- [ ] Optional desktop notifications when an agent waits for you

Ideas welcome in [issues](https://github.com/vitormenoli/agent-office-3d/issues).

## Contributing

Contributions of every size are welcome — bugs, adapters, translations, office props, docs.
Read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md), then run
`npm run check` before opening a pull request.

## Acknowledgements

Conceptually inspired by Claw3D and office-simulation games — with its own
identity; no third-party code or assets were copied. Built with React, three.js, React Three Fiber,
drei, zustand, Tailwind CSS, Vite and ws. Fonts: Space Grotesk and JetBrains Mono (SIL OFL 1.1).
See [ATTRIBUTIONS.md](ATTRIBUTIONS.md).

## Author & community

Created by **Vitor Menoli** — [vitormenoli.com](https://vitormenoli.com/) ·
[GitHub @vitormenoli](https://github.com/vitormenoli) ·
[Community Discord](https://discord.gg/bMq8GC7dJV)

If Agent Office 3D is useful to you, a star on GitHub helps a lot.

## License

[MIT](LICENSE) © 2026 Vitor Menoli

Agent Office 3D is an independent open source project, not affiliated with, endorsed or sponsored by
Anthropic. "Claude" and "Claude Code" are trademarks of Anthropic, PBC.
