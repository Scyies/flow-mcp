// The server's settings. This is the only place that defines their names, defaults and meanings.
// It imports no packages, because setup prints the settings before it installs any.
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

const WINDOWS = process.platform === 'win32';
/** After ~, the start of a path in the home folder: ~/, and on Windows also ~\. */
const HOME = WINDOWS ? /^~(?=[/\\]|$)/ : /^~(?=\/|$)/;
/** Windows: with a drive, or on a network share. \folder alone would be on the drive that the process has now. */
const isFull = (path: string) => isAbsolute(path) && (!WINDOWS || /^([a-z]:[/\\]|[/\\]{2})/i.test(path));

/** A folder as a caller writes it: a full path, or one that starts with ~/. Null for any other. */
export function fullPath(path: string): string | null {
  const full = path.replace(HOME, () => homedir());
  return isFull(full) ? resolve(full) : null;
}

const definitions = {
  FLOW_MCP_HOME: {
    default: '~/.flow-mcp',
    meaning: 'The folder that holds the browser, its signed-in profile, the records of generations, and screenshots of failed steps.',
    accepts: 'a full path, or one that starts with ~/',
    parse: fullPath, // MCP clients pass the value as written: no shell has replaced the ~
  },
  FLOW_MCP_CDP_PORT: {
    default: '9333',
    meaning: "The browser's debugging port, on this machine only.",
    accepts: 'a whole number from 1 to 65535',
    parse: (raw: string) => (/^[1-9]\d*$/.test(raw) && Number(raw) <= 65535 ? raw : null),
  },
  FLOW_MCP_CHROME_VERSION: {
    default: '149.0.7827.55',
    meaning:
      'The Chrome for Testing version. The profile is tied to it: a newer Chrome upgrades the profile for\n' +
      'good, and the old version can then no longer read it. To change the version, set FLOW_MCP_HOME to a\n' +
      'new folder as well, and sign in again there.',
    accepts: 'a full version, four numbers with dots between them',
    parse: (raw: string) => (/^\d+(\.\d+){3}$/.test(raw) ? raw : null),
  },
  FLOW_MCP_HEADLESS: {
    default: 'yes',
    meaning: 'Whether the browser runs without a window. Setup always opens one, for the sign-in.',
    accepts: 'yes or no',
    parse: (raw: string) => (/^(yes|no)$/.test(raw) ? raw : null),
  },
  FLOW_MCP_UI_LANG: {
    default: 'account',
    meaning:
      "The language in which the server's tools open Flow. With account it is the language of the Google account,\n" +
      'which then has to be English or Portuguese. The setting never changes the account.',
    accepts: 'account, en or pt',
    parse: (raw: string) => (/^(account|en|pt)$/.test(raw) ? raw : null),
  },
};

/**
 * A time limit, which a test can shorten with the variable `name` so that it doesn't wait for the real one. Not a setting:
 * setup doesn't show it, and nothing else should set it.
 */
export function limitSeconds(name: string, seconds: number): number {
  const raw = process.env[name];
  return raw !== undefined && /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : seconds;
}

export type Setting = { name: string; value: string; source: 'default' | 'environment'; meaning: string };

export type FlowConfig = {
  settings: Setting[];
  lockFile: string; // locked by whoever uses the Flow tab
  screenshotsDir: string; // what Flow showed when a tool failed
  generationsDir: string; // one file for each key that flow_generate has used
  language: string | null; // null for the language of the account
  browser: {
    version: string; // Chrome for Testing build; the profile is tied to it
    installDir: string; // our own copy lives here, never in Playwright's cache
    profileDir: string;
    debugPort: number;
    headless: boolean;
  };
};

function read(name: keyof typeof definitions): Setting {
  const { default: fallback, meaning, accepts, parse } = definitions[name];
  const raw = process.env[name];
  const value = parse(raw ?? fallback);
  if (value === null) throw new Error(`${name} must be ${accepts}. It is set to ${JSON.stringify(raw)}.`);
  return { name, value, source: raw === undefined ? 'default' : 'environment', meaning };
}

/** One spelling for every way to write a folder: links, /var for /private/var, upper and lower case. */
function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    if (dirname(path) === path) return path; // a drive or share that Windows doesn't have
    return join(realPath(dirname(path)), basename(path)); // setup has not made it yet
  }
}

/** Reads every setting from the environment, or from its default when the variable isn't set. */
export function loadConfig(): FlowConfig {
  const home = read('FLOW_MCP_HOME');
  const port = read('FLOW_MCP_CDP_PORT');
  const version = read('FLOW_MCP_CHROME_VERSION');
  const headless = read('FLOW_MCP_HEADLESS');
  const language = read('FLOW_MCP_UI_LANG');
  const folder = realPath(home.value);
  return {
    settings: [home, port, version, headless, language],
    lockFile: join(folder, 'tab.lock'),
    screenshotsDir: join(folder, 'screenshots'),
    generationsDir: join(folder, 'generations'),
    language: language.value === 'account' ? null : language.value,
    browser: {
      version: version.value,
      installDir: join(folder, 'browser'),
      profileDir: join(folder, 'chrome-profile'),
      debugPort: Number(port.value),
      headless: headless.value === 'yes',
    },
  };
}
