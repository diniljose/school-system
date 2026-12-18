import { Module } from '@nestjs/common';
import { SchoolStructureController } from './school-structure.controller';
import { SchoolStructureService } from './school-structure.service';

/** Read models for the Classes, Teachers and Students screens, plus the two assignment actions. */
@Module({
  controllers: [SchoolStructureController],
  providers: [SchoolStructureService],
  exports: [SchoolStructureService],
})
export class SchoolStructureModule {}
