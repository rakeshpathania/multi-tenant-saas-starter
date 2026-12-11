import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import { AppRequest, AuthUser, clientIp, CurrentUser } from '../common/request-context';
import { AuthService } from './auth.service';
import { CreateTenantDto, LoginDto, SignupDto } from './dto';
import { Public } from './public.decorator';

@Controller()
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('auth/signup')
  signup(@Body() dto: SignupDto, @Req() req: AppRequest) {
    return this.auth.signup(dto, clientIp(req));
  }

  @Public()
  @Post('auth/login')
  @HttpCode(200)
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto.email, dto.password);
  }

  /** The signed-in user and every tenant they belong to (for a tenant switcher). */
  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user.userId);
  }

  @Post('tenants')
  createTenant(@CurrentUser() user: AuthUser, @Body() dto: CreateTenantDto, @Req() req: AppRequest) {
    return this.auth.createTenant(user.userId, dto.name, clientIp(req));
  }
}
