import { buildApp } from './app.js';
import { startCleanup } from './cleanup.js';
import { config } from './config.js';
import { prisma } from './db.js';

const { httpServer, io, engine } = buildApp();

httpServer.listen(config.PORT, () => {
  console.log(`AI Calling Agent server is ready on port ${config.PORT}`);
  engine
    .recover()
    .then((count) => count > 0 && console.log(`Picked up ${count} call(s) that were open before the restart.`))
    .catch((err: Error) => console.error('Could not check open calls:', err.message));
  startCleanup();
});

// Render sends SIGTERM before each new version. Open calls stay in the database for the next start.
process.on('SIGTERM', () => {
  engine.stop();
  void io.close();
  void prisma.$disconnect().finally(() => process.exit(0));
});
