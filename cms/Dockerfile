FROM node:22-alpine AS base
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY app ./app
COPY tsconfig.json ./
COPY next.config.js client-address.cjs ./
ENV NODE_OPTIONS="--require /app/client-address.cjs"

EXPOSE 3000
FROM base AS fleet
# Next compiles the redirect and API proxy destination into its route manifest.
ENV BACKEND_URL=http://fleet-api:4000 FLEET_CONSOLE=1 NEXT_TELEMETRY_DISABLED=1
RUN npm run build
CMD ["node", "node_modules/next/dist/bin/next", "start"]

FROM base AS development
CMD ["npm", "run", "dev"]
