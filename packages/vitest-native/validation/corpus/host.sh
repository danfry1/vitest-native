#!/usr/bin/env bash
# The runner side of corpus.yml: builds, the image, the firewall and every container.
# Only this repository's code runs here. The app is cloned, installed and tested inside
# containers (container.sh), each with the flags below; its files live in named volumes,
# never in the workspace, and come back only through `copy-out`, which reads them as data.
#
#   host.sh environment                 the runner: CPU, memory, swap, disk, resolvers, ports
#   host.sh build <name> <sha>          pack vitest-native at <sha> to $BUILDS/<name>.tgz
#   host.sh image                       build the corpus image
#   host.sh firewall                    drop container traffic to the cloud's link-local services
#   host.sh probe                       show them unreachable and a registry name resolving
#   host.sh install                     clone and install (or record, MODE=record)
#   host.sh wire                        the app's offline wiring
#   host.sh compare <name>              swap <name>.tgz in and run compare (baseline on a copy)
#   host.sh full-install                install the candidate tarball itself, then compare
#   host.sh plant                       the copy-out faults (FAULT=symlink|oversize)
#   host.sh copy-out <dest> <report>    the results volume, through corpus.mjs copy-out
#
# Environment: APP, MODE, FAULT, RUNNER_TEMP, and, for a command that starts a container,
# STEP_MINUTES (the step's timeout-minutes). Results go to $RUNNER_TEMP/corpus-report;
# a failed step adds a line to its infra.txt, which the judge reads.
set -eEuo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
PKG="$(cd "$HERE/../.." && pwd)"
APP="${APP:?}"
MODE="${MODE:-compare}"
FAULT="${FAULT:-none}"
REPORT="${RUNNER_TEMP:?}/corpus-report"
BUILDS="$RUNNER_TEMP/corpus-builds"
IMAGE=vn-corpus
APP_JSON="$HERE/$APP/app.json"
mkdir -p "$REPORT" "$BUILDS"
# Containers stop 2 minutes before the step's own timeout, so a stuck one ends here, with
# its output fenced and logged.
DEADLINE=$(( $(date +%s) + ${STEP_MINUTES:-0} * 60 - 120 ))

# Every container runs with these, whatever it runs.
FLAGS=(--init --user node --cap-drop ALL --security-opt no-new-privileges
  --pids-limit 4096 --memory 12g --memory-swap 12g)

cmd="${1:-}"; shift || true
infra() { echo "$*" >> "$REPORT/infra.txt"; echo "infra: $*" >&2; }
trap 'infra "host.sh $cmd: a command failed (line $LINENO)"' ERR

field() { node -p "require('$APP_JSON')$1"; }
# The repository's release-age floor (scripts/release-age.mjs): npm_config_before,
# npm_config_minimum_release_age or BUN_RELEASE_AGE_SECONDS.
release_age() {
  node -e "import('$PKG/scripts/release-age.mjs').then((m) =>
    console.log({ ...m.releaseAgeEnv(), BUN_RELEASE_AGE_SECONDS: m.BUN_RELEASE_AGE_SECONDS }['$1']))"
}
timed() { # <label> <command...>: the command's wall time, measured here, to timings.txt
  local label="$1" start rc=0; shift
  start=$(date +%s)
  "$@" || rc=$?
  echo "$label $(( $(date +%s) - start ))s exit=$rc" | tee -a "$REPORT/timings.txt"
  return "$rc"
}

