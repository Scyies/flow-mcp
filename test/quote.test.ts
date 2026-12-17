// How the server reads Flow's composer, and when it believes the quote. The popups here hold what Flow showed on
// 2026-12-12. Live behaviour is checked by hand against Flow.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errors } from 'playwright-core';
import { labelsFor } from '../src/labels.ts';
import { checkedTotal, editorFor, fits, hasAll, isOption, keepUnsaved, nextDrag, onlyReads, pickItem, pictureFor, planCut, readPrices, readQuote, referencesFor, requireComposable, requireEditRoom, requireFramesRoom, requireRoom, requireSet, rowsFrom, settingsOf, totalsOf, useOf, usesOf, voicesNamed, wholeSeconds, type Cut, type Item, type Popup, type Prices, type Settings } from '../src/quote.ts';

const labels = await labelsFor({ evaluate: async () => 'pt' } as never, null);

const english = await labelsFor({ evaluate: async () => 'en' } as never, null);

/** A group of toggles: "16:9 *9:16" has 9:16 highlighted, "-x4" is turned off. */
const group = (name: string, options: string) => ({
  name,
  options: options.split(' ').map((text) => ({ text: text.replace(/^[*-]/, ''), isOn: text[0] === '*', isOff: text[0] === '-' })),
});

const omni: Popup = {
  summary: 'Vídeo · 720p · 8s x2',
  groups: [
    group('Modo', 'Imagem *Vídeo'),
    group('Tipo de vídeo', 'Frames *Elementos'),
    group('Proporção', '16:9 *9:16'),
    group('Resolução do vídeo', '360p *720p'),
    group('Quantidade de resultados', 'x1 *x2 x3 x4'),
  ],
  buttons: ['Selecionar família de modelos'],
  model: 'Omni 1.2 Flash',
  length: '8s',
  quote: 'A geração vai usar 48 créditos',
};
const veo: Popup = {
  ...omni,
  groups: omni.groups.filter(({ name }) => name !== 'Resolução do vídeo'),
  model: 'Veo 3.1 - Lite',
  length: null,
  quote: 'A geração vai usar 20 créditos',
};
const image: Popup = {
  summary: '🍌 Nano Banana 3 x2',
  groups: [
    group('Modo', '*Imagem Vídeo'),
    group('Resolução da imagem', '*1k 2k'),
    group('Nível de raciocínio', 'Baixo *Médio Alto'),
    group('Quantidade de resultados', 'x1 *x2 x3 x4'),
  ],
  buttons: ['Proporção: 16:9', 'Selecionar família de modelos'],
  model: '🍌 Nano Banana 3',
  length: null,
  quote: 'A geração vai usar 0 créditos',
};
const replaced = (popup: Popup, name: string, by: ReturnType<typeof group>[]): Popup => ({
  ...popup,
  groups: popup.groups.flatMap((one) => (one.name === name ? by : [one])),
});

const omniSettings: Settings = { type: 'video', model: 'Omni 1.2 Flash', ratio: '9:16', resolution: '720p', length: 8, count: 2 };

test('reads every setting from what Flow highlights', () => {
  assert.deepEqual(settingsOf(omni, labels), omniSettings);
  assert.deepEqual(settingsOf(image, labels), {
    type: 'image', model: '🍌 Nano Banana 3', ratio: '16:9', resolution: '1k', length: null, count: 2,
  });
});

test('reads the resolution and length that a model has without a choice', () => {
  assert.deepEqual(settingsOf(veo, labels), { ...omniSettings, model: 'Veo 3.1 - Lite' });
  const lite = { ...replaced(image, 'Resolução da imagem', []), model: '🍌 Nano Banana 2 Lite' };
  assert.equal(settingsOf(lite, labels).resolution, null);
});

test('reads a length that Flow shows as toggles', () => {
  const popup = { ...veo, groups: [...veo.groups, group('Duração do vídeo', '4s *6s 8s')] };
  assert.equal(settingsOf(popup, labels).length, 6);
});

test('reads the settings and the total in English', () => {
  const popup: Popup = {
    summary: 'Video · 720p · 8s x2',
    groups: [
      group('Mode', 'Image *Video'),
      group('Video type', 'Frames *Ingredients'),
      group('Aspect ratio', '16:9 *9:16'),
      group('Video resolution', '360p *720p'),
      group('Output count', 'x1 *x2 x3 x4'),
    ],
    buttons: ['Select model family'],
    model: 'Omni 1.2 Flash',
    length: '8 Sec',
    quote: 'Generating will use 48 credits',
  };
  assert.deepEqual(settingsOf(popup, english), omniSettings);
  const veo = { ...popup, groups: popup.groups.filter(({ name }) => name !== 'Video resolution'), length: null, model: 'Veo 3.1 - Lite' };
  assert.deepEqual(settingsOf(veo, english), { ...omniSettings, model: 'Veo 3.1 - Lite' });
  const still = { ...popup, buttons: ['Aspect ratio: 16:9', 'Select model family'], groups: [group('Mode', '*Image Video'), group('Thinking level', 'Low *Medium High'), group('Output count', '*x1 x2')] };
  assert.deepEqual(settingsOf(still, english), { type: 'image', model: 'Omni 1.2 Flash', ratio: '16:9', resolution: null, length: null, count: 1 });
  assert.equal(checkedTotal(popup.quote, [48], english), 48);
  assert.equal(checkedTotal('Generating will use 1 credit', [1], english), 1);
  assert.equal(checkedTotal('Generating will use 1200 credits', [1200], english), 1200);
  assert.throws(() => checkedTotal(omni.quote, [48], english), /shows no quote that the server can read/);
});

test('a setting that cannot be read is an error, never a guess', () => {
  const none = (name: string, options: string) => replaced(omni, name, [group(name, options)]);
  assert.throws(() => settingsOf(replaced(omni, 'Modo', []), labels), /does not show "Modo".*src\/labels\.ts/);
  assert.throws(() => settingsOf(none('Modo', 'Imagem *Clipe'), labels), /"Clipe".*src\/labels\.ts/);
  assert.throws(() => settingsOf(none('Quantidade de resultados', 'x1 x2'), labels), /highlights no.*"Quantidade de resultados"/);
  assert.throws(() => settingsOf(none('Quantidade de resultados', '*dois'), labels), /"dois"/);
  assert.throws(() => settingsOf(none('Resolução do vídeo', '360p 720p'), labels), /highlights no.*"Resolução do vídeo"/);
  assert.throws(() => settingsOf({ ...omni, model: null }, labels), /does not show "Selecionar família de modelos"/);
  assert.throws(() => settingsOf({ ...veo, summary: 'Vídeo x2' }, labels), /"Vídeo x2"/);
  assert.throws(() => settingsOf({ ...image, buttons: [] }, labels), /does not show "Proporção"/);
});

test('a setting that the server does not know is an error that names it', () => {
  const popup = { ...omni, groups: [...omni.groups, group('Som', '*Ligado Desligado')] };
  assert.throws(() => settingsOf(popup, labels), /"Som" \(Ligado, Desligado\).*src\/labels\.ts/);
});

test('a name fits also without its emoji, spaces, hyphen or capitals, and never another model', () => {
  for (const name of ['🍌 Nano Banana 3', 'Nano Banana 3', 'nano banana 3', 'NANO-BANANA-3']) assert.ok(fits('🍌 Nano Banana 3', name), name);
  for (const name of ['Veo 3.1 - Lite', 'Veo 3.1 Lite', 'veo 3.1 lite']) assert.ok(fits('Veo 3.1 - Lite', name), name);
  for (const name of ['Nano Banana', 'Nano Banana 2', 'Banana 3', 'Nano Banana 33', '', '🍌']) assert.ok(!fits('🍌 Nano Banana 3', name), name);
  assert.ok(!fits('Veo 3.1 - Lite', 'Veo 31 Lite'));
  assert.ok(!fits('Veo 3.1 - Lite [Lower Priority]', 'Veo 3.1 - Lite'));
  assert.ok(fits('720p', '720P') && fits('9:16', '9:16') && fits(8, 8));
  assert.ok(!fits('9:16', '91:6') && !fits('1:1', '11') && !fits(8, 4) && !fits(null, 8) && !fits(null, ''));
});

