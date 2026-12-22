import "dotenv/config";
import { buildApp } from "./app.js";

async function start() {
  const { app, config } = await buildApp();

  const shutdown = async (signal: string) => {
    app.log.info(`Received ${signal}, shutting down gracefully...`);
    await app.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ port: config.port, host: config.host });
  app.log.info(`Twiggy Commerce API listening on http://${config.host}:${config.port}`);
}

start().catch((err) => {
  console.error("Failed to start Twiggy Commerce API:", err);
  process.exit(1);
});
