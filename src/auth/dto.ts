import { IsEmail, IsString, Length, MaxLength } from 'class-validator';

export class SignupDto {
  @IsEmail()
  @MaxLength(254)
  email: string;

  @IsString()
  @Length(1, 100)
  name: string;

  @IsString()
  @Length(10, 200)
  password: string;

  @IsString()
  @Length(1, 100)
  tenantName: string;
}

export class LoginDto {
  @IsEmail()
  @MaxLength(254)
  email: string;

  @IsString()
  @MaxLength(200)
  password: string;
}

export class CreateTenantDto {
  @IsString()
  @Length(1, 100)
  name: string;
}
