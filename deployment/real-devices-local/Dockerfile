FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY network-config-service/src/kept.ts network-config-service/src/kept.ts
COPY shared-local/runner.ts shared-local/runner.ts
COPY device-manager/ device-manager/
RUN cd device-manager && npm ci && npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends adb iputils-ping
# A copy has no extra privilege, which the container would refuse to start.
RUN cp /usr/bin/ping /usr/local/bin/ping
WORKDIR /app/device-manager
COPY --from=build /app/ /app/
CMD ["node","dist/index.js"]
