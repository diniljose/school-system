import { GUARDS_METADATA } from '@nestjs/common/constants';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { TransportController } from './transport.controller';

describe('TransportController guards', () => {
  it('authenticates transport routes before applying method permissions', () => {
    const controllerGuards = Reflect.getMetadata(GUARDS_METADATA, TransportController);
    const createGuards = Reflect.getMetadata(
      GUARDS_METADATA,
      TransportController.prototype.create,
    );

    expect(controllerGuards).toContain(JwtAuthGuard);
    expect(createGuards).toContain(PermissionsGuard);
  });
});
