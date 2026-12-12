#!/usr/bin/env bash
# The steps that run inside the corpus container, as the unprivileged `node` user. host.sh
# starts one container per step, with the network on only for `clone`, `install`, `record`
# and `full-install`. Mounts: this directory read-only at /pkg/validation/corpus (with
# scripts/release-age.mjs beside it), the app's named volume at /work, the results volume
# at /out, and, for the steps that use one, a packed vitest-native read-only at
# /vn/vitest-native.tgz.
#
#   container.sh probe                  resolver, a registry lookup, metadata endpoints
#   container.sh clone                  the app at its pinned commit, into /work/app
#   container.sh install                the committed reference install, frozen
#   container.sh record                 the app's own install plus the add: a new reference
#   container.sh full-install           install, then add the tarball itself (network on)
#   container.sh wire                   the wiring that needs no install (network off)
#   container.sh swap                   the tarball's dist and manifest over the reference
#   container.sh compare <name>         compare, its exit code and .snap counts to /out
#   container.sh du <name>              node_modules sizes, to /out
#   container.sh plant                  the copy-out faults (FAULT=symlink|oversize)
set -euo pipefail

CORPUS=/pkg/validation/corpus
APP_DIR="$CORPUS/${APP:?}"
VN=/vn/vitest-native.tgz
die() { echo "container.sh: $*" >&2; exit 1; }
field() { node -p "require('$APP_DIR/app.json')$1"; }
pnpm_install() { pnpm install --frozen-lockfile --config.minimum-release-age="${npm_config_minimum_release_age:?}" "$@"; }

# The package manager the image installed must be the one the app's package.json pins.
check_package_manager() {
  local pinned
  pinned="$(node -p 'const p = require("/work/app/package.json"); (p.devEngines?.packageManager ?? {}).version ?? (p.packageManager ?? "").split("@")[1] ?? ""')"
  [ "$pinned" = "$(field .packageManager.version)" ] || die "the app pins pnpm '$pinned', app.json $(field .packageManager.version)"
  [ "$(pnpm --version)" = "$pinned" ] || die "the image has pnpm $(pnpm --version), the app pins $pinned"
}

# Every package the lockfile resolves is past the release-age floor, before it is installed.
check_ages() {
  node "$CORPUS/lockfile-ages.mjs" /work/app/pnpm-lock.yaml \
    "/work/app/$(field .exemptions.file)" "$(field .exemptions.key)"
}

