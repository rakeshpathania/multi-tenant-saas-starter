import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { AcceptInvitationController, InvitationsController } from './invitations.controller';
import { InvitationsService } from './invitations.service';

@Module({
  imports: [BillingModule],
  // AcceptInvitationController first, so POST /invitations/accept isn't taken by a tenant route.
  controllers: [AcceptInvitationController, InvitationsController],
  providers: [InvitationsService],
})
export class InvitationsModule {}
