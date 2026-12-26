# The dev backend image: the tools server (apps/backend) and the built dashboard files, on a small Debian base, as a
# non-root user. The dashboard is built here with the Node image, so the page and the API come from one image and one
# login check (docs/adr/0041-dashboard-address-and-login.md). Every base image is pinned by digest. Build from the repo
# root: docker build -f deploy/backend.Dockerfile --build-arg COMMIT=<sha> .
# See docs/adr/0040-backend-on-cephi-server.md.

ARG RUST_IMAGE=rust:1.100-bookworm@sha256:ee8a3230f0354f37138a93947f3e75893448215e160623e125340aa2da114b1d
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
ARG RUNTIME_IMAGE=debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c

FROM ${RUST_IMAGE} AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY packages ./packages
COPY apps ./apps
RUN cargo build --release --locked -p axoflow-backend \
    && install -D -m 0755 target/release/axoflow-backend /out/axoflow-backend

# The dashboard's build needs the npm workspace: every workspace's manifest for `npm ci`, then the dashboard and the
# contract package it reads its samples from.
FROM ${NODE_IMAGE} AS web
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/dashboard/package.json ./apps/dashboard/package.json
COPY apps/worker/package.json ./apps/worker/package.json
COPY packages/api/package.json ./packages/api/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/pipeline/package.json ./packages/pipeline/package.json
RUN npm ci --ignore-scripts --workspace=@axoflow/dashboard
COPY apps/dashboard ./apps/dashboard
COPY packages/api ./packages/api
RUN npm run build --workspace=@axoflow/dashboard \
    && test -f apps/dashboard/dist/index.html

FROM ${RUNTIME_IMAGE}
ARG COMMIT=unknown
# curl is for the deploy's check, run inside this container. ca-certificates is how the server checks api.anthropic.com's
# certificate when it reads a résumé. Nothing else is installed.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system axoflow \
    && useradd --system --gid axoflow --no-create-home --shell /usr/sbin/nologin axoflow
COPY --from=build /out/axoflow-backend /usr/local/bin/axoflow-backend
COPY --from=web /src/apps/dashboard/dist /app/dashboard
LABEL org.opencontainers.image.revision="${COMMIT}" \
      org.opencontainers.image.title="axoflow-backend"
# The server reads the company boards three times a day (docs/adr/0051-job-ingest.md). A line in backend.env turns it
# off, because the env file wins over the image.
ENV AXOFLOW_PULL_JOBS=on
# The commit of this image, which each trace names (docs/adr/0056-trace-users-and-sessions.md). A rollback therefore
# reports the older image's own commit.
ENV AXOFLOW_RELEASE="${COMMIT}"
USER axoflow
ENTRYPOINT ["/usr/local/bin/axoflow-backend"]
CMD ["serve"]
