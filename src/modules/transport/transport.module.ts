import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { TransportService } from './transport.service';
import { TransportController } from './transport.controller';
import { BusAttendanceController, MyBusController } from './bus-attendance.controller';
import { BusAttendanceService } from './bus-attendance.service';
import { School, SchoolSchema } from '../../database/schemas/school.schema';
import {
  Transport,
  TransportSchema,
} from '../../database/schemas/transport.schema';
import { Student, StudentSchema } from '../../database/schemas/student.schema';
import { DatabaseModule } from '../../database/database/database.module';

@Module({
  imports: [
    DatabaseModule,
    MongooseModule.forFeature([
      { name: Transport.name, schema: TransportSchema },
      { name: Student.name, schema: StudentSchema },
      { name: School.name, schema: SchoolSchema },
    ]),
  ],
  controllers: [BusAttendanceController, MyBusController, TransportController],
  providers: [TransportService, BusAttendanceService],
  exports: [TransportService],
})
export class TransportModule {}
