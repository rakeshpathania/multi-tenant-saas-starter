import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { loadConfig } from './config/config';

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  // rawBody keeps the exact bytes Stripe signed, for webhook signature checks.
  const app = configureApp(await NestFactory.create(AppModule, { rawBody: true }));
  await app.listen(config.port);
  Logger.log(`listening on :${config.port} (billing ${config.stripe.secretKey ? 'on' : 'off'})`, 'Bootstrap');
}

void bootstrap();
