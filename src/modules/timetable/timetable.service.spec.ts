import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';
import { TimetableService } from './timetable.service';

class MockTimetableModel {
  static findOne = jest.fn();
  static find = jest.fn();
  static findByIdAndUpdate = jest.fn();
  save = jest.fn();

  constructor(data: Record<string, unknown>) {
    Object.assign(this, data);
    this.save = jest.fn().mockResolvedValue(this);
  }
}

describe('TimetableService teacher conflicts', () => {
  const schoolId = new Types.ObjectId().toString();
  const classId = new Types.ObjectId().toString();
  const academicYearId = new Types.ObjectId().toString();
  const subjectId = new Types.ObjectId().toString();
  const teacherId = new Types.ObjectId().toString();
  const userId = new Types.ObjectId().toString();
  let service: TimetableService;

  const createPayload = () => ({
    academicYear: academicYearId,
    class: classId,
    section: 'B',
    effectiveFrom: new Date().toISOString(),
    workingDays: ['monday'] as any,
    timings: {
      schoolStartTime: '08:00',
      schoolEndTime: '15:00',
      periodDuration: 45,
      breakDuration: 15,
      lunchDuration: 45,
    },
    schedule: [{
      day: 'monday' as any,
      periodNumber: 1,
      periodType: 'lecture' as any,
      subject: subjectId,
      teacher: teacherId,
      startTime: '08:00',
      endTime: '08:45',
      duration: 45,
    }],
  });

  beforeEach(() => {
    MockTimetableModel.findOne = jest.fn().mockResolvedValue(null);
    MockTimetableModel.find = jest.fn().mockReturnValue({
      populate: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([{
        class: { _id: new Types.ObjectId(classId), name: 'Grade 1' },
        section: 'A',
        schedule: [{
          teacher: new Types.ObjectId(teacherId),
          day: 'monday',
          startTime: '08:00',
          endTime: '08:45',
        }],
      }]),
    });
    MockTimetableModel.findByIdAndUpdate = jest.fn();

    service = new TimetableService(
      MockTimetableModel as any,
      { findOne: jest.fn().mockResolvedValue({ _id: classId }) } as any,
      {} as any,
      {} as any,
      { findOne: jest.fn().mockResolvedValue({ _id: academicYearId }) } as any,
      {} as any,
    );
  });

  it('rejects a teacher already scheduled in another section at the same time', async () => {
    let error: unknown;
    try {
      await service.create(createPayload(), schoolId, userId);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      message: 'Teacher schedule conflicts detected',
      conflicts: [{
        teacher: teacherId,
        day: 'monday',
        time: '08:00 - 08:45',
        conflictingClass: { name: 'Grade 1' },
        conflictingSection: 'A',
      }],
    });
  });

  it('allows the timetable when the user explicitly confirms the conflict', async () => {
    const result = await service.create(
      { ...createPayload(), allowTeacherConflicts: true },
      schoolId,
      userId,
    );

    expect(result).toBeInstanceOf(MockTimetableModel);
    expect(result.save).toHaveBeenCalled();
    expect(MockTimetableModel.find).not.toHaveBeenCalled();
  });

  it('accepts an explicit conflict override when updating an existing timetable', async () => {
    const timetableId = new Types.ObjectId().toString();
    const updatedTimetable = { _id: timetableId };
    const updateQuery = {
      populate: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(updatedTimetable),
    };
    MockTimetableModel.findOne = jest.fn().mockResolvedValue({
      _id: new Types.ObjectId(timetableId),
      isActive: true,
      academicYear: new Types.ObjectId(academicYearId),
      schedule: [],
    });
    MockTimetableModel.findByIdAndUpdate = jest.fn().mockReturnValue(updateQuery);

    const result = await service.update(
      timetableId,
      { ...createPayload(), allowTeacherConflicts: true } as any,
      schoolId,
      userId,
    );

    expect(result).toBe(updatedTimetable);
    expect(MockTimetableModel.find).not.toHaveBeenCalled();
    const updateData = MockTimetableModel.findByIdAndUpdate.mock.calls[0][1];
    expect(updateData).not.toHaveProperty('allowTeacherConflicts');
  });

  it('does not block a new day because of an unchanged conflict on another day', async () => {
    const timetableId = new Types.ObjectId().toString();
    const updatedTimetable = { _id: timetableId };
    const mondayPeriod = createPayload().schedule[0];
    const tuesdayPeriod = { ...mondayPeriod, day: 'tuesday' as any };
    const updateQuery = {
      populate: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(updatedTimetable),
    };

    MockTimetableModel.findOne = jest.fn().mockResolvedValue({
      _id: new Types.ObjectId(timetableId),
      isActive: true,
      academicYear: new Types.ObjectId(academicYearId),
      schedule: [{
        ...mondayPeriod,
        teacher: new Types.ObjectId(teacherId),
      }],
    });
    MockTimetableModel.find = jest.fn().mockReturnValue({
      populate: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([{
        class: { _id: new Types.ObjectId(classId), name: 'Grade 1' },
        section: 'A',
        schedule: [{
          teacher: new Types.ObjectId(teacherId),
          day: 'monday',
          startTime: '08:00',
          endTime: '08:45',
        }],
      }]),
    });
    MockTimetableModel.findByIdAndUpdate = jest.fn().mockReturnValue(updateQuery);

    const result = await service.update(
      timetableId,
      { ...createPayload(), schedule: [mondayPeriod, tuesdayPeriod] } as any,
      schoolId,
      userId,
    );

    expect(result).toBe(updatedTimetable);
    expect(MockTimetableModel.find).toHaveBeenCalled();
    expect(MockTimetableModel.findByIdAndUpdate).toHaveBeenCalled();
  });
});
