import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = 'isPublic';
/** Skips the global JWT guard (signup, login, health, Stripe webhooks). */
export const Public = () => SetMetadata(IS_PUBLIC, true);
