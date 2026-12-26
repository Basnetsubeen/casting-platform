FROM node:24-bookworm-slim AS base
WORKDIR /app

RUN apt-get update -y && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY prisma ./prisma
COPY scripts ./scripts
COPY data ./data
COPY src ./src
COPY tsconfig.json ./

RUN npx prisma generate
EXPOSE 4000

# The fleet should be able to start without a compiler or registry access.
FROM base AS fleet
RUN npm run build
CMD ["sh", "-c", "node node_modules/prisma/build/index.js migrate deploy && exec node dist/fleet/server.js"]

FROM base AS development
# Apply pending migrations before serving; the appliance has no other step that does this.
CMD ["sh", "-c", "npx prisma migrate deploy && npm run dev"]
