// The names and texts that Flow shows, by language. This is the only place in the code that holds them.
// Every entry is copied from Flow's own page or code in that language, never translated or guessed.
import { errors, type Locator, type Page } from 'playwright-core';

/** A moment as Flow writes it: it leaves out the year. Months count from 0, as in Date. Without a date it comes every day. */
export type DayAndTime = { date?: { month: number; day: number }; hour: number; minute: number };

export type Labels = {
  accountPanel: string;
  closeAccountPanel: string;
  whatsNew: string;
  closeWhatsNew: string;
  newProject: string;
  /** The balance line in the account panel. Group 1 is the number, for `parseNumber`. */
  credits: RegExp;
  /** The line of the bought credits, which Flow shows only to some accounts. Group 1 is the number. */
  topUpCredits: RegExp;
  /** The line under the balance. Group 1 is the moment, for `parseDayAndTime`. A free account gets new credits every day. */
  creditsReset: RegExp;
  /** The form about the rights to an uploaded video, and its button that accepts it for good. */
  videoRights: string;
  acceptVideoRights: string;
  /** The settings under the prompt box on a project page. */
  composer: {
    /** The button that starts the generation. */
    generate: string;
    /** The button that opens them. */
    settings: string;
    /** The groups of options. Flow also shows the ratio of an image as a button: "Proporção: 16:9". */
    type: string;
    image: string;
    video: string;
    ratio: string;
    imageResolution: string;
    videoResolution: string;
    length: string;
    count: string;
    /** Groups that the server leaves as they are. They don't change the price of a prompt with text only. */
    untouched: string[];
    /** The button that opens the menu of models. */
    model: string;
    /** A length, as the popup or the first button writes it. Group 1 is the number. */
    seconds: RegExp;
    /** The text of the first button for a video. Group 1 is the resolution, group 2 the length. */
    videoSummary: RegExp;
    /** The line with the cost of all outputs together. Group 1 is the number, which Flow writes here without dots. */
    quote: RegExp;
  };
  parseNumber: (text: string) => number;
  parseDayAndTime: (text: string) => DayAndTime | null;
};

/** Null when the text had another form, or a name that is no month. */
function dayAndTime(months: string[], name: string | undefined, day: string, hour: number, minute: number): DayAndTime | null {
  if (Number.isNaN(minute)) return null;
  if (name === undefined) return { hour, minute };
  const month = months.indexOf(name);
  return month < 0 ? null : { date: { month, day: Number(day) }, hour, minute };
}

/** The short month names of a locale. Flow gets them from the same browser function. */
const shortMonths = (locale: string): string[] =>
  Array.from({ length: 12 }, (_, month) =>
    new Intl.DateTimeFormat(locale, { month: 'short' }).format(new Date(2026, month, 1)),
  );

const portugueseMonths = shortMonths('pt-BR');

const portuguese: Labels = {
  accountPanel: 'Configurações da conta',
  closeAccountPanel: 'Fechar painel da conta',
  whatsNew: 'O que há de novo',
  closeWhatsNew: 'Começar',
  newProject: 'Novo projeto',
  credits: /^(\d{1,3}(?:\.\d{3})*) créditos? do Google Flow$/,
  topUpCredits: /^(\d{1,3}(?:\.\d{3})*) créditos? de IA$/m,
  creditsReset: /^(?:Redefinição do limite de uso|Os créditos são atualizados diariamente neste horário): (.+)$/,
  videoRights: 'Direitos de uso deste vídeo',
  acceptVideoRights: 'Concordo, não mostrar essa mensagem de novo',
  composer: {
    generate: 'Iniciar geração',
    settings: 'Gatilho de configurações',
    type: 'Modo',
    image: 'Imagem',
    video: 'Vídeo',
    ratio: 'Proporção',
    imageResolution: 'Resolução da imagem',
    videoResolution: 'Resolução do vídeo',
    length: 'Duração do vídeo',
    count: 'Quantidade de resultados',
    untouched: ['Tipo de vídeo', 'Nível de raciocínio'],
    model: 'Selecionar família de modelos',
    seconds: /^(\d+)s$/,
    videoSummary: /^Vídeo · (\S+) · (\d+s) x\d+$/,
    quote: /^A geração vai usar (\d+) créditos?$/,
  },
  parseNumber: (text) => Number(text.replaceAll('.', '')),
  // "6 de jan., 08:36"
  parseDayAndTime: (text) => {
    const [, day, name, hour, minute] = text.match(/^(?:(\d+) de (\S+), )?(\d+):(\d+)$/) ?? [];
    return dayAndTime(portugueseMonths, name, day, Number(hour), Number(minute));
  },
};

