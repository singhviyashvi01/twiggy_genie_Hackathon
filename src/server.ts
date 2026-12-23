import { createApp } from './app';
import { connectDatabase } from './config/database';
import { env } from './config/env';

async function start(): Promise<void> {
  await connectDatabase();
  createApp().listen(env.PORT, '0.0.0.0', () => {
    console.log(`Twiggy Genie backend listening on port ${env.PORT}`);
  });
}

start().catch((error) => {
  console.error('Failed to start backend', error);
  process.exitCode = 1;
});
