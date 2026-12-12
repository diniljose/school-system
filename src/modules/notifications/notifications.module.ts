import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { NotificationsService } from './notifications.service';
import { NotificationsController } from './notifications.controller';
import { NotificationAudienceService } from './notification-audience.service';
import { School, SchoolSchema } from '../../database/schemas/school.schema';

@Module({
  imports: [MongooseModule.forFeature([{ name: School.name, schema: SchoolSchema }])],
  controllers: [NotificationsController],
  providers: [NotificationsService, NotificationAudienceService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