const englishMonths = shortMonths('en-US');

const english: Labels = {
  accountPanel: 'Account settings',
  closeAccountPanel: 'Close account panel',
  whatsNew: "What's new",
  closeWhatsNew: 'Get started',
  newProject: 'New project',
  credits: /^(\d{1,3}(?:,\d{3})*) Google Flow credits?$/,
  topUpCredits: /^(\d{1,3}(?:,\d{3})*) AI credits?$/m,
  creditsReset: /^(?:Resets|Credits refresh daily at) (.+)$/,
  videoRights: 'Rights to use this video',
  acceptVideoRights: 'I agree, do not show again',
  composer: {
    generate: 'Start generation',
    settings: 'Settings trigger',
    type: 'Mode',
    image: 'Image',
    video: 'Video',
    ratio: 'Aspect ratio',
    imageResolution: 'Image resolution',
    videoResolution: 'Video resolution',
    length: 'Video duration',
    count: 'Output count',
    untouched: ['Video type', 'Thinking level'],
    model: 'Select model family',
    seconds: /^(\d+)(?:s| Sec)$/, // the slider writes 8 Sec, the first button 8s
    videoSummary: /^Video · (\S+) · (\d+s) x\d+$/,
    quote: /^Generating will use (\d+) credits?$/,
  },
  parseNumber: (text) => Number(text.replaceAll(',', '')),
  // "Jan 6 at 8:36 AM". The browser can write another kind of space before AM
  parseDayAndTime: (text) => {
    const [, name, day, hour, minute, half] = text.match(/^(?:(\S+) (\d+) at )?(\d+):(\d+)\s(AM|PM)$/) ?? [];
    return dayAndTime(englishMonths, name, day, (Number(hour) % 12) + (half === 'PM' ? 12 : 0), Number(minute));
  },
};

/** Keyed by the language that Flow's page declares in <html lang>. FLOW_MCP_UI_LANG accepts the same ones. */
const byLanguage: Partial<Record<string, Labels>> = { pt: portuguese, en: english };

/** The labels for the language that this page is shown in. `asked` is the language of the settings, if there is one. */
export async function labelsFor(page: Page, asked: string | null): Promise<Labels> {
  const language = await page.evaluate(() => document.documentElement.lang);
  const labels = byLanguage[language];
  if (!labels)
    throw new Error(
      `Flow is shown in the language "${language}", and the server only knows: ${Object.keys(byLanguage).join(', ')}. ` +
        (asked ? `FLOW_MCP_UI_LANG is ${asked}, but Flow did not follow it` : 'Set FLOW_MCP_UI_LANG to one of them'),
    );
  return labels;
}

/** Waits until Flow shows this. When it doesn't, fails with its name and the file that says how to find it. */
export async function shown(locator: Locator, name: string, file = 'src/labels.ts'): Promise<Locator> {
  try {
    await locator.waitFor({ timeout: 10_000 });
    return locator;
  } catch (err) {
    if (!(err instanceof errors.TimeoutError)) throw err;
    throw new Error(`Flow does not show ${name}. If Flow changed its name, correct it in ${file}`);
  }
}
