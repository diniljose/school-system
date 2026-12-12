import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { School, SchoolSchema } from '../../database/schemas/school.schema';
import { PlatformInvoiceSchema, PlatformModuleSchema, PlatformPlanSchema, PlatformSettingsSchema } from './platform.schemas';
import { PlatformService } from './platform.service';
import { PlatformAdminController, PlatformPublicController, PlatformSchoolController } from './platform.controller';
import { ModuleAccessInterceptor } from './module-access.interceptor';
import { SchoolsModule } from '../schools/schools.module';

@Module({
  imports: [
    SchoolsModule,
    MongooseModule.forFeature([
      { name: School.name, schema: SchoolSchema },
      { name: 'PlatformSettings', schema: PlatformSettingsSchema },
      { name: 'PlatformModule', schema: PlatformModuleSchema },
      { name: 'PlatformPlan', schema: PlatformPlanSchema },
      { name: 'PlatformInvoice', schema: PlatformInvoiceSchema },
    ]),
  ],
  controllers: [PlatformPublicController, PlatformSchoolController, PlatformAdminController],
  providers: [PlatformService, { provide: APP_INTERCEPTOR, useClass: ModuleAccessInterceptor }],
  exports: [PlatformService],
})
export class PlatformModule {}
