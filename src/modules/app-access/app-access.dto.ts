import { IsBoolean, IsEmail, IsOptional, IsString, Matches } from 'class-validator';
import { PASSWORD_HINT, PASSWORD_RULE } from './app-access.service';

export class SetFamilyLoginDto {
  @IsOptional() @IsEmail({}, { message: 'That email doesn’t look right.' }) email?: string;
  @IsOptional() @IsString() @Matches(PASSWORD_RULE, { message: PASSWORD_HINT }) password?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

/** optional "App login" part of the add-student / add-parent forms */
export class NewFamilyLoginDto {
  @IsOptional() @IsEmail({}, { message: 'That email doesn’t look right.' }) email?: string;
  @IsString() @Matches(PASSWORD_RULE, { message: PASSWORD_HINT }) password: string;
}

