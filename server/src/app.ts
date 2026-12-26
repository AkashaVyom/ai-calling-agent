import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { Alerts } from './alerts.js';
import { Team } from './attendance.js';
import { allowedOrigins, config } from './config.js';
import { prisma } from './db.js';
import { CallEngine, type EngineTimings } from './engine.js';
import { EmailChecks } from './emailCheck.js';
import { AppError } from './errors.js';
import { Jobs } from './jobs.js';
import { Live } from './live.js';
import { livekitMedia, type Media } from './livekit.js';
import { realOutside, type Outside } from './outside.js';
import { createReminders } from './reminders.js';
import { createAgentRouter } from './routes/agent.js';
import { createAuthRouter } from './routes/auth.js';
import { createCallsRouter, createPublicRouter } from './routes/calls.js';
import { createPlatformRouter } from './routes/platform.js';
import { createShopRouter } from './routes/shop.js';
import { createWorkRouter } from './routes/work.js';
import { registerSockets } from './sockets.js';

const defaultTimings: EngineTimings = {
  aiJoinMs: config.AI_JOIN_TIMEOUT_SEC * 1000,
  maxDurationSec: config.CALL_MAX_DURATION_SEC,
  graceMs: 10_000,
  monitorMs: 20_000,
  recoverMs: 10_000,
  pushMs: 5_000,
  pushAnswerMs: 10_000,
  aiLeaveMs: 12_000,
};

export function buildApp(options: { media?: Media; outside?: Outside; timings?: Partial<EngineTimings> } = {}) {
  const media = options.media ?? livekitMedia;
  const outside = options.outside ?? realOutside;
  const app = express();
  app.set('trust proxy', 1); // Render sits behind one proxy, so req.ip is the real visitor.
  app.disable('x-powered-by');
  const httpServer = createServer(app);
  const io = new Server(httpServer, { cors: { origin: allowedOrigins, methods: ['GET', 'POST'] }, maxHttpBufferSize: 20_000 });
  const live = new Live(io);
  const engine = new CallEngine(prisma, live, media, { ...defaultTimings, ...options.timings }, config.MAX_DAILY_CALLS, outside);
  const jobs = new Jobs();
  const alerts = new Alerts(live, outside, jobs);
  const emails = new EmailChecks(live, outside, alerts);
  const team = new Team(live, engine, jobs);
  engine.onEnded = (callId) => alerts.callEnded(callId);
  jobs.add('attendance', team.closeDue);
  jobs.add('reminders', createReminders(alerts));
  jobs.add('alerts', alerts.sendDue); // Last, so it also sends what the others just saved.
  const parts = { engine, live, media, outside, jobs, alerts, emails, team };
  registerSockets(live, engine, emails);

  app.use(cors({ origin: allowedOrigins }));
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(['/api/shop/products/import', '/api/shop/answers/import', '/api/shop/offers/import'], express.json({ limit: '2mb' }));
  app.use(express.json({ limit: '100kb' }));

  // Does not touch the database, so Neon can sleep.
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });
  app.use('/api/public', createPublicRouter(parts));
  app.use('/api/auth', createAuthRouter(engine, live));
  app.use('/api/calls', createCallsRouter(parts));
  app.use('/api/shop', createWorkRouter(parts));
  app.use('/api/shop', createShopRouter(parts));
  app.use('/api/platform', createPlatformRouter(live));
  app.use('/api/agent', createAgentRouter(parts));
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });

  // Only messages written for people leave the server. Everything else stays in the log.
  app.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err.status === 413) {
      res.status(413).json({ error: 'This file is too big.' });
      return;
    }
    if (err.status && err.status >= 400 && err.status < 500) {
      res.status(err.status).json({ error: 'Please check the details and try again.' });
      return;
    }
    console.error('[server error]', err);
    res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
  });

  return { app, httpServer, io, live, engine, jobs, alerts };
}

export interface Parts {
  engine: CallEngine;
  live: Live;
  media: Media;
  outside: Outside;
  jobs: Jobs;
  alerts: Alerts;
  emails: EmailChecks;
  team: Team;
}
