import { Types } from 'mongoose';
import { ResultsService } from './results.service';
import { StudentsService } from '../students/students.service';

describe('ResultsService student analytics', () => {
  it('scopes student results to the current school and returns a chronological forecast', async () => {
    const studentId = new Types.ObjectId().toString();
    const schoolId = new Types.ObjectId().toString();
    const subjectId = new Types.ObjectId();
    const academicYearId = new Types.ObjectId();
    const scores = [50, 60, 70];
    const dates = ['2026-01-15', '2026-03-15', '2026-05-15'];
    const examResults = scores.map((score, index) => ({
      _id: new Types.ObjectId(),
      school: new Types.ObjectId(schoolId),
      student: new Types.ObjectId(studentId),
      academicYear: { _id: academicYearId, name: '2025-26' },
      exam: {
        _id: new Types.ObjectId(),
        name: `Exam ${index + 1}`,
        examType: 'term',
        startDate: new Date(dates[index]),
      },
      subjects: [{
        subject: subjectId,
        maxMarks: 100,
        obtainedMarks: score,
        grade: 'B',
        isPassed: true,
      }],
      totalMarks: 100,
      obtainedMarks: score,
      percentage: score,
      grade: 'B',
      rank: index + 1,
      isPublished: true,
    })).reverse();

    const makeQuery = (value: unknown) => ({
      populate: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(value),
    });
    const resultQuery = makeQuery(examResults);
    const studentQuery = makeQuery({ firstName: 'Alex', lastName: 'Student' });
    const subjectQuery = makeQuery([{
      _id: subjectId,
      name: 'Mathematics',
      code: 'MATH',
    }]);
    const resultModel = { find: jest.fn().mockReturnValue(resultQuery) };
    const studentModel = { findOne: jest.fn().mockReturnValue(studentQuery) };
    const subjectModel = { find: jest.fn().mockReturnValue(subjectQuery) };
    const settingsModel = {
      findOne: jest.fn().mockResolvedValue({
        examSettings: { passPercentage: 40 },
      }),
    };
    const service = new ResultsService(
      resultModel as any,
      {} as any,
      studentModel as any,
      {} as any,
      subjectModel as any,
      settingsModel as any,
      {} as any,
    );

    const analytics = await service.getStudentComprehensiveAnalytics(
      studentId,
      undefined,
      { schoolId },
    );

    expect(studentModel.findOne).toHaveBeenCalledWith({
      _id: new Types.ObjectId(studentId),
      school: new Types.ObjectId(schoolId),
    });
    expect(resultModel.find).toHaveBeenCalledWith({
      student: new Types.ObjectId(studentId),
      school: new Types.ObjectId(schoolId),
    });
    expect(analytics.summary.overallTrend).toBe('improving');
    expect(analytics.examResults.map((result: any) => result.examName)).toEqual([
      'Exam 1',
      'Exam 2',
      'Exam 3',
    ]);
    expect(analytics.performanceForecast.nextExamPercentage).toBe(80);
    expect(analytics.subjectAnalysis[0].forecast.status).toBe('projected');
    expect(analytics.performanceInsights.subjectStories[0]).toMatchObject({
      subjectName: 'Mathematics',
      latest: { percentage: 70, isPassed: true },
      recentChange: 10,
    });
    expect(analytics.explorationProfile.subjectsToExplore[0].subjectName).toBe(
      'Mathematics',
    );
  });
});

