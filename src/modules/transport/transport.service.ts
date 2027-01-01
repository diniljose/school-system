import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Transport, TransportDocument, VehicleStatus } from '../../database/schemas/transport.schema';
import { StudentDocument } from '../../database/schemas/student.schema';
import {
  CreateTransportDto,
  UpdateTransportDto,
  QueryTransportDto,
  UpdateLocationDto,
  AssignStudentsDto,
  QueryTransportStudentsDto,
  UpdateStudentTransportDto,
} from './dto';
import { buildPaginatedResult, PaginatedResult } from '../../common/interfaces/paginated-result.interface';
import { TenantDatabaseService } from '../../database/tenant-database.service';

@Injectable()
export class TransportService {
  constructor(
    @InjectModel(Transport.name) private transportModel: Model<TransportDocument>,
    private tenantDatabaseService: TenantDatabaseService,
  ) {}

  private getStudentModel(schoolCode: string) {
    if (!schoolCode) {
      throw new BadRequestException('A school context is required to manage transport students');
    }
    return this.tenantDatabaseService.getTenantModel<StudentDocument>(schoolCode, 'Student');
  }

  /**
   * Create a new transport vehicle/route
   */
  /** the same plate written with other spaces, dashes or letter case still counts as the same vehicle */
  private plateMatch(plate: string): RegExp {
    const core = String(plate || '').replace(/[\s-]/g, '').split('').map((ch) => ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s-]*');
    return new RegExp(`^[\\s-]*${core}[\\s-]*$`, 'i');
  }

  async create(schoolId: string, dto: CreateTransportDto): Promise<TransportDocument> {
    dto.vehicleNumber = String(dto.vehicleNumber || '').trim().toUpperCase();
    const existing = await this.transportModel.findOne({
      school: new Types.ObjectId(schoolId),
      vehicleNumber: this.plateMatch(dto.vehicleNumber),
    });
    if (existing) {
      throw new ConflictException(`A vehicle with number ${dto.vehicleNumber} is already added.`);
    }

    const transport = new this.transportModel({
      school: new Types.ObjectId(schoolId),
      ...dto,
    });
    return transport.save();
  }

  /**
   * Find all vehicles/routes for a school with pagination & filters
   */
  async findAll(
    schoolId: string,
    query: QueryTransportDto,
  ): Promise<PaginatedResult<TransportDocument>> {
    const { search, status, routeName, vehicleType, page = 1, limit = 10 } = query;
    const filter: any = { school: new Types.ObjectId(schoolId) };

    if (status) filter.status = status;
    if (routeName) filter.routeName = { $regex: routeName, $options: 'i' };
    if (vehicleType) filter.vehicleType = vehicleType;
    if (search) {
      filter.$or = [
        { vehicleNumber: { $regex: search, $options: 'i' } },
        { routeName: { $regex: search, $options: 'i' } },
        { 'driver.name': { $regex: search, $options: 'i' } },
      ];
    }

    const skip = (page - 1) * limit;
    const [data, total] = await Promise.all([
      this.transportModel
        .find(filter)
        .populate('assignedStudents.student', 'firstName lastName admissionNumber class')
        .sort({ routeName: 1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.transportModel.countDocuments(filter).exec(),
    ]);

    return buildPaginatedResult(data as any[], total, page, limit);
  }

  /**
   * Find a single vehicle/route by ID
   */
  async findById(schoolId: string, id: string): Promise<TransportDocument> {
    const transport = await this.transportModel
      .findOne({ _id: new Types.ObjectId(id), school: new Types.ObjectId(schoolId) })
      .populate('assignedStudents.student', 'firstName lastName admissionNumber class phone')
      .exec();

    if (!transport) {
      throw new NotFoundException('Transport vehicle not found');
    }
    return transport;
  }

  /**
   * Update vehicle/route details
   */
  async update(
    schoolId: string,
    id: string,
    dto: UpdateTransportDto,
  ): Promise<TransportDocument> {
    // Check for duplicate vehicle number if being changed
    if (dto.vehicleNumber) {
      dto.vehicleNumber = String(dto.vehicleNumber).trim().toUpperCase();
      const existing = await this.transportModel.findOne({
        school: new Types.ObjectId(schoolId),
        vehicleNumber: this.plateMatch(dto.vehicleNumber),
        _id: { $ne: new Types.ObjectId(id) },
      });
      if (existing) {
        throw new ConflictException(`A vehicle with number ${dto.vehicleNumber} is already added.`);
      }
    }

    const transport = await this.transportModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(id), school: new Types.ObjectId(schoolId) },
        { $set: dto },
        { new: true, runValidators: true },
      )
      .exec();

    if (!transport) {
      throw new NotFoundException('Transport vehicle not found');
    }
    return transport;
  }

