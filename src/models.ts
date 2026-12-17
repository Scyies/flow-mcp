// Lists the models that Flow offers this account, from Flow's own price list, so the user can choose one before credits
// are spent. A model is never the server's choice: the agent asks the user.
import { keepAnswers, readProject } from './assets.ts';
import type { FlowConfig } from './config.ts';
import { editorFor, listedFor, notePlan, readPrices, RESOLUTIONS, waitForPlan, type Prices, type Use } from './quote.ts';
import { inFlowTab } from './tab.ts';

/** What a model can be given, in the names of the tools' arguments, and the kind of generation that each one is. */
const MODES: Record<'image' | 'video', [string, Use][]> = {
  image: [
    ['prompt', 'image'],
    ['references', 'imageFromReferences'],
  ],
  video: [
    ['prompt', 'video'],
    ['start_frame', 'videoFromFrame'],
    ['start_frame+end_frame', 'videoFromFrames'],
    ['references', 'videoFromReferences'],
  ],
};

type Mode = { credits: number | Record<string, Record<string, number>>; most_references?: number; most_voices?: number };
export type Model = { type: 'image' | 'video'; model: string; modes: Record<string, Mode>; edits_video?: true };

/** Flow writes some names with an emoji first, such as 🍌 Nano Banana 3. The composer takes them without it. */
const bare = (name: string) => name.replace(/^[^\p{L}\p{N}]+/u, '');

/**
 * Every model that has a price for this plan, with what it takes and the credits of one output: for an image one number,
 * for a video one for each resolution and length. A model without any price for the plan is left out.
 */
export function modelsIn(prices: Prices): Model[] {
  const found: Model[] = [];
  for (const [type, at] of [['video', 4], ['image', 5]] as const) {
    const families = prices.models?.[0]?.[at];
    if (!Array.isArray(families)) throw new Error('Flow sends its price list in a new way. Correct modelsIn in src/models.ts');
    for (const [name] of families as [string][]) {
      const modes: Record<string, Mode> = {};
      for (const [mode, use] of MODES[type]) {
        if (type === 'image') {
          const listed = listedFor(prices, { type, model: name, resolution: null }, use);
          if (!listed.length) continue;
          const credits = Math.min(...listed.flatMap(({ rows }) => rows.map(({ credits }) => credits)));
          modes[mode] = { credits, ...(use === 'imageFromReferences' && { most_references: Math.min(...listed.map(({ mostReferences }) => mostReferences)) }) };
          continue;
        }
        const credits: Record<string, Record<string, number>> = {};
        let listed: ReturnType<typeof listedFor> = [];
        for (const resolution of Object.keys(RESOLUTIONS)) {
          const here = listedFor(prices, { type, model: name, resolution }, use);
          listed = [...listed, ...here];
          const rows = here.flatMap(({ rows }) => rows).sort((a, b) => a.seconds! - b.seconds!);
          if (rows.length) credits[resolution] = Object.fromEntries(rows.map(({ seconds, credits }) => [`${seconds}s`, credits]));
        }
        if (!Object.keys(credits).length) continue;
        const most = (key: 'mostReferences' | 'mostVoices') => {
          const all = listed.map((one) => one[key]).filter(Number.isInteger);
          return all.length ? Math.min(...all) : undefined;
        };
        modes[mode] = { credits, ...(use === 'videoFromReferences' && { most_references: most('mostReferences'), most_voices: most('mostVoices') }) };
      }
      // Upsamplers and models that this plan doesn't have
      if (!modes.prompt) continue;
      const edits = type === 'video' && (() => {
        try {
          return editorFor(prices, name) === name;
        } catch {
          return false;
        }
      })();
      found.push({ type, model: bare(name), modes, ...(edits && { edits_video: true as const }) });
    }
  }
  return found;
}

export const flowModels = (cfg: FlowConfig, { project }: { project: string }) =>
  inFlowTab(
    cfg,
    `/project/${project}`,
    async ({ account, page }) => {
      await readProject(page, project);
      await waitForPlan(page);
      const prices = await readPrices(page);
      return { account, plan: prices.plan, models: modelsIn(prices) };
    },
    (page) => Promise.all([keepAnswers(page, project), notePlan(page)]),
  );
