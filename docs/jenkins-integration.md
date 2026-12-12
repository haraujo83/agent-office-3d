# Jenkins integration

The local service can poll a Jenkins controller and show its builds in the office next to the Claude
Code sessions. Nothing is installed in Jenkins: the service reads the JSON API every few seconds.

## Model

| In Jenkins | In the office |
| --- | --- |
| The agent node (default `windows`) | A main character named **Jenkins** |
| A running build | A subagent of Jenkins named after the job, task `#N · HS7-123 · claude` |
| Build `SUCCESS` / `UNSTABLE` / `NOT_BUILT` | Subagent **done**, then leaves |
| Build `ABORTED` | Warning, subagent **done**, then leaves |
| Build `FAILURE` | Subagent **error**; it stays for 10 minutes or until the next build of the same job |
| Controller unreachable for 3 polls | Jenkins **disconnected** |

The task label comes from the build description written by `run-job.ps1`
(`chamado por: agente <agent>, card <card>, thread <id>`) and the `versão 1.0.N` line of
`hs7-workflow`: only the card key, the agent name and the version are kept. Builds shorter than one
poll still show up (start and end in the same poll). A long build sends a silent heartbeat every
minute so it never turns `unknown`.

## Configuration

Environment variables of the service process:

| Variable | Meaning |
| --- | --- |
| `AGENT_OFFICE_JENKINS_URL` | Controller URL, e.g. `http://localhost:8082`. Unset = Jenkins off |
| `AGENT_OFFICE_JENKINS_USER` / `AGENT_OFFICE_JENKINS_TOKEN` | Basic auth (user + API token) |
| `AGENT_OFFICE_JENKINS_CF_ID` / `AGENT_OFFICE_JENKINS_CF_SECRET` | Cloudflare Access service token, for a controller behind Access |
| `AGENT_OFFICE_JENKINS_NODE` | Name shown for the agent node (default `windows`) |
| `AGENT_OFFICE_JENKINS_INTERVAL_MS` | Poll interval, at least 1000 (default 5000) |
| `AGENT_OFFICE_JENKINS_IGNORE` | Regex of job names to skip, e.g. `-watch$` |

The `jenkins` repo starts the service with these set from its `.env` (`office.ps1`).

## Pushing events instead

`POST /api/events/jenkins` accepts the same envelope as the poller
(`{ v: 1, source: 'hook', ts, payload: { event, node, job, number, result, description } }`) with
the `x-agent-office-token` header, so a pipeline step could push events too. `event` is one of
`node.online`, `node.idle`, `node.offline`, `build.start`, `build.heartbeat`, `build.end`,
`build.dismiss`.

Code: `server/sources/jenkins.ts` (poller + `JenkinsTracker`), `server/adapters/jenkins/`
(validation and mapping), tests in `tests/jenkins.test.ts`.