cmd="${1:-}"; shift || true
case "$cmd" in
  probe)
    echo "## /etc/resolv.conf"; cat /etc/resolv.conf
    echo "## registry.npmjs.org"; getent hosts registry.npmjs.org || die "the registry name does not resolve"
    status=0
    for target in 169.254.169.254:80 168.63.129.16:80 168.63.129.16:32526; do
      if timeout 5 bash -c "exec 3<>/dev/tcp/${target%:*}/${target#*:}" 2>/dev/null; then
        echo "REACHABLE $target"; status=1
      else
        echo "unreachable $target"
      fi
    done
    exit "$status"
    ;;

  clone)
    rm -rf /work/app && mkdir /work/app && cd /work/app
    git init -q && git remote add origin "$(field .repository)"
    git fetch -q --depth 1 origin "$(field .commit)" && git checkout -q FETCH_HEAD
    [ "$(git rev-parse HEAD)" = "$(field .commit)" ] || die "fetched $(git rev-parse HEAD)"
    echo "app $APP at $(git rev-parse HEAD)"
    ;;

  install)
    cd /work/app
    [ -f "$APP_DIR/reference-pnpm-lock.yaml" ] || die "no committed reference lockfile: dispatch mode 'record' first"
    cp "$APP_DIR/reference-package.json" package.json
    cp "$APP_DIR/reference-pnpm-lock.yaml" pnpm-lock.yaml
    check_package_manager
    check_ages
    pnpm_install
    mkdir -p /out/install && cp pnpm-lock.yaml /out/install/pnpm-lock.yaml
    ;;

  record)
    # A new reference: the app's own frozen install, then the add with the last release
    # from npm, at the version and integrity app.json pins. The result is checked for that
    # integrity and for the age floor, and copied out for review.
    cd /work/app
    check_package_manager
    check_ages
    pnpm_install
    version="$(field .reference.version)"
    # shellcheck disable=SC2046
    pnpm add --save-dev --save-exact --config.minimum-release-age="$npm_config_minimum_release_age" \
      $(node -p "require('$APP_DIR/app.json').add.join(' ')") "vitest-native@$version"
    grep -qF "integrity: $(field .reference.integrity)" pnpm-lock.yaml \
      || die "the lockfile does not record vitest-native@$version at app.json's integrity"
    check_ages
    mkdir -p /out/reference
    cp package.json /out/reference/reference-package.json
    cp pnpm-lock.yaml /out/reference/reference-pnpm-lock.yaml
    ;;

  full-install)
    # The same tarball as `swap`, installed by the package manager: its dependencies
    # resolved for it, not kept from the reference.
    bash "$0" install
    cd /work/app
    pnpm add --save-dev --config.minimum-release-age="$npm_config_minimum_release_age" "vitest-native@file:$VN"
    ;;

  wire)
    # Bluesky's tests import its compiled messages. The image sets CI=1, so its
    # postinstall skips `intl:compile`; its own lingui CLI compiles them, offline.
    cd /work/app
    node_modules/.bin/lingui compile
    cp "$APP_DIR/vitest.config.mts" vitest.config.mts
    ;;

  swap)
    # Network off. The tarball's dist and package.json replace the reference's, and its
    # installed dependencies stay, so the tarball must declare the same ones.
    cd /work/app
    vn="$(realpath node_modules/vitest-native)"
    tmp="$(mktemp -d)"; tar -xzf "$VN" -C "$tmp"
    # Exit 3 means only "other dependencies" to host.sh; any other failure is named here.
    rc=0
    node "$CORPUS/corpus.mjs" same-deps "$vn/package.json" "$tmp/package/package.json" || rc=$?
    [ "$rc" != 3 ] || exit 3
    [ "$rc" = 0 ] || die "corpus.mjs same-deps failed (exit $rc)"
    rm -rf "${vn:?}/dist" && cp -R "$tmp/package/dist" "$vn/dist" && cp "$tmp/package/package.json" "$vn/package.json"
    rm -rf node_modules/.cache/vitest-native node_modules/.vite
    echo "swapped to vitest-native $(node -p "require('$vn/package.json').version")"
    ;;

  compare)
    name="${1:?usage: container.sh compare <name>}"
    cd /work/app
    # NUL-separated, because git quotes a path with unusual characters ("a b.snap").
    snaps() { git status --porcelain -z | grep -zc '\.snap$' || true; }
    extra=()
    if [ "${FAULT:-none}" = exit-2 ]; then extra=(--vitest-config injected-missing.config.mts); fi
    snaps > "/out/$name.snaps-before"
    fault=
    if [ "${FAULT:-none}" = snap ]; then
      # A .snap touched while compare runs, after the count before it.
      file="$(git ls-files '*.snap' | head -1)"
      [ -n "$file" ] || die "FAULT=snap: the app has no committed .snap file"
      (sleep 5; echo "// injected" >> "$file") &
      fault=$!
    fi
    set +e
    node node_modules/vitest-native/dist/cli.mjs compare --root /work/app \
      --json "/out/$name.json" --timeout 1200 "${extra[@]}" > "/out/$name.log" 2>&1
    echo "$?" > "/out/$name.exit"
    set -e
    if [ -n "$fault" ]; then wait "$fault"; fi
    snaps > "/out/$name.snaps-after"
    tail -n 30 "/out/$name.log"
    ;;

  du)
    name="${1:?usage: container.sh du <name>}"
    cd /work/app
    find . -name node_modules -type d -prune -print0 | xargs -0 du -sk | sort -rn > "/out/$name.du"
    head -n 20 "/out/$name.du"
    ;;

  plant)
    case "${FAULT:-none}" in
      symlink) ln -s /etc/passwd /out/planted-link ;;
      oversize) truncate -s "$(( $(field .limits.bytes) + 1 ))" /out/oversize.bin ;;
      *) die "plant: FAULT is '${FAULT:-none}'" ;;
    esac
    ;;

  *) sed -n '2,20p' "$0"; exit 2 ;;
esac
