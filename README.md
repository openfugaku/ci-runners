# ci-runners

Self-hosted GitHub Actions runners for OpenFugaku / x70view CI. They run on any machine with Docker
(Linux, macOS, Windows), with no Proxmox and no VM setup. The dashboard and its public URL are
optional extras.

```
runners ──docker CLI──▶ dind ──▶ job containers (localhost:5000/x70view-ci:1)
   │                      │            │
   └── /runners volume ───┴────────────┘   same paths everywhere
                          └── /srv/x70view-ci-cache volume (shared job cache)
dashboard (optional) ──▶ cloudflared (optional) ──▶ https://*.trycloudflare.com
```

- **runners** runs `RUNNERS` GitHub Actions runners in one container. Each runner registers once and
  keeps its registration in a volume.
- **dind** is a private Docker daemon for jobs. Every `container:` job runs inside it, so jobs never
  touch your own Docker. It sees the runners' workspaces and the CI cache at the same paths the
  runners use, which `container:` jobs need.
- **registry** serves `localhost:5000` inside dind. That is the default image x70view's `pr-ci.yml`
  pulls.
- **dashboard** (profile `ui`) shows runner state, CPU, memory and disk, per-job memory peaks, and
  workspace and cache sizes.
- **tunnel** (profile `tunnel`) is a Cloudflare quick tunnel. It gives the dashboard a public
  `https://*.trycloudflare.com` URL with no Cloudflare account.

## Quick start

You need Docker with Compose v2.24 or later. Nothing else is required.

```sh
git clone https://github.com/openfugaku/ci-runners && cd ci-runners && ./start.sh
```

`start.sh` works through these steps:

1. **Checks Docker.** It confirms Docker is installed and running, with Compose 2.24 or later.
2. **Surveys the hardware.** It reads the memory, CPUs and free disk Docker has, and recommends a
   runner count: 5 GB, 2 CPUs and 25 GB per runner, with 2 GB kept back. On a Mac it also tells you
   when Docker Desktop has much less than the machine.
3. **Asks a few questions.** Repository, runner count, name prefix, labels, and whether you want the
   dashboard and a public URL.
4. **Writes `.env`.** That includes a dashboard password and the memory cap for jobs.
5. **Gets a runner setup token.** It makes one with your `gh` login if you are an admin of the
   repository. Otherwise it asks you to paste one from a maintainer (see below).
6. **Starts everything.**

### Not an admin? Ask for a runner setup token

Only repository admins can register runners. For x70view, ask Jake. A maintainer makes a token in
either of these ways:

- On the repository's Settings › Actions › Runners › New self-hosted runner page, copy the
  `--token` value.
- Run `gh api -X POST repos/justjake/x70view/actions/runners/registration-token --jq .token`.

Then you run:

```sh
RUNNER_TOKEN=<token> ./start.sh
```

A setup token:

- only adds runners. It can't read code or change settings.
- lasts one hour, so start within the hour.
- covers every runner on your machine.
- is only needed the first time. After that the runners stay registered.

`./start.sh --yes` takes every default. Run it again any time to change answers; it remembers them.

