import { BadRequestException } from '@nestjs/common';
import { Model, Types } from 'mongoose';
import {
  Class,
  ClassDocument,
} from '../../database/schemas/class.schema';
import {
  AssessmentComponentCategory,
  Subject,
  SubjectDocument,
} from '../../database/schemas/subject.schema';
import { TeacherDocument } from '../../database/schemas/teacher.schema';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { ActivityLoggerService } from '../activity-logs/activity-logger.service';
import { CreateSubjectDto } from './dto/create-subject.dto';
import { SubjectsService } from './subjects.service';

describe('SubjectsService assessment setup', () => {
  const schoolId = new Types.ObjectId();
  const classId = new Types.ObjectId();

  function createService() {
    const subjectModel = Object.assign(
      jest.fn().mockImplementation((data) => ({
        ...data,
        _id: new Types.ObjectId(),
        save: jest.fn().mockResolvedValue(undefined),
      })),
      { findOne: jest.fn().mockResolvedValue(null) },
    ) as unknown as Model<SubjectDocument>;

    const classQuery = {
      select: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([{ _id: classId, school: schoolId }]),
    };
    const classModel = {
      find: jest.fn().mockReturnValue(classQuery),
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    } as unknown as Model<ClassDocument>;

    const service = new SubjectsService(
      subjectModel,
      classModel,
      {} as Model<TeacherDocument>,
      {} as TenantDatabaseService,
      {} as ActivityLoggerService,
    );

    return { service, subjectModel, classModel };
  }

  it('stores the default and class-specific component totals', async () => {
    const { service, subjectModel, classModel } = createService();
    const payload: CreateSubjectDto = {
      name: 'Science',
      code: 'SCI',
      type: 'core',
      classes: [classId.toString()],
      assessmentScheme: {
        components: [
          { name: 'Theory', category: AssessmentComponentCategory.THEORY, maxMarks: 80 },
          { name: 'Lab', category: AssessmentComponentCategory.LAB, maxMarks: 20 },
        ],
        passingMarks: 40,
      },
      classAssessmentSchemes: [
        {
          classId: classId.toString(),
          components: [
            { name: 'Theory', category: AssessmentComponentCategory.THEORY, maxMarks: 50 },
            { name: 'Lab', category: AssessmentComponentCategory.LAB, maxMarks: 25 },
          ],
          passingMarks: 30,
        },
      ],
    };

    const result = await service.create(payload, schoolId.toString());

    expect(result.maxMarks).toBe(100);
    expect(result.passingMarks).toBe(40);
    expect(result.classAssessmentSchemes[0].passingMarks).toBe(30);
    expect(
      result.classAssessmentSchemes[0].components.reduce(
        (total, component) => total + component.maxMarks,
        0,
      ),
    ).toBe(75);
    expect(classModel.updateMany).toHaveBeenCalled();
    expect(subjectModel).toHaveBeenCalled();
  });

  it('rejects passing marks above the configured total', async () => {
    const { service, subjectModel } = createService();
    const payload: CreateSubjectDto = {
      name: 'English',
      code: 'ENG',
      type: 'language',
      assessmentScheme: {
        components: [{
          name: 'Written',
          category: AssessmentComponentCategory.THEORY,
          maxMarks: 100,
        }],
        passingMarks: 101,
      },
    };

    await expect(service.create(payload, schoolId.toString())).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(subjectModel).not.toHaveBeenCalled();
  });
});