test('finds an option as Flow writes it in each language', () => {
  const type = 'video';
  assert.ok(isOption('8s', 'length', 8, labels) && isOption('8 Sec', 'length', 8, english) && isOption('8s', 'length', 8, english));
  assert.ok(!isOption('18 Sec', 'length', 8, english) && !isOption('8 Sec', 'length', 18, english) && !isOption('8', 'length', 8, english));
  assert.ok(isOption('x2', 'count', 2, english) && !isOption('x2', 'count', 3, english) && !isOption('2', 'count', 2, english));
  assert.ok(isOption('Vídeo', 'type', type, labels) && isOption('Video', 'type', type, english) && !isOption('Image', 'type', type, english));
  assert.ok(isOption('Veo 3.1 - Lite', 'model', 'veo 3.1 lite', english) && isOption('9:16', 'ratio', '9:16', english));
});

// Cut from Flow's own price list. A use is [key, , , , prices by plan, , , needs of a video, needs of an image, most references, ..., seconds, ..., resolution]
const use = (prices: unknown, { video = null as unknown, image = null as unknown, most = null as number | null, length = null as number | null, resolution = null as unknown } = {}) =>
  Object.assign(Array(24).fill(null), { 0: 'key', 4: prices, 7: video, 8: image, 9: most, 16: length, 23: resolution });
const all = (credits: number) => [1, 2, 3].map((plan) => [plan, [[null, credits]]]);
const onlyText = [[[[1]]]];
const models = [[null, null, null, [], [
  ['Omni 1.2 Flash', [
    use(all(24), { video: onlyText, length: 8, resolution: [[1]] }),
    use(all(10), { video: onlyText, length: 8, resolution: [[3, 4]] }),
    use(all(12), { video: onlyText, length: 4, resolution: [[1]] }),
    use(all(99), { video: [[[[1, 5]]]], length: 8, resolution: [[1]] }),
  ]],
  ['Veo 3.1 - Lite', [
    use([[1, [[null, 10]]], [2, [[null, 10]]], [3, [[null, 5]]]], { video: onlyText, length: 8, resolution: [[1]] }),
    use([[1, [null, []]], [2, [null, []]], [3, [[null, 5]]]], { video: onlyText, length: 4, resolution: [[1]] }),
  ]],
], [
  ['🍌 Nano Banana 3', [use(all(0), { image: [[[[1]], [[1, 4]], [[1, 3]]]], most: 14 })]],
  ['🍌 Nano Banana 2.1', [use(all(0), { image: [[[[1]], [[1, 3]]]], most: 10 })]],
]]];

test("finds the total of these settings in Flow's price list", () => {
  assert.deepEqual(totalsOf({ models, plan: 2 }, omniSettings), [48]);
  assert.deepEqual(totalsOf({ models, plan: 2 }, { ...omniSettings, resolution: '360p', count: 1 }), [10]);
  assert.deepEqual(totalsOf({ models, plan: 2 }, { ...omniSettings, length: 4 }), [24]);
  assert.deepEqual(totalsOf({ models, plan: 3 }, { ...omniSettings, model: 'Veo 3.1 - Lite' }), [10]);
  assert.deepEqual(totalsOf({ models, plan: 2 }, { ...omniSettings, model: 'Veo 3.1 - Lite', length: 4 }), []);
  assert.deepEqual(totalsOf({ models, plan: 2 }, settingsOf(image, labels)), [0]);
  assert.deepEqual(totalsOf({ models, plan: 2 }, { ...omniSettings, model: 'Omni 2' }), []);
  assert.throws(() => totalsOf({ models: [[]], plan: 2 }, omniSettings), /price list.*src\/quote\.ts/);
});

test('a total counts only when it is the one of the settings on the page', () => {
  const total = (quote: string | null) => checkedTotal(quote, [48], labels);
  assert.equal(total('A geração vai usar 48 créditos'), 48);
  assert.equal(checkedTotal('A geração vai usar 1 crédito', [1], labels), 1);
  assert.equal(checkedTotal('A geração vai usar 0 créditos', [0], labels), 0);
  assert.equal(checkedTotal('A geração vai usar 1200 créditos', [1200], labels), 1200);
  assert.throws(() => total('A geração vai usar 24 créditos'), /shows 24 credits.*price list.*48.*before.*src\/quote\.ts/);
  for (const quote of [null, '', 'A geração vai usar créditos', 'A geração vai usar 48,5 créditos', '48', 'A geração vai usar 48 créditos ou mais'])
    assert.throws(() => total(quote), /shows no quote that the server can read/, String(quote));
  assert.throws(() => checkedTotal('A geração vai usar 48 créditos', [], labels), /has no price.*src\/quote\.ts/);
});

test('while the server sets the composer, only a GET and the question for the balance leave the page', async () => {
  const fate = async (method: string, procedure = 'Zzl0ze') => {
    let done = '';
    const end = (what: string) => async () => void (done += what);
    const request = { method: () => method, url: () => `https://flow.google.com/_/data/batchexecute?rpcids=${procedure}&hl=en` };
    await onlyReads({ request: () => request, continue: end('sent'), abort: end('stopped') } as never);
    return done;
  };
  assert.equal(await fate('GET'), 'sent');
  assert.equal(await fate('POST', 'nzlxg'), 'sent');
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']) assert.equal(await fate(method), 'stopped', method);
  for (const procedures of ['Z9cAtf', 'nzlxg,Z9cAtf', 'Z9cAtf&x=nzlxg', '']) assert.equal(await fate('POST', procedures), 'stopped', procedures);
  const gone = async () => { throw new Error('the browser closed'); };
  await onlyReads({ request: () => ({ method: () => 'GET', url: () => 'https://flow.google.com/' }), continue: gone, abort: gone } as never);
});

/** Runs a function as the page does: from its text, with only what the page has. */
const inPage = (scope: Record<string, unknown>) => ({
  evaluate: async (work: Function, args: unknown) => new Function(...Object.keys(scope), `return ${work}`)(...Object.values(scope))(args),
});

test('while the server quotes, Flow saves everything but the composer, and the page loads again if the server is gone', async () => {
  const saved: Record<string, string> = {};
  class Storage {
    setItem(name: string, value: string) { saved[name] = value; }
  }
  const timers: { run: () => void; after: number }[] = [];
  let loads = 0;
  const scope = { Storage, setTimeout: (run: () => void, after: number) => timers.push({ run, after }), location: { reload: () => loads++ } };
  await keepUnsaved(inPage(scope) as never);
  const storage = new Storage();
  for (const name of ['flow-prompt-box-settings', 'flow-prompt-box-image-model-reset-counters', 'flow-tile-grid-size']) storage.setItem(name, 'x');
  assert.deepEqual(saved, { 'flow-tile-grid-size': 'x' });
  assert.equal(loads, 0);
  const [{ run, after }, ...more] = timers;
  assert.ok(after > 40_000 && !more.length, 'not while a turn can still last');
  run();
  assert.equal(loads, 1);
});

test('a quote counts only with every setting that was asked for', async () => {
  const page = { evaluate: async () => omni, isClosed: () => true } as never; // closed: it does not try again
  const prices = { models, plan: 2 };
  assert.deepEqual(await readQuote(page, labels, { type: 'video', model: 'omni 1.2 flash', length: 8, count: 2 }, prices), { total_credits: 48, ...omniSettings });
  for (const wanted of [{ count: 1 }, { length: 4 }, { ratio: '16:9' }, { model: 'Veo 3.1 - Lite' }, { resolution: '360p' }, { type: 'image' as const }])
    await assert.rejects(readQuote(page, labels, wanted, prices), /Flow does not take the/, JSON.stringify(wanted));
});

