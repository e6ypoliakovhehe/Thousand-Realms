/**
 * The page tells the server about its own errors, so the owner learns of a broken screen before
 * the players write to support. A few reports per page load at most, each kind once.
 */

/** Reports one page load sends at most: a page that fails in a loop does not flood the server. */
export const REPORTS_PER_PAGE = 5;
const STACK_LINES = 4;

export interface ErrorReport {
  message: string;
  source: string;
}

/** The words and the place of an error, whatever was thrown. The page's own address is cut from the place. */
export function describeError(error: unknown, origin: string, where = ''): ErrorReport {
  if (error instanceof Error) {
    const message = `${error.name}: ${error.message}`;
    const stack = (error.stack ?? '')
      .split('\n')
      .map((line) => line.trim())
      // Chrome repeats the message on the first line of the stack; the place is in the lines after it.
      .filter((line) => line !== '' && line !== message && !line.startsWith(`${error.name}:`))
      .slice(0, STACK_LINES)
      .join('\n');
    return { message, source: (stack || where).replaceAll(origin, '') };
  }
  return { message: typeof error === 'string' ? error : `Non-error thrown: ${String(error)}`, source: where.replaceAll(origin, '') };
}

/** A reporter that sends each kind once and no more than `limit` in all. */
export function createErrorReporter(send: (report: ErrorReport) => void, origin: string, limit = REPORTS_PER_PAGE): (error: unknown, where?: string) => void {
  const told = new Set<string>();
  return (error, where) => {
    if (told.size >= limit) return;
    let report: ErrorReport;
    try {
      report = describeError(error, origin, where);
    } catch {
      return;
    }
    const key = `${report.message}\n${report.source}`;
    if (told.has(key) || report.message.trim() === '') return;
    told.add(key);
    send(report);
  };
}

/** The last errors of this page, newest last: a bug report carries them (Р-108). */
const recent: string[] = [];
const RECENT_KEPT = 3;

export function recentErrors(): string[] {
  return [...recent];
}

/** Listens for errors nobody caught and for promises nobody waited on. */
export function installErrorReporting(send: (report: ErrorReport) => void): void {
  const report = createErrorReporter((error) => {
    recent.push(error.message);
    if (recent.length > RECENT_KEPT) recent.shift();
    send(error);
  }, location.origin);
  addEventListener('error', (event) => {
    // A script or picture that failed to load is an event without an error: nothing of ours broke.
    if (!(event instanceof ErrorEvent)) return;
    report(event.error ?? event.message, event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : '');
  });
  addEventListener('unhandledrejection', (event) => report(event.reason));
}
