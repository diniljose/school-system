export type ForecastTrend =
  | 'improving'
  | 'declining'
  | 'stable'
  | 'insufficient-data';

export interface StudentPerformanceForecast {
  status: 'projected' | 'insufficient-data';
  examsUsed: number;
  nextExamPercentage: number | null;
  lowerBound: number | null;
  upperBound: number | null;
  trend: ForecastTrend;
  changePerExam: number | null;
  confidence: 'low' | 'moderate' | 'insufficient';
  fitScore: number | null;
}

const round = (value: number): number => Math.round(value * 100) / 100;
const clampPercentage = (value: number): number =>
  Math.min(100, Math.max(0, value));

export function forecastStudentPerformance(
  inputScores: number[],
): StudentPerformanceForecast {
  const scores = inputScores.filter(
    (score) => Number.isFinite(score) && score >= 0 && score <= 100,
  );
  const examsUsed = scores.length;

  if (examsUsed < 3) {
    return {
      status: 'insufficient-data',
      examsUsed,
      nextExamPercentage: null,
      lowerBound: null,
      upperBound: null,
      trend: 'insufficient-data',
      changePerExam: null,
      confidence: 'insufficient',
      fitScore: null,
    };
  }

  const mean = scores.reduce((sum, score) => sum + score, 0) / examsUsed;
  const meanX = (examsUsed - 1) / 2;
  const xVariance = scores.reduce(
    (sum, _score, index) => sum + (index - meanX) ** 2,
    0,
  );
  const slope =
    scores.reduce(
      (sum, score, index) =>
        sum + (index - meanX) * (score - mean),
      0,
    ) / xVariance;
  const intercept = mean - slope * meanX;
  const predicted = clampPercentage(intercept + slope * examsUsed);
  const residualSumSquares = scores.reduce(
    (sum, score, index) =>
      sum + (score - (intercept + slope * index)) ** 2,
    0,
  );
  const totalSumSquares = scores.reduce(
    (sum, score) => sum + (score - mean) ** 2,
    0,
  );
  const fitScore =
    totalSumSquares === 0
      ? 1
      : Math.max(0, 1 - residualSumSquares / totalSumSquares);
  const residualError = Math.sqrt(residualSumSquares / (examsUsed - 2));
  const predictionLeverage =
    1 + 1 / examsUsed + (examsUsed - meanX) ** 2 / xVariance;
  const margin = Math.max(
    5,
    1.96 * residualError * Math.sqrt(predictionLeverage),
  );

  return {
    status: 'projected',
    examsUsed,
    nextExamPercentage: round(predicted),
    lowerBound: round(clampPercentage(predicted - margin)),
    upperBound: round(clampPercentage(predicted + margin)),
    trend:
      slope > 1
        ? 'improving'
        : slope < -1
          ? 'declining'
          : 'stable',
    changePerExam: round(slope),
    confidence:
      examsUsed >= 6 && fitScore >= 0.6 ? 'moderate' : 'low',
    fitScore: round(fitScore),
  };
}
