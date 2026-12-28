import { Module } from '@nestjs/common';
import { SchoolStructureModule } from '../school-structure/school-structure.module';
import { ResultsModule } from '../results/results.module';
import { QuestionBankService } from './question-bank.service';
import { TestPapersService } from './test-papers.service';
import { TestAttemptsService } from './test-attempts.service';
import { MediaStorageService } from './media-storage.service';
import { TextExtractService } from './text-extract.service';
import { MyTestsController, TestsController } from './tests.controller';

/** Question papers, the question bank and online tests. */
@Module({
  imports: [SchoolStructureModule, ResultsModule],
  controllers: [TestsController, MyTestsController],
  providers: [QuestionBankService, TestPapersService, TestAttemptsService, MediaStorageService, TextExtractService],
  exports: [MediaStorageService, TextExtractService],
})
export class TestsModule {}
