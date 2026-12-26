# The image `npm run check:remote` runs the whole check in, on cephi-server (docs/adr/0043-remote-check.md). Node, Rust
# with clippy and rustfmt, and the docker command with Compose (for `docker compose config` only: the container gets no
# Docker socket). Chromium and the virtual screen are for the worker's tests: the Chromium that belongs to the
# playwright-core version apps/worker names (scripts/test/ci-workflow.test.mjs compares the two). Every base image is
# pinned by digest. Nothing from the repo is copied in.
ARG RUST_IMAGE=rust:1.100-bookworm@sha256:ee8a3230f0354f37138a93947f3e75893448215e160623e125340aa2da114b1d
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
ARG DOCKER_IMAGE=docker:29-cli@sha256:cc8dfc3346c62e18fef4a763004e6a4a09edbe23c2796b5a531bc416fea27439

FROM ${NODE_IMAGE} AS node
FROM ${DOCKER_IMAGE} AS dockercli

FROM ${RUST_IMAGE}
RUN rustup component add clippy rustfmt
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=dockercli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN apt-get update \
    && apt-get install -y --no-install-recommends xvfb \
    && npx --yes playwright-core@1.66.1 install --with-deps chromium \
    && chmod -R a+rX /opt/ms-playwright \
    && rm -rf /var/lib/apt/lists/* /root/.npm
RUN useradd --create-home --uid 10001 check && mkdir /cache && chown check /cache
ENV CARGO_HOME=/cache/cargo CARGO_TARGET_DIR=/cache/target npm_config_cache=/cache/npm
USER check
