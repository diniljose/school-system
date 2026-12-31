import { friendlyValidationErrors } from './common/pipes/friendly-validation';
import cluster from 'node:cluster';
import * as os from 'node:os';
import { tenantContextMiddleware } from './database/tenant-context';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe, Logger } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import compression from 'compression';
import helmet from 'helmet';
import { AppModule } from './app.module';
import * as mongoose from 'mongoose';
import { Connection } from 'mongoose';
import { getConnectionToken } from '@nestjs/mongoose';
import { castAggregateMatch, tidyObjectIds } from './database/objectid-tidy';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { TransformInterceptor } from './common/interceptors/transform.interceptor';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor';
import { CORS_ORIGINS, HOST, IS_DEVELOPMENT, NODE_ENV, PORT } from './constants';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  // Aggregation $match stages cast ids like normal queries (must be set before models compile)
  mongoose.plugin(castAggregateMatch);
  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn', 'log'],
  });
  // One-time repair of ids saved as text in the main database (school databases repair on first use)
  await tidyObjectIds(app.get<Connection>(getConnectionToken()), (m) => logger.log(m));

  // Every request gets its own school context (filled in after sign-in is checked)
  app.use(tenantContextMiddleware);

  // Security middleware
  // behind a proxy (nginx, a load balancer) set TRUST_PROXY=1 so sign-in limits see each visitor's real address
  if (process.env.TRUST_PROXY) (app as any).set('trust proxy', /^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY);
  app.use(helmet());
  app.use(compression());

  // Global prefix
  app.setGlobalPrefix('api/v1');

  // CORS configuration
  // Listed origins always. In development also pages opened from this computer or the same Wi-Fi
  // (phone previews of the app); production uses only CORS_ORIGINS.
  const localNetwork = /^https?:\/\/(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/;
  app.enableCors({
    origin: (origin: string | undefined, done: (err: Error | null, allow?: boolean) => void) =>
      done(null, !origin || CORS_ORIGINS.includes(origin) || (IS_DEVELOPMENT && localNetwork.test(origin))),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Requested-With',
      'Accept',
      'X-School-Code',
    ],
    credentials: true,
  });

  // Global pipes
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
      // plain sentences ("First name is required.") instead of "firstName should not be empty"
      exceptionFactory: friendlyValidationErrors,
    }),
  );

  // Global filters
  app.useGlobalFilters(new HttpExceptionFilter());

  // Global interceptors
  app.useGlobalInterceptors(
    new LoggingInterceptor(),
    new TransformInterceptor(),
  );

  // Swagger documentation
  const config = new DocumentBuilder()
    .setTitle('School Management System API')
    .setDescription(
      `Multi-tenant School Management System API.\n\n` +
      `**Roles:** SUPER_ADMIN, SCHOOL_ADMIN, PRINCIPAL, VICE_PRINCIPAL, ` +
      `TEACHER, CLASS_TEACHER, PARENT, STUDENT, ACCOUNTANT, LIBRARIAN, RECEPTIONIST\n\n` +
      `**Authentication:** Bearer JWT Token\n\n` +
      `Each school has its own isolated database. Use school code during login.`,
    )
    .setVersion('1.0.0')
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      'JWT-auth',
    )
    .addTag('Auth', 'Authentication & Authorization')
    .addTag('Users', 'User Management')
    .addTag('Schools', 'School Management')
    .addTag('Academic Years', 'Academic Year Management')
    .addTag('Classes', 'Class & Section Management')
    .addTag('Students', 'Student Management')
    .addTag('Teachers', 'Teacher Management')
    .addTag('Parents', 'Parent Management')
    .addTag('Subjects', 'Subject Management')
    .addTag('Attendance', 'Attendance Tracking')
    .addTag('Exams', 'Examination Management')
    .addTag('Results', 'Result Management')
    .addTag('Fees', 'Fee Management')
    .addTag('Promotions', 'Student Promotions')
    .addTag('Transfers', 'Student Transfers')
    .addTag('Timetable', 'Timetable Management')
    .addTag('Transport', 'Transport & Bus Management')
    .addTag('Notifications', 'Notification Management')
    .addTag('Reports', 'Reports & Analytics')
    .addTag('Settings', 'School Settings')
    .addTag('Subscriptions', 'Subscription Management')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document);

  await app.listen(PORT, HOST);
  logger.log(`🚀 Application running on: http://${HOST}:${PORT}`);
  logger.log(`📚 API Documentation: http://${HOST}:${PORT}/api/docs`);
  logger.log(`🏠 Environment: ${NODE_ENV}`);
}
/**
 * WEB_CONCURRENCY: how many server processes to run on this machine (default 1).
 * "auto" uses one per CPU core. Node.js runs one request at a time per process, so on a
 * multi-core server more processes answer more people at once. They share the port; only the
 * first one runs the timed jobs, and a process that stops is started again.
 */
function processCount(): number {
  const v = String(process.env.WEB_CONCURRENCY || '1').trim().toLowerCase();
  if (v === 'auto') return Math.max(1, typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length);
  return Math.max(1, Math.min(64, Number(v) || 1));
}

const count = processCount();
if (count > 1 && cluster.isPrimary) {
  const log = new Logger('Cluster');
  const start = (jobs: boolean) => {
    const w = cluster.fork({ RUN_SCHEDULED_JOBS: jobs ? '1' : '0' });
    (w as any).runsJobs = jobs;
  };
  for (let i = 0; i < count; i++) start(i === 0);
  log.log(`Started ${count} server processes`);
  cluster.on('exit', (w, code, signal) => {
    log.warn(`A server process stopped (${signal || code}); starting a new one`);
    start(!!(w as any).runsJobs);
  });
} else {
  bootstrap();
}
