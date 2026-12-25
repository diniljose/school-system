import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { FeesService } from './fees.service';
import { FeesController } from './fees.controller';
import { FeeAnalyticsController } from './fee-analytics.controller';
import { FeeAnalyticsService } from './fee-analytics.service';
import { FeeSetupController } from './fee-setup.controller';
import { FeeSetupService } from './fee-setup.service';
import { FeeAutoBillingService } from './fee-auto-billing.service';
import { FeeAdjustmentsService } from './fee-adjustments.service';
import { FeeAdjustmentsController } from './fee-adjustments.controller';
import { FeeCollectionService } from './fee-collection.service';
import { FeeCollectionController } from './fee-collection.controller';
import { FeeLateService } from './fee-late.service';
import { FeeActivityService } from './fee-activity.service';
import { FeeActivityController } from './fee-activity.controller';
import { School, SchoolSchema } from '../../database/schemas/school.schema';
import { Fee, FeeSchema } from '../../database/schemas/fee.schema';
import { FeeStructure, FeeStructureSchema } from '../../database/schemas/fee-structure.schema';
import { Student, StudentSchema } from '../../database/schemas/student.schema';
import { Class, ClassSchema } from '../../database/schemas/class.schema';
import {
  AcademicYear,
  AcademicYearSchema,
} from '../../database/schemas/academic-year.schema';
import { DatabaseModule } from '../../database/database/database.module';

@Module({
  imports: [
    DatabaseModule,
    MongooseModule.forFeature([
      { name: Fee.name, schema: FeeSchema },
      { name: FeeStructure.name, schema: FeeStructureSchema },
      { name: Student.name, schema: StudentSchema },
      { name: Class.name, schema: ClassSchema },
      { name: AcademicYear.name, schema: AcademicYearSchema },
      { name: School.name, schema: SchoolSchema },
    ]),
  ],
  controllers: [FeesController, FeeAnalyticsController, FeeSetupController, FeeAdjustmentsController, FeeCollectionController, FeeActivityController],
  providers: [FeeLateService, FeesService, FeeAnalyticsService, FeeSetupService, FeeAutoBillingService, FeeAdjustmentsService, FeeCollectionService, FeeActivityService],
  exports: [FeesService, FeeAnalyticsService, FeeLateService],
})
export class FeesModule {}