test("takes the plan from Flow's answer about the account, and 0 or none for the smallest one", async () => {
  const planIn = async (account: unknown[]) => {
    const answers: Record<string, unknown> = { HTrJv: models, nzlxg: account };
    const projectRequest = { url: 'https://flow/x?rpcids=Zzl0ze', headers: [], body: 'f.req=old' };
    const fetch = async (url: string) => {
      const asked = url.split('=')[1];
      return { status: 200, text: async () => `\n${JSON.stringify([['wrb.fr', asked, JSON.stringify(answers[asked])]])}\n` };
    };
    return (await readPrices(inPage({ window: { projectRequest }, fetch }) as never)).plan;
  };
  assert.equal(await planIn([9, 8, 7, 3, 6]), 3);
  assert.equal(await planIn([9, 8, 7, 0, 6]), 1);
  assert.equal(await planIn([9]), 1);
});

const picture: Item = { id: 'a', type: 'image', title: 'cup', thumbnail: 'thumbnail_of-a' };
const clip: Item = { id: 'b', type: 'video', title: 'cup', thumbnail: 'thumbnail_of-b' };

test('a quote with references counts only at the price with references', async () => {
  const page = { evaluate: async () => omni, isClosed: () => true } as never;
  const prices = { models: [[null, null, null, [], [['Omni 1.2 Flash', [
    use(all(24), { video: [[[[1, 6]]]], length: 8, resolution: [[1]] }),
    use(all(99), { video: onlyText, length: 8, resolution: [[1]] }),
  ]]], []]], plan: 2 };
  assert.equal((await readQuote(page, labels, {}, prices, { references: [picture] })).total_credits, 48);
  await assert.rejects(readQuote(page, labels, {}, prices), /these settings cost 198/);
});

test('each kind of generation has its own name', () => {
  assert.equal(useOf('image', {}), 'image');
  assert.equal(useOf('image', { references: [picture] }), 'imageFromReferences');
  assert.equal(useOf('video', {}), 'video');
  assert.equal(useOf('video', { start_frame: 'a' }), 'videoFromFrame');
  assert.equal(useOf('video', { start_frame: 'a', end_frame: 'b' }), 'videoFromFrames');
  assert.equal(useOf('video', { references: [picture] }), 'videoFromReferences');
  for (const references of [[clip], [clip, picture], [picture, clip]]) assert.equal(useOf('video', { references }), 'edit');
});

test('a video with a first frame has its own price in the list', () => {
  assert.deepEqual(totalsOf({ models, plan: 2 }, { ...omniSettings, count: 1 }, 'videoFromFrame'), [99]);
});

// HTrJv, 2026-12-13: pictures to video, alongside text-only and first-frame prices.
const videoPrices: Prices = { models: [[null, null, null, [], [
  ['Omni 1.2 Flash', [
    use(all(3), { video: [[[[1, 6]], [[1, 6, 18, 19]], [[1, 6, 18]]]], most: 10, length: 3, resolution: [[4]] }).with(0, 'macaron_cookie_r2v_3s_360p'),
    use(all(9), { video: [[[[1, 6]]]], most: 10, length: 3, resolution: [[1]] }).with(0, 'macaron_cookie_r2v_3s'),
    use(all(99), { video: onlyText, length: 3, resolution: [[4]] }),
    use(all(98), { video: [[[[1, 5]]]], length: 3, resolution: [[4]] }),
  ]],
  ['Veo 3.1 - Lite', [
    use(all(10), { video: [[[[1, 6]], [[1, 6, 18, 19]], [[1, 6, 18]]]], most: 3, length: 8, resolution: [[1]] }).with(0, 'veo_3_1_r2v_lite'),
  ]],
], []]], plan: 2 };

// HTrJv, 2026-12-16: Omni has a first and a last frame (1, 5, 7) only up to 10 s, and Veo only for 8 s
const framesPrices: Prices = { models: [[null, null, null, [], [
  ['Omni 1.2 Flash', [
    use(all(15), { video: [[[[1, 5, 7]]]], length: 5, resolution: [[1]] }).with(0, 'macaron_cookie_i2v_fl_5s'),
    use(all(30), { video: [[[[1, 5, 7]]]], length: 10, resolution: [[1]] }).with(0, 'macaron_cookie_i2v_fl_10s'),
    use(all(60), { video: [[[[1, 5]]]], length: 15, resolution: [[1]] }).with(0, 'macaron_cookie_i2v_15s'),
  ]],
  ['Veo 3.1 - Lite', [use(all(10), { video: [[[[1, 5, 7]]]], length: 8, resolution: [[1]] }).with(0, 'veo_3_1_interpolation_lite')]],
], []]], plan: 2 };

test('a video between two frames has its own prices and lengths in the list', () => {
  const omni = { ...omniSettings, resolution: '720p', length: 5, count: 1 };
  assert.deepEqual(totalsOf(framesPrices, omni, 'videoFromFrames'), [15]);
  assert.deepEqual(totalsOf(framesPrices, { ...omni, count: 2 }, 'videoFromFrames'), [30]);
  requireFramesRoom(framesPrices, omni);
  requireFramesRoom(framesPrices, { ...omni, model: 'Veo 3.1 - Lite', length: 8 });
  // A first-frame price never stands in for one with both frames
  assert.throws(() => requireFramesRoom(framesPrices, { ...omni, length: 15 }), /between two frames with Omni 1.2 Flash at 720p only 5, 10 s long, not 15 s/);
  assert.throws(() => requireFramesRoom(framesPrices, { ...omni, resolution: '360p' }), /does not make a video between two frames with Omni 1.2 Flash at 360p/);
});

test('pictures to video use their own prices and reference limits from Flow', () => {
  const settings = { ...omniSettings, resolution: '360p', length: 3, count: 1 };
  assert.deepEqual(totalsOf(videoPrices, settings, 'videoFromReferences'), [3]);
  assert.deepEqual(totalsOf(videoPrices, { ...settings, count: 2 }, 'videoFromReferences'), [6]);
  assert.deepEqual(totalsOf(videoPrices, { ...settings, resolution: '720p' }, 'videoFromReferences'), [9]);
  requireRoom(videoPrices, settings, 10, 0);
  assert.throws(() => requireRoom(videoPrices, settings, 11, 0), /at most 10 references.*not 11/);
  const veo = { ...omniSettings, model: 'Veo 3.1 - Lite', count: 1 };
  assert.deepEqual(totalsOf(videoPrices, veo, 'videoFromReferences'), [10]);
  requireRoom(videoPrices, veo, 3, 0);
  assert.throws(() => requireRoom(videoPrices, veo, 4, 0), /at most 3 references.*not 4/);
  // Changed price list: a text price must never stand in for a missing reference price.
  assert.throws(() => requireRoom({ models, plan: 2 }, omniSettings, 1, 0), /Flow does not take references for Omni 1.2 Flash/);
  // Plan 3, 2026-12-12: Veo has a text price for 4 s too, and takes references only for 8 s. The error must not blame the model
  const short = structuredClone(videoPrices);
  short.models[0][4][1][1].push(use(all(5), { video: onlyText, length: 4, resolution: [[1]] }));
  assert.throws(() => requireRoom(short, { ...veo, length: 4 }, 1, 0), /^Error: Flow does not take references for Veo 3\.1 - Lite at 720p with 4 s\. Choose another length, resolution or model$/);
  const noLimit = structuredClone(videoPrices);
  noLimit.models[0][4][0][1][0][9] = null;
  assert.throws(() => requireRoom(noLimit, settings, 1, 0), /price list in a new way/);
});

// HTrJv, 2026-12-13: what it costs to edit a video, for 3, 4, ... 15 s. Each use has the table of both resolutions.
// The first number of a row is most likely the plan: the smallest one has uses of its own, with 1 there, and only up to 10 s
const EDIT_PRICES = { 4: [3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 20], 1: [9, 12, 15, 18, 21, 24, 27, 30, 36, 42, 48, 54, 60] };
const editTable = (plans: number[], longest: number) =>
  [1, 4].flatMap((resolution) => EDIT_PRICES[resolution as 1 | 4].slice(0, longest - 2).flatMap((credits, i) => plans.map((plan) => [[plan, i + 3, resolution], [null, credits]])));
