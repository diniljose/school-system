import { BadRequestException } from '@nestjs/common';
import { Model } from 'mongoose';
import {
  AcademicYear,
  AcademicYearDocument,
} from '../../database/schemas/academic-year.schema';
import { School, SchoolDocument } from '../../database/schemas/school.schema';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { CreateAcademicYearDto } from './dto/create-academic-year.dto';
import { AcademicYearsService } from './academic-years.service';

describe('AcademicYearsService', () => {
  const service = new AcademicYearsService(
    {} as Model<AcademicYearDocument>,
    {} as Model<SchoolDocument>,
    {} as TenantDatabaseService,
  );

  it('rejects academic years whose end date is not after the start date', async () => {
    const dto = {
      name: '2026-27',
      startDate: '2026-08-01',
      endDate: '2026-06-30',
    } as CreateAcademicYearDto;

    await expect(
      service.create(dto, { schoolId: 'school-id' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('requires a school code before selecting a tenant academic-year collection', async () => {
    await expect(
      service.findAll({}, { isTenantUser: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('requires a year range for quick creation', async () => {
    await expect(
      service.quickCreate('Last year', { schoolId: 'school-id' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('quick-creates the first year with calendar-year date defaults', async () => {
    const savedDocuments: any[] = [];
    const model: any = function (this: any, data: any) {
      Object.assign(this, data);
      this.save = jest.fn().mockImplementation(() => Promise.resolve(this));
      savedDocuments.push(this);
    };
    model.findOne = jest.fn(() => {
      const query: any = {
        exec: jest.fn().mockResolvedValue(null),
      };
      query.sort = jest.fn(() => query);
      return query;
    });

    const tenantDatabase = {
      getTenantModel: jest.fn().mockResolvedValue(model),
    } as unknown as TenantDatabaseService;
    const quickCreateService = new AcademicYearsService(
      {} as Model<AcademicYearDocument>,
      {} as Model<SchoolDocument>,
      tenantDatabase,
    );

    const created = await quickCreateService.quickCreate('2025-26', {
      isTenantUser: true,
      schoolCode: 'SCHOOL-1',
      schoolId: 'school-id',
    });

    expect(created.startDate.toISOString().slice(0, 10)).toBe('2025-01-01');
    expect(created.endDate.toISOString().slice(0, 10)).toBe('2026-01-01');
    expect(savedDocuments).toHaveLength(1);
  });
});
