import {
  ForbiddenException,
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiParam,
} from '@nestjs/swagger';
import { TransportService } from './transport.service';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { familyStudentIds } from '../my-class/my-class.service';
import {
  CreateTransportDto,
  UpdateTransportDto,
  QueryTransportDto,
  UpdateLocationDto,
  AssignStudentsDto,
  QueryTransportStudentsDto,
  UpdateStudentTransportDto,
} from './dto';
import { VehicleStatus } from '../../database/schemas/transport.schema';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@ApiTags('Transport')
@ApiBearerAuth()
@Controller('transport')
@UseGuards(JwtAuthGuard)
export class TransportController {
  constructor(private readonly transportService: TransportService, private readonly tenants: TenantDatabaseService) {}

  // ————————————————————————————————————————————————————
  // CRUD
  // ————————————————————————————————————————————————————

  @Post()
  @UseGuards(PermissionsGuard)
  @RequirePermissions('transport:create')
  @ApiOperation({ summary: 'Create a new transport vehicle/route' })
  @ApiResponse({ status: 201, description: 'Vehicle/route created successfully' })
  async create(@CurrentUser('school') schoolId: string, @Body() dto: CreateTransportDto) {
    return this.transportService.create(schoolId, dto);
  }

  @Get()
  @UseGuards(PermissionsGuard)
  @RequirePermissions('transport:view')
  @ApiOperation({ summary: 'Get all vehicles/routes for the school' })
  async findAll(@CurrentUser('school') schoolId: string, @Query() query: QueryTransportDto) {
    return this.transportService.findAll(schoolId, query);
  }

  @Get('stats')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('transport:view')
  @ApiOperation({ summary: 'Get transport statistics for the school' })
  async getStats(@CurrentUser('school') schoolId: string) {
    return this.transportService.getStats(schoolId);
  }

  @Get('locations')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('transport:view')
  @ApiOperation({ summary: 'Get all active vehicle locations (fleet overview)' })
  async getAllLocations(@CurrentUser('school') schoolId: string) {
    return this.transportService.getAllLocations(schoolId);
  }

  @Get('maintenance/upcoming')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('transport:view')
  @ApiOperation({ summary: 'Get vehicles with upcoming maintenance due (next 30 days)' })
  async getUpcomingMaintenance(@CurrentUser('school') schoolId: string) {
    return this.transportService.getUpcomingMaintenance(schoolId);
  }

  @Get('student/:studentId')
  @ApiOperation({ summary: 'Get transport assignment for a specific student (staff, or the student / parent themselves)' })
  @ApiParam({ name: 'studentId', description: 'Student ID' })
  async getStudentTransport(
    @CurrentUser('school') schoolId: string,
    @CurrentUser('schoolCode') schoolCode: string,
    @Param('studentId') studentId: string,
    @CurrentUser() user: any,
  ): Promise<any> {
    // staff need "transport view"; a student or parent may only see their own family's child
    if (user?.role === 'student' || user?.role === 'parent') {
      const mine = (await familyStudentIds(this.tenants, user)).map(String);
      if (!mine.includes(String(studentId))) throw new ForbiddenException('You can only see your own family’s transport.');
    } else if (!(user?.permissions || []).includes('transport:view')) {
      throw new ForbiddenException('Insufficient permissions');
    }
    return this.transportService.getStudentTransport(schoolId, schoolCode, studentId);
  }

  @Get(':id')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('transport:view')
  @ApiOperation({ summary: 'Get a specific vehicle/route by ID' })
  @ApiParam({ name: 'id', description: 'Transport ID' })
  async findById(@CurrentUser('school') schoolId: string, @Param('id') id: string) {
    return this.transportService.findById(schoolId, id);
  }

  @Put(':id')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('transport:update')
  @ApiOperation({ summary: 'Update a vehicle/route' })
  @ApiParam({ name: 'id', description: 'Transport ID' })
  async update(
    @CurrentUser('school') schoolId: string,
    @Param('id') id: string,
    @Body() dto: UpdateTransportDto,
  ) {
    return this.transportService.update(schoolId, id, dto);
  }

  @Patch(':id/status')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('transport:update')
  @ApiOperation({ summary: 'Update vehicle status' })
  @ApiParam({ name: 'id', description: 'Transport ID' })
  async updateStatus(
    @CurrentUser('school') schoolId: string,
    @Param('id') id: string,
    @Body('status') status: VehicleStatus,
  ) {
    return this.transportService.updateStatus(schoolId, id, status);
  }

  @Delete(':id')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('transport:delete')
  @ApiOperation({ summary: 'Delete a vehicle/route' })
  @ApiParam({ name: 'id', description: 'Transport ID' })
  async remove(@CurrentUser('school') schoolId: string, @Param('id') id: string) {
    await this.transportService.remove(schoolId, id);
    return { message: 'Vehicle/route deleted successfully' };
  }

