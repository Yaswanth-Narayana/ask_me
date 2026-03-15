import * as dotenv from 'dotenv';

dotenv.config();

export const config = {
  port: parseInt(process.env.PORT || '3000', 10),

  mongodb: {
    url: process.env.MONGODB_URL || '',
    dbName: process.env.MONGODB_DB_NAME || 'ask_me',
  },

  anthropic: {
    apiKey: process.env.ANTHROPIC_API_KEY || '',
    model: 'claude-opus-4-5',
  },

  voyage: {
    apiKey: process.env.VOYAGE_API_KEY || '',
    model: 'voyage-3',
    dimensions: 1024,
  },

  auth: {
    validApiKeys: (process.env.VALID_API_KEYS || '')
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean),
  },

  backend: {
    baseUrl: process.env.BACKEND_API_BASE_URL || '',
  },

  redis: {
    url: process.env.REDIS_URL || 'redis://localhost:6379',
    sessionTtlSeconds: 60 * 60 * 2, // 2 hours
  },

  swagger: {
    enabled: process.env.SWAGGER_ENABLED !== 'false',
    path: process.env.SWAGGER_PATH || 'docs',
  },
};
