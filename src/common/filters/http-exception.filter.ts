import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: string | object = 'Internal server error';
    let error = 'Internal Server Error';
    const additionalResponseData: Record<string, unknown> = {};

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      if (typeof exceptionResponse === 'string') {
        message = exceptionResponse;
      } else if (typeof exceptionResponse === 'object' && exceptionResponse !== null) {
        const responseBody = exceptionResponse as Record<string, unknown>;
        const responseMessage = responseBody.message;
        message =
          typeof responseMessage === 'string' ||
          (typeof responseMessage === 'object' && responseMessage !== null)
            ? responseMessage
            : exceptionResponse;
        if (typeof responseBody.error === 'string') {
          error = responseBody.error;
        } else if (status === HttpStatus.CONFLICT) {
          error = 'Conflict';
        }
        for (const [key, value] of Object.entries(responseBody)) {
          if (!['statusCode', 'error', 'message'].includes(key)) {
            additionalResponseData[key] = value;
          }
        }
      }
    } else if (exception instanceof Error) {
      const e: any = exception;
      if (e.name === 'CastError' || e.name === 'BSONError' || e.name === 'BSONTypeError' || /must be a 24 character hex string|Cast to \w+ failed/.test(e.message || '')) {
        // a wrong id, date or number in the request: the caller's mistake, not a server failure
        status = HttpStatus.BAD_REQUEST; error = 'Bad Request';
        message = e.path ? `Invalid value for "${e.path}".` : 'Invalid value in the request.';
      } else if (e.name === 'ValidationError' && e.errors) {
        status = HttpStatus.BAD_REQUEST; error = 'Bad Request';
        message = Object.values(e.errors).map((x: any) => x?.message).filter(Boolean).slice(0, 5);
      } else if (e.code === 11000 || e.code === 11001) {
        status = HttpStatus.CONFLICT; error = 'Conflict';
        const field = Object.keys(e.keyValue || e.keyPattern || {})[0];
        message = field ? `This ${field} is already used.` : 'This already exists.';
      } else {
        // never show internal error text to the user; it is kept in the server log below
        message = 'Something went wrong. Please try again, and contact support if it keeps happening.';
        error = 'Internal Server Error';
      }
    }

    if (status >= 500) {
      this.logger.error(
        `${request.method} ${request.url} - Status: ${status} - Error: ${exception instanceof Error ? exception.message : JSON.stringify(message)}`,
        exception instanceof Error ? exception.stack : '',
      );
    } else if (!(exception instanceof HttpException)) {
      this.logger.warn(`${request.method} ${request.url} - Status: ${status} - ${exception instanceof Error ? exception.message : ''}`);
    }

    response.status(status).json({
      success: false,
      statusCode: status,
      error,
      message,
      ...additionalResponseData,
      timestamp: new Date().toISOString(),
      path: request.url,
    });
  }
}
