import { forecastStudentPerformance } from './student-performance-forecast';

describe('forecastStudentPerformance', () => {
  it('does not project with fewer than three valid exam scores', () => {
    const forecast = forecastStudentPerformance([72, 81, Number.NaN]);

    expect(forecast.status).toBe('insufficient-data');
    expect(forecast.nextExamPercentage).toBeNull();
    expect(forecast.examsUsed).toBe(2);
  });

  it('projects an improving trend and keeps its estimate within score bounds', () => {
    const forecast = forecastStudentPerformance([50, 55, 60, 65]);

    expect(forecast.status).toBe('projected');
    expect(forecast.trend).toBe('improving');
    expect(forecast.nextExamPercentage).toBe(70);
    expect(forecast.lowerBound).toBeLessThanOrEqual(forecast.nextExamPercentage!);
    expect(forecast.upperBound).toBeGreaterThanOrEqual(forecast.nextExamPercentage!);
  });

  it('recognizes a declining trend and avoids extrapolating beyond 0-100', () => {
    const forecast = forecastStudentPerformance([95, 70, 45, 20]);

    expect(forecast.trend).toBe('declining');
    expect(forecast.nextExamPercentage).toBeGreaterThanOrEqual(0);
    expect(forecast.nextExamPercentage).toBeLessThanOrEqual(100);
    expect(forecast.lowerBound).toBe(0);
  });

  it('uses moderate confidence only with a larger, consistent history', () => {
    const forecast = forecastStudentPerformance([60, 62, 64, 66, 68, 70]);

    expect(forecast.confidence).toBe('moderate');
    expect(forecast.fitScore).toBe(1);
  });
});
