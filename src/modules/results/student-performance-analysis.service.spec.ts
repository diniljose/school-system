import { analyzeStudentPerformance } from './student-performance-analysis.service';

describe('student performance analysis', () => {
  it('explains recent subject changes, historical strengths, and unpublished status', async () => {
    const analysis = await analyzeStudentPerformance({
      passThreshold: 40,
      examResults: [
        { examId: '1', examName: 'Exam 1', examDate: '2026-01-01', isPublished: false, subjects: [
          { subjectId: 'english', subjectName: 'English', obtainedMarks: 65, maxMarks: 100, isPassed: true },
          { subjectId: 'maths', subjectName: 'Maths', obtainedMarks: 88, maxMarks: 100, isPassed: true },
        ] },
        { examId: '2', examName: 'Exam 2', examDate: '2026-02-01', isPublished: false, subjects: [
          { subjectId: 'english', subjectName: 'English', obtainedMarks: 20, maxMarks: 100, isPassed: false },
          { subjectId: 'maths', subjectName: 'Maths', obtainedMarks: 66, maxMarks: 100, isPassed: true },
        ] },
        { examId: '3', examName: 'Exam 3', examDate: '2026-03-01', isPublished: false, subjects: [
          { subjectId: 'english', subjectName: 'English', obtainedMarks: 18, maxMarks: 100, isPassed: false },
          { subjectId: 'maths', subjectName: 'Maths', obtainedMarks: 14, maxMarks: 100, isPassed: false },
        ] },
        { examId: '4', examName: 'Exam 4', examDate: '2026-04-01', isPublished: false, subjects: [
          { subjectId: 'english', subjectName: 'English', obtainedMarks: 30, maxMarks: 100, isPassed: false },
        ] },
      ],
    });

    expect(analysis['assessmentStatus']).toMatchObject({
      state: 'unpublished',
      unpublishedResults: 4,
    });
    expect(analysis['strengths'][0]).toMatchObject({
      subjectName: 'Maths',
      highestPercentage: 88,
    });
    expect(analysis['strengths']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          subjectName: 'English',
          strengthLabel: 'Passed an earlier assessment',
        }),
      ]),
    );
    expect(analysis['subjectStories']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          subjectName: 'English',
          recentChange: 12,
          trend: 'recovering',
          latest: expect.objectContaining({ percentage: 30, isPassed: false }),
        }),
        expect.objectContaining({
          subjectName: 'Maths',
          recentChange: -52,
          trend: 'sustained-decline',
        }),
      ]),
    );
    expect(analysis['overview']).toContain('Maths reached 88%');
    expect(analysis['evidenceNote']).toContain('not proof of');
  });

  it('does not count a missing subject assessment as zero', async () => {
    const analysis = await analyzeStudentPerformance({
      passThreshold: 40,
      examResults: [
        { examId: '1', examName: 'Exam 1', examDate: '2026-01-01', subjects: [
          { subjectId: 'maths', subjectName: 'Maths', obtainedMarks: 75, maxMarks: 100, isPassed: true },
        ] },
        { examId: '2', examName: 'Exam 2', examDate: '2026-02-01', subjects: [
          { subjectId: 'english', subjectName: 'English', obtainedMarks: 55, maxMarks: 100, isPassed: true },
        ] },
      ],
    });

    const maths = analysis['subjectStories'].find(
      (story: any) => story.subjectName === 'Maths',
    );
    expect(maths.examCount).toBe(1);
    expect(maths.recentChange).toBeNull();
    expect(maths.trend).toBe('limited-evidence');
  });

  it('returns an explicit empty state when there are no marks', async () => {
    const analysis = await analyzeStudentPerformance({
      passThreshold: 40,
      examResults: [],
    });

    expect(analysis).toMatchObject({
      headline: 'There are no subject results to compare yet.',
      subjectStories: [],
      assessmentStatus: { state: 'no-results' },
    });
  });

  it('preserves non-ASCII subject names across the Python process boundary', async () => {
    const analysis = await analyzeStudentPerformance({
      passThreshold: 40,
      examResults: [{
        examId: 'unicode',
        examName: 'Language Exam',
        examDate: '2026-01-01',
        isPublished: true,
        subjects: [{
          subjectId: 'language',
          subjectName: 'தமிழ்',
          obtainedMarks: 80,
          maxMarks: 100,
          isPassed: true,
        }],
      }],
    });

    expect(analysis.subjectStories[0].subjectName).toBe('தமிழ்');
  });
});