  @Get(':id/students')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('transport:view')
  @ApiOperation({ summary: 'Get the students enrolled on a route' })
  async getStudentRoster(
    @CurrentUser('school') schoolId: string,
    @CurrentUser('schoolCode') schoolCode: string,
    @Param('id') id: string,
  ) {
    return this.transportService.getStudentRoster(schoolId, schoolCode, id);
  }

  @Get(':id/eligible-students')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('transport:view')
  @ApiOperation({ summary: 'Find active students who are not assigned to a route' })
  async getEligibleStudents(
    @CurrentUser('school') schoolId: string,
    @CurrentUser('schoolCode') schoolCode: string,
    @Param('id') id: string,
    @Query() query: QueryTransportStudentsDto,
  ) {
    return this.transportService.getEligibleStudents(schoolId, schoolCode, id, query);
  }

  // ————————————————————————————————————————————————————
  // GPS Tracking
  // ————————————————————————————————————————————————————

  @Patch(':id/location')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('transport:update')
  @ApiOperation({ summary: 'Update vehicle GPS location (called by GPS device/driver app)' })
  @ApiParam({ name: 'id', description: 'Transport ID' })
  async updateLocation(
    @CurrentUser('school') schoolId: string,
    @Param('id') id: string,
    @Body() dto: UpdateLocationDto,
  ) {
    return this.transportService.updateLocation(schoolId, id, dto);
  }

  @Get(':id/location')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('transport:view')
  @ApiOperation({ summary: 'Get current location of a vehicle' })
  @ApiParam({ name: 'id', description: 'Transport ID' })
  async getLocation(@CurrentUser('school') schoolId: string, @Param('id') id: string) {
    return this.transportService.getLocation(schoolId, id);
  }

  @Get(':id/tracking-history')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('transport:view')
  @ApiOperation({ summary: 'Get GPS tracking history for route replay' })
  @ApiParam({ name: 'id', description: 'Transport ID' })
  async getTrackingHistory(@CurrentUser('school') schoolId: string, @Param('id') id: string) {
    return this.transportService.getTrackingHistory(schoolId, id);
  }

  // ————————————————————————————————————————————————————
  // Student Assignment
  // ————————————————————————————————————————————————————

  @Post(':id/students')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('transport:update')
  @ApiOperation({ summary: 'Assign students to a vehicle/route' })
  @ApiParam({ name: 'id', description: 'Transport ID' })
  async assignStudents(
    @CurrentUser('school') schoolId: string,
    @CurrentUser('schoolCode') schoolCode: string,
    @Param('id') id: string,
    @Body() dto: AssignStudentsDto,
  ) {
    return this.transportService.assignStudents(schoolId, schoolCode, id, dto);
  }

  @Patch(':id/students/:studentId')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('transport:update')
  @ApiOperation({ summary: "Update a student's route and billing distance" })
  async updateStudentDistance(
    @CurrentUser('school') schoolId: string,
    @CurrentUser('schoolCode') schoolCode: string,
    @Param('id') vehicleId: string,
    @Param('studentId') studentId: string,
    @Body() dto: UpdateStudentTransportDto,
  ) {
    return this.transportService.updateStudentDistance(
      schoolId,
      schoolCode,
      vehicleId,
      studentId,
      dto,
    );
  }

  @Delete(':id/students/:studentId')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('transport:update')
  @ApiOperation({ summary: 'Remove a student from a vehicle/route' })
  @ApiParam({ name: 'id', description: 'Transport ID' })
  @ApiParam({ name: 'studentId', description: 'Student ID' })
  async removeStudent(
    @CurrentUser('school') schoolId: string,
    @CurrentUser('schoolCode') schoolCode: string,
    @Param('id') vehicleId: string,
    @Param('studentId') studentId: string,
  ) {
    return this.transportService.removeStudent(schoolId, schoolCode, vehicleId, studentId);
  }

  // ————————————————————————————————————————————————————
  // Maintenance
  // ————————————————————————————————————————————————————

  @Post(':id/maintenance')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('transport:update')
  @ApiOperation({ summary: 'Add a maintenance record to a vehicle' })
  @ApiParam({ name: 'id', description: 'Transport ID' })
  async addMaintenance(
    @CurrentUser('school') schoolId: string,
    @Param('id') id: string,
    @Body()
    body: {
      date: Date;
      type: string;
      description: string;
      cost: number;
      vendor: string;
      nextDueDate?: Date;
    },
  ) {
    return this.transportService.addMaintenance(schoolId, id, body);
  }
}

