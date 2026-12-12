import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsString,
  IsEnum,
  IsOptional,
  IsArray,
  IsMongoId,
  IsBoolean,
  IsDateString,
  IsObject,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { AudienceDto } from './audience.dto';
import {
  NotificationType,
  NotificationPriority,
  RecipientType,
} from '../../../database/schemas/notification.schema';

class ActionRequiredDto {
  @ApiProperty({ description: 'Action type' }) @IsNotEmpty() @IsString() type: string;
  @ApiPropertyOptional({ description: 'Due date for action' }) @IsOptional() @IsDateString() dueDate?: string;
  @ApiPropertyOptional({ description: 'Action link' }) @IsOptional() @IsString() link?: string;
}

export class CreateNotificationDto {
  @ApiProperty({ description: 'Notification title' })
  @IsNotEmpty()
  @IsString()
  title: string;

  @ApiProperty({ description: 'Notification message' })
  @IsNotEmpty()
  @IsString()
  message: string;

  @ApiPropertyOptional({ description: 'Notification type', enum: NotificationType, default: NotificationType.GENERAL })
  @IsOptional()
  @IsEnum(NotificationType)
  type?: NotificationType;

  @ApiPropertyOptional({ description: 'Notification priority', enum: NotificationPriority, default: NotificationPriority.MEDIUM })
  @IsOptional()
  @IsEnum(NotificationPriority)
  priority?: NotificationPriority;

  @ApiPropertyOptional({ description: 'Recipient type', enum: RecipientType, default: RecipientType.ALL })
  @IsOptional()
  @IsEnum(RecipientType)
  recipientType?: RecipientType;

  @ApiPropertyOptional({ description: 'Array of recipient IDs', type: [String] })
  @IsOptional()
  @IsArray()
  @IsMongoId({ each: true })
  recipients?: string[];

  @ApiPropertyOptional({ description: 'Target class IDs', type: [String] })
  @IsOptional()
  @IsArray()
  @IsMongoId({ each: true })
  targetClasses?: string[];

  @ApiPropertyOptional({ description: 'Target sections', type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  targetSections?: string[];

  @ApiPropertyOptional({ description: 'Schedule notification for later' })
  @IsOptional()
  @IsDateString()
  scheduledFor?: string;

  @ApiPropertyOptional({ description: 'Notification expiration date' })
  @IsOptional()
  @IsDateString()
  expiresAt?: string;

  @ApiPropertyOptional({ description: 'Attachment URLs', type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  attachments?: string[];

  @ApiPropertyOptional({ description: 'Action required details', type: ActionRequiredDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ActionRequiredDto)
  actionRequired?: ActionRequiredDto;

  @ApiPropertyOptional({ description: 'Requires acknowledgement', default: false })
  @IsOptional()
  @IsBoolean()
  requiresAcknowledgement?: boolean;

  @ApiPropertyOptional({ description: 'Send email notification', default: true }) @IsOptional() @IsBoolean() sendEmail?: boolean;
  @ApiPropertyOptional({ description: 'Send SMS notification', default: true }) @IsOptional() @IsBoolean() sendSMS?: boolean;
  @ApiPropertyOptional({ description: 'Send push notification', default: true }) @IsOptional() @IsBoolean() sendPush?: boolean;
  @ApiPropertyOptional({ description: 'Send in-app notification', default: true }) @IsOptional() @IsBoolean() sendInApp?: boolean;

  @ApiPropertyOptional({ description: 'Who it is for (groups, classes, people, smart lists)', type: AudienceDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AudienceDto)
  audience?: AudienceDto;

  @ApiPropertyOptional({ description: 'Send straight away (default true unless scheduledFor is set)' })
  @IsOptional()
  @IsBoolean()
  sendNow?: boolean;

  @ApiPropertyOptional({ description: 'Additional metadata', type: Object })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, any>;
}
