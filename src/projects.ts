// Lists Flow's projects and makes new ones. Flow can't undo a new project here: the server deletes none.
import type { Page, Route } from 'playwright-core';
import { z } from 'zod';
import { sleep } from './browser.ts';
import type { FlowConfig } from './config.ts';
import { shown, type Labels } from './labels.ts';
import { inFlowTab, type FlowTab } from './tab.ts';

type Project = { id: string; name: string };

const THIS_FILE = 'src/projects.ts';

/** A name that Flow keeps as it is: its own field takes one line of at most 400 characters, and not only spaces. */
export const projectName = z
  .string()
  .trim()
  .normalize()
  .max(400)
  .refine((name) => /[\p{L}\p{N}\p{P}\p{S}]/u.test(name), 'The name is blank')
  .refine((name) => !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(name), 'The name has a line break or another character that is not text');

export const flowProjects = (cfg: FlowConfig) =>
  inFlowTab(cfg, '/', async ({ account, page }) => ({ account, projects: await readProjects(page) }));

/** What is known about the one request for a new project. */
type Asked = { isSent: boolean; openedId?: string; problem: string };

/**
 * Makes one project, or none when the name exists already. The name goes out in the same request that makes the
 * project, so a later call finds it by its name, whatever happened to this one. Only a project that Flow finishes
 * after this call has read the list can be missed, so an error after the request says to look first.
 */
export async function flowProjectCreate(cfg: FlowConfig, { name }: { name: string }) {
  const asked: Asked = { isSent: false, problem: 'the click on its button did nothing' };
  try {
    return await inFlowTab(cfg, '/', async ({ account, page, labels, load }) => {
      const hasName = (project: Project) => project.name.normalize() === name;
      const before = await readProjects(page);
      const same = before.find(hasName);
      if (same) throw new Error(`There is a project with this name already, so none was made. Its id is ${same.id}`);

      await askForProject(page, labels, load, name, asked);
      await load('/');
      const added = (await readProjects(page)).filter(({ id }) => !before.some((project) => project.id === id));
      const made = added.find(hasName);
      if (made) return { account, ...made };
      const listed = added.map((project) => `${project.id} "${project.name}"`).join(', ');
      throw new Error(
        `Flow lists no new project with this name${asked.openedId ? '' : `: ${asked.problem}`}. ` +
          `New in its list, from this call or from someone else: ${listed || 'nothing'}`,
      );
    });
  } catch (err) {
    if (!asked.isSent && !asked.openedId) throw err;
    const advice = asked.openedId
      ? `Flow made the project ${asked.openedId}. Don't ask for it again, also if its name is not the one you asked for.`
      : 'Flow may have made the project, or may still make it. Wait a minute and look at flow_projects before you ask for it again.';
    throw new Error(`${advice}\n${(err as Error).message}`);
  }
}

/**
 * Every project on Flow's home page. Flow loads 21 at a time: the next ones come when the element after the last card
 * gets into view, and after the last ones that element is gone. Since 2026-12-17 the list is one of the home page's
 * tabs, and its first item is the button for a new project.
 */
async function readProjects(page: Page): Promise<Project[]> {
  await showProjects(page);
  let count = -1;
  for (let deadline = 0; ; await sleep(100)) {
    const { cards, isComplete } = await page.evaluate(() => {
      const grid = document.querySelector('flow-projects-grid .projects-grid');
      const more = grid?.nextElementSibling as HTMLElement | null | undefined;
      if (more) {
        // Flow notices it only when it comes into view, so it also has to leave: in a large window it always fits
        more.style.display = more.style.display ? '' : 'none';
        more.scrollIntoView();
      }
      const items = [...(grid?.children ?? [])].filter((item) => !item.querySelector('.projects-grid-new-project-button'));
      return {
        cards: items.map((card) => ({
          href: card.querySelector('a[href*="/project/"]')?.getAttribute('href'),
          name: card.querySelector('.project-title-text')?.textContent?.trim(),
        })),
        isComplete: grid && !more && !document.querySelector('flow-loading-page:not(.loading-page-fade-out)'),
      };
    });
    if (isComplete) {
      const projects = cards.map(({ href, name }) => ({ id: projectIdOf(href), name }));
      if (projects.some(({ id, name }) => !id || name === undefined))
        throw new Error(`Flow shows its projects in a new way. Correct readProjects in ${THIS_FILE}`);
      return projects as Project[];
    }
    if (cards.length > count) [count, deadline] = [cards.length, Date.now() + 10_000];
    if (Date.now() > deadline)
      throw new Error(
        `Flow did not finish its list of projects: ${count} came, and then nothing for 10 s. ` +
          `If Flow changed its list, correct readProjects in ${THIS_FILE}`,
      );
  }
}

