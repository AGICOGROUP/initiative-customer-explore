export const RUNNER_CHECK_MS = 10 * 60_000;

export type RunnerProgress = { taskId: string; marker: string };

export class RunnerWatchdog {
  private progress: RunnerProgress | null = null;
  private changedAt = 0;

  observe(progress: RunnerProgress | null, now = Date.now()) {
    if (
      this.progress?.taskId !== progress?.taskId ||
      this.progress?.marker !== progress?.marker
    )
      this.changedAt = now;
    this.progress = progress;
  }

  stalledTask(now = Date.now()) {
    return this.progress && now - this.changedAt >= RUNNER_CHECK_MS
      ? this.progress.taskId
      : null;
  }
}
