import { Model } from 'mongoose';
import { ClassesService } from './classes.service';
import { ClassDocument } from '../../database/schemas/class.schema';
import { StudentDocument } from '../../database/schemas/student.schema';
import { TeacherDocument } from '../../database/schemas/teacher.schema';
import { SubjectDocument } from '../../database/schemas/subject.schema';
import { TenantDatabaseService } from '../../database/tenant-database.service';

describe('ClassesService', () => {
  it('persists room number when creating a class', async () => {
    let savedClass: any;
    const classModel: any = function (this: any, data: any) {
      Object.assign(this, data);
      this.save = jest.fn().mockImplementation(() => {
        savedClass = this;
        return Promise.resolve(this);
      });
    };
    classModel.findOne = jest.fn().mockResolvedValue(null);

    const service = new ClassesService(
      classModel as Model<ClassDocument>,
      {} as Model<StudentDocument>,
      {} as Model<TeacherDocument>,
      {} as Model<SubjectDocument>,
      {} as TenantDatabaseService,
    );

    await service.create(
      {
        name: 'E2E Grade 3',
        section: 'QA',
        roomNumber: 'E2E-R3',
        capacity: 24,
      },
      '507f1f77bcf86cd799439011',
    );

    expect(savedClass.roomNumber).toBe('E2E-R3');
  });
});