const editUse = (id: string, resolution: number, plans = [2, 3], longest = 15) => {
  const prices = [1, 2, 3].map((plan) => [plan, plans.includes(plan) ? [[null, 0]] : [null, []]]); // Flow's form for a plan that can't have it
  return Object.assign(use(prices, { video: [[[[1, 6, 18, 19, 20]]]], most: 5, resolution: [[resolution]] }), { 0: id, 21: [3, 3, 5, longest], 25: [editTable(plans, longest)] });
};
const editPrices = (): Prices => {
  const prices = structuredClone(videoPrices);
  prices.models[0][4][0][1].push(
    editUse('macaron_cookie_edit', 1),
    editUse('macaron_cookie_edit_entry', 1, [1], 10),
    editUse('macaron_cookie_edit_360p', 4),
    editUse('macaron_cookie_edit_entry_360p', 4, [1], 10),
  );
  return prices;
};
const edited: Settings = { ...omniSettings, resolution: '360p', length: 3, count: 1 };

test('an edit has its price in a table of its own, by whole seconds and resolution', () => {
  const total = (settings: Partial<Settings>) => totalsOf(editPrices(), { ...edited, ...settings }, 'edit');
  assert.deepEqual(total({}), [3]);
  assert.deepEqual(total({ count: 2 }), [6]);
  assert.deepEqual(total({ resolution: '720p' }), [9]);
  assert.deepEqual([total({ length: 10 }), total({ length: 11 }), total({ length: 15 })], [[10], [12], [20]]);
  assert.deepEqual(total({ length: 15, resolution: '720p' }), [60]);
  // A row that is missing is no price, and never the 0 in the usual place
  assert.deepEqual([total({ length: 2 }), total({ length: 16 }), total({ resolution: '1080p' })], [[], [], []]);
  assert.deepEqual(usesOf(editPrices(), edited, 'edit').map(({ id }) => id), ['macaron_cookie_edit_360p']);
  // The other kinds keep their prices next to it
  assert.deepEqual(totalsOf(editPrices(), edited, 'videoFromReferences'), [3]);
  assert.deepEqual(totalsOf(editPrices(), edited), [99]);
});

test('an edit whose price is not clear in the list is an error', () => {
  const two = editPrices();
  two.models[0][4][0][1].at(-2)[25][0].find(([key]: [number[]]) => String(key) === '3,3,4')[1][1] = 4;
  assert.throws(() => totalsOf(two, edited, 'edit'), /more than one price for an edit of 3 s at 360p: 3, 4.*src\/quote\.ts/);
  assert.deepEqual(totalsOf(two, { ...edited, length: 4 }, 'edit'), [4]);
  const moved = editPrices();
  moved.models[0][4][0][1].at(-2)[25] = null;
  assert.throws(() => totalsOf(moved, edited, 'edit'), /price list in a new way.*src\/quote\.ts/);
});

test("the limits of an edit are those of Flow's price list", () => {
  assert.deepEqual(requireEditRoom(editPrices(), edited, 5, 0), { shortest: 3, longest: 15 });
  assert.deepEqual(requireEditRoom(editPrices(), { ...edited, length: null }, 0, 0), { shortest: 3, longest: 15 });
  assert.throws(() => requireEditRoom(editPrices(), edited, 6, 0), /at most 5 pictures with a video for Omni 1\.2 Flash, not 6/);
  assert.throws(() => requireEditRoom(editPrices(), { ...edited, resolution: '1080p' }, 0, 0), /no price for an edit with Omni 1\.2 Flash at 1080p/);
  assert.deepEqual(requireEditRoom({ ...editPrices(), plan: 1 }, edited, 5, 0), { shortest: 3, longest: 10 });
  assert.deepEqual(requireEditRoom({ ...editPrices(), plan: 3 }, edited, 5, 0), { shortest: 3, longest: 15 });
  const other = editPrices();
  Object.assign(other.models[0][4][0][1].at(-2), { 9: 2, 25: [[[[3, 4, 4], [null, 4]], [[3, 10, 4], [null, 10]], [[3, 12, 1], [null, 42]]]] });
  assert.deepEqual(requireEditRoom(other, edited, 2, 0), { shortest: 4, longest: 10 });
  assert.throws(() => requireEditRoom(other, edited, 3, 0), /at most 2 pictures/);
  other.models[0][4][0][1].at(-2)[9] = null;
  assert.throws(() => requireEditRoom(other, edited, 0, 0), /price list in a new way/);
});

// HTrJv, 2026-12-13: field 21 begins with the most voices. Characters and pictures come after it
test("more voices than the model takes are an error with the limit of Flow's price list", () => {
  const prices = editPrices();
  const [omni, veo] = prices.models[0][4];
  for (const use of omni[1]) use[21] ??= [5, 3, 10];
  veo[1][0][21] = [1, 3, 3];
  const veoSettings = { ...omniSettings, model: 'Veo 3.1 - Lite', count: 1 };
  requireRoom(prices, edited, 10, 5);
  requireRoom(prices, veoSettings, 3, 1);
  requireEditRoom(prices, edited, 5, 3);
  assert.throws(() => requireRoom(prices, edited, 1, 6), /^Error: Flow takes at most 5 voices for Omni 1\.2 Flash, not 6$/);
  assert.throws(() => requireRoom(prices, veoSettings, 1, 2), /^Error: Flow takes at most 1 voice for Veo 3\.1 - Lite, not 2$/);
  assert.throws(() => requireEditRoom(prices, edited, 0, 4), /^Error: Flow takes at most 3 voices with a video for Omni 1\.2 Flash, not 4$/);
  // A list in another form is no limit of 0, and without voices it doesn't matter
  veo[1][0][21] = null;
  requireRoom(prices, veoSettings, 3, 0);
  assert.throws(() => requireRoom(prices, veoSettings, 1, 1), /price list in a new way/);
});

test('the whole list of voices is read, although Flow draws only a part of it at a time, and that a moment later', () => {
  const all = Array.from({ length: 30 }, (_, i) => `Voice ${i}`);
  /** Flow's list: rows of 48 px in 515, with three more on each side, as on 2026-12-13. `drawn` is where it was when it drew them. */
  const listOf = (titles: string[], isVoice = true) => {
    const list = {
      at: 0, drawn: 0, clientHeight: 515, scrollHeight: Math.max(515, titles.length * 48),
      get scrollTop() { return list.at; },
      set scrollTop(to: number) { list.at = Math.min(to, list.scrollHeight - 515); },
      getBoundingClientRect: () => ({ top: 100, bottom: 615 }),
      querySelectorAll: () => titles.flatMap((title, i) => {
        const top = 100 + i * 48 - list.scrollTop;
        const isDrawn = i * 48 > list.drawn - 144 && i * 48 < list.drawn + 515 + 144;
        const text = (part: string) => (part === '.asset-title' ? { textContent: ` ${title} ` } : part === '.asset-description' ? { textContent: 'Male' } : isVoice ? {} : null);
        return isDrawn ? [{ getBoundingClientRect: () => ({ top, bottom: top + 48 }), querySelector: text }] : [];
      }),
    };
    return list;
  };
  const read = (list: ReturnType<typeof listOf>) => {
    const seen = new Set<string>();
    for (let from: number | null = 0, tries = 0; from !== null; tries++) {
      assert.ok(tries < 20, 'never ends');
      const part = rowsFrom(list as never, { from, voice: '.voice' });
      list.drawn = list.scrollTop; // Flow draws after the page's code
      if (!part) continue;
      for (const { title, about } of part.rows) seen.add(`${title} ${about}`);
      from = part.next;
    }
    return [...seen];
  };
  assert.deepEqual(read(listOf(all)), all.map((title) => `${title} Male`));
  assert.deepEqual(read(listOf(all.slice(0, 2))), ['Voice 0 Male', 'Voice 1 Male']);
  // At its end at first, so what it shows are not the first ones until Flow draws again
  const atItsEnd = listOf(all);
  atItsEnd.scrollTop = atItsEnd.drawn = 1440;
  assert.deepEqual(read(atItsEnd), all.map((title) => `${title} Male`));
  // Not yet there, and still the list of everything
  assert.equal(rowsFrom(listOf([]) as never, { from: 0, voice: '.voice' }), null);
  assert.equal(rowsFrom(listOf(all, false) as never, { from: 0, voice: '.voice' }), null);
});

