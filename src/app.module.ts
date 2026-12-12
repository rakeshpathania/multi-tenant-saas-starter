import { Module } from '@nestjs/common';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { BillingModule } from './billing/billing.module';
import { ConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { LandingController } from './demo/landing.controller';
import { HealthController } from './health/health.controller';
import { InvitationsModule } from './invitations/invitations.module';
import { MembersModule } from './members/members.module';
import { ProjectsModule } from './projects/projects.module';
import { TenancyModule } from './tenancy/tenancy.module';

@Module({
  imports: [
    ConfigModule,
    DatabaseModule,
    AuditModule,
    AuthModule,
    TenancyModule,
    ProjectsModule,
    MembersModule,
    InvitationsModule,
    BillingModule,
  ],
  controllers: [HealthController, LandingController],
})
export class AppModule {}
