import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { BrandingService } from './branding.service';
import { DEFAULT_BRANDING } from './branding.defaults';
import { UpdateBrandingDto } from './dto/update-branding.dto';

describe('BrandingService', () => {
  const makeSchool = (branding: any = null) => {
    const doc: any = {
      _id: '64b000000000000000000001',
      name: 'Green Valley School',
      code: 'GVS',
      logo: '',
      branding,
      markModified: jest.fn(),
      save: jest.fn().mockResolvedValue(true),
    };
    return doc;
  };

  const makeModel = (school: any) => ({
    findById: jest.fn().mockReturnValue({ exec: () => Promise.resolve(school) }),
    findOne: jest.fn().mockReturnValue({
      exec: () => Promise.resolve(school),
      select: () => ({ lean: () => ({ exec: () => Promise.resolve(school) }) }),
    }),
  });

  it('falls back to defaults when nothing is stored', () => {
    const service = new BrandingService(makeModel(null) as any);
    const merged = service.merge(null);
    expect(merged.primary).toBe(DEFAULT_BRANDING.primary);
    expect(merged.report.signatures).toEqual(DEFAULT_BRANDING.report.signatures);
  });

  it('deep-merges report settings and keeps defaults for missing keys', () => {
    const service = new BrandingService(makeModel(null) as any);
    const merged = service.merge({ report: { watermark: true } } as any);
    expect(merged.report.watermark).toBe(true);
    expect(merged.report.headerStyle).toBe('band');
  });

  it('updates and persists branding, using school name as display name', async () => {
    const school = makeSchool();
    const service = new BrandingService(makeModel(school) as any);
    const res: any = await service.update({ school: school._id }, { primary: '#123456' } as any);
    expect(school.save).toHaveBeenCalled();
    expect(school.branding.primary).toBe('#123456');
    expect(res.displayName).toBe('Green Valley School');
  });

  it('returns only public fields for the login page', async () => {
    const school = makeSchool({ primary: '#111111', quickActions: ['x'] });
    const service = new BrandingService(makeModel(school) as any);
    const res: any = await service.getPublic('gvs');
    expect(res.primary).toBe('#111111');
    expect(res.quickActions).toBeUndefined();
    expect(res.report).toBeUndefined();
  });

  it('rejects invalid colours and unknown options in the DTO', () => {
    const dto = plainToInstance(UpdateBrandingDto, { primary: 'red', radius: 'blobby' });
    const errors = validateSync(dto);
    expect(errors.map((e) => e.property).sort()).toEqual(['primary', 'radius']);
  });

  it('accepts a valid DTO with nested report options', () => {
    const dto = plainToInstance(UpdateBrandingDto, {
      primary: '#0faaa1',
      density: 'compact',
      report: { headerStyle: 'classic', signatures: ['Principal'] },
    });
    expect(validateSync(dto)).toHaveLength(0);
  });

  it('accepts empty image fields (no logo) and the full studio payload', () => {
    const dto = plainToInstance(UpdateBrandingDto, {
      preset: 'ivy', displayName: 'Alphonsa english medium school', logoUrl: '', faviconUrl: '', loginHeroUrl: '',
      primary: '#1f4e79', accent: '#b8860b', mode: 'light', radius: 'sharp', density: 'comfortable', glass: 15,
      background: 'plain', sidebarStyle: 'brand', navLayout: 'sidebar', defaultPageSize: 25,
      quickActions: ['add-student'], hiddenModules: [],
      report: { showLogo: true, headerStyle: 'band', signatures: ['Principal'], paper: 'A4' },
    });
    expect(validateSync(dto)).toHaveLength(0);
  });

  it('still rejects a non-image logo value', () => {
    const dto = plainToInstance(UpdateBrandingDto, { logoUrl: 'javascript:alert(1)' });
    expect(validateSync(dto).map(e => e.property)).toEqual(['logoUrl']);
  });
});
