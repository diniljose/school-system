import { Module } from '@nestjs/common';
import { SchoolStructureModule } from '../school-structure/school-structure.module';
import { TimetableModule } from '../timetable/timetable.module';
import { MyClassController } from './my-class.controller';
import { InsightsModule } from '../insights/insights.module';
import { MyGrowthService } from './my-growth.service';
import { MyGrowthController, AchievementsController } from './my-growth.controller';
import { MyClassService } from './my-class.service';

@Module({
  imports: [SchoolStructureModule, TimetableModule, InsightsModule],
  controllers: [MyClassController, MyGrowthController, AchievementsController],
  providers: [MyClassService, MyGrowthService],
  exports: [MyClassService],
})
export class MyClassModule {}
