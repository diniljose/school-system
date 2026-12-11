import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { School, SchoolDocument } from '../../database/schemas/school.schema';
import {
  DEFAULT_BRANDING,
  PUBLIC_BRANDING_FIELDS,
  SchoolBranding,
} from './branding.defaults';
import { UpdateBrandingDto } from './dto/update-branding.dto';

interface UserContext {
  school?: string;
  schoolId?: string;
  schoolCode?: string;
}

@Injectable()
export class BrandingService {
  private readonly logger = new Logger(BrandingService.name);
  /** Tiny in-memory cache for the public endpoint (login page traffic). */
  private readonly publicCache = new Map<string, { at: number; data: any }>();
  private static readonly PUBLIC_TTL_MS = 60_000;

  constructor(
    @InjectModel(School.name) private readonly schoolModel: Model<SchoolDocument>,
  ) {}

  /** Merge stored branding over defaults (deep for `report`). */
  merge(stored?: Partial<SchoolBranding> | null): SchoolBranding {
    const s = (stored || {}) as Partial<SchoolBranding>;
    return {
      ...DEFAULT_BRANDING,
      ...s,
      report: { ...DEFAULT_BRANDING.report, ...(s.report || {}) },
      quickActions: Array.isArray(s.quickActions) ? s.quickActions : DEFAULT_BRANDING.quickActions,
      hiddenModules: Array.isArray(s.hiddenModules) ? s.hiddenModules : [],
    };
  }

  private async findSchool(ctx: UserContext): Promise<SchoolDocument> {
    const id = ctx.school || ctx.schoolId;
    let school: SchoolDocument | null = null;
    if (id && Types.ObjectId.isValid(id)) {
      school = await this.schoolModel.findById(id).exec();
    }
    if (!school && ctx.schoolCode) {
      school = await this.schoolModel.findOne({ code: ctx.schoolCode }).exec();
    }
    if (!school) throw new NotFoundException('School not found for this account');
    return school;
  }

  private withIdentity(school: SchoolDocument, branding: SchoolBranding) {
    return {
      ...branding,
      displayName: branding.displayName || school.name,
      logoUrl: branding.logoUrl || school.logo || '',
      school: {
        id: school._id,
        name: school.name,
        code: school.code,
        address: [school.address, school.city, school.state, school.country].filter(Boolean).join(', '),
        phone: school.phone || '',
        email: school.email || '',
        website: school.website || '',
      },
    };
  }

  async getForUser(ctx: UserContext) {
    if (!ctx.school && !ctx.schoolId && !ctx.schoolCode) {
      // Platform admins without a school get the platform defaults.
      return { ...DEFAULT_BRANDING, displayName: 'School Portal', school: null };
    }
    const school = await this.findSchool(ctx);
    return this.withIdentity(school, this.merge(school.branding));
  }

  async update(ctx: UserContext, dto: UpdateBrandingDto) {
    const school = await this.findSchool(ctx);
    const current = this.merge(school.branding);
    const next: SchoolBranding = this.merge({
      ...current,
      ...dto,
      report: { ...current.report, ...(dto.report || {}) },
    } as any);

    if (next.quickActions.length === 0) {
      throw new BadRequestException('Keep at least one quick action');
    }

    // Strip derived fields so only real configuration is stored.
    delete (next as any).school;
    school.branding = next;
    school.markModified('branding');
    await school.save();
    this.publicCache.delete(school.code?.toLowerCase());
    this.logger.log(`Branding updated for school ${school.code}`);
    return this.withIdentity(school, next);
  }

  async reset(ctx: UserContext) {
    const school = await this.findSchool(ctx);
    school.branding = null;
    school.markModified('branding');
    await school.save();
    this.publicCache.delete(school.code?.toLowerCase());
    return this.withIdentity(school, this.merge(null));
  }

  /** Branding safe to show before login (no internal config). */
  async getPublic(code: string) {
    const key = String(code || '').trim().toLowerCase();
    if (!key || key.length > 40) throw new NotFoundException('School not found');

    const cached = this.publicCache.get(key);
    if (cached && Date.now() - cached.at < BrandingService.PUBLIC_TTL_MS) return cached.data;

    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const school = await this.schoolModel
      .findOne({
        $or: [{ code: new RegExp(`^${escaped}$`, 'i') }, { slug: key }],
        isActive: true,
      })
      .select('name code logo branding')
      .lean()
      .exec();
    if (!school) throw new NotFoundException('School not found');

    const merged = this.merge((school as any).branding);
    const data: Record<string, any> = { name: school.name, code: school.code };
    for (const field of PUBLIC_BRANDING_FIELDS) data[field] = merged[field];
    data.displayName = merged.displayName || school.name;
    data.logoUrl = merged.logoUrl || (school as any).logo || '';

    this.publicCache.set(key, { at: Date.now(), data });
    return data;
  }
}
