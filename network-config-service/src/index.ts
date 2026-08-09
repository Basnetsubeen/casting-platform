import { buildApp } from "./app.js";

const port = Number(process.env.NETWORK_CONFIG_PORT ?? 4200);
const host = process.env.NETWORK_CONFIG_HOST ?? "127.0.0.1";

const app = buildApp();

app.listen({ port, host }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
