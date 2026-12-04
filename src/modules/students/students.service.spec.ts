import { Model, Types } from 'mongoose';
import {
  StudentDocument,
} from '../../database/schemas/student.schema';
import {
  AuditLog,
  AuditLogDocument,
} from '../../database/schemas/audit-log.schema';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { StudentsService } from './students.service';

describe('StudentsService reference persistence', () => {
  const schoolId = new Types.ObjectId();
  const classId = new Types.ObjectId();
  const academicYearId = new Types.ObjectId();

  it('stores school, class, and academic year references as ObjectIds on create', async () => {
    let createdData: any;
    const savedStudent = { _id: new Types.ObjectId() };
    const studentModel: any = jest.fn().mockImplementation((data) => {
      createdData = data;
      return {
        save: jest.fn().mockResolvedValue(savedStudent),
      };
    });
    studentModel.findOne = jest.fn().mockResolvedValue(null);

    const service = new StudentsService(
      studentModel as Model<StudentDocument>,
      {} as Model<AuditLogDocument>,
      {} as TenantDatabaseService,
    );

    await service.create(
      {
        firstName: 'Alex',
        lastName: 'Student',
        admissionNumber: 'ADM-001',
        currentClass: classId.toString(),
        currentAcademicYear: academicYearId.toString(),
      },
      schoolId.toString(),
    );

    expect(createdData.school).toBeInstanceOf(Types.ObjectId);
    expect(createdData.school.equals(schoolId)).toBe(true);
    expect(createdData.currentClass).toBeInstanceOf(Types.ObjectId);
    expect(createdData.currentClass.equals(classId)).toBe(true);
    expect(createdData.currentAcademicYear).toBeInstanceOf(Types.ObjectId);
    expect(createdData.currentAcademicYear.equals(academicYearId)).toBe(true);
  });

  it('keeps reference fields as ObjectIds when updating student placement', async () => {
    let update: any;
    const student = { _id: new Types.ObjectId() };
    const studentModel: any = {
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({ _id: student._id }),
      }),
      findOneAndUpdate: jest.fn().mockImplementation((_filter, updateDoc) => {
        update = updateDoc;
        return Promise.resolve(student);
      }),
    };

    const service = new StudentsService(
      studentModel as Model<StudentDocument>,
      {} as Model<AuditLogDocument>,
      {} as TenantDatabaseService,
    );

    await service.update(
      student._id.toString(),
      {
        currentClass: classId.toString(),
        currentAcademicYear: academicYearId.toString(),
      },
      schoolId.toString(),
    );

    expect(update.$set.school).toBeInstanceOf(Types.ObjectId);
    expect(update.$set.currentClass.equals(classId)).toBe(true);
    expect(update.$set.currentAcademicYear.equals(academicYearId)).toBe(true);
  });
});