test("voices are found by name in any case, and a name that Flow doesn't have is an error with all of them", () => {
  const all = [{ title: 'Charon', about: 'Male, informative, lower pitch' }, { title: 'Aoede', about: 'Female, breezy, mid pitch' }, { title: 'Kore', about: '' }];
  assert.deepEqual(voicesNamed(['aoede', 'CHARON'], all), [{ id: 'aoede', type: 'voice', title: 'Aoede' }, { id: 'charon', type: 'voice', title: 'Charon' }]);
  assert.throws(() => voicesNamed(['Charon', 'Karen', 'Char'], all), /^Error: Flow has no voice "Karen", "Char"\. It has 3: Charon \(Male, informative, lower pitch\), Aoede \(Female, breezy, mid pitch\), Kore$/);
  // A custom voice can have the name of one of Flow's
  assert.throws(() => voicesNamed(['charon'], [...all, { title: 'charon', about: 'mine' }]), /more than one voice with the name "charon"/);
});

test('only a model that edits can have a video, and a quote without a model is for that one', () => {
  assert.equal(editorFor(editPrices()), 'Omni 1.2 Flash');
  assert.equal(editorFor(editPrices(), 'omni 1.2 flash'), 'Omni 1.2 Flash');
  for (const model of ['Veo 3.1 Lite', 'Veo 4']) assert.throws(() => editorFor(editPrices(), model), new RegExp(`${model} does not edit videos.*Omni 1\\.2 Flash`));
  assert.throws(() => editorFor(videoPrices), /no model that edits a video/);
  const two = editPrices();
  two.models[0][4][1][1].push(editUse('veo_edit', 1));
  assert.throws(() => editorFor(two), /Give the model.*Omni 1\.2 Flash, Veo 3\.1 - Lite/);
  assert.equal(editorFor(two, 'Veo 3.1 Lite'), 'Veo 3.1 - Lite');
});

const limits = { shortest: 3, longest: 15 };
// As Flow's trim bar stands at first for real videos, 2026-12-13
const of28s: Cut = { start: 0, end: 15, length: 28.003265 };
const of10s: Cut = { start: 0, end: 10, length: 10.0078 };
const of5s: Cut = { start: 0, end: 5.410249, length: 5.410249 };
/** Where the handles have to go, and the whole seconds of the price. */
const planned = (bar: Cut, asked: { video_start?: number; video_end?: number } = {}, rate = 30) => {
  const { start, end, seconds } = planCut(bar, asked, limits, rate);
  return [start, end, seconds];
};

test('a video without seconds counts only when Flow edits all of it', () => {
  // The handles stay where they are
  for (const [end, length] of [[3, 3.018594], [10, 10.0078], [4.01, 4.017052], [5.410249, 5.410249], [5, 5.09]]) assert.deepEqual(planned({ start: 0, end, length }), [0, end, Math.floor(end)]);
  // Up to 0.1 s counts as nothing, also at the limit
  for (const length of [15.02, 15.09]) assert.deepEqual(planned({ start: 0, end: 15, length }), [0, 15, 15]);
  // A handle that stands earlier goes to the end, and one that stands late to the start
  for (const bar of [{ start: 0, end: 5, length: 5.11 }, { start: 0.2, end: 5.11, length: 5.11 }]) assert.deepEqual(planned(bar), [0, 5.11, 5]);
  assert.deepEqual(planned({ start: 0, end: 2.985, length: 3.003 }), [0, 3.003, 3]);
  assert.deepEqual(planned({ start: 0, end: 12, length: 15.05 }), [0, 15, 15]);
  assert.throws(() => planned({ start: 0, end: 15, length: 15.11 }), /^Error: The video is 15\.11 s long, and Flow edits at most 15 s\. Give a video_start and a video_end/);
  assert.throws(() => planned(of28s), /^Error: The video is 28\.003 s long, and Flow edits at most 15 s\. Give a video_start and a video_end/);
  assert.throws(() => planned({ start: 0, end: 2, length: 2.020136 }), /^Error: The video is 2\.02 s long, and Flow edits at least 3 s\. Use a longer video/);
  assert.throws(() => planned({ start: 0, end: 2.996, length: 2.996 }), /^Error: The video is 2\.996 s long.*at least 3 s/);
  // The limits are those that are given
  assert.throws(() => planCut({ start: 0, end: 11, length: 11 }, {}, { shortest: 3, longest: 10 }, 30), /at most 10 s/);
});

test('the seconds that were asked for are where the handles go', () => {
  for (const [video_start, video_end] of [[5, 9], [12, 20], [20, 27], [20, 23], [25, 28], [24.5, 27.5], [2.1, 5.1], [0, 3], [13, 28], [0, 15]])
    assert.deepEqual(planned(of28s, { video_start, video_end }), [video_start, video_end, Math.floor(Math.round((video_end - video_start) * 1000) / 1000)]);
  // Flow works in whole frames: 8.75 s is between two of 30, and is one of 24
  assert.deepEqual(planned(of28s, { video_start: 5.5, video_end: 8.75 }), [5.5, 8.767, 3]);
  assert.deepEqual(planned(of28s, { video_start: 5.5, video_end: 8.75 }, 24), [5.5, 8.75, 3]);
  // What is left out is the start or the end of the video
  assert.deepEqual(planned(of28s, { video_start: 25 }), [25, 28.003265, 3]);
  assert.deepEqual(planned(of28s, { video_end: 8 }), [0, 8, 8]);
  assert.deepEqual(planned(of10s, { video_start: 6 }), [6, 10, 4]);
  // Flow gives the length a little too long: the last 15 of 28 s are no more than 15
  assert.deepEqual(planned(of28s, { video_start: 13 }), [13, 28, 15]);
  // The length as the tools give it is the end of the video
  assert.deepEqual(planned(of10s, { video_end: 10 }), [0, 10, 10]);
  for (const video_end of [5.4, 5.41, 5.410249]) assert.equal(planned(of5s, { video_start: 1, video_end })[2], 4);
  assert.equal(planned({ start: 0, end: 5.4097, length: 5.4097 }, { video_start: 1, video_end: 5.41 })[2], 4);
});

test('a cut that Flow has no price for, or that the video does not have, is an error that says what to give', () => {
  for (const [asked, problem] of [
    [{ video_start: 5, video_end: 7.99 }, /^Error: 5 to 7\.99 s are 2\.99 s, and Flow edits at least 3 s/],
    [{ video_start: 5, video_end: 20.01 }, /^Error: 5 to 20\.01 s are 15\.01 s, and Flow edits at most 15 s/],
    [{ video_start: 25, video_end: 28.06 }, /^Error: The video is 28\.003 s long, and video_end is 28\.06/],
    // So near that Flow would take its own end, and the request would be refused as too far from this one
    [{ video_start: 20, video_end: 28.05 }, /^Error: The video is 28\.003 s long, and video_end is 28\.05/],
    [{ video_start: 5.0009, video_end: 8 }, /^Error: 5\.0009 to 8 s are 2\.999 s, and Flow edits at least 3 s/],
    [{ video_start: 28.5, video_end: 31.5 }, /^Error: The video is 28\.003 s long, and video_(start is 28\.5|end is 31\.5)/],
    [{ video_start: 29 }, /^Error: The video is 28\.003 s long, and video_start is 29/],
    [{ video_start: 26 }, /^Error: 26 to 28\.003 s are 2\.003 s, and Flow edits at least 3 s/],
    [{ video_start: 5 }, /^Error: 5 to 28\.003 s are 23\.003 s, and Flow edits at most 15 s\. Give a video_start and a video_end/],
    [{ video_end: 20 }, /^Error: 0 to 20 s are 20 s, and Flow edits at most 15 s\. Give a video_start and a video_end/],
  ] as [{ video_start?: number; video_end?: number }, RegExp][])
    assert.throws(() => planned(of28s, asked), problem, JSON.stringify(asked));
  // No seconds help with a video that is too short itself
  assert.throws(() => planned({ start: 0, end: 2.02, length: 2.02 }, { video_start: 0 }), /^Error: The video is 2\.02 s long, and Flow edits at least 3 s\. Use a longer video/);
});

