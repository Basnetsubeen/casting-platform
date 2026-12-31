FROM node:22-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends openssl
WORKDIR /sim
COPY network-config-service/src/kept.ts network-config-service/src/kept.ts
COPY shared-local/runner.ts shared-local/runner.ts
COPY device-manager/ device-manager/
COPY device-status/ device-status/
COPY portal-service/ portal-service/
COPY security-service/ security-service/
RUN for service in device-manager device-status portal-service security-service; do (cd "$service" && npm ci && npm run build && npm prune --omit=dev) & jobs="$jobs $!"; done; for job in $jobs; do wait "$job" || exit 1; done
# Pretend Chromecasts need a certificate, like real ones. It protects nothing.
RUN openssl req -x509 -newkey rsa:2048 -nodes -keyout cast.key -out cast.crt -days 3650 -subj /CN=simulated-chromecast

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends iproute2
WORKDIR /sim
COPY --from=build /sim/ ./
COPY deployment/appliance-local/*.mjs ./
HEALTHCHECK --interval=60s --start-period=30s --timeout=10s CMD ["node","check.mjs"]
CMD ["node","run.mjs"]
