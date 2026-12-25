import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { School, SchoolDocument, SchoolStatus } from '../../database/schemas/school.schema';
import { FeeSetupService } from './fee-setup.service';
import { FeeLateService } from './fee-late.service';
import { runsScheduledJobs } from '../../common/utils/scheduled-jobs';

/**
 * Automatic billing — no "Generate fees" button needed.
 * Every hour, for every active school, each active fee plan of the running academic year
 * adds the current period's fee to students who don't have it yet. That covers:
 *  - a new month / quarter / half-year starting
 *  - students who join a class after the plan was made
 * Set FEE_AUTO_BILLING=off to disable (e.g. on a second server instance).
 */
@Injectable()
export class FeeAutoBillingService {
  private readonly logger = new Logger(FeeAutoBillingService.name);
  private running = false;

  constructor(
    @InjectModel(School.name) private readonly schoolModel: Model<SchoolDocument>,
    private readonly setup: FeeSetupService,
    private readonly lateFees: FeeLateService,
  ) {}

  @Cron('0 15 * * * *', { name: 'fee-auto-billing' })
  async hourly(): Promise<void> {
    if (!runsScheduledJobs() || String(process.env.FEE_AUTO_BILLING || '').toLowerCase() === 'off' || this.running) return;
    this.running = true;
    try {
      const schools = await this.schoolModel.find({ status: SchoolStatus.ACTIVE }).select('code features').lean();
      for (const school of schools as any[]) {
        if (!school?.code || school.features?.fees === false) continue;
        try {
          await this.setup.autoBillSchool(school.code);
          await this.lateFees.applyLateFees(school.code, true);
        } catch (e: any) {
          this.logger.warn(`[${school.code}] auto-billing skipped: ${e?.message}`);
        }
      }
    } finally {
      this.running = false;
    }
  }
}
