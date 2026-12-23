FROM node:22-alpine
WORKDIR /app

COPY package.json ./
RUN npm install

COPY app ./app
COPY tsconfig.json ./
COPY next.config.js client-address.cjs ./
ENV NODE_OPTIONS="--require /app/client-address.cjs"

EXPOSE 3000
CMD ["npm", "run", "dev"]
