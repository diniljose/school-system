import { BadRequestException, ConflictException } from '@nestjs/common';
import { Model, Types } from 'mongoose';
import { AcademicYearDocument } from '../../database/schemas/academic-year.schema';
import { AttendanceDocument } from '../../database/schemas/attendance.schema';
import { ClassDocument } from '../../database/schemas/class.schema';
import { StudentDocument } from '../../database/schemas/student.schema';
import { AttendanceStatus } from '../../common/enums/student-status.enum';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { AttendanceService } from './attendance.service';

describe('AttendanceService class register marking', () => {
  const schoolId = new Types.ObjectId();
  const classId = new Types.ObjectId();
  const yearId = new Types.ObjectId();
  const studentIds = [new Types.ObjectId(), new Types.ObjectId(), new Types.ObjectId()];
  let attendanceModel: any;
  let studentModel: any;
  let existingAttendance: any;
  let service: AttendanceService;

  beforeEach(() => {
    existingAttendance = { records: [], save: jest.fn().mockResolvedValue(undefined) };
    attendanceModel = {
      findOne: jest.fn().mockResolvedValue(existingAttendance),
      aggregate: jest.fn().mockResolvedValue([]),
    };
    const rosterQuery = {
      project: jest.fn().mockReturnThis(),
      toArray: jest.fn().mockResolvedValue(studentIds.map((_id) => ({ _id }))),
    };
    studentModel = {
      collection: {
        find: jest.fn().mockReturnValue(rosterQuery),
      },
    };
    const classModel = {
      findOne: jest.fn().mockResolvedValue({ sections: [{ name: 'A' }] }),
    };
    const academicYearModel = {
      findOne: jest.fn().mockResolvedValue({ _id: yearId }),
    };
    service = new AttendanceService(
      attendanceModel as Model<AttendanceDocument>,
      studentModel as Model<StudentDocument>,
      classModel as unknown as Model<ClassDocument>,
      academicYearModel as unknown as Model<AcademicYearDocument>,
      {} as TenantDatabaseService,
    );
  });

  it('marks the active roster present by default and applies absent overrides', async () => {
    await service.markClassAttendance(
      {
        classId: classId.toString(),
        section: 'A',
        date: '2026-12-04',
        defaultStatus: AttendanceStatus.PRESENT,
        records: [
          {
            studentId: studentIds[1].toString(),
            status: AttendanceStatus.ABSENT,
          },
        ],
      },
      schoolId.toString(),
      new Types.ObjectId().toString(),
    );

    expect(existingAttendance.save).toHaveBeenCalledTimes(1);
    expect(existingAttendance.records).toHaveLength(3);
    expect(existingAttendance.records.map((record) => record.status)).toEqual([
      AttendanceStatus.PRESENT,
      AttendanceStatus.ABSENT,
      AttendanceStatus.PRESENT,
    ]);
  });

  it('rejects overrides for a student outside the selected class roster', async () => {
    await expect(
      service.markClassAttendance(
        {
          classId: classId.toString(),
          section: 'A',
          date: '2026-12-04',
          defaultStatus: AttendanceStatus.PRESENT,
          records: [
            {
              studentId: new Types.ObjectId().toString(),
              status: AttendanceStatus.ABSENT,
            },
          ],
        },
        schoolId.toString(),
        new Types.ObjectId().toString(),
      ),
    ).rejects.toThrow(BadRequestException);

    expect(existingAttendance.save).not.toHaveBeenCalled();
  });

  it('requires either an explicit attendance list or a default status', async () => {
    await expect(
      service.markClassAttendance(
        {
          classId: classId.toString(),
          section: 'A',
          date: '2026-12-04',
          records: [],
        },
        schoolId.toString(),
        new Types.ObjectId().toString(),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects a bulk save if the class roster changed after it was loaded', async () => {
    await expect(
      service.markClassAttendance(
        {
          classId: classId.toString(),
          section: 'A',
          date: '2026-12-04',
          defaultStatus: AttendanceStatus.PRESENT,
          expectedStudentCount: 4,
          records: [],
        },
        schoolId.toString(),
        new Types.ObjectId().toString(),
      ),
    ).rejects.toThrow(ConflictException);

    expect(existingAttendance.save).not.toHaveBeenCalled();
  });

  it('preserves saved attendance for students no longer in the active roster', async () => {
    const formerStudentId = new Types.ObjectId();
    existingAttendance.records = [
      {
        student: formerStudentId,
        status: AttendanceStatus.ABSENT,
        inTime: '',
        outTime: '',
        remarks: 'Transferred after this date',
      },
    ];

    await service.markClassAttendance(
      {
        classId: classId.toString(),
        section: 'A',
        date: '2026-12-04',
        defaultStatus: AttendanceStatus.PRESENT,
        expectedStudentCount: studentIds.length,
        records: [],
      },
      schoolId.toString(),
      new Types.ObjectId().toString(),
    );

    expect(existingAttendance.records).toHaveLength(4);
    expect(existingAttendance.records[3]).toMatchObject({
      student: formerStudentId,
      status: AttendanceStatus.ABSENT,
      remarks: 'Transferred after this date',
    });
  });

  it('groups daily summaries using the server timezone', async () => {
    attendanceModel.aggregate.mockResolvedValue([
      {
        _id: '2026-12-04',
        present: 2,
        absent: 1,
        late: 0,
        halfDay: 0,
        excused: 0,
        total: 3,
      },
    ]);

    const result = await service.getDailySummary(
      schoolId.toString(),
      '2026-12-04',
      '2026-12-04',
      classId.toString(),
      'A',
    );

    const pipeline = attendanceModel.aggregate.mock.calls[0][0];
    const groupStage = pipeline.find((stage: any) => stage.$group);
    expect(groupStage.$group._id.$dateToString.timezone).toBe(
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    );
    expect(result.data[0].date).toBe('2026-12-04');
  });
});
