# The worker image: apps/worker, which fills employers' forms in Chromium on virtual screens, as a non-root user
# (docs/adr/0062-live-filling.md). The Chromium is the one that belongs to the playwright-core version apps/worker
# names, installed here and not at start. The base image is pinned by digest. Build from the repo root:
# docker build -f deploy/worker.Dockerfile --build-arg COMMIT=<sha> .

ARG NODE_IMAGE=node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202

FROM ${NODE_IMAGE}
ARG COMMIT=unknown
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN apt-get update \
    && apt-get install -y --no-install-recommends xvfb \
    && npx --yes playwright-core@1.66.1 install --with-deps chromium \
    && chmod -R a+rX /opt/ms-playwright \
    && rm -rf /var/lib/apt/lists/* /root/.npm \
    && groupadd --system --gid 999 axoflow \
    && useradd --system --uid 999 --gid axoflow --no-create-home --shell /usr/sbin/nologin axoflow
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/dashboard/package.json ./apps/dashboard/package.json
COPY apps/worker/package.json ./apps/worker/package.json
COPY packages/api/package.json ./packages/api/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/pipeline/package.json ./packages/pipeline/package.json
RUN npm ci --ignore-scripts --omit=dev --workspace=@axoflow/worker \
    && rm -rf /root/.npm
COPY apps/worker/src ./apps/worker/src
LABEL org.opencontainers.image.revision="${COMMIT}" \
      org.opencontainers.image.title="axoflow-worker"
USER axoflow
CMD ["node", "apps/worker/src/main.ts"]
