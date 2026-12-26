import { prisma } from '../src/db.js';
import { savePlatformAdmin } from './platform-admin.js';

// For the online database, where you want your own login but not the demo shop.
savePlatformAdmin()
  .catch((err: Error) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