describe('ResultsService result entry', () => {
  const createService = (
    studentModel: any,
    resultModel: any,
    examModel: any,
    tenantDatabaseService: any = {},
    settingsModel: any = {},
  ) =>
    new ResultsService(
      resultModel,
      examModel,
      studentModel,
      {} as any,
      {} as any,
      settingsModel,
      tenantDatabaseService,
    );

  it('returns a newly created student assigned to the scheduled class and section', async () => {
    const examId = new Types.ObjectId();
    const classId = new Types.ObjectId();
    const subjectId = new Types.ObjectId();
    const schoolId = new Types.ObjectId().toString();
    const storedStudents: any[] = [];
    const studentModel: any = jest.fn().mockImplementation((data) => ({
      ...data,
      _id: new Types.ObjectId(),
      currentClass: new Types.ObjectId(data.currentClass),
      status: data.status || 'active',
      save: jest.fn(async function (this: any) {
        storedStudents.push(this);
        return this;
      }),
    }));
    studentModel.findOne = jest.fn().mockResolvedValue(null);
    const studentQuery = {
      project: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      toArray: jest.fn().mockImplementation(() => Promise.resolve(storedStudents)),
    };
    studentModel.collection = {
      find: jest.fn().mockReturnValue(studentQuery),
    };
    const tenantDatabaseService = {
      getTenantModel: jest.fn().mockResolvedValue(studentModel),
    };
    const savedResults: any[] = [];
    const resultModel: any = jest.fn().mockImplementation((data) => ({
      ...data,
      _id: new Types.ObjectId(),
      save: jest.fn(async function (this: any) {
        savedResults.push(this);
        return this;
      }),
    }));
    resultModel.find = jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue([]),
    });
    resultModel.findOne = jest.fn().mockResolvedValue(null);
    const examModel = {
      findById: jest.fn().mockResolvedValue({
        _id: examId,
        name: 'Monthly Exam',
        examType: 'monthly',
        schedule: [{
          class: classId,
          section: 'A',
          subject: subjectId,
          subjectName: 'English',
          maxMarks: 100,
          passingMarks: 40,
          date: new Date('2026-11-19T00:00:00.000Z'),
        }],
      }),
    };
    const studentsService = new StudentsService(
      studentModel,
      {} as any,
      tenantDatabaseService as any,
    );
    const createdStudent = await studentsService.create(
      {
        firstName: 'Dinil',
        lastName: 'Jose',
        admissionNumber: 'ADM202600001',
        currentClass: classId.toString(),
        currentSection: 'A',
        rollNumber: '11',
      },
      schoolId,
      { schoolCode: 'TEST', isTenantUser: true },
    );
    const service = createService(
      studentModel,
      resultModel,
      examModel,
      tenantDatabaseService,
      { findOne: jest.fn().mockResolvedValue(null) },
    );

    const entry = await service.getStudentsForResultEntry(
      examId.toString(),
      classId.toString(),
      'A',
      schoolId,
      { schoolCode: 'TEST', isTenantUser: true },
    );

    expect(tenantDatabaseService.getTenantModel).toHaveBeenCalledWith(
      'TEST',
      'Student',
    );
    expect(studentModel.collection.find).toHaveBeenCalledWith({
      $and: expect.arrayContaining([
        {
          $or: [
            { currentClass: classId },
            { currentClass: classId.toString() },
          ],
        },
        { status: { $in: ['active', 'enrolled'] } },
        { currentSection: 'A' },
      ]),
    });
    expect(storedStudents[0].currentClass.toString()).toBe(classId.toString());
    expect(entry.totalStudents).toBe(1);
    expect(entry.students[0]).toMatchObject({
      studentId: storedStudents[0]._id,
      firstName: 'Dinil',
      lastName: 'Jose',
      rollNumber: '11',
    });
    expect(entry.students[0].subjects[0]).toMatchObject({
      subjectId: subjectId.toString(),
      subjectName: 'English',
      maxMarks: 100,
      passingMarks: 40,
    });

    const enteredBy = new Types.ObjectId();
    const markEntry = await service.bulkEnterMarks(
      examId.toString(),
      classId.toString(),
      'A',
      new Types.ObjectId().toString(),
      [{
        studentId: storedStudents[0]._id.toString(),
        subjects: [{ subjectId: subjectId.toString(), obtainedMarks: 82 }],
      }],
      schoolId,
      enteredBy.toString(),
    );

    expect(markEntry.success).toBe(1);
    expect(savedResults[0].student.toString()).toBe(
      storedStudents[0]._id.toString(),
    );
    expect(savedResults[0].subjects[0].obtainedMarks).toBe(82);
  });

  it('returns an empty result for a class with no active students', async () => {
    const examId = new Types.ObjectId();
    const classId = new Types.ObjectId();
    const studentQuery = {
      project: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      toArray: jest.fn().mockResolvedValue([]),
    };
    const resultQuery = {
      exec: jest.fn().mockResolvedValue([]),
    };
    const studentModel = {
      collection: {
        find: jest.fn().mockReturnValue(studentQuery),
      },
    };
    const service = createService(
      studentModel,
      { find: jest.fn().mockReturnValue(resultQuery) },
      {
        findById: jest.fn().mockResolvedValue({
          _id: examId,
          schedule: [],
        }),
      },
    );

    const entry = await service.getStudentsForResultEntry(
      examId.toString(),
      classId.toString(),
      'A',
      new Types.ObjectId().toString(),
    );

    expect(entry.students).toEqual([]);
    expect(entry.totalStudents).toBe(0);
  });

  it('finds legacy students with string-valued school and class references', async () => {
    const examId = new Types.ObjectId();
    const classId = new Types.ObjectId();
    const studentId = new Types.ObjectId();
    const legacyStudent = {
      _id: studentId,
      school: new Types.ObjectId().toString(),
      currentClass: classId.toString(),
      currentSection: 'A',
      status: 'active',
      firstName: 'Legacy',
      lastName: 'Student',
      admissionNumber: 'ADM-LEGACY',
    };
    const cursor = {
      project: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      toArray: jest.fn().mockResolvedValue([legacyStudent]),
    };
    const studentModel = {
      collection: { find: jest.fn().mockReturnValue(cursor) },
    };
    const resultModel = {
      find: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      }),
    };
    const service = createService(
      studentModel,
      resultModel,
      {
        findById: jest.fn().mockResolvedValue({
          _id: examId,
          schedule: [{
            class: classId,
            section: null,
            subject: new Types.ObjectId(),
            maxMarks: 100,
            passingMarks: 40,
          }],
        }),
      },
    );

    const entry = await service.getStudentsForResultEntry(
      examId.toString(),
      classId.toString(),
      'all',
      legacyStudent.school,
    );

    expect(entry.students).toHaveLength(1);
    expect(entry.students[0].studentId).toBe(studentId);
    expect(studentModel.collection.find).toHaveBeenCalledWith({
      $and: expect.arrayContaining([
        {
          $or: [
            { currentClass: classId },
            { currentClass: classId.toString() },
          ],
        },
        {
          $or: [
            { school: new Types.ObjectId(legacyStudent.school) },
            { school: legacyStudent.school },
          ],
        },
      ]),
    });
  });

  it('stores component scores and their aggregate mark', async () => {
    const examId = new Types.ObjectId();
    const classId = new Types.ObjectId();
    const subjectId = new Types.ObjectId();
    const studentId = new Types.ObjectId();
    const enteredBy = new Types.ObjectId();
    const savedResults: any[] = [];
    const resultModel: any = jest.fn().mockImplementation((data) => ({
      ...data,
      _id: new Types.ObjectId(),
      save: jest.fn(async function (this: any) {
        savedResults.push(this);
        return this;
      }),
    }));
    resultModel.findOne = jest.fn().mockResolvedValue(null);
    const examModel = {
      findById: jest.fn().mockResolvedValue({
        _id: examId,
        schedule: [{
          class: classId,
          section: 'A',
          subject: subjectId,
          maxMarks: 100,
          passingMarks: 40,
          assessmentComponents: [
            { name: 'Written', category: 'theory', maxMarks: 70 },
            { name: 'Assignment', category: 'assignment', maxMarks: 30 },
          ],
        }],
      }),
    };
    const service = createService(
      {},
      resultModel,
      examModel,
      {},
      { findOne: jest.fn().mockResolvedValue(null) },
    );

    const response = await service.bulkEnterMarks(
      examId.toString(),
      classId.toString(),
      'A',
      new Types.ObjectId().toString(),
      [{
        studentId: studentId.toString(),
        subjects: [{
          subjectId: subjectId.toString(),
          obtainedMarks: 0,
          componentMarks: [
            { name: 'Written', obtainedMarks: 60 },
            { name: 'Assignment', obtainedMarks: 20 },
          ],
        }],
      }],
      new Types.ObjectId().toString(),
      enteredBy.toString(),
    );

    expect(response.success).toBe(1);
    expect(savedResults[0].subjects[0].obtainedMarks).toBe(80);
    expect(savedResults[0].subjects[0].componentMarks).toEqual([
      {
        name: 'Written',
        category: 'theory',
        maxMarks: 70,
        obtainedMarks: 60,
      },
      {
        name: 'Assignment',
        category: 'assignment',
        maxMarks: 30,
        obtainedMarks: 20,
      },
    ]);

    const invalidResponse = await service.bulkEnterMarks(
      examId.toString(),
      classId.toString(),
      'A',
      new Types.ObjectId().toString(),
      [{
        studentId: studentId.toString(),
        subjects: [{
          subjectId: subjectId.toString(),
          obtainedMarks: 0,
          componentMarks: [
            { name: 'Written', obtainedMarks: 60 },
            { name: 'Assignment', obtainedMarks: 31 },
          ],
        }],
      }],
      new Types.ObjectId().toString(),
      enteredBy.toString(),
    );

    expect(invalidResponse.failed).toBe(1);
    expect(invalidResponse.errors[0].error).toContain('Assignment');
    expect(savedResults).toHaveLength(1);
  });
});
