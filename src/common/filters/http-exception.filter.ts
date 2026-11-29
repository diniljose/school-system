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
      message = exception.message;
      error = exception.name;
    }

    this.logger.error(
      `${request.method} ${request.url} - Status: ${status} - Error: ${JSON.stringify(message)}`,
      exception instanceof Error ? exception.stack : '',
    );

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
