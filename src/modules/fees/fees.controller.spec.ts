import { BadRequestException } from '@nestjs/common';
import { UserRole } from '../../common/enums/roles.enum';
import { FeesService } from './fees.service';
import { FeesController } from './fees.controller';
import { QueryFeeDto } from './dto/query-fee.dto';

describe('FeesController.findAll', () => {
  const findAll = jest.fn();
  const controller = new FeesController({ findAll } as unknown as FeesService, { record: jest.fn() } as any);

  beforeEach(() => {
    findAll.mockClear();
  });

  it('uses the requested school for platform admins', async () => {
    const query = { schoolCode: 'SIA-001', limit: 1000 } as QueryFeeDto;

    await controller.findAll(UserRole.PLATFORM_ADMIN, null, query);

    expect(findAll).toHaveBeenCalledWith('SIA-001', query);
  });

  it('returns a clear error if platform admins do not select a school', async () => {
    await expect(
      controller.findAll(UserRole.PLATFORM_ADMIN, null, { limit: 1000 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(findAll).not.toHaveBeenCalled();
  });

  it('keeps tenant users scoped to their token school', async () => {
    const query = { schoolCode: 'OTHER-SCHOOL', limit: 1000 } as QueryFeeDto;

    await controller.findAll(UserRole.PRINCIPAL, 'SIA-001', query);

    expect(findAll).toHaveBeenCalledWith('SIA-001', query);
  });
});
