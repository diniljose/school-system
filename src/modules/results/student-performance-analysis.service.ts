import { Logger } from '@nestjs/common';
import { spawn } from 'child_process';
import { existsSync } from 'fs';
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

/**
 * The script sits next to this file in src/, but a build may put it in dist/ or dist/src/.
 * Look in each place so the analysis keeps working however the server was built.
 */
function findScript(): string | null {
  const name = 'student-performance-analysis.py';
  const candidates = [
    join(__dirname, name),
    join(__dirname, '..', '..', '..', 'src', 'modules', 'results', name),
    join(__dirname, '..', '..', 'src', 'modules', 'results', name),
    join(process.cwd(), 'src', 'modules', 'results', name),
    join(process.cwd(), 'dist', 'src', 'modules', 'results', name),
  ];
  return candidates.find((p) => existsSync(p)) || null;
}

/**
 * Optional extra written insights from the Python script.
 * Never fails the request: if Python or the script is missing it resolves to null
 * (the main analysis lives in the insights module and does not need Python).
 */
export async function analyzeStudentPerformance(
  input: StudentPerformanceAnalysisInput,
): Promise<StudentPerformanceInsights | null> {
  try {
    return await runPython(input);
  } catch (e: any) {
    logger.warn(`Python insights skipped: ${e?.message || e}`);
    return null;
  }
}

function runPython(input: StudentPerformanceAnalysisInput): Promise<StudentPerformanceInsights> {
  const executable =
    process.env.PYTHON_EXECUTABLE ||
    (process.platform === 'win32' ? 'python' : 'python3');
  const scriptPath = findScript();
  if (!scriptPath) return Promise.reject(new Error('student-performance-analysis.py was not found next to the server code'));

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
      reject(new Error(timedOut ? 'Python analysis timed out.' : detail || 'Python analysis failed.'));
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
