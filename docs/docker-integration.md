# Docker integration

The local service polls the Docker Engine API every 10 seconds (`GET /containers/json?all=1` over
`\\.\pipe\docker_engine` on Windows, `/var/run/docker.sock` elsewhere) and shows every running
container as a character: the container name as name, the short image (or the compose service, when
the image is only a sha) as role and the compose project as project.

## States

| Container | In the office |
| --- | --- |
| Running, no health check or `(healthy)` | **available** |
| `(health: starting)` or `restarting` | **working**, then a short celebration when it becomes healthy |
| `(unhealthy)` | **error** (`unhealthy`) until healthy again |
| Exited with a non-zero code, or dead | **error** (`exit_code`); leaves when removed or after 3 h |
| Exited with code 0, or removed | Leaves the office |

Containers that were already stopped when the service started are not shown. Only the id, name,
image, state, status line and the compose project / service labels are read; environment, mounts,
commands and logs never are.

## Configuration

| Variable | Meaning |
| --- | --- |
| `AGENT_OFFICE_DOCKER` | `off` disables the reader |
| `AGENT_OFFICE_DOCKER_SOCKET` | Socket or named pipe of the Docker Engine |
| `AGENT_OFFICE_DOCKER_INTERVAL_MS` | Poll interval, at least 1000 (default 10000) |
| `AGENT_OFFICE_DOCKER_IGNORE` | Regex of container names to skip |

When Docker is not running the reader logs one warning and retries; nothing else is affected.

Code: `server/sources/docker.ts` (`DockerTracker`, `healthOf`), `server/adapters/docker/`, tests in
`tests/docker.test.ts`.
