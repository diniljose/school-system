import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { TuitionService } from './tuition.service';

function bearer(req: any): string | null {
  const h = req.headers?.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7) : null;
}

/** Requires a tuition account token (separate from school logins). */
@Injectable()
export class TuitionAuthGuard implements CanActivate {
  constructor(private readonly tuition: TuitionService) {}
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest();
    const t = bearer(req);
    if (!t) throw new UnauthorizedException('Please sign in');
    try { req.tuitionUser = this.tuition.verify(t); } catch { throw new UnauthorizedException('Please sign in again'); }
    return true;
  }
}

/** Reads a tuition token if there is one (pages that look different when signed in). */
@Injectable()
export class TuitionOptionalAuthGuard implements CanActivate {
  constructor(private readonly tuition: TuitionService) {}
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest();
    const t = bearer(req);
    if (t) { try { req.tuitionUser = this.tuition.verify(t); } catch { req.tuitionUser = null; } }
    return true;
  }
}