[mise](https://mise.jdx.dev) is optional. `mise install` gets `gh`, `node` and `jq`, and
`mise run start|up|status|logs|down|tunnel|url|ci-image|token|remove-runners` are shortcuts for the
scripts and `docker compose` commands in `mise.toml`.

Within a minute the runners appear under the repository's Settings › Actions › Runners as
`<you>-<host>-1`, `-2`, and so on.

x70view jobs run in `localhost:5000/x70view-ci:1`, from each machine's own registry. If it's
missing, `start.sh` offers to put it there in one of these ways:

- **Build from GitHub.** It fetches `tools/ci/container` from `justjake/x70view` with your `gh`
  login. You don't need a checkout.
- **Build from a local checkout,** if `start.sh` finds one.
- **Use a published image** that you name.

You can do the same yourself:

```sh
scripts/ci-image.sh --github            # or: scripts/ci-image.sh ~/src/x70view   or: --from IMAGE
scripts/ci-image.sh --check && echo present
```

The image has to be in the registry before the first job, and again after it changes.

## Settings (`.env`)

| Setting | Default | What it does |
|---|---|---|
| `RUNNER_URL` | `https://github.com/justjake/x70view` | Repository or organization the runners join |
| `RUNNERS` | `auto` | Runners on this machine. `auto` is one per `RUNNER_MEM_GB` (5) of memory, per `RUNNER_CPUS` (2) CPUs and per `RUNNER_DISK_GB` (25) of free disk, whichever is fewest, up to `RUNNERS_MAX` (12). Or a number |
| `CI_MEMORY_LIMIT` / `CI_CPUS` | memory − 2 GB (from `start.sh`) / no cap | Docker limits on the dind service, which every job runs in. Jobs that go over are OOM-killed inside it, so the machine itself stays up without earlyoom |
| `RUNNER_NAME_PREFIX` | `<user>-<host>` | Runner names are `<prefix>-N` |
| `RUNNER_LABELS` | `ci-build,ci-memory-build,<prefix>` | x70view sends heavy jobs to `ci-build` + `ci-memory-build` (its `CI_LINUX_RUNNER` variable) and short control jobs to `ci-control`. The `<prefix>` label makes the machine a donor once a maintainer adds it to `CI_DONOR_LABELS`; a small run then stays on one machine and its cache |
| `RUNNER_TOKEN` / `GITHUB_PAT` | | Registration: a one-hour token, or a PAT with repo admin so runners can re-register themselves |
| `CACHE_PATH` | `/srv/x70view-ci-cache` | Where jobs see the shared cache volume |
| `GATE_*` | 4096 MB, 20 GB, 45 s, 300 s | Soft gate. A job starts when that much memory and disk are free and no other job started in the last 45 s. It waits at most 300 s |
| `COMPOSE_PROFILES` | empty | `ui`, `ui,tunnel` or `ui,tunnel-named` |
| `DASH_PASSWORD` | generated by `start.sh` | HTTP basic auth for the dashboard. Set one before you open a tunnel |
| `DASH_PUBLIC` | `0` | `1` lets anyone read the dashboard without the password |
| `TUNNEL_TOKEN` | | Named Cloudflare tunnel (profile `tunnel-named`). Point its hostname at `http://dashboard:3000` |

Secrets in `.env` (`GITHUB_PAT`, `RUNNER_TOKEN`, `DASH_PASSWORD`, `TUNNEL_TOKEN`) are removed from
the environment before each runner starts. Workflow steps never see them.

## Dashboard and public URL

```sh
mise run ui        # http://localhost:3000  (user admin, password from .env)
mise run tunnel    # same, plus a public https://*.trycloudflare.com URL; prints it
mise run url       # print the URL again
```

The quick-tunnel URL changes whenever the `tunnel` container is recreated. For a fixed hostname,
create a Cloudflare tunnel, set `TUNNEL_TOKEN` and use `COMPOSE_PROFILES=ui,tunnel-named`.
`dashboard/cloudflare-worker/` is the Worker that serves the original dashboard at
ci.immanuellam.dev through Workers VPC. It's an example; you don't need it.

## Day to day

```sh
mise run status          # containers + recent runner log
mise run logs            # follow the runner log
mise run down            # stop; runners stay registered
mise run remove-runners  # unregister from GitHub, then stop
docker compose down -v   # also delete volumes (workspaces, cache, job images)
```

`RUNNERS=auto` re-counts every time the runners container starts, so after adding memory or giving
Docker Desktop more, run `docker compose restart runners`. To pin a count, set a number and run
`mise run up`. Runners above the new count stay registered
but offline. Remove them in GitHub or with `mise run remove-runners`.

## Check an install

`.github/workflows/selftest.yml` runs a host job and a container job against your runners. The
container job pulls from the registry, checks out the repo and writes to the cache. To use it,
register runners against this repository with
`RUNNER_URL=https://github.com/openfugaku/ci-runners` and `RUNNER_LABELS=ci-runners-selftest`. Then
run `mise run ci-image -- --from ubuntu:24.04` and start the workflow from the Actions tab or with
`gh workflow run selftest.yml`.

## Notes

- **macOS / Windows:** Docker Desktop's VM limits what the runners get. Raise its memory and disk in
  Docker Desktop settings. On Apple silicon the runners are `ARM64`, and the x70view image is built
  multi-arch.
- **Disk:** job images, workspaces and the cache all live in Docker volumes. `docker system df -v`
  shows them.
- **Security:** dind is privileged, and jobs from the repository run with root inside it. Only point
  runners at repositories whose workflows you trust. x70view gates PR CI behind maintainer labels.
