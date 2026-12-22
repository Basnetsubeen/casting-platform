FROM node:24-bookworm-slim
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
# Apply pending migrations before serving; the appliance has no other step that does this.
CMD ["sh", "-c", "npx prisma migrate deploy && npm run dev"]
