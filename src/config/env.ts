import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  // Set this to the public HTTPS URL when deployed behind a reverse proxy so
  // the agent can connect to the same authenticated Streamable HTTP MCP route.
  PUBLIC_BASE_URL: z.string().url().optional(),
  MONGODB_URI: z.string().min(1).default('mongodb://127.0.0.1:27017/twiggy_genie'),
  MONGODB_DB_NAME: z.string().min(1).default('twiggy_genie'),
  SESSION_SECRET: z.string().min(32),
  SESSION_TTL_SECONDS: z.coerce.number().int().positive().default(86400),
  CONFIRMATION_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  EVAL_TOKEN_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  CORS_ORIGIN: z.string().default('*'),
  LLM_PROVIDER: z.string().trim().min(1).default('openai-compatible'),
  LLM_MODEL: z.string().trim().min(1).default('gpt-4o-mini'),
  LLM_API_KEY: z.string().trim().optional(),
  // Prefer the explicit Gemini variable when present; LLM_API_KEY remains
  // supported for backwards compatibility with the original setup.
  GEMINI_API_KEY: z.string().trim().optional(),
  LLM_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().max(120_000).default(30_000),
  // Gemini is the primary provider, but a short bounded window is important
  // because the optional Groq fallback must still fit inside the UI timeout.
  GEMINI_TIMEOUT_MS: z.coerce.number().int().positive().max(120_000).default(8_000),
  GEMINI_FALLBACK_MODELS: z.string().default(''),
  GEMINI_FALLBACK_MODEL: z.string().trim().optional(),
  GEMINI_FALLBACK_MODEL_2: z.string().trim().optional(),
  GEMINI_FALLBACK_MODEL_3: z.string().trim().optional(),
  LLM_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().max(8_192).default(700),
  LLM_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  LLM_RETRY_BASE_MS: z.coerce.number().int().nonnegative().max(10_000).default(350),
  LLM_PRIMARY_COOLDOWN_MS: z.coerce.number().int().nonnegative().max(300_000).default(60_000),
  LLM_QUOTA_COOLDOWN_MS: z.coerce.number().int().positive().max(86_400_000).default(3_600_000),
  // Ordered provider:model entries used after the Gemini primary. Keep this
  // configurable so model IDs can change without changing agent logic.
  // Comma-separated provider:model entries. Keep this empty by default so a
  // removed or renamed model can never be selected implicitly.
  LLM_FALLBACK_CHAIN: z.string().default(''),
  GROQ_API_KEY: z.string().trim().optional(),
  GROQ_MODEL: z.string().trim().min(1).default('openai/gpt-oss-20b'),
  GROQ_FALLBACK_MODEL: z.string().trim().optional(),
  GROQ_FALLBACK_MODEL_2: z.string().trim().optional(),
  GROQ_FALLBACK_MODELS: z.string().default(''),
  GROQ_BASE_URL: z.string().url().default('https://api.groq.com/openai/v1'),
  // Groq tool-calling responses can take longer than plain chat responses.
  // Keep this independent from Gemini while staying within the 45s frontend budget.
  GROQ_TIMEOUT_MS: z.coerce.number().int().positive().max(120_000).default(30_000),
  // OpenRouter is opt-in: without both a key and a model it is never added to
  // the fallback chain, so the application cannot silently select a paid model.
  OPENROUTER_API_KEY: z.string().trim().optional(),
  // Accept the spelling commonly used in existing local .env files.
  OPEN_ROUTER_API_KEY: z.string().trim().optional(),
  OPENROUTER_BASE_URL: z.string().url().default('https://openrouter.ai/api/v1'),
  OPENROUTER_MODEL: z.string().trim().optional(),
  OPENROUTER_FALLBACK_MODELS: z.string().default(''),
  OPENROUTER_FALLBACK_MODEL: z.string().trim().optional(),
  OPENROUTER_FALLBACK_MODEL_2: z.string().trim().optional(),
  OPENROUTER_FALLBACK_MODEL_3: z.string().trim().optional(),
  OPENROUTER_TIMEOUT_MS: z.coerce.number().int().positive().max(120_000).default(30_000),
  GEOAPIFY_API_KEY: z.string().trim().optional(),
  GEOAPIFY_BASE_URL: z.string().url().default('https://api.geoapify.com/v1/geocode/search'),
  GEOAPIFY_AUTOCOMPLETE_URL: z.string().url().default('https://api.geoapify.com/v1/geocode/autocomplete'),
  GEOAPIFY_TIMEOUT_MS: z.coerce.number().int().positive().max(30_000).default(8_000),
  LLM_INPUT_PRICE_PER_1K: z.coerce.number().nonnegative().optional(),
  LLM_OUTPUT_PRICE_PER_1K: z.coerce.number().nonnegative().optional(),
});

export const env = envSchema.parse(process.env);