  /**
   * Delete a vehicle/route
   */
  async remove(schoolId: string, id: string): Promise<void> {
    const vehicle = await this.transportModel.findOne({
      _id: new Types.ObjectId(id),
      school: new Types.ObjectId(schoolId),
    });
    if (!vehicle) {
      throw new NotFoundException('Transport vehicle not found');
    }
    if (vehicle.assignedStudents?.length) {
      throw new BadRequestException('Remove assigned students before deleting this route');
    }
    await vehicle.deleteOne();
  }

  /**
   * Update vehicle status
   */
  async updateStatus(
    schoolId: string,
    id: string,
    status: VehicleStatus,
  ): Promise<TransportDocument> {
    const transport = await this.transportModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(id), school: new Types.ObjectId(schoolId) },
        { $set: { status } },
        { new: true },
      )
      .exec();
    if (!transport) {
      throw new NotFoundException('Transport vehicle not found');
    }
    return transport;
  }

  // ————————————————————————————————————————————————————
  // GPS Tracking
  // ————————————————————————————————————————————————————

  /**
   * Update the current GPS location for a vehicle
   */
  async updateLocation(
    schoolId: string,
    id: string,
    dto: UpdateLocationDto,
  ): Promise<TransportDocument> {
    const now = new Date();
    const transport = await this.transportModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(id), school: new Types.ObjectId(schoolId) },
        {
          $set: {
            currentLocation: {
              latitude: dto.latitude,
              longitude: dto.longitude,
              speed: dto.speed,
              heading: 0,
              lastUpdated: now,
            },
          },
          $push: {
            trackingHistory: {
              $each: [
                {
                  latitude: dto.latitude,
                  longitude: dto.longitude,
                  speed: dto.speed,
                  timestamp: now,
                },
              ],
              $slice: -500, // Keep last 500 tracking points
            },
          },
        },
        { new: true },
      )
      .exec();

    if (!transport) {
      throw new NotFoundException('Transport vehicle not found');
    }
    return transport;
  }

  /**
   * Get the current location of a vehicle
   */
  async getLocation(schoolId: string, id: string) {
    const transport = await this.transportModel
      .findOne(
        { _id: new Types.ObjectId(id), school: new Types.ObjectId(schoolId) },
        { currentLocation: 1, vehicleNumber: 1, routeName: 1, status: 1 },
      )
      .lean()
      .exec();

    if (!transport) {
      throw new NotFoundException('Transport vehicle not found');
    }
    return transport;
  }

  /**
   * Get all active vehicle locations for a school (fleet overview)
   */
  async getAllLocations(schoolId: string) {
    return this.transportModel
      .find(
        { school: new Types.ObjectId(schoolId), status: VehicleStatus.ACTIVE },
        {
          vehicleNumber: 1,
          routeName: 1,
          currentLocation: 1,
          'driver.name': 1,
          'driver.phone': 1,
        },
      )
      .lean()
      .exec();
  }

  /**
   * Get tracking history for a vehicle (for route replay)
   */
  async getTrackingHistory(schoolId: string, id: string) {
    const transport = await this.transportModel
      .findOne(
        { _id: new Types.ObjectId(id), school: new Types.ObjectId(schoolId) },
        { trackingHistory: 1, vehicleNumber: 1 },
      )
      .lean()
      .exec();
    if (!transport) {
      throw new NotFoundException('Transport vehicle not found');
    }
    return transport;
  }

  // ————————————————————————————————————————————————————
  // Student Assignment
  // ————————————————————————————————————————————————————

  async getStudentRoster(schoolId: string, schoolCode: string, vehicleId: string) {
    const vehicle = await this.transportModel
      .findOne({ _id: new Types.ObjectId(vehicleId), school: new Types.ObjectId(schoolId) })
      .select('vehicleNumber routeName capacity assignedStudents')
      .lean()
      .exec();
    if (!vehicle) {
      throw new NotFoundException('Transport vehicle not found');
    }

    const assignments = vehicle.assignedStudents || [];
    const studentIds = assignments.map((assignment: any) => assignment.student);
    const StudentModel = await this.getStudentModel(schoolCode);
    const students = await StudentModel.find({ _id: { $in: studentIds } })
      .select('firstName lastName admissionNumber currentClass currentSection transportInfo status')
      .lean()
      .exec();
    const studentsById = new Map(students.map((student: any) => [student._id.toString(), student]));
    const assignedStudents = assignments.flatMap((assignment: any) => {
      const student = studentsById.get(assignment.student.toString());
      return student ? [{
        ...student,
        transportInfo: student.transportInfo,
        stop: assignment.stop || '',
        pickupTime: assignment.pickupTime || '',
        dropTime: assignment.dropTime || '',
      }] : [];
    });

    return {
      vehicle: {
        _id: vehicle._id,
        vehicleNumber: vehicle.vehicleNumber,
        routeName: vehicle.routeName,
        capacity: vehicle.capacity,
      },
      assignedStudents,
      assignedCount: assignments.length,
      unresolvedCount: assignments.length - assignedStudents.length,
      availableSeats: Math.max(0, vehicle.capacity - assignments.length),
    };
  }

  async getEligibleStudents(
    schoolId: string,
    schoolCode: string,
    vehicleId: string,
    query: QueryTransportStudentsDto,
  ) {
    const vehicleExists = await this.transportModel.exists({
      _id: new Types.ObjectId(vehicleId),
      school: new Types.ObjectId(schoolId),
    });
    if (!vehicleExists) {
      throw new NotFoundException('Transport vehicle not found');
    }

    const StudentModel = await this.getStudentModel(schoolCode);
    const page = query.page || 1;
    const limit = query.limit || 30;
    const vehicles = await this.transportModel
      .find({ school: new Types.ObjectId(schoolId) })
      .select('assignedStudents.student')
      .lean()
      .exec();
    const assignedIds = vehicles.flatMap((vehicle: any) =>
      (vehicle.assignedStudents || []).map((assignment: any) => assignment.student),
    );
    const filter: any = {
      _id: { $nin: assignedIds },
      status: 'active',
    };

    if (query.classId) filter.currentClass = new Types.ObjectId(query.classId);
    if (query.section) filter.currentSection = query.section;
    if (query.search?.trim()) {
      const escapedSearch = query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const search = new RegExp(escapedSearch, 'i');
      filter.$or = [
        { firstName: search },
        { lastName: search },
        { admissionNumber: search },
      ];
    }

    const [students, total] = await Promise.all([
      StudentModel.find(filter)
        .select('firstName lastName admissionNumber currentClass currentSection')
        .sort({ firstName: 1, lastName: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      StudentModel.countDocuments(filter).exec(),
    ]);

    return buildPaginatedResult(students as any[], total, page, limit);
  }

  async updateStudentDistance(
    schoolId: string,
    schoolCode: string,
    vehicleId: string,
    studentId: string,
    dto: UpdateStudentTransportDto,
  ) {
    const assignmentExists = await this.transportModel.exists({
      _id: new Types.ObjectId(vehicleId),
      school: new Types.ObjectId(schoolId),
      'assignedStudents.student': new Types.ObjectId(studentId),
    });
    if (!assignmentExists) {
      throw new NotFoundException('Student is not assigned to this route');
    }

    const StudentModel = await this.getStudentModel(schoolCode);
    const student = await StudentModel.findByIdAndUpdate(
      studentId,
      {
        $set: {
          'transportInfo.usesTransport': true,
          'transportInfo.distanceKm': dto.distanceKm,
        },
      },
      { new: true, runValidators: true },
    )
      .select('firstName lastName admissionNumber transportInfo')
      .lean()
      .exec();
    if (!student) {
      throw new NotFoundException('Student record not found');
    }
    return student;
  }

  /**
   * Assign students to a vehicle/route
   */
  async assignStudents(
    schoolId: string,
    schoolCode: string,
    id: string,
    dto: AssignStudentsDto,
  ): Promise<TransportDocument> {
    const transport = await this.transportModel
      .findOne({ _id: new Types.ObjectId(id), school: new Types.ObjectId(schoolId) })
      .exec();
    if (!transport) {
      throw new NotFoundException('Transport vehicle not found');
    }

    const requestedAssignments: { studentId: string; distanceKm?: number; stop?: string }[] =
      dto.students || (dto.studentIds || []).map(studentId => ({ studentId }));
    if (requestedAssignments.length === 0) {
      throw new BadRequestException('Select at least one student to assign');
    }
    const studentIds = requestedAssignments.map(assignment => assignment.studentId);
    if (new Set(studentIds).size !== studentIds.length) {
      throw new BadRequestException('A student can only be selected once');
    }

    // Check capacity
    const currentCount = transport.assignedStudents?.length || 0;
    if (currentCount + studentIds.length > transport.capacity) {
      throw new BadRequestException(
        `Cannot assign ${studentIds.length} students. Vehicle capacity is ${transport.capacity}, currently ${currentCount} assigned.`,
      );
    }

    // Verify students exist
    const StudentModel = await this.getStudentModel(schoolCode);
    const students = await StudentModel
      .find({
        _id: { $in: studentIds.map((sid) => new Types.ObjectId(sid)) },
        status: 'active',
      })
      .select('_id')
      .lean()
      .exec();

    if (students.length !== studentIds.length) {
      throw new BadRequestException('One or more students are inactive or no longer available');
    }

    // Check if any student is already assigned to another vehicle
    const alreadyAssigned = await this.transportModel
      .find({
        school: new Types.ObjectId(schoolId),
        _id: { $ne: new Types.ObjectId(id) },
        'assignedStudents.student': { $in: studentIds.map((studentId) => new Types.ObjectId(studentId)) },
      })
      .select('vehicleNumber assignedStudents.student')
      .lean()
      .exec();

    if (alreadyAssigned.length > 0) {
      throw new ConflictException(
        `Some students are already assigned to vehicle(s): ${alreadyAssigned.map((v) => v.vehicleNumber).join(', ')}`,
      );
    }
    const alreadyOnThisRoute = transport.assignedStudents?.some(assignment =>
      studentIds.includes(assignment.student.toString()),
    );
    if (alreadyOnThisRoute) {
      throw new ConflictException('One or more selected students are already assigned to this route');
    }

    // a chosen stop must be one of this route's stops; its times are copied so parents see them
    const stopsByName = new Map<string, any>(((transport as any).stops || []).map((st: any) => [String(st.name || '').trim().toLowerCase(), st]));
    const newAssignments = requestedAssignments.map((assignment) => {
      const wanted = String(assignment.stop || '').trim();
      const st = wanted ? stopsByName.get(wanted.toLowerCase()) : undefined;
      if (wanted && !st) throw new BadRequestException(`"${wanted}" is not a stop on this route. Pick one from the list.`);
      return {
        student: new Types.ObjectId(assignment.studentId),
        stop: st?.name || '',
        pickupTime: st?.pickupTime || '',
        dropTime: st?.dropTime || '',
      };
    });

    const updated = await this.transportModel
      .findOneAndUpdate(
        {
          _id: new Types.ObjectId(id),
          school: new Types.ObjectId(schoolId),
          'assignedStudents.student': { $nin: studentIds.map((studentId) => new Types.ObjectId(studentId)) },
        },
        { $push: { assignedStudents: { $each: newAssignments } } },
        { new: true },
      )
      .exec();
    if (!updated) {
      throw new ConflictException('One or more students were assigned to this route by another user');
    }

    await StudentModel.bulkWrite(requestedAssignments.map((assignment) => {
      const fields: Record<string, boolean | number> = { 'transportInfo.usesTransport': true };
      if (assignment.distanceKm !== undefined) {
        fields['transportInfo.distanceKm'] = assignment.distanceKm;
      }
      return {
        updateOne: {
          filter: { _id: new Types.ObjectId(assignment.studentId) },
          update: { $set: fields },
        },
      };
    }));

    return updated;
  }

  /**
   * Remove a student from a vehicle/route
   */
  async removeStudent(
    schoolId: string,
    schoolCode: string,
    vehicleId: string,
    studentId: string,
  ): Promise<TransportDocument> {
    const vehicle = await this.transportModel.findOne({
      _id: new Types.ObjectId(vehicleId),
      school: new Types.ObjectId(schoolId),
    });
    if (!vehicle) {
      throw new NotFoundException('Transport vehicle not found');
    }
    const hadAssignment = vehicle.assignedStudents?.some(
      assignment => assignment.student.toString() === studentId,
    ) || false;

    const transport = await this.transportModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(vehicleId), school: new Types.ObjectId(schoolId) },
        {
          $pull: {
            assignedStudents: { student: new Types.ObjectId(studentId) },
          },
        },
        { new: true },
      )
      .exec();

    if (!transport) {
      throw new NotFoundException('Transport vehicle not found');
    }
    if (hadAssignment) {
      const remainsAssigned = await this.transportModel.exists({
        school: new Types.ObjectId(schoolId),
        'assignedStudents.student': new Types.ObjectId(studentId),
      });
      if (!remainsAssigned) {
        const StudentModel = await this.getStudentModel(schoolCode);
        await StudentModel.updateOne(
          { _id: new Types.ObjectId(studentId) },
          {
            $set: { 'transportInfo.usesTransport': false },
            $unset: { 'transportInfo.distanceKm': '' },
          },
        ).exec();
      }
    }
    return transport;
  }

  /**
   * Get a student's transport assignment
   */
  async getStudentTransport(schoolId: string, schoolCode: string, studentId: string): Promise<any> {
    const transport = await this.transportModel
      .findOne({
        school: new Types.ObjectId(schoolId),
        'assignedStudents.student': new Types.ObjectId(studentId),
      })
      .lean()
      .exec();

    if (!transport) return null;

    const StudentModel = await this.getStudentModel(schoolCode);
    const student = await StudentModel.findById(studentId)
      .select('firstName lastName admissionNumber currentClass currentSection transportInfo')
      .lean()
      .exec();
    const assignment = transport.assignedStudents?.find(
      (item: any) => item.student.toString() === studentId,
    );
    // only what this child's family needs: never the other children on the bus, costs or tracking history
    const { assignedStudents, trackingHistory, maintenance, ...vehicle } = transport as any;
    return { ...vehicle, student, assignment, seatsTaken: (assignedStudents || []).length };
  }

  // ————————————————————————————————————————————————————
  // Maintenance
  // ————————————————————————————————————————————————————

  /**
   * Add a maintenance record
   */
  async addMaintenance(
    schoolId: string,
    id: string,
    record: {
      date: Date;
      type: string;
      description: string;
      cost: number;
      vendor: string;
      nextDueDate?: Date;
    },
  ): Promise<TransportDocument> {
    const transport = await this.transportModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(id), school: new Types.ObjectId(schoolId) },
        { $push: { maintenance: record } },
        { new: true },
      )
      .exec();
    if (!transport) {
      throw new NotFoundException('Transport vehicle not found');
    }
    return transport;
  }

  /**
   * Get vehicles with upcoming maintenance due
   */
  async getUpcomingMaintenance(schoolId: string) {
    const thirtyDaysFromNow = new Date();
    thirtyDaysFromNow.setDate(thirtyDaysFromNow.getDate() + 30);

    return this.transportModel
      .find({
        school: new Types.ObjectId(schoolId),
        'maintenance.nextDueDate': { $lte: thirtyDaysFromNow },
      })
      .select('vehicleNumber routeName maintenance')
      .lean()
      .exec();
  }

  // ————————————————————————————————————————————————————
  // Statistics
  // ————————————————————————————————————————————————————

  /**
   * Get transport stats for a school
   */
  async getStats(schoolId: string) {
    const schoolOid = new Types.ObjectId(schoolId);
    const [
      totalVehicles,
      activeVehicles,
      totalStudentsTransported,
      vehiclesByStatus,
    ] = await Promise.all([
      this.transportModel.countDocuments({ school: schoolOid }),
      this.transportModel.countDocuments({ school: schoolOid, status: VehicleStatus.ACTIVE }),
      this.transportModel.aggregate([
        { $match: { school: schoolOid } },
        { $project: { count: { $size: { $ifNull: ['$assignedStudents', []] } } } },
        { $group: { _id: null, total: { $sum: '$count' } } },
      ]),
      this.transportModel.aggregate([
        { $match: { school: schoolOid } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
    ]);

    return {
      totalVehicles,
      activeVehicles,
      inMaintenance: vehiclesByStatus.find((v) => v._id === VehicleStatus.MAINTENANCE)?.count || 0,
      totalStudentsTransported: totalStudentsTransported[0]?.total || 0,
      vehiclesByStatus: vehiclesByStatus.reduce(
        (acc, v) => ({ ...acc, [v._id]: v.count }),
        {},
      ),
    };
  }
}