test('what is less than a thousandth of a second counts as nothing, as for Flow', () => {
  assert.deepEqual(planned(of28s, { video_start: 5.0001, video_end: 8 }), [5, 8, 3]);
  assert.deepEqual(planned(of28s, { video_start: 5, video_end: 20.0004 }), [5, 20, 15]);
  assert.equal(planned({ start: 0, end: 4.99985, length: 4.99985 })[2], 5);
});

test('the whole seconds are those of the frames that Flow sends', () => {
  for (const [start, end, rate, seconds] of [[0, 3, 30, 3], [2.1, 5.1, 30, 3], [2.1, 5.1, 24, 3], [0, 2.99, 30, 3], [0, 2.98, 30, 2], [0, 2.98, 24, 3], [0.02, 3, 30, 2], [0, 5.410249, 30, 5], [0, 5.98349, 30, 5]])
    assert.equal(wholeSeconds({ start, end }, rate), seconds, `${start} to ${end} at ${rate}`);
});

test('a cut whose frames would have another price than its seconds moves by a frame, and is never quoted too low', () => {
  // 8.99 s is sent as 9 s of 30 frames each, and the shown price would be the one of 3.99 s
  const [start, end, seconds] = planned(of28s, { video_start: 5, video_end: 8.99 });
  assert.deepEqual([start, end, seconds], [5, 8.967, 3]);
  assert.equal(wholeSeconds({ start, end }, 30), 3);
  // The side moves that has the shorter way
  assert.deepEqual(planned(of28s, { video_start: 5.01, video_end: 9 }), [5.033, 9, 3]);
  // Only the side that was asked for can move, and never to 0.05 s away
  assert.deepEqual(planned({ start: 0, end: 5, length: 5 }, { video_start: 1.01 }), [1.033, 5, 3]);
  assert.throws(() => planned({ start: 0, end: 15, length: 39.317 }, { video_start: 31.32 }, 24), /would ask for 8 s of it and show the price of 7 s\. Give video_end 39\.29/);
  // The seconds that Flow shows between the handles have to be the same ones too: 12.83 - 5.833 is less than 7
  assert.deepEqual(planned({ start: 0, end: 12.83, length: 12.83 }, { video_start: 5.83, video_end: 12.83 }), [5.8, 12.83, 7]);
  // An upload that ends there has no other side. Flow takes thousandths, so 5.983 s is still the frame before
  assert.deepEqual(planned({ start: 0, end: 5.983, length: 5.983 }), [0, 5.983, 5]);
  for (const length of [5.984, 5.99]) {
    const bar = { start: 0, end: length, length };
    assert.throws(() => planned(bar), new RegExp(`^Error: The video ends at ${length === 5.99 ? '5\\.99' : '5\\.984'} s.*Flow.*6 s.*price of 5.*Give video_end 5\\.96`));
    assert.deepEqual(planned(bar, { video_end: 5.96 }), [0, 5.967, 5]);
  }
});

test('handles that stand elsewhere than asked are an error', () => {
  const plan = planCut(of28s, { video_start: 5, video_end: 9 }, limits, 30);
  for (const [start, end] of [[5, 9], [5.0003, 8.9997], [4.97, 9], [5, 9.03]]) requireSet({ start, end, length: 28.003265 }, plan, 30);
  for (const [start, end] of [[0, 15], [4.8, 9], [5, 9.2], [5.06, 9.06], [5, 8.94]])
    assert.throws(() => requireSet({ start, end, length: 28.003265 }, plan, 30), new RegExp(`stands at ${start} to ${end} s, not at 5 to 9 s.*src/quote\\.ts`));
  // Within the 0.05 s, with another price in the request or in Flow's own count
  assert.throws(() => requireSet({ start: 5.03, end: 9, length: 28.003265 }, plan, 30), /stands at/);
  assert.throws(() => requireSet({ start: 5.002, end: 9, length: 28.003265 }, plan, 30), /stands at/);
  assert.throws(() => requireSet({ start: 5, end: 8.99, length: 28.003265 }, planCut(of28s, { video_start: 5, video_end: 8.99 }, limits, 30), 30), /stands at/);
});

/** Flow's trim bar by the code of its page: a handle keeps 0.5 s from the other one, and the two at most 15 s. The mouse has steps of 1/64 px. */
function drags(bar: Cut, plan: { start: number; end: number }, pxPerSecond: number): { bar: Cut; tries: number } {
  for (let tries = 0; ; tries++) {
    const drag = nextDrag(bar, plan, 15);
    if (!drag || tries > 8) return { bar, tries };
    const to = bar[drag.side] + Math.round((drag.to - bar[drag.side]) * pxPerSecond * 64) / 64 / pxPerSecond;
    bar = drag.side === 'start' ? { ...bar, start: Math.max(0, bar.end - 15, Math.min(bar.end - 0.5, to)) } : { ...bar, end: Math.max(bar.start + 0.5, Math.min(bar.start + 15, bar.length, to)) };
  }
}

test('any cut is reached with a few drags, also a late one of a video that the bar never shows whole', () => {
  const reach = (first: Cut, asked: { video_start?: number; video_end?: number }, pxPerSecond = 22) => {
    const plan = planCut(first, asked, limits, 30);
    const { bar, tries } = drags(first, plan, pxPerSecond);
    requireSet(bar, plan, 30);
    return tries;
  };
  assert.equal(reach(of28s, { video_end: 15 }), 0);
  assert.ok(reach(of28s, { video_start: 5, video_end: 9 }) <= 2);
  assert.ok(reach(of28s, { video_start: 25 }) <= 4);
  assert.ok(reach(of28s, { video_start: 13 }) <= 3);
  assert.ok(reach({ start: 0, end: 15, length: 60.01 }, { video_start: 50, video_end: 55 }) <= 8);
  assert.ok(reach(of10s, { video_start: 2, video_end: 6 }, 35.2) <= 2);
  // On their way, the handles stay so far apart that neither covers the other
  assert.deepEqual(nextDrag(of28s, { start: 25, end: 28 }, 15), { side: 'start', to: 13 });
  assert.deepEqual(nextDrag({ start: 20, end: 27, length: 28 }, { start: 5, end: 9 }, 15), { side: 'end', to: 22 });
  // To the end of the video, and not a little before it, where the cut can have a second less
  assert.deepEqual(nextDrag({ start: 12, end: 14, length: 14.75 }, { start: 11, end: 14.75 }, 15), { side: 'end', to: 14.8 });
  for (let start = 0; start <= 25; start += 0.137) for (const span of [3, 3.4, 7.98, 14.99, 15]) if (start + span <= 28) assert.ok(reach(of28s, { video_start: start, video_end: start + span }) <= 4, `${start} + ${span}`);
});

// 2026-12-13: the popup with a video of 3 s in the composer. Flow shows no model, and the length only in the summary
const edit: Popup = { ...omni, summary: 'Vídeo · 360p · 3s x1', groups: replaced(replaced(omni, 'Resolução do vídeo', [group('Resolução do vídeo', '*360p 720p')]), 'Quantidade de resultados', [group('Quantidade de resultados', '*x1 x2 x3 x4')]).groups, buttons: [], model: null, length: null, quote: 'A geração vai usar 3 créditos' };

test('reads the settings of an edit, for which Flow shows no model', () => {
  assert.deepEqual(settingsOf(edit, labels, 'Omni 1.2 Flash'), edited);
  assert.throws(() => settingsOf(edit, labels), /does not show "Selecionar família de modelos"/);
  // With a model, Flow would make a new video
  assert.throws(() => settingsOf({ ...edit, model: 'Omni 1.2 Flash' }, labels, 'Omni 1.2 Flash'), /still shows a model/);
});

