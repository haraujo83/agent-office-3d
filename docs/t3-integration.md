# T3 Code integration

When the T3 Code state database exists (`~/.t3/userdata/statev2.sqlite`), the local service reads it
every 5 seconds, read-only, and shows every **unsettled** thread of every project as a character
named after the thread title. Nothing is installed in T3 Code and nothing works per provider: Claude,
OpenCode and Codex threads all show up.

## Model

| In T3 Code | In the office |
| --- | --- |
| Unsettled thread (not archived or deleted) | Main character: thread title, provider display name as role, project title as project |
| Latest run `running` | **working** (silent heartbeat every minute) |
| Unresolved runtime request (approval, question) | **waiting** |
| Run `completed` | **done**, then available |
| Run `failed` | **error** (`run_failed`) |
| Run `interrupted` / `cancelled` | Warning, back to available |
| Native subagent running | Subagent of the thread, named after its task |
| Thread settled, archived or deleted | Leaves the office |

## Merge with the Claude Code hooks

A Claude thread stores the Claude Code `session_id` (`nativeThreadRef.nativeId`). Hook events of that
session are routed to the thread character (`t3:<threadId>`) instead of creating an anonymous
`claude-code:<session>` one, and a character created earlier for that session is removed. While hook
events arrive for a thread (last 10 minutes) the reader leaves state and subagents to the hooks, which
also bring the current tool and permission prompts. A hook `SessionEnd` does not end a thread that is
still unsettled.

## Configuration

| Variable | Meaning |
| --- | --- |
| `AGENT_OFFICE_T3` | `off` disables the reader |
| `AGENT_OFFICE_T3_HOME` | T3 Code `userdata` folder (default `~/.t3/userdata`) |
| `AGENT_OFFICE_T3_DB` | Explicit database path |
| `AGENT_OFFICE_T3_INTERVAL_MS` | Poll interval, at least 1000 (default 5000) |

The database schema is internal to T3 Code. If a query fails after an update, the reader logs one
warning and skips the poll; the service and the other sources keep running.

Code: `server/sources/t3.ts` (queries, `T3Tracker`), `server/adapters/t3/`, routing in
`server/app.ts`, tests in `tests/t3.test.ts`. Requires `node:sqlite` (Node 22.5+).
