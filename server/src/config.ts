import 'dotenv/config';
import { z } from 'zod';

const DEV_SECRET = 'dev-only-insecure-secret-change-me';

// An empty line in .env ("KEY=") means "not set".
const env = Object.fromEntries(Object.entries(process.env).filter(([, value]) => value !== ''));

const envSchema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  WEB_ORIGIN: z.string().min(1).default('http://localhost:5173'),
  SESSION_SECRET: z.string().min(16).default(DEV_SECRET),
  DATABASE_URL: z.string().min(1).optional(),
  LIVEKIT_URL: z.string().min(1).optional(),
  LIVEKIT_API_KEY: z.string().min(1).optional(),
  LIVEKIT_API_SECRET: z.string().min(1).optional(),
  AGENT_SHARED_SECRET: z.string().min(1).optional(),
  AGENT_NAME: z.string().min(1).default('shop-ai-assistant'),
  /** Longest call. Free plans are small, so 5 minutes is also the ceiling. */
  CALL_MAX_DURATION_SEC: z.coerce.number().int().min(30).max(300).default(300),
  /** LiveKit's free plan can need 10 to 20 extra seconds to wake the AI, so give it 30. */
  AI_JOIN_TIMEOUT_SEC: z.coerce.number().int().min(5).max(60).default(30),
  CALL_RATE_LIMIT_PER_10MIN: z.coerce.number().int().positive().default(10),
  /** Safety cap for all shops together. Each shop also has its own limit. */
  MAX_DAILY_CALLS: z.coerce.number().int().positive().default(100),
});

export const config = envSchema.parse(env);

if (config.NODE_ENV === 'production' && config.SESSION_SECRET === DEV_SECRET) {
  throw new Error('SESSION_SECRET is missing. Set a long random value before going online.');
}

export const allowedOrigins = config.WEB_ORIGIN.split(',')
  .map((origin) => origin.trim().replace(/\/$/, ''))
  .filter(Boolean);
