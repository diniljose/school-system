import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

const HEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
// Accept http(s) URLs, root-relative asset paths or small inline images.
// An empty string means "no image" (e.g. logo removed) and is allowed.
const IMAGE_SRC = /^$|^(https?:\/\/|\/|assets\/|data:image\/(png|jpe?g|svg\+xml|webp|gif);base64,)/;
// ~400 KB of base64 keeps the master school document light.
const MAX_IMAGE_LEN = 550_000;

export class ReportBrandingDto {
  @IsOptional() @IsBoolean() showLogo?: boolean;
  @IsOptional() @IsIn(['band', 'classic', 'minimal']) headerStyle?: string;
  @IsOptional() @IsString() @MaxLength(240) footerText?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(4) @IsString({ each: true }) @MaxLength(40, { each: true })
  signatures?: string[];
  @IsOptional() @IsBoolean() watermark?: boolean;
  @IsOptional() @IsBoolean() showGeneratedOn?: boolean;
  @IsOptional() @IsIn(['A4', 'Letter']) paper?: string;
}

export class UpdateBrandingDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) preset?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) displayName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) tagline?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) loginWelcome?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX_IMAGE_LEN)
  @Matches(IMAGE_SRC, { message: 'logoUrl must be an image URL or data URI' })
  logoUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX_IMAGE_LEN)
  @Matches(IMAGE_SRC, { message: 'faviconUrl must be an image URL or data URI' })
  faviconUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX_IMAGE_LEN)
  @Matches(IMAGE_SRC, { message: 'loginHeroUrl must be an image URL or data URI' })
  loginHeroUrl?: string;

  @ApiPropertyOptional() @IsOptional() @Matches(HEX) primary?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(HEX) accent?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(HEX) success?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(HEX) warning?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(HEX) danger?: string;

  @ApiPropertyOptional() @IsOptional() @IsIn(['light', 'dark', 'system']) mode?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() allowUserMode?: boolean;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) fontFamily?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) headingFont?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(85) @Max(120) fontScale?: number;
  @ApiPropertyOptional() @IsOptional() @IsIn(['sharp', 'soft', 'round']) radius?: string;
  @ApiPropertyOptional() @IsOptional() @IsIn(['compact', 'comfortable', 'spacious']) density?: string;

  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100) glass?: number;
  @ApiPropertyOptional() @IsOptional() @IsIn(['aurora', 'mesh', 'grid', 'plain']) background?: string;
  @ApiPropertyOptional() @IsOptional() @IsIn(['glass', 'solid', 'brand']) sidebarStyle?: string;
  @ApiPropertyOptional() @IsOptional() @IsIn(['sidebar', 'rail']) navLayout?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() animations?: boolean;

  @ApiPropertyOptional() @IsOptional() @IsArray() @ArrayMaxSize(12) @IsString({ each: true })
  quickActions?: string[];
  @ApiPropertyOptional() @IsOptional() @IsArray() @ArrayMaxSize(80) @IsString({ each: true })
  hiddenModules?: string[];
  @ApiPropertyOptional() @IsOptional() @IsIn([10, 25, 50, 100]) defaultPageSize?: number;

  @ApiPropertyOptional({ type: ReportBrandingDto })
  @IsOptional() @ValidateNested() @Type(() => ReportBrandingDto)
  report?: ReportBrandingDto;
}
