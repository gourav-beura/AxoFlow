# The dev backend image: the tools server (apps/backend) on a small Debian base, as a non-root user. Both base images
# are pinned by digest. Build from the repo root: docker build -f deploy/backend.Dockerfile --build-arg COMMIT=<sha> .
# See docs/adr/0040-backend-on-cephi-server.md.

ARG RUST_IMAGE=rust:1.100-bookworm@sha256:ee8a3230f0354f37138a93947f3e75893448215e160623e125340aa2da114b1d
ARG RUNTIME_IMAGE=debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c

FROM ${RUST_IMAGE} AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY packages ./packages
COPY apps ./apps
RUN cargo build --release --locked -p axoflow-backend \
    && install -D -m 0755 target/release/axoflow-backend /out/axoflow-backend

FROM ${RUNTIME_IMAGE}
ARG COMMIT=unknown
# curl is for the deploy's check, run inside this container. Nothing else is installed.
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system axoflow \
    && useradd --system --gid axoflow --no-create-home --shell /usr/sbin/nologin axoflow
COPY --from=build /out/axoflow-backend /usr/local/bin/axoflow-backend
LABEL org.opencontainers.image.revision="${COMMIT}" \
      org.opencontainers.image.title="axoflow-backend"
USER axoflow
ENTRYPOINT ["/usr/local/bin/axoflow-backend"]
CMD ["serve"]