/**
 * Opens the tab of the projects on Flow's home page. Flow remembers the tab that was open last, so the list and its
 * button for a new project can be missing. The tab is found by its id, which is the same in every language.
 */
async function showProjects(page: Page): Promise<void> {
  const tab = page.locator('[role="tab"][id$="-tab-projects"]');
  await shown(tab, 'the tab of the projects on its home page', THIS_FILE);
  if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click({ timeout: 10_000 });
}

/** The id of a project from a link to its page, without what can follow it, such as /, ?hl=en or #. */
export const projectIdOf = (href: string | null | undefined): string | undefined => href?.split('/project/')[1]?.split(/[/?#]/)[0];

/** Flow's requests that make a project and list them, by the names of the procedures that they call. */
const CREATE = 'jHPbke';
const LIST = 'UpteDb';

/**
 * Clicks Flow's button once, and lets one request for a new project out. Flow gives every new project the date as its
 * name. Here the request gets the real name instead, because a rename after it could fail and leave that project
 * behind. Notes in `asked` how far it got, also when it fails halfway.
 */
export async function askForProject(page: Page, labels: Labels, load: FlowTab['load'], name: string, asked: Asked): Promise<void> {
  const handler = async (route: Route) => {
    const url = route.request().url();
    const body = route.request().postData();
    // Only these two requests are about "projects/*". After the click, one with another procedure is most likely a new
    // project under a new name
    const isRenamed = !asked.isSent && !url.includes(LIST) && /projects(\/|%2F)\*/i.test(body ?? '');
    const isCreate = url.includes(CREATE) || isRenamed;
    const postData = isCreate ? withName(body, name) : undefined;
    const isWanted = !isCreate || (postData !== null && !asked.isSent);
    if (isCreate && !asked.isSent)
      asked.problem = isWanted
        ? 'it did not answer within 15 s'
        : `its request for a new project has changed, so it was stopped. Correct withName in ${THIS_FILE}`;
    if (isCreate && isWanted) asked.isSent = true;
    // An error thrown in here would end the server, such as when the browser closes at this moment
    await (isWanted ? route.continue(postData ? { postData } : {}) : route.abort()).catch(() => {});
  };
  await page.route(/\/batchexecute\?/, handler);
  try {
    const button = page.getByRole('button', { name: labels.newProject, exact: true });
    await (await shown(button, `the button "${labels.newProject}"`)).click({ timeout: 10_000 }).catch(async (err) => {
      // On a busy page the click can still arrive. Another page ends that, while the request is still watched
      await load('/').catch(() => {});
      if (!asked.isSent) throw err;
    });
    const error = page.locator('flow-snackbar.error .label').first();
    await Promise.race([
      page.waitForURL(/\/project\//, { timeout: 15_000, waitUntil: 'commit' }),
      error.waitFor({ timeout: 15_000 }).then(async () => {
        const said = (await error.innerText({ timeout: 2_000 })).split('\n').at(-1);
        if (asked.isSent) asked.problem = `it says "${said}"`;
      }),
    ]).catch(() => {});
    asked.openedId = projectIdOf(page.url());
  } finally {
    // Once this ends, isRenamed must not catch other requests about "projects/*", such as those of the page that loads next
    await page.unroute(/\/batchexecute\?/, handler).catch(() => {});
  }
}

/** Puts the name where Flow has put the date. Null when Flow's request doesn't look as expected. */
export function withName(body: string | null, name: string): string | null {
  try {
    const form = new URLSearchParams(body!);
    const calls = JSON.parse(form.get('f.req')!); // [[["jHPbke", "<the request, as JSON>", null, "generic"]]]
    const [call, ...others] = calls[0].filter(([procedure]: [string]) => procedure === CREATE);
    const request = JSON.parse(call[1]); // ["projects/*", [null, ["dez. 11 - 22:00"]], ...]
    const project = request[1][1];
    if (others.length || typeof project[0] !== 'string') return null;
    project[0] = name;
    call[1] = JSON.stringify(request);
    form.set('f.req', JSON.stringify(calls));
    return form.toString();
  } catch {
    return null;
  }
}