# run_in <net|nonet> [docker args...] -- <container.sh args...>
# The container's output, stderr included, goes to the log between ::stop-commands::
# markers, so nothing the app prints is read as a workflow command.
run_in() {
  local net="$1"; shift
  local extra=()
  while [ "$1" != "--" ]; do extra+=("$1"); shift; done; shift
  local args=(docker run --rm "${FLAGS[@]}"
    --env HOME=/home/node --env "APP=$APP" --env "FAULT=$FAULT"
    --env "npm_config_before=$(release_age npm_config_before)"
    --env "npm_config_minimum_release_age=$(release_age npm_config_minimum_release_age)"
    -v "$HERE:/pkg/validation/corpus:ro"
    -v "$PKG/scripts/release-age.mjs:/pkg/scripts/release-age.mjs:ro"
    -v vn-corpus-out:/out "${extra[@]}" -w /work)
  if [ "$net" = nonet ]; then args+=(--network none); fi
  local token rc=0 left
  left=$(( DEADLINE - $(date +%s) ))
  if [ "$left" -le 0 ]; then
    infra "no time left in the step for a container (STEP_MINUTES=${STEP_MINUTES:-unset})"
    return 1
  fi
  token="corpus-$(od -An -N8 -tx8 /dev/urandom | tr -d ' ')"
  echo "::stop-commands::$token"
  timeout -k 30 "$left" "${args[@]}" "$IMAGE" bash /pkg/validation/corpus/container.sh "$@" 2>&1 || rc=$?
  # On a line of its own, even when the container's last output has no newline.
  printf '\n::%s::\n' "$token"
  if [ "$rc" = 124 ]; then infra "container.sh $1 timed out after ${left}s, 2 minutes before its step's timeout"; fi
  return "$rc"
}

copy_out() { # <dest> <report.json>
  docker rm -f vn-corpus-reader >/dev/null 2>&1 || true
  docker create --name vn-corpus-reader -v vn-corpus-out:/out "$IMAGE" true >/dev/null
  local rc=0
  docker cp vn-corpus-reader:/out - | node "$HERE/corpus.mjs" copy-out "$1" "$APP_JSON" "$2" || rc=$?
  docker rm vn-corpus-reader >/dev/null
  return "$rc"
}

swap_and_compare() { # <name> <volume>
  local name="$1" volume="$2" rc=0
  run_in nonet -v "$volume:/work" -v "$BUILDS/$name.tgz:/vn/vitest-native.tgz:ro" -- swap || rc=$?
  if [ "$rc" = 3 ]; then
    infra "$name differs from the reference in dependencies, optionalDependencies, peerDependencies or peerDependenciesMeta: commit a new reference (mode record)"
    exit 1
  fi
  [ "$rc" = 0 ]
  timed "compare-$name" run_in nonet -v "$volume:/work" -- compare "$name"
}

