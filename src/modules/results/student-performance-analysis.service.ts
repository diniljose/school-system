import { InternalServerErrorException, Logger } from '@nestjs/common';
import { spawn } from 'child_process';
import { join } from 'path';

const logger = new Logger('StudentPerformanceAnalysis');

export interface StudentPerformanceAnalysisInput {
  examResults: Array<{
    examId?: string;
    examName?: string;
    examType?: string;
    examDate?: string | Date | null;
    isPublished?: boolean;
    subjects?: Array<{
      subjectId?: string;
      subjectName?: string;
      subjectCode?: string;
      obtainedMarks?: number;
      maxMarks?: number;
      percentage?: number;
      grade?: string;
      isPassed?: boolean;
    }>;
  }>;
  passThreshold: number;
}

export interface PerformanceHistoryEntry {
  examId: string;
  examName: string;
  examType: string;
  examDate?: string | Date | null;
  percentage: number;
  obtainedMarks: number | null;
  maxMarks: number | null;
  grade: string;
  isPassed: boolean;
  isPublished: boolean;
}

export interface PerformanceSubjectStory {
  subjectId: string;
  subjectName: string;
  subjectCode: string;
  examCount: number;
  averagePercentage: number;
  highestPercentage: number;
  lowestPercentage: number;
  passCount: number;
  passRate: number;
  latest: PerformanceHistoryEntry;
  previous: PerformanceHistoryEntry | null;
  recentChange: number | null;
  consecutiveBelowPass: number;
  trend: string;
  trendLabel: string;
  strengthLabel: string | null;
  needsAttention: boolean;
  evidence: string;
  summary: string;
  history: PerformanceHistoryEntry[];
}

export interface StudentPerformanceInsights {
  headline: string;
  overview: string;
  passThreshold: number;
  assessmentStatus: {
    state: 'published' | 'unpublished' | 'mixed' | 'no-results';
    totalResults: number;
    publishedResults: number;
    unpublishedResults: number;
    message: string;
  };
  strengths: PerformanceSubjectStory[];
  needsAttention: PerformanceSubjectStory[];
  recentChanges: Array<{
    subjectId: string;
    subjectName: string;
    previousExamName: string;
    examName: string;
    previousPercentage: number;
    percentage: number;
    difference: number;
    direction: string;
    summary: string;
  }>;
  subjectStories: PerformanceSubjectStory[];
  supportActions: Array<{
    subjectId: string;
    subjectName: string;
    action: string;
  }>;
  evidenceNote: string;
}

export function analyzeStudentPerformance(
  input: StudentPerformanceAnalysisInput,
): Promise<StudentPerformanceInsights> {
  const executable =
    process.env.PYTHON_EXECUTABLE ||
    (process.platform === 'win32' ? 'python' : 'python3');
  const scriptPath = join(__dirname, 'student-performance-analysis.py');

  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let stderrLength = 0;
    let timedOut = false;
    let settled = false;
    const child = spawn(executable, [scriptPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 10000);

    const fail = (detail?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (detail) logger.error(detail);
      reject(
        new InternalServerErrorException(
          timedOut
            ? 'Student performance analysis timed out.'
            : 'Student performance analysis could not be completed. Check the Python runtime configuration.',
        ),
      );
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      if (stdout.length > 1024 * 1024) {
        child.kill();
        fail('Python analysis exceeded the maximum output size.');
      }
    });
    child.stderr.on('data', (chunk: string) => {
      stderrLength += chunk.length;
      if (stderr.length < 8192) {
        stderr += chunk.slice(0, 8192 - stderr.length);
      }
      if (stderrLength > 64 * 1024) {
        child.kill();
        fail('Python analysis exceeded the maximum error output size.');
      }
    });
    child.on('error', (error) => fail(error.message));
    child.on('close', (code) => {
      if (settled) return;
      clearTimeout(timeout);
      if (timedOut || code !== 0 || stdout.length > 1024 * 1024) {
        if (stderr.trim()) logger.error(stderr.trim());
        fail(
          timedOut
            ? 'Python analysis process timed out.'
            : `Python analysis exited with code ${code}.`,
        );
        return;
      }

      try {
        const analysis = JSON.parse(stdout);
        settled = true;
        resolve(analysis);
      } catch (error) {
        fail(
          error instanceof Error
            ? `Python analysis returned invalid JSON: ${error.message}`
            : 'Python analysis returned invalid JSON.',
        );
      }
    });
    child.stdin.on('error', (error) => fail(error.message));
    child.stdin.end(JSON.stringify(input));
  });
}
