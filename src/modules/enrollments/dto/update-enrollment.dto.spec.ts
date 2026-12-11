import { validate } from 'class-validator';
import { UpdateEnrollmentDto } from './update-enrollment.dto';

describe('UpdateEnrollmentDto', () => {
  it.each([0, 100])('accepts percentage boundary %s', async (percentage) => {
    const errors = await validate(Object.assign(new UpdateEnrollmentDto(), { percentage }));
    expect(errors).toHaveLength(0);
  });

  it.each([-0.01, 100.01])('rejects percentage outside 0-100: %s', async (percentage) => {
    const errors = await validate(Object.assign(new UpdateEnrollmentDto(), { percentage }));
    expect(errors.some((error) => error.property === 'percentage')).toBe(true);
  });

  it.each([0, 1.5, -1])('rejects non-positive or fractional rank: %s', async (rank) => {
    const errors = await validate(Object.assign(new UpdateEnrollmentDto(), { rank }));
    expect(errors.some((error) => error.property === 'rank')).toBe(true);
  });
});
