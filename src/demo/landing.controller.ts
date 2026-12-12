import { Controller, Get, Header, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../auth/public.decorator';
import { renderLanding } from './landing';

/** GET / : a short page with copy-paste examples, for people opening the demo URL. */
@Controller()
export class LandingController {
  @Public()
  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  index(@Req() req: Request): string {
    return renderLanding(
      {
        title: 'Multi-tenant SaaS Starter',
        tagline:
          'A NestJS and PostgreSQL backend where the database itself keeps each customer’s data apart, using row-level security. Roles, invitations, an append-only audit log, plan limits and Stripe billing (off in this demo).',
        repo: 'https://github.com/rakeshpathania/multi-tenant-saas-starter',
        sections: [
          {
            heading: 'Set up',
            text: 'Anyone can sign up here, so use made-up details. The examples use jq.',
            code: `BASE={{BASE}}; RUN=$(date +%s)$RANDOM; PASS="demo-pass-$RUN"
signup() { curl -s -X POST $BASE/auth/signup -H 'content-type: application/json' \\
  -d "{\\"email\\":\\"$1-$RUN@example.com\\",\\"name\\":\\"$1\\",\\"password\\":\\"$PASS\\",\\"tenantName\\":\\"$2\\"}"; }`,
          },
          {
            heading: '1. Two people sign up, each with their own company',
            code: `ANA=$(signup ana Acme);   ANA_TOKEN=$(echo $ANA | jq -r .accessToken); ACME=$(echo $ANA | jq -r .tenantId)
BEN=$(signup ben Globex); BEN_TOKEN=$(echo $BEN | jq -r .accessToken); GLOBEX=$(echo $BEN | jq -r .tenantId)`,
          },
          {
            heading: '2. Ana creates a project in Acme',
            code: `PROJECT=$(curl -s -X POST $BASE/projects -H "authorization: Bearer $ANA_TOKEN" -H "x-tenant-id: $ACME" \\
  -H 'content-type: application/json' -d '{"name":"Website"}' | jq -r .id)
curl -s $BASE/projects -H "authorization: Bearer $ANA_TOKEN" -H "x-tenant-id: $ACME"`,
          },
          {
            heading: '3. Ben can’t see it, even with its id',
            text: 'Ben isn’t a member of Acme, so the request is refused. Inside his own company, the Postgres policies hide Acme’s rows, so the project looks like it doesn’t exist.',
            code: `curl -s $BASE/projects -H "authorization: Bearer $BEN_TOKEN" -H "x-tenant-id: $ACME"
curl -s $BASE/projects/$PROJECT -H "authorization: Bearer $BEN_TOKEN" -H "x-tenant-id: $GLOBEX"`,
          },
          {
            heading: '4. Read Acme’s audit log',
            text: 'Every change is recorded in an append-only table that even the application can’t edit.',
            code: `curl -s "$BASE/audit-logs?limit=5" -H "authorization: Bearer $ANA_TOKEN" -H "x-tenant-id: $ACME"`,
          },
        ],
      },
      req,
    );
  }
}
