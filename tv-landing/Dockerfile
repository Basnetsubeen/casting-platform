# Builds on the host's own platform: the output is static files, and esbuild crashes under amd64 emulation on Apple Silicon.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html vite.config.ts ./
COPY src ./src
COPY public ./public
RUN npm run build

# Static bundle only: no dev server, so import.meta.env.DEV is false for guests.
FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
# Static assets must be readable by the nginx worker even with a restrictive build umask.
RUN chmod -R a+rX /usr/share/nginx/html

EXPOSE 5173
