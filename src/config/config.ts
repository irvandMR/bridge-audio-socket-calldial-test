import dotenv from 'dotenv';
dotenv.config();

function getEnv(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`[Config Error] Missing required environment variable: "${key}" in .env`);
  }
  return value;
}

export const CONFIG = {
  audioSocket: {
    host: getEnv('AUDIOSOCKET_HOST'),
    port: parseInt(getEnv('AUDIOSOCKET_PORT'), 10),
  },
  ami: {
    host: getEnv('AMI_HOST'),
    port: parseInt(getEnv('AMI_PORT'), 10),
    user: getEnv('AMI_USER'),
    secret: getEnv('AMI_SECRET'),
  },
  ai: {
    wsUrl: getEnv('AI_WS_URL'),
  },
};
