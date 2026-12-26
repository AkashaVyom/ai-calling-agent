/** One job looks for work that is due, does it, and says when it wants to run again. */
export type Job = (now: Date) => Promise<Date | null>;

const LONGEST_WAIT_MS = 6 * 3_600_000;
const AFTER_ERROR_MS = 60_000;

/**
 * Runs the jobs only when something is really due. Asking the database every minute would keep Neon awake all day
 * and use up its free hours. All due times are in the database, so a restart loses nothing.
 */
export class Jobs {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  private list: Array<[name: string, job: Job]> = [];

  add(name: string, job: Job): void {
    this.list.push([name, job]);
  }

  /** Something new was saved. Look again now. */
  soon(): void {
    if (this.stopped) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.plan(0);
  }

  private plan(ms: number): void {
    clearTimeout(this.timer);
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.run(), Math.min(Math.max(ms, 0), LONGEST_WAIT_MS));
    this.timer.unref();
  }

  /** Finishes only after a full look that started after this call. */
  async run(): Promise<void> {
    while (this.running) await this.running;
    this.running = this.look();
    await this.running;
  }

  private async look(): Promise<void> {
    this.again = false;
    let next = Date.now() + LONGEST_WAIT_MS;
    for (const [name, job] of this.list) {
      try {
        const at = await job(new Date());
        if (at) next = Math.min(next, at.getTime());
      } catch (err) {
        console.error(`[${name}]`, (err as Error).message);
        next = Math.min(next, Date.now() + AFTER_ERROR_MS);
      }
    }
    this.running = null;
    this.plan(this.again ? 0 : Math.max(next - Date.now(), 200));
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }
}
