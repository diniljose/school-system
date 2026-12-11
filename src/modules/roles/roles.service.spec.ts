import { DEFAULT_SCHOOL_ROLES } from '../../database/schemas/role.schema';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { RolesService } from './roles.service';

describe('RolesService.initializeDefaultRoles', () => {
  it('adds missing default roles without replacing existing roles', async () => {
    const existingRoles = DEFAULT_SCHOOL_ROLES
      .filter((role) => role.code !== 'receptionist')
      .map((role) => ({ ...role, isActive: true }));
    const receptionistRole = DEFAULT_SCHOOL_ROLES.find((role) => role.code === 'receptionist');
    const roleModel = {
      find: jest.fn(() => ({ exec: jest.fn().mockResolvedValue(existingRoles) })),
      insertMany: jest.fn().mockResolvedValue([receptionistRole]),
    };
    const tenantDatabaseService = {
      getTenantModel: jest.fn().mockResolvedValue(roleModel),
    } as unknown as TenantDatabaseService;
    const service = new RolesService(tenantDatabaseService);

    const result = await service.initializeDefaultRoles({ schoolCode: 'TEST' });

    expect(roleModel.insertMany).toHaveBeenCalledWith([
      expect.objectContaining({ code: 'receptionist', isSystemRole: true }),
    ]);
    expect(result).toHaveLength(existingRoles.length + 1);
    expect(result.some((role) => role.code === 'receptionist')).toBe(true);
  });

  it('does not insert or overwrite roles when all defaults already exist', async () => {
    const existingRoles = DEFAULT_SCHOOL_ROLES.map((role) => ({ ...role, isActive: true }));
    const roleModel = {
      find: jest.fn(() => ({ exec: jest.fn().mockResolvedValue(existingRoles) })),
      insertMany: jest.fn(),
    };
    const tenantDatabaseService = {
      getTenantModel: jest.fn().mockResolvedValue(roleModel),
    } as unknown as TenantDatabaseService;
    const service = new RolesService(tenantDatabaseService);

    const result = await service.initializeDefaultRoles({ schoolCode: 'TEST' });

    expect(roleModel.insertMany).not.toHaveBeenCalled();
    expect(result).toEqual(existingRoles);
  });
});
