import { Module } from '@nestjs/common';
import { SchoolStructureModule } from '../school-structure/school-structure.module';
import { TestsModule } from '../tests/tests.module';
import { NotesService } from './notes.service';
import { MyNotesController, NotesController } from './notes.controller';

/** Class notes shared by teachers with their classes. */
@Module({
  imports: [SchoolStructureModule, TestsModule],
  controllers: [NotesController, MyNotesController],
  providers: [NotesService],
})
export class NotesModule {}
