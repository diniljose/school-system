import { Module } from '@nestjs/common';
import { StaffController } from './staff.controller';
import { StaffService } from './staff.service';

/** Management, office and support staff (teachers keep their own module) and their app access. */
@Module({ controllers: [StaffController], providers: [StaffService] })
export class StaffModule {}