case "$cmd" in
  environment)
    {
      echo "## runner"; echo "${ImageOS:-?} ${ImageVersion:-?}"; uname -a
      lscpu | grep -E '^(Model name|CPU\(s\)|Architecture):'; echo "nproc $(nproc)"
      grep -E '^(MemTotal|SwapTotal):' /proc/meminfo
      echo "## swap"; swapon --show || true; free -m
      echo "## disk"; df -h / "$RUNNER_TEMP"
      echo "## docker"; docker version --format 'server {{.Server.Version}}'
      docker info --format 'cgroup {{.CgroupVersion}} {{.CgroupDriver}}'
      echo "## resolvectl status"; resolvectl status || true
      echo "## host /etc/resolv.conf"; cat /etc/resolv.conf
      echo "## ss -ltn"; ss -ltn
    } > "$REPORT/host.txt" 2>&1
    cat "$REPORT/host.txt"
    ;;

  build)
    name="${1:?}"; sha="${2:?}"
    src="$RUNNER_TEMP/src-$name"
    git worktree add --detach "$src" "$sha"
    (cd "$src" && bun install --frozen-lockfile && bun run build)
    mkdir -p "$BUILDS/$name" # npm pack does not create its destination.
    (cd "$src/packages/vitest-native" && npm pack --ignore-scripts --pack-destination "$BUILDS/$name")
    mv "$BUILDS/$name"/*.tgz "$BUILDS/$name.tgz" && rmdir "$BUILDS/$name"
    echo "$name $sha $(sha256sum "$BUILDS/$name.tgz" | cut -d' ' -f1)" | tee -a "$REPORT/builds.txt"
    ;;

  image)
    context="$(mktemp -d)"
    docker build -t "$IMAGE" -f "$HERE/Dockerfile" \
      --build-arg "PNPM_VERSION=$(field .packageManager.version)" \
      --build-arg "PNPM_INTEGRITY=$(field .packageManager.integrity)" \
      --build-arg "BUN_MIN_AGE_SECONDS=$(release_age BUN_RELEASE_AGE_SECONDS)" "$context"
    docker image inspect "$IMAGE" --format 'image {{.Id}}' | tee -a "$REPORT/timings.txt"
    ;;

  firewall)
    # Docker hands a bridge container the host's upstream resolvers. When that is Azure's
    # 168.63.129.16, port 53 to it stays open; every other port there (the VM agent's
    # WireServer among them) and all of 169.254.0.0/16 (instance metadata) are dropped.
    docker run --rm "${FLAGS[@]}" "$IMAGE" cat /etc/resolv.conf > "$REPORT/container-resolv.conf"
    cat "$REPORT/container-resolv.conf"
    sudo iptables -I DOCKER-USER 1 -d 169.254.0.0/16 -j DROP
    sudo iptables -I DOCKER-USER 1 -d 168.63.129.16 -j DROP
    if grep -qE '^nameserver[[:space:]]+168\.63\.129\.16[[:space:]]*$' "$REPORT/container-resolv.conf"; then
      sudo iptables -I DOCKER-USER 1 -d 168.63.129.16 -p udp --dport 53 -j RETURN
      sudo iptables -I DOCKER-USER 1 -d 168.63.129.16 -p tcp --dport 53 -j RETURN
    fi
    sudo iptables -L DOCKER-USER -n -v --line-numbers | tee "$REPORT/firewall.txt"
    ;;

  probe)
    run_in net -- probe 2>&1 | tee "$REPORT/probe.txt"
    ;;

  install)
    docker volume create vn-corpus-app >/dev/null
    docker volume create vn-corpus-out >/dev/null
    timed clone run_in net -v vn-corpus-app:/work -- clone
    if [ "$MODE" = record ]; then
      timed record run_in net -v vn-corpus-app:/work -- record
      exit 0
    fi
    timed install run_in net -v vn-corpus-app:/work -- install
    copy_out "$REPORT/install-check" "$REPORT/install-check.json"
    if ! cmp "$HERE/$APP/reference-pnpm-lock.yaml" "$REPORT/install-check/install/pnpm-lock.yaml"; then
      infra "the frozen install changed the lockfile"
      exit 1
    fi
    echo "the lockfile is unchanged by the install"
    df -h / | tee -a "$REPORT/timings.txt"
    ;;

  wire)
    run_in nonet -v vn-corpus-app:/work -- wire
    run_in nonet -v vn-corpus-app:/work -- du install
    ;;

  compare)
    name="${1:?}"
    if [ "$name" = candidate ]; then
      swap_and_compare candidate vn-corpus-app
    else
      # Any other build runs on a copy, so the candidate still starts from the reference.
      docker volume create "vn-corpus-$name" >/dev/null
      docker run --rm "${FLAGS[@]}" --network none -v vn-corpus-app:/src:ro -v "vn-corpus-$name:/work" \
        "$IMAGE" cp -a /src/. /work/
      swap_and_compare "$name" "vn-corpus-$name"
      docker volume rm "vn-corpus-$name" >/dev/null
    fi
    ;;

  full-install)
    docker volume create vn-corpus-full >/dev/null
    tgz=(-v vn-corpus-full:/work -v "$BUILDS/candidate.tgz:/vn/vitest-native.tgz:ro")
    timed clone-full run_in net -v vn-corpus-full:/work -- clone
    timed full-install run_in net "${tgz[@]}" -- full-install
    run_in nonet -v vn-corpus-full:/work -- wire
    run_in nonet -v vn-corpus-full:/work -- du full-install
    timed compare-full-install run_in nonet -v vn-corpus-full:/work -- compare full-install
    df -h / | tee -a "$REPORT/timings.txt"
    ;;

  plant)
    run_in nonet -- plant
    ;;

  copy-out)
    copy_out "${1:?}" "${2:?}"
    ;;

  *) sed -n '2,24p' "$0"; exit 2 ;;
esac
