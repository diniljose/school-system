import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  SchoolEvent,
  EventDocument,
  EventStatus,
} from '../../database/schemas/event.schema';
import { CreateEventDto } from './dto/create-event.dto';
import { UpdateEventDto } from './dto/update-event.dto';
import { QueryEventDto } from './dto/query-event.dto';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { familyPlaces } from '../my-class/my-class.service';

export interface TenantContext {
  schoolCode?: string;
  isTenantUser?: boolean;
  /** the signed-in person; students and parents only see events meant for them */
  user?: any;
}

/** What a student or parent may not see on an event. */
const FAMILY_HIDDEN = '-budget -notes -createdBy -responsibleTeachers';

@Injectable()
export class EventsService {
  private readonly logger = new Logger(EventsService.name);

  constructor(
    @InjectModel(SchoolEvent.name)
    private eventModel: Model<EventDocument>,
    private tenantDatabaseService: TenantDatabaseService,
  ) {}

  private async getEventModel(
    context?: TenantContext,
  ): Promise<Model<EventDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<EventDocument>(
        context.schoolCode,
        'SchoolEvent',
      );
    }
    return this.eventModel;
  }

  /**
   * For a student or parent: only events for everyone or for their group, and for all classes or one of theirs.
   * Staff: null (no limit).
   */
  private async familyCondition(context?: TenantContext): Promise<any | null> {
    const role = context?.user?.role;
    if (role !== 'student' && role !== 'parent') return null;
    const places = await familyPlaces(this.tenantDatabaseService, context!.user).catch(() => []);
    const classIds = [...new Set(places.map(p => p.classId))].map(id => new Types.ObjectId(id));
    return {
      $and: [
        { $or: [{ visibility: { $exists: false } }, { visibility: { $size: 0 } }, { visibility: { $in: ['all', role === 'student' ? 'students' : 'parents'] } }] },
        { $or: [{ targetClasses: { $exists: false } }, { targetClasses: { $size: 0 } }, ...(classIds.length ? [{ targetClasses: { $in: classIds } }] : [])] },
      ],
    };
  }
  private async limitForFamily(filter: any, context?: TenantContext): Promise<boolean> {
    const cond = await this.familyCondition(context);
    if (!cond) return false;
    filter.$and = [...(filter.$and || []), cond];
    return true;
  }

  /**
   * Create a new event
   */
  /** An event ends on or after the day it starts; on a one-day event the end time is after the start time. */
  private checkEventDates(start?: any, end?: any, startTime?: string, endTime?: string) {
    const s = start ? new Date(start) : null, e = end ? new Date(end) : null;
    if (s && isNaN(+s)) throw new BadRequestException('Enter a valid start date.');
    if (e && isNaN(+e)) throw new BadRequestException('Enter a valid end date.');
    if (s && e && e.toISOString().slice(0, 10) < s.toISOString().slice(0, 10)) throw new BadRequestException('The end date cannot be before the start date.');
    if (s && e && startTime && endTime && e.toISOString().slice(0, 10) === s.toISOString().slice(0, 10) && endTime <= startTime) {
      throw new BadRequestException('On a one-day event the end time must be after the start time.');
    }
  }

  async create(
    dto: CreateEventDto,
    schoolId: string,
    createdBy: string,
    context?: TenantContext,
  ) {
    const eventModel = await this.getEventModel(context);
    this.checkEventDates(dto.startDate, dto.endDate, (dto as any).startTime, (dto as any).endTime);

    const eventData: any = {
      school: new Types.ObjectId(schoolId),
      title: dto.title,
      description: dto.description,
      type: dto.type,
      startDate: new Date(dto.startDate),
      endDate: new Date(dto.endDate),
      startTime: dto.startTime,
      endTime: dto.endTime,
      venue: dto.venue,
      organizer: dto.organizer,
      visibility: dto.visibility || ['all'],
      isHoliday: dto.isHoliday || false,
      isRecurring: dto.isRecurring || false,
      recurringPattern: dto.recurringPattern,
      budget: dto.budget,
      notes: dto.notes,
      color: dto.color,
      attachments: dto.attachments || [],
      createdBy: new Types.ObjectId(createdBy),
      isActive: true,
    };

    if (dto.targetClasses && dto.targetClasses.length) {
      eventData.targetClasses = dto.targetClasses.map(
        (id) => new Types.ObjectId(id),
      );
    }

    if (dto.academicYearId) {
      eventData.academicYear = new Types.ObjectId(dto.academicYearId);
    }

    // Auto-set status based on dates
    const now = new Date();
    const startDate = new Date(dto.startDate);
    const endDate = new Date(dto.endDate);

    if (now > endDate) {
      eventData.status = EventStatus.COMPLETED;
    } else if (now >= startDate && now <= endDate) {
      eventData.status = EventStatus.ONGOING;
    } else {
      eventData.status = EventStatus.UPCOMING;
    }

    const event = new eventModel(eventData);
    await event.save();

    this.logger.log(`Event created: ${dto.title} for school ${schoolId}`);

    return { success: true, message: 'Event created successfully', data: event };
  }

  /**
   * Get all events with filters and pagination
   */
  /** Midnight (server time) of the given day. */
  static startOfToday(now = new Date()): Date {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return d;
  }

  /**
   * Events that start today or later, or that are still running
   * (multi-day events whose end date has not passed yet).
   */
  static upcomingCondition(from: Date, now = new Date()) {
    return {
      $or: [
        { startDate: { $gte: from } },
        { endDate: { $gte: now } },
      ],
    };
  }

  async findAll(
    schoolId: string,
    query: QueryEventDto,
    context?: TenantContext,
  ) {
    const eventModel = await this.getEventModel(context);

    const filter: any = { isActive: true };
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }

    if (query.type) filter.type = query.type;
    if (query.status) filter.status = query.status;
    if (query.academicYearId) {
      filter.academicYear = new Types.ObjectId(query.academicYearId);
    }

    const and: any[] = [];

    if (query.upcoming) {
      // Upcoming = today's events + future events + events still running.
      // `fromDate` lets the browser pass its own local midnight so "today"
      // matches the school's time zone, not the server's.
      const from = query.fromDate ? new Date(query.fromDate) : EventsService.startOfToday();
      and.push(EventsService.upcomingCondition(from));
      if (!query.status) filter.status = { $ne: EventStatus.CANCELLED };
      if (query.toDate) filter.startDate = { $lte: new Date(query.toDate) };
    } else if (query.fromDate || query.toDate) {
      filter.startDate = {};
      if (query.fromDate) filter.startDate.$gte = new Date(query.fromDate);
      if (query.toDate) filter.startDate.$lte = new Date(query.toDate);
    }

    if (query.search) {
      const safe = String(query.search).trim().slice(0, 80).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      and.push({
        $or: [
          { title: { $regex: safe, $options: 'i' } },
          { description: { $regex: safe, $options: 'i' } },
          { venue: { $regex: safe, $options: 'i' } },
        ],
      });
    }
    if (and.length) filter.$and = and;
    const family = await this.limitForFamily(filter, context);

    const page = query.page || 1;
    const limit = query.limit || 20;
    const skip = (page - 1) * limit;

    const [events, total] = await Promise.all([
      (family
        ? eventModel.find(filter).select(FAMILY_HIDDEN).populate('targetClasses', 'name grade').populate('academicYear', 'name')
        : eventModel
        .find(filter)
        .populate('targetClasses', 'name grade')
        .populate('academicYear', 'name')
        .populate('createdBy', 'firstName lastName')
        .populate('responsibleTeachers', 'firstName lastName')
        .populate('assignedStudents', 'firstName lastName rollNumber')
        .populate('leaders', 'firstName lastName rollNumber'))
        .skip(skip)
        .limit(limit)
        .sort({ startDate: 1 }),
      eventModel.countDocuments(filter),
    ]);

    return {
      success: true,
      data: events,
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Get upcoming events (for dashboard and all users)
   */
  async getUpcomingEvents(
    schoolId: string,
    limitCount = 10,
    context?: TenantContext,
  ) {
    const eventModel = await this.getEventModel(context);
    const now = new Date();

    const filter: any = {
      isActive: true,
      status: { $ne: EventStatus.CANCELLED },
      ...EventsService.upcomingCondition(EventsService.startOfToday(now), now),
    };
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }

    const family = await this.limitForFamily(filter, context);
    const events = await eventModel
      .find(filter)
      .select(family ? FAMILY_HIDDEN : '')
      .populate('targetClasses', 'name')
      .sort({ startDate: 1 })
      .limit(limitCount);

    return { success: true, data: events };
  }

  /**
   * Get today's events
   */
  async getTodayEvents(schoolId: string, context?: TenantContext) {
    const eventModel = await this.getEventModel(context);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const filter: any = {
      isActive: true,
      $or: [
        { startDate: { $gte: today, $lt: tomorrow } },
        {
          startDate: { $lte: today },
          endDate: { $gte: today },
        },
      ],
    };
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }

    const family = await this.limitForFamily(filter, context);
    const events = await eventModel
      .find(filter)
      .select(family ? FAMILY_HIDDEN : '')
      .populate('targetClasses', 'name')
      .sort({ startDate: 1 });

    return { success: true, data: events };
  }

  /**
   * Get events for calendar view (month-wise)
   */
  async getCalendarEvents(
    schoolId: string,
    year: number,
    month: number,
    context?: TenantContext,
  ) {
    const eventModel = await this.getEventModel(context);
    const startOfMonth = new Date(year, month - 1, 1);
    const endOfMonth = new Date(year, month, 0, 23, 59, 59, 999);

    const filter: any = {
      isActive: true,
      $or: [
        { startDate: { $gte: startOfMonth, $lte: endOfMonth } },
        {
          startDate: { $lte: startOfMonth },
          endDate: { $gte: startOfMonth },
        },
      ],
    };
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }

    const family = await this.limitForFamily(filter, context);
    const events = await eventModel
      .find(filter)
      .select(family ? FAMILY_HIDDEN : '')
      .populate('targetClasses', 'name')
      .sort({ startDate: 1 });

    return { success: true, data: events };
  }

  /**
   * Get event by ID
   */
  async findById(id: string, schoolId: string, context?: TenantContext) {
    const eventModel = await this.getEventModel(context);

    const filter: any = { _id: id, isActive: true };
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }
    if (await this.limitForFamily(filter, context)) {
      const ev = await eventModel.findOne(filter).select(FAMILY_HIDDEN).populate('targetClasses', 'name grade').populate('academicYear', 'name startDate endDate');
      if (!ev) throw new NotFoundException('Event not found');
      return { success: true, data: ev };
    }

    const event = await eventModel
      .findOne(filter)
      .populate('targetClasses', 'name grade')
      .populate('academicYear', 'name startDate endDate')
      .populate('createdBy', 'firstName lastName')
      .populate('responsibleTeachers', 'firstName lastName email employeeId')
      .populate('assignedStudents', 'firstName lastName rollNumber admissionNumber')
      .populate('leaders', 'firstName lastName rollNumber admissionNumber');

    if (!event) {
      throw new NotFoundException('Event not found');
    }

    return { success: true, data: event };
  }

  /**
   * Update event
   */
  async update(
    id: string,
    dto: UpdateEventDto,
    schoolId: string,
    context?: TenantContext,
  ) {
    const eventModel = await this.getEventModel(context);

    const filter: any = { _id: id };
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }

    if (dto.startDate || dto.endDate || (dto as any).startTime || (dto as any).endTime) {
      const cur: any = await eventModel.findOne(filter).select('startDate endDate startTime endTime').lean();
      this.checkEventDates(dto.startDate || cur?.startDate, dto.endDate || cur?.endDate, (dto as any).startTime ?? cur?.startTime, (dto as any).endTime ?? cur?.endTime);
    }
    const updateData: any = { ...dto };
    if (dto.startDate) updateData.startDate = new Date(dto.startDate);
    if (dto.endDate) updateData.endDate = new Date(dto.endDate);
    if (dto.academicYearId) {
      updateData.academicYear = new Types.ObjectId(dto.academicYearId);
      delete updateData.academicYearId;
    }
    if (dto.targetClasses) {
      updateData.targetClasses = dto.targetClasses.map(
        (id) => new Types.ObjectId(id),
      );
    }
    // Handle participant arrays - convert to ObjectIds
    if (dto.responsibleTeachers) {
      updateData.responsibleTeachers = dto.responsibleTeachers.map(
        (id) => new Types.ObjectId(id),
      );
    }
    if (dto.assignedStudents) {
      updateData.assignedStudents = dto.assignedStudents.map(
        (id) => new Types.ObjectId(id),
      );
    }
    if (dto.leaders) {
      updateData.leaders = dto.leaders.map(
        (id) => new Types.ObjectId(id),
      );
    }

    const event = await eventModel.findOneAndUpdate(
      filter,
      { $set: updateData },
      { new: true },
    );

    if (!event) {
      throw new NotFoundException('Event not found');
    }

    return { success: true, message: 'Event updated', data: event };
  }

  /**
   * Delete event (soft delete)
   */
  async remove(id: string, schoolId: string, context?: TenantContext) {
    const eventModel = await this.getEventModel(context);

    const filter: any = { _id: id };
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }

    const event = await eventModel.findOneAndUpdate(
      filter,
      { $set: { isActive: false } },
      { new: true },
    );

    if (!event) {
      throw new NotFoundException('Event not found');
    }

    return { success: true, message: 'Event deleted' };
  }

  /**
   * Cancel an event
   */
  async cancelEvent(id: string, schoolId: string, context?: TenantContext) {
    return this.update(
      id,
      { status: EventStatus.CANCELLED },
      schoolId,
      context,
    );
  }

  /**
   * Get event statistics
   */
  async getEventStats(
    schoolId: string,
    academicYearId?: string,
    context?: TenantContext,
  ) {
    const eventModel = await this.getEventModel(context);

    const filter: any = { isActive: true };
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }
    if (academicYearId) {
      filter.academicYear = new Types.ObjectId(academicYearId);
    }

    const [total, upcoming, ongoing, completed, cancelled, typeWise] =
      await Promise.all([
        eventModel.countDocuments(filter),
        eventModel.countDocuments({
          ...filter,
          status: EventStatus.UPCOMING,
        }),
        eventModel.countDocuments({
          ...filter,
          status: EventStatus.ONGOING,
        }),
        eventModel.countDocuments({
          ...filter,
          status: EventStatus.COMPLETED,
        }),
        eventModel.countDocuments({
          ...filter,
          status: EventStatus.CANCELLED,
        }),
        eventModel.aggregate([
          { $match: filter },
          { $group: { _id: '$type', count: { $sum: 1 } } },
          { $sort: { count: -1 } },
        ]),
      ]);

    return {
      success: true,
      data: {
        total,
        upcoming,
        ongoing,
        completed,
        cancelled,
        typeWise,
      },
    };
  }
}