test('the quote of an edit says so, with the seconds that Flow takes', async () => {
  const page = (popup: Popup) => ({ evaluate: async () => popup, isClosed: () => true }) as never;
  const wanted = { type: 'video' as const, model: 'Omni 1.2 Flash', count: 1 };
  const attached = { references: [picture, clip], cut: { start: 0, end: 3, length: 3.018594, seconds: 3 } };
  assert.deepEqual(await readQuote(page(edit), labels, wanted, editPrices(), attached), { total_credits: 3, ...edited, edit: true, video_start: 0, video_end: 3 });
  // The price of pictures to video is 3 as well: the one of another length shows which list counts
  await assert.rejects(readQuote(page({ ...edit, quote: 'A geração vai usar 9 créditos' }), labels, wanted, editPrices(), attached), /shows 9 credits.*cost 3/);
  // Still the length of before the video was attached
  await assert.rejects(readQuote(page({ ...edit, summary: 'Vídeo · 360p · 8s x1', quote: 'A geração vai usar 8 créditos' }), labels, wanted, editPrices(), attached), /shows 8 s.*0 to 3 s/);
  const long = { ...edit, summary: 'Vídeo · 360p · 5s x1', quote: 'A geração vai usar 5 créditos' };
  assert.equal((await readQuote(page(long), labels, wanted, editPrices(), { references: [clip], cut: { start: 0, end: 5.410249, length: 5.410249, seconds: 5 } })).total_credits, 5);
  // Flow rounds down: 3.6 s cost as much as 3 s
  const { length, total_credits, video_start, video_end } = await readQuote(page(edit), labels, wanted, editPrices(), { references: [clip], cut: { start: 0.05, end: 3.65, length: 4.2, seconds: 3 } });
  assert.deepEqual({ length, total_credits, video_start, video_end }, { length: 3, total_credits: 3, video_start: 0.05, video_end: 3.65 });
  // For a computer, 5.1 - 2.1 is under 3
  assert.equal((await readQuote(page(edit), labels, wanted, editPrices(), { references: [clip], cut: { start: 2.1, end: 5.1, length: 28, seconds: 3 } })).total_credits, 3);
});

test("takes as many references as Flow's list says for the model", () => {
  const prices = { models, plan: 2 };
  const settings = settingsOf(image, labels);
  requireRoom(prices, settings, 14, 0);
  assert.throws(() => requireRoom(prices, settings, 15, 0), /at most 14 references for 🍌 Nano Banana 3, not 15/);
  requireRoom(prices, { ...settings, model: '🍌 Nano Banana 2.1' }, 10, 0);
  assert.throws(() => requireRoom(prices, { ...settings, model: '🍌 Nano Banana 2.1' }, 11, 0), /at most 10 references/);
  const unknown = [[null, null, null, [], [], [[settings.model, [use(all(0), { image: [[[[1, 3]]]] })]]]]];
  assert.throws(() => requireRoom({ models: unknown, plan: 2 }, settings, 1, 0), /price list in a new way.*src\/quote\.ts/);
  // A model whose uses in the list all lack references: the error comes before any picture is attached
  const textOnly = [[null, null, null, [], [], [[settings.model, [use(all(0), { image: onlyText })]]]]];
  assert.throws(() => requireRoom({ models: textOnly, plan: 2 }, settings, 1, 0), /Flow does not take references for 🍌 Nano Banana 3\. Choose another model$/);
  assert.throws(() => requireRoom(prices, { ...settings, model: 'Imagen 9' }, 1, 0), /price list has no price for Imagen 9.*src\/quote\.ts/);
});

// A project as Flow sends it, with outputs of one click: the same title, and the same moment
const now = Math.floor(Date.now() / 1000);
const inProject = [
  ['a', 'cup', 6, 3],
  ['b', 'cup', 7, 3, ['', null, 'an uploaded file']],
  ['c', 'cup', 6, 4],
  ['d', 'cup', 6, 3],
  ['e', 'a  pot\u202f1', 6, 3],
  ['f', 'cup', 7, 1],
  ['g', 'cup', 7, 3],
] as const;
const content = [
  null,
  inProject.map(([id, title]) => [`workflow-${id}`, null, null, [title, [now, 1], null, null, id, null, [now, 1]], 'p']),
  inProject.map(([id, , field, state, upload = null]) => {
    const facts = [[now, 1], 'a prompt', null, null, null, `https://lh3.googleusercontent.com/asb/thumbnail_of-${id}`, null, null, [state]];
    return Object.assign(Array(8).fill(null), { 0: id, 5: facts, [field]: [[null, 1], null, null, null, upload] });
  }),
];

test('a first frame is a finished picture of the project, and only a video has one', () => {
  assert.deepEqual(pictureFor(content, 'd', { type: 'video' }), { id: 'd', type: 'image', title: 'cup', thumbnail: 'thumbnail_of-d' });
  // Flow's search finds only the title exactly as it is, such as with the narrow space in the name of a screenshot
  assert.deepEqual(pictureFor(content, 'e', { type: 'video' }), { id: 'e', type: 'image', title: 'a  pot\u202f1', thumbnail: 'thumbnail_of-e' });
  for (const id of ['b', 'c', 'x']) assert.throws(() => pictureFor(content, id, { type: 'video' }), /no finished picture/);
  assert.throws(() => pictureFor(content, 'a', { type: 'image' }), /Only a video/);
});

test('references are finished pictures of the project in the order that was asked for, each once, for an image or a video', () => {
  assert.deepEqual(referencesFor(content, ['d', 'a'], { type: 'image' }).map(({ thumbnail }) => thumbnail), ['thumbnail_of-d', 'thumbnail_of-a']);
  assert.deepEqual(referencesFor(content, ['d', 'a'], { type: 'video' }).map(({ thumbnail }) => thumbnail), ['thumbnail_of-d', 'thumbnail_of-a']);
  assert.throws(() => referencesFor(content, ['a', 'a'], { type: 'image' }), /twice/);
  assert.throws(() => referencesFor(content, ['a', 'x'], { type: 'image' }), /no finished picture/);
});

test('a finished video can be among the references of a video, at its place', () => {
  assert.deepEqual(referencesFor(content, ['d', 'b', 'a'], { type: 'video' }).map(({ id, type }) => [id, type]), [['d', 'image'], ['b', 'video'], ['a', 'image']]);
  assert.deepEqual(referencesFor(content, ['b'], { type: 'video' }), [{ id: 'b', type: 'video', title: 'cup', thumbnail: 'thumbnail_of-b', rate: 30 }]);
  // Flow made this one
  assert.deepEqual(referencesFor(content, ['g'], { type: 'video' })[0].rate, 24);
  assert.throws(() => referencesFor(content, ['b', 'b'], { type: 'video' }), /twice/);
  assert.throws(() => referencesFor(content, ['b', 'x'], { type: 'video' }), /no finished picture or video with the media id "x"/);
  assert.throws(() => referencesFor(content, ['f'], { type: 'video' }), /no finished picture or video with the media id "f"/);
});

