import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { SchoolsService } from './schools.service';

describe('School currency lock', () => {
  const make = (school: any, hasFees = false) => {
    const doc = { ...school, save: jest.fn().mockImplementation(function (this: any) { return Promise.resolve(this); }) };
    const schoolModel: any = { findById: jest.fn().mockReturnValue({ exec: () => Promise.resolve(doc) }) };
    const tenantDb: any = { getTenantModel: jest.fn().mockResolvedValue({ exists: jest.fn().mockResolvedValue(hasFees ? { _id: 1 } : null) }) };
    return { svc: new SchoolsService(schoolModel, {} as any, tenantDb), doc };
  };
  const active = { _id: 's1', code: 'ALP', status: 'active', settings: { currency: 'INR', timezone: 'Asia/Riyadh' } };

  it('lets a school save other settings with the same currency', async () => {
    const { svc, doc } = make(active);
    await svc.updateSettings('s1', { currency: 'inr', timezone: 'UTC' } as any, 'principal');
    expect(doc.settings).toMatchObject({ currency: 'INR', timezone: 'UTC' });
  });

  it('does not let a school change its own currency', async () => {
    const { svc } = make(active);
    await expect(svc.updateSettings('s1', { currency: 'USD' } as any, 'principal')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('does not let anyone change currency after fees exist', async () => {
    const { svc } = make(active, true);
    await expect(svc.updateSettings('s1', { currency: 'USD' } as any, 'platform_admin')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('lets the platform admin set currency before any fees exist', async () => {
    const { svc, doc } = make(active, false);
    await svc.updateSettings('s1', { currency: 'sar' } as any, 'platform_admin');
    expect(doc.settings.currency).toBe('SAR');
  });

  it('rejects codes that are not 3 letters', async () => {
    const { svc } = make(active);
    await expect(svc.updateSettings('s1', { currency: 'rupees' } as any, 'platform_admin')).rejects.toBeInstanceOf(BadRequestException);
  });
});
