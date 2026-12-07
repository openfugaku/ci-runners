# GitHub Actions runners in one container. entrypoint.sh starts RUNNERS of them.
# Job containers (`container:` jobs) run on the dind service, not on this machine's Docker.
FROM ubuntu:24.04

ARG RUNNER_VERSION=2.338.2
ARG TARGETARCH

ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 LC_ALL=C.UTF-8

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl git git-lfs jq tini sudo unzip zstd rsync procps gnupg \
 && install -m 0755 -d /etc/apt/keyrings \
 && curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable" \
      > /etc/apt/sources.list.d/docker.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends docker-ce-cli docker-buildx-plugin \
 && rm -rf /var/lib/apt/lists/*

# The runner payload. entrypoint.sh copies it into /runners/actions-runner-N, so each runner keeps its
# registration, logs and workspace on the runners volume, at a path the dind daemon sees too.
RUN case "${TARGETARCH:-$(dpkg --print-architecture)}" in \
      amd64) arch=x64 ;; arm64) arch=arm64 ;; *) echo "unsupported arch" >&2; exit 1 ;; \
    esac \
 && mkdir -p /opt/actions-runner && cd /opt/actions-runner \
 && curl -fsSL "https://github.com/actions/runner/releases/download/v${RUNNER_VERSION}/actions-runner-linux-${arch}-${RUNNER_VERSION}.tar.gz" \
    | tar -xz \
 && ./bin/installdependencies.sh \
 && echo "${RUNNER_VERSION}" > /opt/actions-runner/.payload-version \
 && rm -rf /var/lib/apt/lists/*

COPY entrypoint.sh /usr/local/bin/ci-runners
COPY hooks/ /opt/hooks/
RUN chmod +x /usr/local/bin/ci-runners /opt/hooks/*.sh

# Job containers run as root and leave root-owned files in the workspace; running the runner as root
# (inside this container only) lets it clean them up.
ENV RUNNER_ALLOW_RUNASROOT=1 \
    ACTIONS_RUNNER_HOOK_JOB_STARTED=/opt/hooks/job-started.sh \
    ACTIONS_RUNNER_HOOK_JOB_COMPLETED=/opt/hooks/job-completed.sh

# tini passes SIGTERM to the entrypoint only; it stops the runners itself (see stop() there).
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/ci-runners"]
