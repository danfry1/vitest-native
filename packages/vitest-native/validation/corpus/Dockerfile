# The corpus image: Node 24 and bun, no credentials, run as the unprivileged `node` user.
# corpus.yml builds it on the runner for each run (host.sh image); it is never pushed.
#
# The base image is pinned by its linux/amd64 digest, so a re-tagged image cannot be
# swapped in under the same name.
ARG NODE_DIGEST=sha256:cad9fdc84bf7bd827819f1f86f2b34290cf5e90abbedac56a157340c6f966d46
FROM node:24-bookworm@${NODE_DIGEST}

# bun from the official release zip, pinned by version and sha256 (the release's
# bun-linux-x64.zip asset), instead of a piped install script.
ARG BUN_VERSION=1.3.14
ARG BUN_SHA256=951ee2aee855f08595aeec6225226a298d3fea83a3dcd6465c09cbccdf7e848f
RUN set -eux; \
    curl -fsSLo /tmp/bun.zip "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/bun-linux-x64.zip"; \
    echo "${BUN_SHA256}  /tmp/bun.zip" | sha256sum -c -; \
    cd /tmp && unzip -q bun.zip && install -m 0755 bun-linux-x64/bun /usr/local/bin/bun; \
    rm -rf /tmp/bun.zip /tmp/bun-linux-x64; \
    bun --version | grep -qx "${BUN_VERSION}"

# The app's package manager, at the version its package.json pins, installed directly
# with npm (no Corepack). host.sh passes the version and the npm integrity from the app's
# app.json. The tarball is checked against that integrity before npm installs it, so what
# runs is exactly what was pinned; pnpm has no dependencies of its own.
ARG PNPM_VERSION
ARG PNPM_INTEGRITY
RUN set -eux; \
    test -n "${PNPM_VERSION}" && test -n "${PNPM_INTEGRITY}"; \
    cd /tmp && npm pack --silent "pnpm@${PNPM_VERSION}" >/dev/null; \
    test "sha512-$(openssl dgst -sha512 -binary "pnpm-${PNPM_VERSION}.tgz" | base64 -w0)" = "${PNPM_INTEGRITY}"; \
    npm install --global --ignore-scripts "/tmp/pnpm-${PNPM_VERSION}.tgz"; \
    rm "/tmp/pnpm-${PNPM_VERSION}.tgz"; \
    pnpm --version | grep -qx "${PNPM_VERSION}"

# The repository's release-age floor (scripts/release-age.mjs), passed in by host.sh:
#   bun:  minimumReleaseAge in seconds, in ~/.bunfig.toml.
#   pnpm: --config.minimum-release-age on each install (container.sh), from
#         npm_config_minimum_release_age; npm: npm_config_before. host.sh sets both per run.
ARG BUN_MIN_AGE_SECONDS
RUN test -n "${BUN_MIN_AGE_SECONDS}" && mkdir -p /work /out && chown node:node /work /out

USER node
WORKDIR /home/node
RUN printf '[install]\nminimumReleaseAge = %s\n' "${BUN_MIN_AGE_SECONDS}" > /home/node/.bunfig.toml

# No secrets are baked in: no ~/.ssh, no git credentials, no npm token. git never prompts,
# so a private URL fails instead of waiting for input.
ENV GIT_TERMINAL_PROMPT=0 \
    CI=1
