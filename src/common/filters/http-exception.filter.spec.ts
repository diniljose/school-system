import { ConflictException, ArgumentsHost } from '@nestjs/common';
import { HttpExceptionFilter } from './http-exception.filter';

describe('HttpExceptionFilter', () => {
  it('preserves custom conflict details in the API response', () => {
    const json = jest.fn();
    const response = {
      status: jest.fn().mockReturnThis(),
      json,
    };
    const request = { method: 'PATCH', url: '/api/v1/timetable/example' };
    const host = {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => request,
      }),
    } as unknown as ArgumentsHost;

    new HttpExceptionFilter().catch(
      new ConflictException({
        message: 'Teacher schedule conflicts detected',
        conflicts: [{ teacher: 'teacher-id', day: 'monday' }],
      }),
      host,
    );

    expect(response.status).toHaveBeenCalledWith(409);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({
      success: false,
      statusCode: 409,
      error: 'Conflict',
      message: 'Teacher schedule conflicts detected',
      conflicts: [{ teacher: 'teacher-id', day: 'monday' }],
    }));
  });
});
