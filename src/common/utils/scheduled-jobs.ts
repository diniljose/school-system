/**
 * When the server runs as several processes (WEB_CONCURRENCY > 1), only one of them runs the
 * timed jobs (auto-billing, scheduled notices, platform billing) so nothing happens twice.
 * A single process (the default) always runs them.
 */
export const runsScheduledJobs = (): boolean => process.env.RUN_SCHEDULED_JOBS !== '0';
