import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { ProjectsController } from './projects.controller';

@Module({ imports: [BillingModule], controllers: [ProjectsController] })
export class ProjectsModule {}
