import { plainToInstance } from 'class-transformer';
import { validate, ValidationError } from 'class-validator';
import { Types } from 'mongoose';
import { CreateExamDto } from './dto/create-exam.dto';
import { UpdateExamDto } from './dto/update-exam.dto';
import { ExamsService } from './exams.service';

const collectErrorProperties = (errors: ValidationError[]): string[] =>
  errors.flatMap((error) => [
    error.property,
    ...collectErrorProperties(error.children || []),
  ]);

describe('Exam schedule updates', () => {
  const classId = new Types.ObjectId();
  const subjectId = new Types.ObjectId();
  const scheduleId = new Types.ObjectId();
  const validSchedule = {
    class: classId.toString(),
    section: '',
    subject: subjectId.toString(),
    date: '2026-11-11',
    startTime: '09:00',
    endTime: '11:00',
    maxMarks: 100,
    passingMarks: 40,
    room: '',
  };

  it('accepts a persisted schedule ID on update but rejects it on create', async () => {
    const updateDto = plainToInstance(UpdateExamDto, {
      schedule: [{ ...validSchedule, _id: scheduleId.toString() }],
    });
    const createDto = plainToInstance(CreateExamDto, {
      name: 'Quarter',
      examType: 'quarterly',
      startDate: '2026-11-11',
      endDate: '2026-11-27',
      schedule: [{ ...validSchedule, _id: scheduleId.toString() }],
    });

    const validationOptions = {
      whitelist: true,
      forbidNonWhitelisted: true,
    };

    expect(await validate(updateDto, validationOptions)).toHaveLength(0);
    expect(
      collectErrorProperties(await validate(createDto, validationOptions)),
    ).toContain('_id');
  });

  it('preserves existing schedule IDs and leaves new entries for Mongoose to create', async () => {
    const schoolId = new Types.ObjectId();
    const examId = new Types.ObjectId();
    const existingScheduleId = new Types.ObjectId();
    const updateQuery = {
      populate: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(null),
    };
    const examModel = {
      findOne: jest.fn().mockResolvedValue({
        _id: examId,
        schedule: [{ _id: existingScheduleId }],
      }),
      findByIdAndUpdate: jest.fn().mockReturnValue(updateQuery),
    };
    const classModel = {
      find: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue([{ _id: classId, name: 'Class 1' }]),
      }),
    };
    const subjectModel = {
      find: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue([{ _id: subjectId, name: 'English' }]),
      }),
    };
    const service = new ExamsService(
      examModel as any,
      classModel as any,
      subjectModel as any,
      {} as any,
      {} as any,
      {} as any,
    );
    const updateDto = plainToInstance(UpdateExamDto, {
      schedule: [
        { ...validSchedule, _id: existingScheduleId.toString() },
        { ...validSchedule, date: '2026-11-12' },
      ],
    });

    await service.update(
      examId.toString(),
      updateDto,
      schoolId.toString(),
    );

    const updateData = examModel.findByIdAndUpdate.mock.calls[0][1];
    expect(updateData.schedule[0]._id.toString()).toBe(
      existingScheduleId.toString(),
    );
    expect(updateData.schedule[1]).not.toHaveProperty('_id');
    expect(updateQuery.exec).toHaveBeenCalled();
  });

  it('rejects schedule IDs that do not belong to the exam', async () => {
    const schoolId = new Types.ObjectId();
    const examId = new Types.ObjectId();
    const examModel = {
      findOne: jest.fn().mockResolvedValue({
        _id: examId,
        schedule: [],
      }),
    };
    const service = new ExamsService(
      examModel as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    const updateDto = plainToInstance(UpdateExamDto, {
      schedule: [{ ...validSchedule, _id: scheduleId.toString() }],
    });

    await expect(
      service.update(
        examId.toString(),
        updateDto,
        schoolId.toString(),
      ),
    ).rejects.toThrow('Schedule item ID does not belong to this exam');
  });
});

describe('Exam readback', () => {
  it('retains the academic year ID when returning an exam for editing', async () => {
    const examId = new Types.ObjectId();
    const schoolId = new Types.ObjectId();
    const academicYearId = new Types.ObjectId();
    const exam = { _id: examId, academicYear: academicYearId };
    const query = { exec: jest.fn().mockResolvedValue(exam) };
    const examModel = { findOne: jest.fn().mockReturnValue(query) };
    const service = new ExamsService(
      examModel as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    const result = await service.findOne(examId.toString(), schoolId.toString());

    expect(result.academicYear).toBe(academicYearId);
    expect(query.exec).toHaveBeenCalled();
  });

  it('returns academic year and class IDs after an update', async () => {
    const examId = new Types.ObjectId();
    const schoolId = new Types.ObjectId();
    const academicYearId = new Types.ObjectId();
    const classId = new Types.ObjectId();
    const updatedExam = {
      _id: examId,
      academicYear: academicYearId,
      classes: [classId],
    };
    const updateQuery = { exec: jest.fn().mockResolvedValue(updatedExam) };
    const examModel = {
      findOne: jest.fn().mockResolvedValue({ _id: examId, schedule: [] }),
      findByIdAndUpdate: jest.fn().mockReturnValue(updateQuery),
    };
    const service = new ExamsService(
      examModel as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    const updateDto = plainToInstance(UpdateExamDto, {
      academicYear: academicYearId.toString(),
      classes: [classId.toString()],
    });

    const result = await service.update(
      examId.toString(),
      updateDto,
      schoolId.toString(),
    );

    expect(result.academicYear).toBe(academicYearId);
    expect(result.classes).toEqual([classId]);
    expect(updateQuery.exec).toHaveBeenCalled();
  });
});
