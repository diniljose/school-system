import { Global, Module } from '@nestjs/common';
import { AppAccessController } from './app-access.controller';
import { AppAccessService } from './app-access.service';

/** Students’ and parents’ app sign-in (staff keep theirs on the Staff screen). */
@Global()
@Module({ controllers: [AppAccessController], providers: [AppAccessService], exports: [AppAccessService] })
export class AppAccessModule {}
