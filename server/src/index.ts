import { env } from "./config/env.js";
import { app } from "./app.js";
import { ensureCitiesSeeded } from "./lib/ensure-cities.js";
import { prisma } from "./lib/prisma.js";
import { connectRedis, disconnectRedis } from "./lib/redis.js";
import { createHttpServer, setupSocketServer } from "./lib/socket.js";

const server = createHttpServer(app);
const io = setupSocketServer(server);

async function shutdown(signal: string) {
  console.log(`Received ${signal}. Shutting down FlatBuddy API...`);
  io.close();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  await Promise.allSettled([disconnectRedis(), prisma.$disconnect()]);
  process.exit(0);
}

process.once("SIGTERM", () => {
  void shutdown("SIGTERM");
});
process.once("SIGINT", () => {
  void shutdown("SIGINT");
});

try {
  await connectRedis();
  await ensureCitiesSeeded();

  server.listen(env.PORT, env.HOST, () => {
    console.log(`FlatBuddy API running on http://${env.HOST}:${env.PORT}`);
  });
} catch (error) {
  console.error("Unable to start FlatBuddy API.", error);
  await Promise.allSettled([disconnectRedis(), prisma.$disconnect()]);
  process.exit(1);
}
