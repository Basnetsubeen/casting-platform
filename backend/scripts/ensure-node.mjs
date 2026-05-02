const major = Number(process.versions.node.split(".")[0]);
if (major < 20 || Number.isNaN(major)) {
  console.error(
    `[casting-backend] Node.js 20 or newer is required (current: ${process.version}).\n` +
      "Fastify 5 needs APIs such as diagnostics_channel.tracingChannel.\n" +
      "Install Node 22 LTS from https://nodejs.org/ or run: nvm install 22 && nvm use",
  );
  process.exit(1);
}
