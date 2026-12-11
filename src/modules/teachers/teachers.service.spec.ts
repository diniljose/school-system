import { Model } from 'mongoose';
import { ClassDocument } from '../../database/schemas/class.schema';
import { SubjectDocument } from '../../database/schemas/subject.schema';
import { TeacherDocument } from '../../database/schemas/teacher.schema';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { TeachersService } from './teachers.service';

describe('TeachersService', () => {
  it('maps a flat qualification into the persisted qualifications array on update', async () => {
    let update: any;
    const teacherModel: any = {
      findOneAndUpdate: jest.fn().mockImplementation((_query, updateDoc) => {
        update = updateDoc;
        return Promise.resolve({ _id: 'teacher-id' });
      }),
    };
    const service = new TeachersService(
      teacherModel as Model<TeacherDocument>,
      {} as Model<SubjectDocument>,
      {} as Model<ClassDocument>,
      {} as TenantDatabaseService,
    );

    await service.update(
      'teacher-id',
      { qualification: 'M.Ed' },
      'school-id',
    );

    expect(update.$set.qualification).toBeUndefined();
    expect(update.$set.qualifications).toEqual([
      {
        degree: 'M.Ed',
        institution: 'N/A',
        year: new Date().getFullYear(),
      },
    ]);
  });
});
