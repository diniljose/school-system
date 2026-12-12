import { CallHandler, ExecutionContext, ForbiddenException, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, from, switchMap } from 'rxjs';
import { PlatformService } from './platform.service';

/**
 * Blocks a school's API calls for modules that are not in its plan.
 * Runs after login checks, so it knows who is calling. Platform admins and
 * public pages are never blocked. Answers with code MODULE_DISABLED so the
 * app can show "not in your plan" instead of a scary error.
 */
@Injectable()
export class ModuleAccessInterceptor implements NestInterceptor {
  constructor(private readonly platform: PlatformService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<any> {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest();
    const user = req.user;
    if (!user?.schoolCode || !user?.isTenantUser || user.role === 'platform_admin') return next.handle();
    const mod = PlatformService.moduleForPath(req.originalUrl || req.url || '', req.method);
    if (!mod) return next.handle();
    return from(this.platform.enabledModules(user.schoolCode)).pipe(
      switchMap(keys => {
        if (!keys.has(mod.key)) {
          throw new ForbiddenException({ message: `${mod.name} is not part of your school's plan.`, code: 'MODULE_DISABLED', module: mod.key });
        }
        return next.handle();
      }),
    );
  }
}
