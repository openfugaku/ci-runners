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

You need Docker with Compose v2.24 or later. [mise](https://mise.jdx.dev) is optional: it installs
`gh`, `node` and `jq` and gives you the `mise run …` shortcuts. Without mise, run the script or
`docker compose` command each task calls (see `mise.toml`).

```sh
git clone https://github.com/openfugaku/ci-runners && cd ci-runners
mise install            # optional: gh, node, jq
mise run setup          # writes .env: runner names, dashboard password, how many runners fit
mise run token          # one-hour registration token via your gh login (needs repo admin)
mise run ci-image -- ~/src/x70view   # build the job image into the runners' registry
mise run up             # start
```

Within a minute the runners appear under the repository's Settings › Actions › Runners as
`<you>-<host>-1`, `-2`, and so on.

To get the job image, choose one:

- Build it from an x70view checkout: `mise run ci-image -- PATH`. This builds
  `tools/ci/container/Dockerfile`.
- Copy a published image: `mise run ci-image -- --from ghcr.io/…/x70view-ci:TAG`.

The image has to be in the registry before the first job, and again after it changes.

## Settings (`.env`)

| Setting | Default | What it does |
|---|---|---|
| `RUNNER_URL` | `https://github.com/justjake/x70view` | Repository or organization the runners join |
| `RUNNERS` | `1` | Runners on this machine. A full x70view test shard wants about 4.5 GB RAM and 24 GB disk |
| `RUNNER_NAME_PREFIX` | `<user>-<host>` | Runner names are `<prefix>-N` |
| `RUNNER_LABELS` | `ci-build` | x70view sends heavy jobs to `ci-build` and short control jobs to `ci-control` |
| `RUNNER_TOKEN` / `GITHUB_PAT` | | Registration: a one-hour token, or a PAT with repo admin so runners can re-register themselves |
| `CACHE_PATH` | `/srv/x70view-ci-cache` | Where jobs see the shared cache volume |
| `GATE_*` | 4096 MB, 20 GB, 45 s, 300 s | Soft gate. A job starts when that much memory and disk are free and no other job started in the last 45 s. It waits at most 300 s |
| `COMPOSE_PROFILES` | empty | `ui`, `ui,tunnel` or `ui,tunnel-named` |
| `DASH_PASSWORD` | generated | HTTP basic auth for the dashboard. Set one before you open a tunnel |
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

To change `RUNNERS`, edit `.env` and run `mise run up`. Runners above the new count stay registered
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
