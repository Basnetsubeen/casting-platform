FROM node:22-bookworm-slim AS build
WORKDIR /sim
COPY network-config-service/src/kept.ts network-config-service/src/kept.ts
COPY iptv-hls/ hls/
COPY iptv-probe/ probe/
COPY headend-service/ headend/
RUN for service in hls probe headend; do (cd "$service" && npm ci && npm run build && npm prune --omit=dev) || exit 1; done

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends dvblast ffmpeg fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
WORKDIR /sim
COPY --from=build /sim/ ./
COPY deployment/iptv-local/*.mjs ./
CMD ["node","run.mjs"]
