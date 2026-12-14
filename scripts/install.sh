#!/usr/bin/env bash
# Optional shortcut for the first start. It does what the README says:
#   cp .env.example .env  (only if .env doesn't exist yet)  →  docker compose up -d
# (builds locally, or pulls OMNICORE_IMAGE when that is set in .env)
# then waits until the app answers and tells you where the web password is.
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

# Self-hosted build: skip Buildx's default provenance attestation. It adds a
# "resolving provenance for metadata file" step that can grind for minutes on
# slow disks and buys nothing for a locally-built, never-pushed image.
# Override with BUILDX_NO_DEFAULT_ATTESTATIONS=0 if you want attestations.
: "${BUILDX_NO_DEFAULT_ATTESTATIONS:=1}"
export BUILDX_NO_DEFAULT_ATTESTATIONS

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[33m!!\033[0m %s\n' "$*" >&2; }
die() { printf '\033[31mxx\033[0m %s\n' "$*" >&2; exit 1; }

command -v curl >/dev/null || die "curl is required (sudo apt install -y curl)"
command -v docker >/dev/null || die "Docker is required: curl -fsSL https://get.docker.com | sudo sh"
docker compose version >/dev/null 2>&1 || die "the Docker Compose plugin is required (docker compose version)"
docker info >/dev/null 2>&1 || die "cannot talk to the Docker daemon — is it running, and is your user in the docker group? (sudo usermod -aG docker \$USER, then log out/in)"

# Read one KEY=value from .env (last wins; quotes and trailing comments stripped).
envval() {
  [[ -f .env ]] || return 0
  grep -E "^$1=" .env | tail -1 | cut -d= -f2- | sed -e 's/[[:space:]]#.*$//' -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'\$//" -e 's/[[:space:]]*$//' || true
}

if [[ ! -f .env ]]; then
  cp .env.example .env && chmod 600 .env
  say "created .env from .env.example — edit it any time, then run: docker compose up -d"
fi

port="$(envval PORT)"; port="${port:-3000}"
[[ "$port" =~ ^[0-9]+$ ]] || die "PORT in .env is not a number: '$port'"
listen="$(envval LISTEN)"; listen="${listen:-127.0.0.1}"

# Port conflict check (skip when our own container already holds it).
if ! docker compose ps --status running -q omnicore-app 2>/dev/null | grep -q .; then
  if (exec 3<>"/dev/tcp/127.0.0.1/${port}") 2>/dev/null; then
    exec 3>&- 3<&- || true
    die "port ${port} is already in use on this machine — set a free PORT in .env, or stop what is using it"
  fi
fi

# Tunnel profiles need TRUST_PROXY=true for correct client IPs; direct LAN
# exposure must not have it (spoofable forwarded-IP headers).
profiles="$(envval COMPOSE_PROFILES)"
trust_proxy="$(envval TRUST_PROXY)"
if [[ ",$profiles," == *",tunnel,"* || ",$profiles," == *",quicktunnel,"* ]]; then
  [[ "$trust_proxy" == "true" ]] || warn "tunnel profile is on but TRUST_PROXY is not true in .env — client IPs (auth throttling) will all look like the tunnel. Add TRUST_PROXY=true."
elif [[ "$trust_proxy" == "true" && "$listen" == "0.0.0.0" ]]; then
  warn "TRUST_PROXY=true with LISTEN=0.0.0.0: direct clients can spoof forwarded-IP headers. Only do this behind a proxy you control."
fi

image="$(envval OMNICORE_IMAGE)"
if [[ -n "$image" ]]; then
  say "starting from prebuilt image ${image} (pull, no local build)"
  docker compose pull omnicore-app
  docker compose up -d --no-build
else
  say "starting (the first build takes a few minutes)"
  GIT_SHA="$(git rev-parse HEAD 2>/dev/null || echo unknown)" BUILT_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)" docker compose up -d --build
fi

for _ in $(seq 90); do
  if curl -fsS --max-time 3 "http://127.0.0.1:${port}/health" >/dev/null 2>&1; then
    say "running at http://127.0.0.1:${port}"
    [[ "$listen" == "0.0.0.0" ]] && echo "    also on your network: http://<server-ip>:${port} (plain http, trusted network only)"
    if [[ -n "$(envval API_TOKEN)" ]]; then echo "    password: API_TOKEN in .env"; else echo "    password: cat data/api-token"; fi
    exit 0
  fi
  sleep 2
done
die "the app didn't answer — check: docker compose logs omnicore-app"