test('what Flow would do to a video without a word is an error', () => {
  assert.throws(() => referencesFor(content, ['a', 'b'], { type: 'image' }), /can't make an image from a video/);
  assert.throws(() => referencesFor(content, ['b', 'g'], { type: 'video' }), /one video at a time.*has 2/);
  assert.throws(() => referencesFor(content, ['b'], { type: 'video', length: 8 }), /Leave length out/);
  // Without a video there is nothing to cut, and Flow would make a new video of any length
  for (const seconds of [{ video_start: 1 }, { video_end: 4 }]) {
    assert.throws(() => referencesFor(content, ['a', 'd'], { type: 'video', ...seconds }), /references has no video.*Leave video_start and video_end out/);
    assert.equal(referencesFor(content, ['a', 'b'], { type: 'video', ...seconds }).length, 2);
  }
  // Flow drops a mention of a video from the prompt
  assert.throws(() => referencesFor(content, ['a', 'b', 'd'], { type: 'video' }, ['a', 'b']), /^Error: \{\{2\}\} points at the video.*[Dd]escribe.*in words/);
  assert.equal(referencesFor(content, ['a', 'b', 'd'], { type: 'video' }, ['a', 'd']).length, 3);
});

test('a picture without a thumbnail that the server can read is an error', () => {
  const broken = structuredClone(content) as any;
  broken[2][0][5][5] = 'https://flow.google.com/elsewhere/x';
  assert.throws(() => pictureFor(broken, 'a', { type: 'video' }), /new way.*src\/assets\.ts/);
});

test('a quote that asks for nothing other than what the composer has leaves it untouched', () => {
  assert.ok(hasAll(omniSettings, {}));
  assert.ok(hasAll(omniSettings, { type: 'video', model: 'omni 1.2 flash', ratio: '9:16', resolution: '720P', length: 8, count: 2 }));
  for (const wanted of [{ type: 'image' as const }, { model: 'Veo 3.1 - Lite' }, { ratio: '16:9' }, { resolution: '360p' }, { length: 4 }, { count: 1 }])
    assert.equal(hasAll(omniSettings, { type: 'video', ...wanted }), false, JSON.stringify(wanted));
  // An image has no length: asking for one is a change, never a match with nothing
  assert.equal(hasAll({ ...omniSettings, type: 'image', length: null }, { length: 8 }), false);
});

test('arguments that are wrong whatever Flow shows are refused before Flow is needed', () => {
  const project = '123e4567-e89b-12d3-a456-426614174000';
  for (const fine of [
    { project, type: 'video' as const, start_frame: 'a', length: 8 },
    { project, type: 'image' as const, references: ['a', 'b'] },
    { project, type: 'video' as const, references: ['a'], video_start: 5, video_end: 9 },
    { project, type: 'video' as const, references: ['a'], video_start: 5 },
    { project, type: 'video' as const, references: ['a'], video_end: 9 },
    { project, type: 'video' as const, references: ['a'], voices: ['Charon', 'Aoede'] },
    { project },
  ])
    requireComposable(fine);
  for (const [wrong, problem] of [
    [{ project: 'x' }, /"\/project\/x" is not a page of Flow\. flow_projects lists the ids of the projects$/],
    [{ project: `${project}/../..` }, /is not a page of Flow/],
    [{ project, type: 'image', start_frame: 'a' }, /Only a video can begin with a picture\. Leave start_frame out$/],
    [{ project, start_frame: 'a' }, /Only a video can begin with a picture/],
    [{ project, type: 'video', start_frame: 'a', references: ['b'] }, /start_frame.*references.*Leave.*out/],
    [{ project, type: 'image', start_frame: 'a', references: ['b'] }, /Only a video can begin with a picture/],
    [{ project, type: 'image', references: ['a', 'b', 'a'] }, /references has the media id "a" twice$/],
    [{ project, type: 'video', video_start: 5 }, /video_start and video_end.*a video in references/],
    [{ project, type: 'video', video_end: 5, start_frame: 'a' }, /video_start and video_end.*a video in references/],
    [{ project, type: 'image', video_end: 5, references: ['a'] }, /video_start and video_end.*only.*type video/],
    [{ project, type: 'video', video_start: 9, video_end: 5, references: ['a'] }, /video_end is 5.*after video_start, 9$/],
    [{ project, type: 'video', video_start: 5, video_end: 5, references: ['a'] }, /video_end is 5.*after video_start, 5$/],
    [{ project, type: 'video', video_end: 0, references: ['a'] }, /video_end is 0.*after video_start, 0$/],
    [{ project, type: 'image', references: ['a'], voices: ['Charon'] }, /^Error: Only a video can have voices, and Flow drops them from an image without a word\. Leave voices out$/],
    [{ project, type: 'video', voices: ['Charon'] }, /^Error: Flow takes voices only together with a picture or a video\. Give one in references, or leave voices out$/],
    [{ project, type: 'video', start_frame: 'a', voices: ['Charon'] }, /^Error: start_frame and voices use different video modes\. Leave one of them out$/],
    [{ project, type: 'video', references: ['a'], voices: ['Charon', 'Aoede', 'charon'] }, /^Error: voices has "charon" twice$/],
    [{ project, type: 'image', length: 8 }, /An image has no length\. Leave length out$/],
  ] as [Parameters<typeof requireComposable>[0], RegExp][])
    assert.throws(() => requireComposable(wrong), problem, JSON.stringify(wrong));
});

/**
 * Flow's picker with one picture, which a click selects and a second one attaches. `closesAfter` is the step after which a
 * person closes it: from then on nothing in it is there.
 */
function pickerPage({ closesAfter = '', isThere = true, attachesAtOnce = false, isSelected = false, failsAfter = '', diesAt = '' } = {}) {
  let isOpen = isThere;
  let isGone = false;
  const done: string[] = [];
  const step = (name: string) => {
    done.push(name);
    if (!isOpen) throw new errors.TimeoutError(`${name}: Timeout exceeded.`);
    if (name === closesAfter) isOpen = false;
    isGone ||= name === diesAt;
    if (isGone) throw new Error('the browser was closed');
  };
  const locator = (part: string): object => ({
    locator: (inner: string) => locator(/input|viewport|option/.exec(inner)?.[0] ?? part),
    filter: () => locator(part),
    and: () => ({ count: async () => 0 }),
    count: async () => (isGone ? assert.fail('the browser was closed') : Number(isOpen)),
    waitFor: async ({ state = 'visible' } = {}) => void (state === 'detached' ? assert.equal(isOpen, false) : step(`${part} shown`)),
    fill: async () => step('search filled'),
    evaluate: async () => isSelected, // whether the row is selected
    click: async () => {
      step('row clicked');
      if (isSelected || attachesAtOnce) isOpen = false;
      isSelected = true;
      if (failsAfter === 'row clicked') throw new errors.TimeoutError('click: Timeout exceeded.');
    },
  });
  return { page: { locator: () => locator('picker'), getByText: () => locator('text'), isClosed: () => false } as never, done };
}
const bag = { id: 'a', type: 'image', title: 'bag.jpg', thumbnail: 'b' } as const;

test('a picture is picked, also when the click that should only select it attaches it', async () => {
  for (const attachesAtOnce of [false, true]) {
    const { page, done } = pickerPage({ attachesAtOnce });
    await pickItem(page, labels, bag);
    assert.equal(done.filter((name) => name === 'row clicked').length, attachesAtOnce ? 1 : 2);
  }
});

test('a click that attached the picture counts, also when it seemed to fail', async () => {
  await pickItem(pickerPage({ isSelected: true, failsAfter: 'row clicked' }).page, labels, bag);
});

test('a browser that was closed is not a person who closed the list of pictures', async () => {
  for (const diesAt of ['picker shown', 'search filled'])
    await assert.rejects(pickItem(pickerPage({ diesAt }).page, labels, bag), { message: 'the browser was closed' }, diesAt);
});

test('when a person closes the list of pictures, the error says so and does not blame a name in Flow', async () => {
  for (const closesAfter of ['picker shown', 'input shown', 'search filled', 'viewport shown']) {
    const { page } = pickerPage({ closesAfter });
    await assert.rejects(pickItem(page, labels, bag), { message: 'Flow\'s list of pictures closed before the server had picked "bag.jpg", so someone most likely used the window. If this happens every time, correct inPicker in src/quote.ts' }, closesAfter);
  }
});

test('a list of pictures that the server never saw open can have both causes', async () => {
  await assert.rejects(pickItem(pickerPage({ isThere: false }).page, labels, bag), /Flow does not show its list of pictures\. Either someone used the window, or Flow changed its page\. If this happens every time, correct PICKER in src\/quote\.ts/);
});

test('an error while the list of pictures is open stays as it is, such as one about the part of a video', async () => {
  const tooShort = async () => assert.fail('the part is too short');
  await assert.rejects(pickItem(pickerPage().page, labels, bag, tooShort), { message: 'the part is too short' });
});
