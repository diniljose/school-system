import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SubjectsService } from './subjects.service';
import { SubjectsController } from './subjects.controller';
import { SubjectTeachingService } from './subject-teaching.service';
import { SchoolStructureModule } from '../school-structure/school-structure.module';
import { Subject, SubjectSchema } from '../../database/schemas/subject.schema';
import { Class, ClassSchema } from '../../database/schemas/class.schema';
import { Teacher, TeacherSchema } from '../../database/schemas/teacher.schema';

@Module({
  imports: [
    SchoolStructureModule,
    MongooseModule.forFeature([
      { name: Subject.name, schema: SubjectSchema },
      { name: Class.name, schema: ClassSchema },
      { name: Teacher.name, schema: TeacherSchema },
    ]),
  ],
  controllers: [SubjectsController],
  providers: [SubjectsService, SubjectTeachingService],
  exports: [SubjectsService],
})
export class SubjectsModule {}
