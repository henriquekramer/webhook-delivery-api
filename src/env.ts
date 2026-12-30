import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  // Só esta máquina acessa. Em container, precisa ser 0.0.0.0.
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  // Cifra os segredos dos destinos: 32 bytes em base64.
  SECRETS_KEY: z
    .base64()
    .transform((value) => Buffer.from(value, 'base64'))
    .refine((key) => key.length === 32, 'Deve ter 32 bytes em base64: openssl rand -base64 32'),
  // Só em desenvolvimento, para o destino de teste funcionar nesta máquina.
  ALLOW_PRIVATE_ENDPOINTS: z.stringbool({ truthy: ['true'], falsy: ['false'] }).default(false),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: Record<string, string | undefined>): Env {
  const parsed = envSchema.safeParse(source);

  if (!parsed.success) {
    throw new Error(`Variáveis de ambiente inválidas:\n${z.prettifyError(parsed.error)}`);
  }

  return parsed.data;
}
