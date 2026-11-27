import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3001),
  APP_URL: z.string().url().default('http://localhost:3001'),
  WEB_ORIGIN: z.string().default('http://localhost:3000'),
  WEB_APP_URL: z.string().url().default('http://localhost:3000'),
  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgresql://jl_app:jl_app_password@localhost:5432/jl_platform?schema=public'),
  AUTH_SECRET: z.string().min(16).default('dev-only-secret-change-in-production-32chars'),
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  SESSION_TTL_HOURS: z.coerce.number().int().positive().default(24),
  TOTP_ISSUER: z.string().min(1).default('SEPAKAM JL Platform'),
  FX_SYNC_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  FX_API_URL: z
    .string()
    .url()
    .default('https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies'),
  OPEN_EXCHANGE_RATES_APP_ID: z.string().optional(),
  R2_ENDPOINT: z.string().optional(),
  R2_BUCKET: z.string().optional(),
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),
  R2_PUBLIC_BASE_URL: z.string().optional(),
  R2_PRESIGN_TTL_SECONDS: z.coerce.number().int().min(30).max(900).default(300),
  BACKUP_ENCRYPTION_KEY: z.string().min(16).optional(),
  BACKUP_LOCAL_DIR: z.string().optional(),
  GOOGLE_DRIVE_BACKUP_FOLDER_ID: z.string().optional(),
  GOOGLE_DRIVE_ACCESS_TOKEN: z.string().optional(),
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_CHAT_ID: z.string().optional(),
  TELEGRAM_BACKUP_CHAT_ID: z.string().optional(),
  TELEGRAM_BOT_USERNAME: z.string().optional(),
  TELEGRAM_WEBHOOK_SECRET: z.string().optional(),
  HOLIDAY_NAGER_URL: z
    .string()
    .url()
    .default('https://date.nager.at/api/v3/PublicHolidays'),
  CALENDARIFIC_API_KEY: z.string().optional(),
});

export type AppEnv = z.infer<typeof envSchema>;

export function loadEnv(): AppEnv {
  return envSchema.parse(process.env);
}

export const env: AppEnv = loadEnv();
