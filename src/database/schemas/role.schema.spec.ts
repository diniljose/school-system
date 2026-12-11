import { DEFAULT_SCHOOL_ROLES } from './role.schema';

describe('DEFAULT_SCHOOL_ROLES', () => {
  it('grants receptionists only the approved front-desk permissions', () => {
    const receptionist = DEFAULT_SCHOOL_ROLES.find((role) => role.code === 'receptionist');

    expect(receptionist).toBeDefined();
    expect(receptionist?.isSystemRole).toBe(true);
    expect(receptionist?.permissions).toEqual([
      'dashboard:view',
      'student:view',
      'parent:view',
      'event:view',
      'notification:view',
      'enrollment:view',
      'enrollment:create',
    ]);
  });
});
