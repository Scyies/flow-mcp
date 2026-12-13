// Waits until generations are finished. It has the tab only for the moments in which it looks, so other calls run meanwhile.
import timers from 'node:timers/promises';
import { keepAnswers, outputsOf, readProject } from './assets.ts';
import type { FlowConfig } from './config.ts';
import { findGenerations, foundOutputs, reportOn } from './generations.ts';
import { readCredits } from './quote.ts';
import type { Call } from './tab-lock.ts';
import { inFlowTab } from './tab.ts';

const LIMIT_SECONDS = 50; // MCP clients give up after 60 s
const PAUSE_SECONDS = 10;
const LOOK_SECONDS = 8; // a look takes about 4 s

type Report = ReturnType<typeof reportOn> & { problem?: string };

export async function flowWait(cfg: FlowConfig, { jobs }: { jobs: string[] }, { turn, signal, progress }: Call) {
  const wanted = [...new Set(jobs)];
  let reports = findGenerations(cfg, wanted).map((generation): Report => reportOn(generation, null));
  let account: string | null = null;
  let credits: number | null = null;
  let isOver = false;
  const limit = new AbortController(); // also ends a look that still waits for the tab, so it leaves the line

  const look = async (project: string, ids: string[]) => {
    const seen = await turn(async () => {
      if (isOver) return null; // the turn came after the answer of this call
      return inFlowTab(
        cfg,
        `/project/${project}`,
        async ({ account, page }) => {
          const content = await readProject(page, project);
          const found = findGenerations(cfg, ids).map((generation) => {
            const outputs = outputsOf(content, generation);
            return reportOn(foundOutputs(cfg, generation, outputs), outputs);
          });
          return { account, found, credits: await readCredits(page).catch(() => null) };
        },
        (page) => keepAnswers(page, project),
      );
    }, { signal: AbortSignal.any([signal, limit.signal]) });
    if (!seen || isOver) return;
    ({ account, credits } = seen);
    reports = reports.map((report) => seen.found.find(({ job }) => job === report.job) ?? report);
  };

  const deadline = Date.now() + LIMIT_SECONDS * 1000;
  const work = async () => {
    for (let looks = 1; ; looks++) {
      const open = Map.groupBy(reports.filter(isOpen), ({ project }) => project);
      for (const [project, all] of open) {
        const ids = all.map(({ job }) => job);
        // One project that can't be opened must not hide the outputs in another
        await look(project, ids).catch(({ message: problem }: Error) => {
          reports = reports.map((report) => (ids.includes(report.job) ? { ...report, problem } : report));
        });
      }
      // Counts the rounds, because a count of settled jobs can stay the same, and MCP wants a higher number each time
      if (!isOver) progress?.({ progress: looks, message: summary(reports) });
      if (!reports.some(isOpen) || Date.now() + (PAUSE_SECONDS + LOOK_SECONDS) * 1000 > deadline) return;
      await timers.setTimeout(PAUSE_SECONDS * 1000, undefined, { signal });
    }
  };
  try {
    // A look can also wait for the tab, and that has no limit of its own
    await Promise.race([work(), timers.setTimeout(LIMIT_SECONDS * 1000, undefined, { signal: limit.signal })]);
  } finally {
    isOver = true;
    limit.abort();
  }
  return { all_settled: reports.every(isSettled), account, credits_now: credits, jobs: reports };
}

/** For a progress notification, such as "1 of 3 jobs settled, 1 working, 1 could not be looked at". */
function summary(reports: Report[]): string {
  const states = Map.groupBy(reports.filter(isOpen), ({ state }) => state);
  const open = [...states].map(([state, all]) => `${all.length} ${state}`);
  const problems = reports.filter(({ problem }) => problem).length;
  if (problems) open.push(`${problems} could not be looked at`);
  return [`${reports.filter(isSettled).length} of ${reports.length} jobs settled`, ...open].join(', ');
}

const isSettled = ({ state }: Report) => state !== 'working' && state !== 'unknown';
/** Worth another look in this call. */
const isOpen = (report: Report) => !isSettled(report) && !report.problem;
