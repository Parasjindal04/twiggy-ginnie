import dotenv from 'dotenv';
import { resolve } from 'node:path';
import { z } from 'zod';

// Load repo-root .env regardless of cwd (without overwriting existing env vars).
dotenv.config({ path: resolve(import.meta.dirname, '../../../.env') });

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  JWT_SECRET: z.string().min(8, 'JWT_SECRET must be at least 8 characters').default('dev-only-secret-change-me'),
  LLM_API_KEY: z.string().optional(),
  GROQ_API_KEY: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional(),
  LLM_PROVIDER: z.enum(['groq', 'gemini']).optional(),
  LLM_MODEL: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-2.5-flash'),
  GROQ_MODEL: z.string().default('qwen/qwen3.8-27b'),
  API_URL: z.string().url().default('http://localhost:4000'),
  MCP_URL: z.string().url().default('http://localhost:4000/mcp'),
  PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  ORDER_STEP_MS: z.coerce.number().int().min(1000).default(6000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  const fields = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
  throw new Error(`Invalid environment configuration: ${fields}`);
}

const llmApiKey =
  parsed.data.LLM_API_KEY ??
  parsed.data.GROQ_API_KEY ??
  parsed.data.GEMINI_API_KEY ??
  parsed.data.GOOGLE_GENERATIVE_AI_API_KEY ??
  '';

const inferredProvider: 'groq' | 'gemini' =
  parsed.data.LLM_PROVIDER ??
  (parsed.data.GROQ_API_KEY || llmApiKey.startsWith('gsk_') ? 'groq' : 'gemini');

const llmModel =
  parsed.data.LLM_MODEL ??
  (inferredProvider === 'groq' ? parsed.data.GROQ_MODEL : parsed.data.GEMINI_MODEL);

export const config = {
  databaseUrl: parsed.data.DATABASE_URL,
  jwtSecret: parsed.data.JWT_SECRET,
  llmProvider: inferredProvider,
  llmApiKey,
  llmModel,
  apiUrl: parsed.data.API_URL,
  mcpUrl: parsed.data.MCP_URL,
  port: parsed.data.PORT,
  corsOrigin: parsed.data.CORS_ORIGIN,
  orderStepMs: parsed.data.ORDER_STEP_MS,
  nodeEnv: parsed.data.NODE_ENV,
} as const;
