import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { JwtModule } from '@nestjs/jwt';
import { ACCESS_TOKEN_SECRET } from '../../constants';
import { PlatformModule } from '../platform/platform.module';
import { TuitionAccountSchema, TuitionCourseSchema, TuitionEnrollmentSchema, TuitionReviewSchema } from './tuition.schemas';
import { TuitionService } from './tuition.service';
import { TuitionAccountController, TuitionAdminController, TuitionPublicController } from './tuition.controller';
import { TuitionAuthGuard, TuitionOptionalAuthGuard } from './tuition-auth.guard';

/**
 * Tuition marketplace. Self-contained on purpose: its own accounts, tokens
 * (signed with a separate key) and `tuition_*` collections. Only depends on
 * PlatformModule for shared settings, so it can be lifted into its own
 * service later.
 */
@Module({
  imports: [
    PlatformModule,
    MongooseModule.forFeature([
      { name: 'TuitionAccount', schema: TuitionAccountSchema },
      { name: 'TuitionCourse', schema: TuitionCourseSchema },
      { name: 'TuitionEnrollment', schema: TuitionEnrollmentSchema },
      { name: 'TuitionReview', schema: TuitionReviewSchema },
    ]),
    JwtModule.register({ secret: `${ACCESS_TOKEN_SECRET}::tuition`, signOptions: { expiresIn: '30d' } }),
  ],
  controllers: [TuitionPublicController, TuitionAccountController, TuitionAdminController],
  providers: [TuitionService, TuitionAuthGuard, TuitionOptionalAuthGuard],
})
export class TuitionModule {}
