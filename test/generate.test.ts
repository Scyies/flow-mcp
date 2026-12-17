// The last check before a click can cost credits, what Flow answers, and the record of each key. The requests have the
// form that Flow's page sent on 2026-12-12, with another token.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test, type TestContext } from 'node:test';
import { jobOf, outputsOf } from '../src/assets.ts';
import { armedFor, claim, click, flowGenerate, hold, isEmptied, outcomeOf, requireClickable, start, watchGenerations, type GenerateArgs } from '../src/generate.ts';
import { addGeneration, creditsForOne, dropGeneration, readGeneration, updateGeneration, type Generation } from '../src/generations.ts';
import { inFlow, orderOf, partsOf, type FlowPart } from '../src/prompt.ts';
import { onlyReads, planCut, wholeSeconds, type Quoted } from '../src/quote.ts';
import type { Call } from '../src/tab-lock.ts';

const project = '123e4567-e89b-12d3-a456-426614174000';
const id = '123E4567-E89B-42D3-A456-426614174004';
const own = '123E4567-E89B-42D3-A456-426614174005';
const prompt = 'First line\n"quoted" \\ é 🍌 ';
const asText: FlowPart[] = [[prompt]];
const where = [null, 22, null, null, null, project, null, null, null, null, ['token', 1]];
const image = (text: unknown = [[[prompt]]], model = 'BELUGA'): unknown[] => [null, null, null, 5195, 1, model, null, where, text, null, null, null, 'A', 'B', 3, null, null, 2];
const video = (text: unknown = [null, null, [[[prompt]]]], model = 'veo_lite'): unknown[] => [text, model, 2, null, [null, null, null, null, 'A', 'B']];
const body = (request: unknown[], procedure = 'Z9cAtf') => new URLSearchParams({ 'f.req': JSON.stringify([[[procedure, JSON.stringify(request), null, 'generic']]]), at: 'x:1' }).toString();
const images = (...outputs: unknown[][]) => body([outputs, null, where, [own]]);
const videos = (...outputs: unknown[][]) => body([outputs, where, [own, 2]], 'YhhmEf');
const sent = (text: string) => JSON.parse(JSON.parse(new URLSearchParams(text).get('f.req')!)[0][0][1]);

// Real, from 2026-12-12: the picture, and its crop
const framed = (media: unknown = own, last: unknown = null): unknown[] => [[null, null, [[[prompt]]]], 'veo_i2v_lite', 1, null, [null, media, last, null, null, [null, null, 1, 1]], [null, null, null, null, 'A', 'B']];
const framedVideos = (...outputs: unknown[][]) => body([outputs, where, [own, 2]], 'eb1hJf');
const aFramedVideo = { id, use: 'videoFromFrame' as const, procedure: 'eb1hJf', type: 'video' as const, project, prompt: asText, count: 1, models: ['veo_i2v_lite'], frame: own };
// Real, from 2026-12-16, Veo 3.1 - Lite and Omni 1.2 Flash the same: a first and a last frame, each with the part of it that Flow crops
const twoFramed = (first: unknown = own, last: unknown = id, model = 'veo_3_1_interpolation_lite'): unknown[] => [
  [null, null, [[[prompt]]]], model, 2, null,
  [null, first, null, null, null, [0.21875, null, 0.78125, 1]],
  [null, last, null, null, null, [0.341796875, null, 0.658203125, 1]],
  [null, null, null, null, 'FE109268-6840-4816-8ABD-380228C26EBC', 'D66B5E8F-F941-4123-90FA-9D2B7047BA54'],
];
const twoFramedVideos = (...outputs: unknown[][]) => body([outputs, where, [own, 2]], 'nprQif');
const aTwoFramedVideo = { ...aFramedVideo, use: 'videoFromFrames' as const, procedure: 'nprQif', models: ['veo_3_1_interpolation_lite'], ratio: 2, endFrame: id };

const anImage = { id, use: 'image' as const, procedure: 'Z9cAtf', type: 'image' as const, project, prompt: asText, count: 1, models: ['BELUGA'] };
const aVideoLike = { id, use: 'video' as const, procedure: 'YhhmEf', type: 'video' as const, project, prompt: asText, count: 1, models: ['veo_i2v_lite'] };
const aVideo = { id, use: 'video' as const, procedure: 'YhhmEf', type: 'video' as const, project, prompt: asText, count: 1, models: ['veo_lite'] };

test('lets the generation out that was asked for, with our id and nothing else changed', () => {
  assert.deepEqual(sent(claim(images(image()), anImage)), [[image()], null, where, [id]]);
  assert.deepEqual(sent(claim(videos(video()), aVideo)), [[video()], where, [id, 2]]);
  assert.deepEqual(sent(claim(images(image(), image()), { ...anImage, count: 2 }))[0].length, 2);
  assert.equal(new URLSearchParams(claim(images(image()), anImage)).get('at'), 'x:1');
  claim(images(image()), { ...anImage, ratio: 1, resolution: 2 });
  claim(videos(video()), { ...aVideo, ratio: 2 });
  assert.deepEqual(sent(claim(framedVideos(framed()), aFramedVideo)), [[framed()], where, [id, 2]]);
  assert.deepEqual(sent(claim(twoFramedVideos(twoFramed()), aTwoFramedVideo)), [[twoFramed()], where, [id, 2]]);
  claim(twoFramedVideos(twoFramed(own, own)), { ...aTwoFramedVideo, endFrame: own }); // the same picture at both ends
  claim(twoFramedVideos(twoFramed(own, id, 'macaron_cookie_i2v_fl_5s')), { ...aTwoFramedVideo, models: ['macaron_cookie_i2v_fl_5s'] });
});

// Real, from 2026-12-12: two references
const withPictures = (...ids: string[]) => image().map((value, at) => (at === 2 ? ids.map((id) => [id, null, null, null, 1]) : value));
const aReferenced = { ...anImage, use: 'imageFromReferences' as const, references: [own, id] };

test('lets an image out with the references that were asked for', () => {
  assert.deepEqual(sent(claim(images(withPictures(own, id)), aReferenced))[0], [withPictures(own, id)]);
});

// MZZa6b, 2026-12-13, with a neutral prompt, media ids and tokens.
const referencedVideo = (...pictures: string[]): unknown[] => [
  [null, null, [[[prompt]]]], pictures.map((id) => [null, id]), 'macaron_cookie_r2v_3s_360p', 2, null,
  [null, null, null, null, id, own], null, null, null, null, null, [4],
];
const referencedVideos = (...outputs: unknown[][]) => body([outputs, where, [own, 2]], 'MZZa6b');
const aReferencedVideo = { ...aVideo, use: 'videoFromReferences' as const, procedure: 'MZZa6b', models: ['macaron_cookie_r2v_3s_360p'], ratio: 2, resolution: 4, references: [own, id, project] };
const withOnePicture = { ...aReferencedVideo, references: [own] };

test('lets pictures to video out with exactly the pictures in their order and our job id', () => {
  const output = referencedVideo(own, id, project);
  assert.deepEqual(sent(claim(referencedVideos(output), aReferencedVideo)), [[output], where, [id, 2]]);
  // 2026-12-13: at 720p the output ends with the ids
  for (const model of ['veo_3_1_r2v_lite', 'macaron_cookie_r2v_3s']) {
    const at720p = referencedVideo(own).slice(0, 6).with(2, model);
    assert.deepEqual(sent(claim(referencedVideos(at720p), { ...withOnePicture, models: [model], resolution: 1 }))[0], [at720p]);
  }
  claim(referencedVideos(output, output), { ...aReferencedVideo, count: 2 });
});

test('a generation can call only the procedure that was armed for it', () => {
  for (const [output, asked] of [
    [[[image()], null, where, [own]], anImage],
    [[[withPictures(own, id)], null, where, [own]], aReferenced],
    [[[video()], where, [own, 2]], aVideo],
    [[[framed()], where, [own, 2]], aFramedVideo],
    [[[referencedVideo(own, id, project)], where, [own, 2]], aReferencedVideo],
    [[[editedVideo()], where, [own, 2]], anEdit],
  ] as const) {
    claim(body([...output], asked.procedure), asked);
    assert.throws(() => claim(body([...output], 'p0UkFb'), asked), /another procedure/, asked.use);
    // Only START in src/generate.ts has the names, so a new one is corrected in one place
    claim(body([...output], 'newName'), { ...asked, procedure: 'newName' });
  }
});

// The voice field is as Flow sends it. An attached video has more fields than a picture.
for (const [name, output, asked, problem] of [
  ['another picture', referencedVideo(own, own, project), aReferencedVideo, /the pictures/],
  ['another order', referencedVideo(id, own, project), aReferencedVideo, /the pictures/],
  ['a missing picture', referencedVideo(own, id), aReferencedVideo, /the pictures/],
  ['an extra picture', referencedVideo(own, id, project, own), aReferencedVideo, /the pictures/],
  ['another prompt', referencedVideo(own, id, project).with(0, [null, null, [[['wrong']]]]), aReferencedVideo, /another prompt/],
  ['another model', referencedVideo(own, id, project).with(2, 'macaron_cookie_r2v_15s_360p'), aReferencedVideo, /the model/],
  ['another ratio', referencedVideo(own, id, project).with(3, 1), aReferencedVideo, /another ratio/],
  ['another count', referencedVideo(own, id, project), { ...aReferencedVideo, count: 2 }, /outputs, not 2/],
  ['another project', referencedVideo(own, id, project), { ...aReferencedVideo, project: own }, /another project/],
  ['a video', referencedVideo(own).with(1, [[null, own, 0, 90, null, [], [3]]]), withOnePicture, /the pictures/],
  ['a voice', referencedVideo(own, id, project).with(7, [['charon']]), aReferencedVideo, /the voices \[\["charon"\]\], which are not those/],
  ['a voice in the place of the ids', referencedVideo(own, id, project).with(5, [['charon']]), aReferencedVideo, /something attached/],
  ['a voice next to the ids', referencedVideo(own, id, project).with(5, [['charon'], null, null, null, id, own]), aReferencedVideo, /something attached/],
  ['a video after the ids', referencedVideo(own, id, project).with(5, [null, null, null, null, id, own, [null, own, 0, 90]]), aReferencedVideo, /something attached/],
  ['a voice in the place of one id', referencedVideo(own, id, project).with(5, [null, null, null, null, ['charon'], own]), aReferencedVideo, /something attached/],
  ['an attachment between the ratio and the ids', referencedVideo(own, id, project).with(4, [['unasked']]), aReferencedVideo, /something attached/],
  ['no ids', referencedVideo(own, id, project).with(5, null), aReferencedVideo, /something attached/],
  ['another resolution', referencedVideo(own, id, project).with(11, [1]), aReferencedVideo, /another resolution/],
  ['no resolution at 360p', referencedVideo(own, id, project).slice(0, 6), aReferencedVideo, /another resolution/],
  ['a resolution at 720p', referencedVideo(own, id, project).with(11, [1]), { ...aReferencedVideo, resolution: 1 }, /another resolution/],
  ['an attachment in a new field', [...referencedVideo(own, id, project), [['unasked']]], aReferencedVideo, /something attached/],
] as const)
  test(`stops pictures to video with ${name}`, () => {
    assert.throws(() => claim(referencedVideos([...output]), asked), problem);
  });

test('stops pictures to video with a voice or anything else next to its three fields', () => {
  const outputs = [referencedVideo(own, id, project)];
  for (const request of [[outputs, where, [['charon']], [own, 2]], [outputs, where, null, [own, 2]]])
    assert.throws(() => claim(body(request, 'MZZa6b'), aReferencedVideo), /4 fields, not 3/);
});

// jIps6, 2026-12-12 and 2026-12-13, with other ids and prompts: 24 frames a second for a video of Flow, and 30 for an upload
// At 720p the output ends with its last field that is filled
const cutOf = (...times: unknown[]) => [null, own, times[0], times[1], null, times[2], times[3]];
const threeSeconds = cutOf(0, 72, [], [3]);
const editedVideo = (cut: unknown = threeSeconds, pictures: string[] = []): unknown[] => [
  cut, [null, null, [[[prompt]]]], 'macaron_cookie_edit_360p', 2, [null, null, null, null, id, own],
  null, null, null, pictures.length ? pictures.map((id) => [null, id]) : null, null, null, null, [4],
];
const edits = (...outputs: unknown[][]) => body([outputs, where, [own, 2]], 'jIps6');
const anEdit = { ...aVideo, use: 'edit' as const, procedure: 'jIps6', models: ['macaron_cookie_edit_360p'], ratio: 2, resolution: 4, references: [] as string[], video: { id: own, start: 0, end: 3, seconds: 3, rate: 24 } };
const withTwo = { ...anEdit, references: [id, project] };

test('lets an edit out with exactly the video, its seconds and the pictures, and with our job id', () => {
  assert.deepEqual(sent(claim(edits(editedVideo()), anEdit)), [[editedVideo()], where, [id, 2]]);
  const output = editedVideo(threeSeconds, [id, project]);
  assert.deepEqual(sent(claim(edits(output), withTwo)), [[output], where, [id, 2]]);
  claim(edits(output, output), { ...withTwo, count: 2 });
  const at720p = { models: ['macaron_cookie_edit'], resolution: 1 };
  claim(edits(editedVideo().slice(0, 5).with(2, 'macaron_cookie_edit')), { ...anEdit, ...at720p });
  claim(edits(output.slice(0, 9).with(2, 'macaron_cookie_edit')), { ...withTwo, ...at720p });
});

test('lets an edit out with each form in which Flow writes the seconds', () => {
  for (const [first, last, from, to, start, end, seconds, rate = 30] of [
    [0, 72, [], [3], 0, 3, 3, 24],
    [0, 90, [], [3], 0, 3.019, 3],
    [0, 102, [], [3, 400000000], 0, 3.4, 3],
    [0, 315, [], [10, 500000000], 0, 10.5, 10],
    [0, 450, [], [15], 0, 15, 15],
    [145, 270, [4, 833333333], [9], 4.8333, 9, 4],
    [165, 263, [5, 500000000], [8, 766666667], 5.5, 8.75, 3],
    [698, 810, [23, 266666667], [27], 23.25, 27, 3],
    [15, 105, [null, 500000000], [3, 500000000], 0.5, 3.5, 3], // not recorded: how Flow leaves out a 0 in front of another number
    [63, 153, [2, 100000000], [5, 100000000], 2.1, 5.1, 3], // not recorded: 5.1 - 2.1 is under 3 for a computer
    [0, 125, [], [4, 150000000], 0, 4.15, 4], // not recorded: Flow rounds the frames, so they can be half of one off
  ] as [number, number, unknown, unknown, number, number, number, number?][])
    claim(edits(editedVideo(cutOf(first, last, from, to))), { ...anEdit, video: { id: own, start, end, seconds, rate } });
});

// The model has one name for each resolution, whatever the seconds are, so only the seconds in the request tell its price
test('lets the seconds of an edit be 0.05 s from those that were asked for, and no more', () => {
  const at = (start: number, end: number) => claim(edits(editedVideo(cutOf(134, 206, [5, 583333333], [8, 583333333]))), { ...anEdit, video: { id: own, start, end, seconds: 3, rate: 24 } });
  at(5.535, 8.535);
  assert.throws(() => at(5.53, 8.58), /of the video, not 5\.53 to 8\.58/);
  assert.throws(() => at(5.58, 8.53), /of the video, not 5\.58 to 8\.53/);
});

test('stops an edit whose whole seconds are not those of the quote', () => {
  for (const [end, name] of [[4, '4'], [15, '15'], [2, '2']] as const)
    assert.throws(() => claim(edits(editedVideo(cutOf(0, end * 24, [], [end]))), { ...anEdit, video: { id: own, start: 0, end, seconds: 3, rate: 24 } }), new RegExp(`${name} whole seconds.*not the 3 of the quote`));
  // Within the 0.05 s, and all the same another price
  assert.throws(() => claim(edits(editedVideo(cutOf(0, 96, [], [4]))), { ...anEdit, video: { id: own, start: 0, end: 3.98, seconds: 3, rate: 24 } }), /4 whole seconds/);
  assert.throws(() => claim(edits(editedVideo(cutOf(1, 72, [null, 41666667], [3]))), { ...anEdit, video: { id: own, start: 0, end: 3, seconds: 3, rate: 24 } }), /2 whole seconds/);
});

/** What Flow's page makes of its two handles, by its code on 2026-12-13: the seconds that it shows, which give the shown price, and the video in its request. */
function inFlowsRequest(start: number, end: number, rate: number) {
  const [from, to] = [start, end].map((handle) => Math.round(handle * 1000) / 1000);
  const [first, last] = [from, to].map((seconds) => Math.round(seconds * rate));
  const time = (seconds: number) => {
    const [whole, nanoseconds] = [Math.floor(seconds), Math.round((seconds - Math.floor(seconds)) * 1e9)];
    return nanoseconds ? [whole || null, nanoseconds] : whole ? [whole] : [];
  };
  return { shown: Math.floor(Math.round((to - from) * 1000) / 1000), video: cutOf(first, last, time(first / rate), time(last / rate)) };
}

// The quote counts whole seconds in quote.ts and the check of the request in claim, which can use nothing from there. Both are the price
test('the quote, the shown price and the request of every cut have the same whole seconds', () => {
  const limits = { shortest: 3, longest: 15 };
  const bar = { start: 0, end: 15, length: 30.02 };
  let cuts = 0;
  for (const rate of [24, 30])
    for (let frame = 0; frame <= 27 * rate; frame++)
      // At a frame and between two, with a length of whole seconds, and just under and over it
      for (const start of [frame / rate, (frame + 0.49) / rate])
        for (const more of [0, 0.004, 0.02, 0.5, 0.97, 0.99, 0.999]) {
          const length = 3 + (frame % 12) + more;
          if (start + length > 30) continue;
          const asked = { video_start: start, video_end: start + length };
          const plan = planCut(bar, asked, limits, rate);
          const { shown, video } = inFlowsRequest(plan.start, plan.end, rate);
          const at = JSON.stringify({ ...asked, rate });
          assert.deepEqual([plan.seconds, shown, wholeSeconds(plan, rate)], [Math.floor(Math.round(length * 1e6) / 1e6), plan.seconds, plan.seconds], at);
          const armed = { ...anEdit, video: { id: own, start, end: start + length, seconds: plan.seconds, rate } };
          claim(edits(editedVideo(video)), armed);
          if (more === 0) assert.throws(() => claim(edits(editedVideo(video)), { ...armed, video: { ...armed.video, seconds: plan.seconds - 1 } }), /whole seconds/, at);
          cuts++;
        }
  assert.ok(cuts > 15_000, `${cuts} cuts`);
});

const twoPictures = editedVideo(threeSeconds, [id, project]);
for (const [name, output, problem, asked] of [
  ['another video', twoPictures.with(0, threeSeconds.with(1, id)), /the video 123E4567-E89B-42D3-A456-426614174004, which is not the one/],
  ['no video', twoPictures.with(0, null), /no video where it was/],
  ['another start', twoPictures.with(0, cutOf(2, 74, [null, 83333333], [3, 83333333])), /0\.083\d* to 3\.083\d* s of the video, not 0 to 3/],
  ['only another start', twoPictures.with(0, cutOf(2, 90, [null, 83333333], [3, 750000000])), /0\.083\d* to 3\.75 s of the video, not 0 to 3\.75/, { video: { id: own, start: 0, end: 3.75, seconds: 3, rate: 24 } }],
  ['another end', twoPictures.with(0, cutOf(0, 74, [], [3, 83333333])), /0 to 3\.083\d* s of the video, not 0 to 3/],
  ['all of a longer video', twoPictures.with(0, cutOf(0, 360, [], [15])), /0 to 15 s of the video, not 0 to 3/],
  ['no end', twoPictures.with(0, cutOf(0, 72, [], null)), /of the video, not 0 to 3/],
  ['seconds as text', twoPictures.with(0, cutOf(0, 72, [], ['3'])), /of the video, not 0 to 3/],
  ['seconds in a longer form', twoPictures.with(0, cutOf(0, 72, [], [3, 0, 12])), /of the video, not 0 to 3/],
  ['more nanoseconds than a second has', twoPictures.with(0, cutOf(0, 72, [], [2, 1000000000])), /of the video, not 0 to 3/],
  ['the frames of 10 s', twoPictures.with(0, cutOf(0, 240, [], [3])), /the frames 0 to 240/],
  ['a first frame that is not the start', twoPictures.with(0, cutOf(24, 72, [], [3])), /the frames 24 to 72/],
  ['the frames of an uploaded video', twoPictures.with(0, cutOf(0, 90, [], [3])), /the frames 0 to 90/],
  ['one frame more', twoPictures.with(0, cutOf(0, 73, [], [3])), /the frames 0 to 73/],
  ['one frame later', twoPictures.with(0, cutOf(1, 72, [], [3])), /the frames 1 to 72/],
  ['a frame before the first', twoPictures.with(0, cutOf(-1, 72, [], [3])), /the frames -1 to 72/],
  ['half a frame', twoPictures.with(0, cutOf(0.5, 72, [], [3])), /the frames 0.5 to 72/],
  ['no frames', twoPictures.with(0, cutOf(null, null, [], [3])), /the frames/],
  ['no first frame', twoPictures.with(0, cutOf(null, 72, [], [3])), /the frames null to 72/],
  ['something next to the video', twoPictures.with(0, threeSeconds.with(0, ['unasked'])), /something attached/],
  ['something between the frames and the seconds', twoPictures.with(0, threeSeconds.with(4, 1)), /something attached/],
  ['more behind the seconds', twoPictures.with(0, [...threeSeconds, [1]]), /something attached/],
  ['another picture', editedVideo(threeSeconds, [id, own]), /the pictures/],
  ['another order of the pictures', editedVideo(threeSeconds, [project, id]), /the pictures/],
  ['a picture missing', editedVideo(threeSeconds, [id]), /the pictures/],
  ['a picture more', editedVideo(threeSeconds, [id, project, own]), /the pictures/],
  ['no pictures', editedVideo(), /the pictures null/],
  ['pictures that nobody asked for', twoPictures, /the pictures/, { references: [] }],
  ['another prompt', twoPictures.with(1, [null, null, [[['wrong']]]]), /another prompt/],
  ['a part more in the prompt', twoPictures.with(1, [null, null, [[[prompt], ['more']]]]), /another prompt/],
  ['a mention that nobody asked for', twoPictures.with(1, [null, null, [[[prompt], [null, [[id, 'cup']]]]]]), /another prompt/],
  ['another model', twoPictures.with(2, 'macaron_cookie_r2v_3s_360p'), /the model/],
  ['another ratio', twoPictures.with(3, 1), /another ratio/],
  ['another resolution', twoPictures.with(12, [1]), /another resolution/],
  ['no resolution at 360p', twoPictures.slice(0, 9), /another resolution/],
  ['a voice', twoPictures.with(9, [['charon']]), /the voices \[\["charon"\]\], which are not those/],
  ['no ids', twoPictures.with(4, null), /something attached/],
  ['something in the ids', twoPictures.with(4, [null, null, ['x'], null, id, own]), /something attached/],
  ...[5, 6, 7, 10, 11].map((at) => [`the empty field ${at} filled`, twoPictures.with(at, 1), /something attached/]),
  ['a new field', [...twoPictures, [1]], /something attached/],
  ['another count', twoPictures, /1 outputs, not 2/, { count: 2 }],
  ['another project', twoPictures, /another project/, { project: own }],
] as [string, unknown[], RegExp, object?][])
  test(`stops an edit with ${name}`, () => {
    claim(edits(twoPictures), withTwo);
    assert.throws(() => claim(edits(output), { ...withTwo, ...asked }), problem);
  });

test('stops an edit and pictures to video with something in a field next to the outputs, and each in the place of the other', () => {
  for (const [output, asked] of [[twoPictures, withTwo], [referencedVideo(own, id, project), aReferencedVideo]] as const)
    for (const rest of [[where, null, [own, 2]], [where.with(3, ['x']), [own, 2]], [where.with(0, 'kore'), [own, 2]], [[...where, ['x']], [own, 2]], [where, [own, 2, ['x']]]])
      assert.throws(() => claim(body([[output], ...rest], asked.procedure), asked), /fields, not 3|something attached/);
  const output = referencedVideo(id, project).with(2, 'macaron_cookie_edit_360p');
  assert.throws(() => claim(referencedVideos(output), withTwo), /another procedure/);
  assert.throws(() => claim(edits(output), withTwo), /another prompt|no video/);
  assert.throws(() => claim(edits(twoPictures), { ...aReferencedVideo, references: [id, project] }), /another procedure/);
});

// Real, from 2026-12-13, with other ids and titles
const titled = [{ id: own, title: 'cup 1.jpg' }, { id, title: 'bag 2.jpg' }, { id: project, title: 'hat 3.jpg' }].map((picture) => ({ ...picture, type: 'image' as const, thumbnail: 'x' }));
const [cup, bag, hat] = titled.map(({ id, title }) => [null, [[id, title]]]);
const pointed = (text: string) => ({ prompt: inFlow(partsOf(text, titled.length), { references: titled, voices: [] }), references: orderOf(titled.map(({ id }) => id), partsOf(text, titled.length), 'references') });
const mentionedVideo = (parts: unknown[], ...pictures: string[]) => referencedVideos(referencedVideo(...pictures).with(0, [null, null, [parts]]));
const mentionedImage = (parts: unknown[], ...pictures: string[]) => images(withPictures(...pictures).with(8, [parts]));
const anImageOfThree = { ...anImage, use: 'imageFromReferences' as const };

/** The parts of a prompt, shorter: a text, or the place of a picture. */
const split = (text: string, references: number) => partsOf(text, references).map((part) => (part.kind === 'text' ? part.text : part.at));

test('splits a prompt at its pointers, and leaves one without any as it is', () => {
  assert.deepEqual(split('Show {{2}} and {{1}}', 2), ['Show ', 1, ' and ', 0]);
  assert.deepEqual(split('{{1}}{{10}}{{1}}', 10), [0, 9, 0]);
  // Compact JSON ends with two braces, so only {{ begins a pointer
  for (const text of [prompt, 'one {1} @cup\n', '{"light":{"from":"left"}}', '1}} and }}']) assert.deepEqual(split(text, 0), [text]);
  assert.deepEqual(split('{"who":{"is":"{{1}}"}}', 1), ['{"who":{"is":"', 0, '"}}']);
});

for (const [text, count, problem] of [
  ['{{0}}', 3, /\{\{0\}\}/],
  ['{{01}}', 3, /\{\{01\}\}/],
  ['{{ 1 }}', 3, /\{\{ 1 \}\}/],
  ['{{4}}', 3, /\{\{4\}\}.*references has 3/],
  ['{{bottle}}', 3, /\{\{bottle\}\}/],
  ['{{}}', 3, /\{\{\}\}/],
  ['{{{1}}}', 3, /\{\{\{1\}\}/],
  ['{{1}}', 0, /\{\{1\}\}.*no references/],
  ['{{cup}}', 0, /\{\{cup\}\}/],
  ['the {{1 and', 3, /\{\{1 and.*without \}\}/],
  ['the {{1 and {{2}}', 3, /\{\{1 and \{\{2\}\}/],
  ['{{1}} and {{', 3, /without \}\}/],
] as const)
  test(`${JSON.stringify(text)} with ${count} references is an error`, () => {
    assert.throws(() => partsOf(text, count), problem);
  });

test('a mention moves its picture to the end: first those without a pointer, then the others by their last one', () => {
  const order = (text: string) => orderOf(['a', 'b', 'c'], partsOf(text, 3), 'references').join('');
  assert.deepEqual(['x', '{{2}} {{1}}', '{{1}} {{3}} {{1}}', '{{3}}', '{{1}}{{2}}{{3}}'].map(order), ['abc', 'cba', 'bca', 'abc', 'abc']);
});

test('lets a prompt with mentions out, with at most a space more next to each', () => {
  // o1 and o3: Flow puts a space after a mention, also at the end
  const reversed = pointed('Show {{2}} and {{1}} and ');
  const parts = [['Show '], bag, ['  and '], cup, ['  and ']];
  claim(mentionedVideo(parts, project, id, own), { ...aReferencedVideo, ...reversed });
  claim(mentionedImage(parts, project, id, own), { ...anImageOfThree, ...reversed });
  // o4: one picture twice
  claim(mentionedVideo([['Show '], cup, ['  and '], hat, ['  and '], cup, ['  and ']], id, project, own), { ...aReferencedVideo, ...pointed('Show {{1}} and {{3}} and {{1}} and ') });
  // Next to each other, and with nothing else. The server puts a space before one that follows a letter
  claim(mentionedVideo([cup, [' '], bag, [' ']], project, own, id), { ...aReferencedVideo, ...pointed('{{1}}{{2}}') });
  claim(mentionedVideo([['a '], cup, [" 's lid"]], id, project, own), { ...aReferencedVideo, ...pointed("a{{1}}'s lid") });
});

const twoPointers = pointed('Show {{2}} and {{1}} now');
const rightParts: unknown[] = [['Show '], bag, ['  and '], cup, ['  now']];
for (const [name, parts, pictures] of [
  ['a part missing', rightParts.slice(0, 4), [project, id, own]],
  ['the parts in another order', [['Show '], cup, ['  and '], bag, ['  now']], [project, id, own]],
  ['a mention of another picture', [['Show '], hat, ['  and '], cup, ['  now']], [project, id, own]],
  ['a text before the right one', [['wrong'], ...rightParts], [project, id, own]],
  ['a mention under another title', rightParts.with(1, [null, [[id, 'other.jpg']]]), [project, id, own]],
  ['a mention that nobody asked for', [...rightParts, hat], [project, id, own]],
  ['a voice as a mention', rightParts.with(1, [null, [null, ['charon', 'Charon']]]), [project, id, own]],
  ['a mention as text', [['Show bag 2.jpg  and '], cup, ['  now']], [project, id, own]],
  ['a title as more text', rightParts.with(0, ['Show the ']), [project, id, own]],
  ['two spaces more', rightParts.with(4, ['   now']), [project, id, own]],
  ['a space more away from a mention', rightParts.with(4, ['  now ']), [project, id, own]],
  ['a text in two parts', [['Sh'], ['ow '], ...rightParts.slice(1)], [project, id, own]],
  ['the pictures as they were attached', rightParts, [own, id, project]],
  ['the pictures by their first pointers', rightParts, [project, own, id]],
] as [string, unknown[], string[]][])
  test(`stops a prompt with ${name}`, () => {
    claim(mentionedVideo(rightParts, project, id, own), { ...aReferencedVideo, ...twoPointers });
    const problem = parts === rightParts ? /the pictures/ : /another prompt/;
    assert.throws(() => claim(mentionedVideo(parts, ...pictures), { ...aReferencedVideo, ...twoPointers }), problem);
    assert.throws(() => claim(mentionedImage(parts, ...pictures), { ...anImageOfThree, ...twoPointers }), problem);
  });

test('a pointer in an edit counts the video too, and Flow\'s list of pictures does not have it', () => {
  // The video first, and a mention of the first of two pictures
  const items = [{ ...titled[2], type: 'video' as const }, titled[0], titled[1]];
  const parts = partsOf('Replace the cube with {{2}}. Keep the rest.', 3);
  const asked = { ...anEdit, prompt: inFlow(parts, { references: items, voices: [] }), references: orderOf([project, own, id], parts, 'references').filter((one) => one !== project), video: { id: project, start: 0, end: 3, seconds: 3, rate: 24 } };
  const text = [['Replace the cube with '], cup, [' . Keep the rest.']];
  const output = (parts: unknown[], ...pictures: string[]) => editedVideo(threeSeconds.with(1, project), pictures).with(1, [null, null, [parts]]);
  claim(edits(output(text, id, own)), asked);
  assert.throws(() => claim(edits(output(text, own, id)), asked), /the pictures/);
  assert.throws(() => claim(edits(output(text.with(1, bag), id, own)), asked), /another prompt/);
});

test('stops a mention in a prompt without pointers', () => {
  assert.throws(() => claim(mentionedVideo([[prompt], cup], own, id, project), aReferencedVideo), /another prompt/);
  assert.throws(() => claim(mentionedVideo([[`${prompt} `]], own, id, project), aReferencedVideo), /another prompt/);
});

// MZZa6b and jIps6, 2026-12-13, with other ids and prompts
const charon = { id: 'charon', type: 'voice' as const, title: 'Charon' };
const aoede = { id: 'aoede', type: 'voice' as const, title: 'Aoede' };
const kore = { id: 'kore', type: 'voice' as const, title: 'Kore' };
const said = ({ id, title }: typeof charon) => [null, [null, [id, title]]];
const spoken = (text: string, voices = [charon, aoede]) => {
  const parts = partsOf(text, titled.length, voices.map(({ title }) => title));
  return { prompt: inFlow(parts, { references: titled, voices }), references: orderOf(titled.map(({ id }) => id), parts, 'references'), voices: orderOf(voices.map(({ id }) => id), parts, 'voices') };
};
const asSent = (voices: string[]) => voices.map((id) => [id]);
const spokenVideo = (parts: unknown[], voices: unknown, ...pictures: string[]) => referencedVideo(...pictures).with(0, [null, null, [parts]]).with(7, voices);

test('lets voices out in the order of their last pointer, those without one first', () => {
  const order = (text: string) => spoken(text, [charon, aoede, kore]).voices.join(' ');
  assert.deepEqual(['x', '{{Aoede}} {{Charon}}', '{{Charon}} {{Kore}} {{Charon}}', '{{Aoede}}'].map(order), ['charon aoede kore', 'kore aoede charon', 'aoede kore charon', 'charon kore aoede']);
  // Both with a pointer, in reverse order, and only one with a pointer
  const both = [['First '], said(aoede), ['  then '], said(charon), [' ']];
  claim(referencedVideos(spokenVideo(both, asSent(['aoede', 'charon']), own, id, project)), { ...aReferencedVideo, ...spoken('First {{Aoede}} then {{Charon}}') });
  claim(referencedVideos(spokenVideo([['First '], said(charon), [' ']], asSent(['aoede', 'charon']), own, id, project)), { ...aReferencedVideo, ...spoken('First {{Charon}}') });
  // Without a pointer, and pictures and voices next to each other
  claim(referencedVideos(spokenVideo([[prompt]], asSent(['charon', 'aoede']), own, id, project)), { ...aReferencedVideo, ...spoken(prompt) });
  const mixed = [cup, [' '], said(charon), [' '], bag, [' '], said(charon), [' ']];
  claim(referencedVideos(spokenVideo(mixed, asSent(['aoede', 'charon']), project, own, id)), { ...aReferencedVideo, ...spoken('{{1}}{{charon}}{{2}}{{CHARON}}') });
  // Veo at 720p, where the output ends with the voices
  const veo = spokenVideo([[prompt]], asSent(['charon']), own).slice(0, 8).with(2, 'veo_3_1_r2v_lite');
  claim(referencedVideos(veo), { ...withOnePicture, voices: ['charon'], models: ['veo_3_1_r2v_lite'], resolution: 1 });
});

const withVoices = editedVideo(threeSeconds, [id, project]).with(9, asSent(['charon', 'aoede']));
test('lets an edit out with its voices', () => {
  claim(edits(withVoices), { ...withTwo, voices: ['charon', 'aoede'] });
  claim(edits(editedVideo().with(9, asSent(['charon']))), { ...anEdit, voices: ['charon'] });
  claim(edits(editedVideo().with(9, asSent(['charon'])).slice(0, 10).with(2, 'macaron_cookie_edit')), { ...anEdit, voices: ['charon'], models: ['macaron_cookie_edit'], resolution: 1 });
});

// The same wrong voices in both requests: field 7 of pictures to video, and field 9 of an edit
const twoVoices = referencedVideo(own, id, project).with(7, asSent(['charon', 'aoede']));
for (const [name, voices] of [
  ['another voice', asSent(['charon', 'kore'])],
  ['another order of the voices', asSent(['aoede', 'charon'])],
  ['a voice missing', asSent(['charon'])],
  ['no voices', null],
  ['an empty list of voices', []],
  ['a voice more', asSent(['charon', 'aoede', 'kore'])],
  ['a voice twice', asSent(['charon', 'charon'])],
  ['a voice in another form', [['charon', 'x'], ['aoede']]],
  ['a voice by its name', [['Charon'], ['aoede']]],
] as [string, unknown][])
  test(`stops a request with ${name}`, () => {
    const asked = { voices: ['charon', 'aoede'] };
    claim(referencedVideos(twoVoices), { ...aReferencedVideo, ...asked });
    assert.throws(() => claim(referencedVideos(twoVoices.with(7, voices)), { ...aReferencedVideo, ...asked }), /the voices .*, which are not those that were asked for/);
    assert.throws(() => claim(edits(withVoices.with(9, voices)), { ...withTwo, ...asked }), /the voices .*, which are not those that were asked for/);
  });

test('stops a voice in another field than its own', () => {
  const asked = { voices: ['charon'] };
  const [one, another] = [referencedVideo(own, id, project), editedVideo(threeSeconds, [id, project])];
  for (const at of [4, 6, 8, 9, 10]) {
    assert.throws(() => claim(referencedVideos(one.with(at, asSent(['charon']))), { ...aReferencedVideo, ...asked }), /the voices null|something attached/, `${at}`);
    assert.throws(() => claim(referencedVideos(one.with(7, asSent(['charon'])).with(at, asSent(['aoede']))), { ...aReferencedVideo, ...asked }), /something attached/, `${at}`);
  }
  for (const at of [5, 6, 7, 10, 11]) {
    assert.throws(() => claim(edits(another.with(at, asSent(['charon']))), { ...withTwo, ...asked }), /the voices null|something attached/, `${at}`);
    assert.throws(() => claim(edits(another.with(9, asSent(['charon'])).with(at, asSent(['aoede']))), { ...withTwo, ...asked }), /something attached/, `${at}`);
  }
});

test('stops a mention of another voice, one under another name or as a picture, and one without the voice in the list', () => {
  const asked = { ...aReferencedVideo, ...spoken('Say it as {{Charon}} now', [charon]) };
  const parts = (mention: unknown) => [['Say it as '], mention, ['  now']];
  const sentWith = (mention: unknown, voices: unknown = asSent(['charon'])) => claim(referencedVideos(spokenVideo(parts(mention), voices, own, id, project)), asked);
  sentWith(said(charon));
  for (const wrong of [said(aoede), [null, [null, ['charon', 'Aoede']]], [null, [['charon', 'Charon']]], ['Charon'], cup]) assert.throws(() => sentWith(wrong), /another prompt/, JSON.stringify(wrong));
  assert.throws(() => sentWith(said(charon), null), /the voices null/);
  // A mention that nobody asked for
  assert.throws(() => claim(referencedVideos(spokenVideo([[prompt], said(charon)], asSent(['charon']), own, id, project)), { ...aReferencedVideo, voices: ['charon'] }), /another prompt/);
});

test('a pointer to a voice is its name in any case, and one that is not in voices is an error that says to add it', () => {
  const parts = partsOf('{{1}} says "Hi" as {{charon}}, then {{AOEDE}} and {{Charon}}', 1, ['Charon', 'aoede']);
  assert.deepEqual(parts.filter(({ kind }) => kind !== 'text'), [{ kind: 'references', at: 0 }, { kind: 'voices', at: 0 }, { kind: 'voices', at: 1 }, { kind: 'voices', at: 0 }]);
  for (const [text, voices] of [['{{Kore}}', ['Charon']], ['{{Charon}}', []], ['{{ Charon }}', ['Charon']], ['{{Charo}}', ['Charon']], ['{{Charon:}}', ['Charon']]] as const)
    assert.throws(() => partsOf(text, 2, [...voices]), (error: Error) => error.message.includes(text) && /add its name to voices, and write it without spaces/.test(error.message) && /Nothing was started/.test(error.message), text);
});

const attached = (i: number) => image().map((value, at) => (at === i ? [['a-picture']] : value));
for (const [name, text, asked, problem] of [
  ['another prompt', images(image([[['First line']]])), anImage, /another prompt/],
  ['a prompt with something in it', images(image([[[prompt], ['@cup']]])), anImage, /another prompt/],
  ['one of two with another prompt', images(image(), image([[['x']]])), { ...anImage, count: 2 }, /another prompt/],
  ['more outputs', images(image(), image()), anImage, /2 outputs, not 1/],
  ['fewer outputs', images(image()), { ...anImage, count: 2 }, /1 outputs, not 2/],
  ['another model', images(image(undefined, 'GEM')), anImage, /the model GEM/],
  ['a picture', images(attached(6)), anImage, /something attached/],
  ['references that nobody asked for', images(withPictures(own)), anImage, /not those that were asked for/],
  ['no references', images(image()), aReferenced, /the pictures null/],
  ['one reference missing', images(withPictures(own)), aReferenced, /not those that were asked for/],
  ['another reference', images(withPictures(own, project)), aReferenced, /not those that were asked for/],
  ['the references in another order', images(withPictures(id, own)), aReferenced, /not those that were asked for/],
  ['a picture at another place', images(attached(10)), anImage, /something attached/],
  ['another project', images(image()), { ...anImage, project: own }, /another project/],
  ['no id', body([[image()], null, where, ['x']]), anImage, /no id where it was/],
  ['another ratio', images(image()), { ...anImage, ratio: 2 }, /another ratio/],
  ['another resolution', images(image()), { ...anImage, resolution: 1 }, /another resolution/],
  ['a video with another ratio', videos(video()), { ...aVideo, ratio: 1 }, /another ratio/],
  ['two calls', new URLSearchParams({ 'f.req': '[[["a","[]"],["b","[]"]]]' }).toString(), anImage, /another form/],
  ['no request', 'x=1', anImage, /another form/],
  ['a video with a start frame', videos(video([['a-picture'], null, [[[prompt]]]])), aVideo, /another prompt/],
  ['a video with something in another field', videos([...video().slice(0, 3), ['a-picture'], null]), aVideo, /something attached/],
  ['another first frame', framedVideos(framed(id)), aFramedVideo, /the picture 123E4567-E89B-42D3-A456-426614174004.*not the one/],
  ['no first frame', body([[video(undefined, 'veo_i2v_lite')], where, [own, 2]], 'eb1hJf'), aFramedVideo, /the picture null/],
  ['a last frame too', framedVideos(framed(own, id)), aFramedVideo, /a second picture/],
  ['another last frame', twoFramedVideos(twoFramed(own, project)), aTwoFramedVideo, /the last frame 123e4567-e89b-12d3-a456-426614174000.*not the one/],
  ['the two frames swapped', twoFramedVideos(twoFramed(id, own)), aTwoFramedVideo, /frame 123E4567-E89B-42D3-A456-426614174005, which is not the one/],
  ['no last frame', twoFramedVideos(twoFramed(own, null)), aTwoFramedVideo, /the last frame null/],
  ['a last frame with a second picture', twoFramedVideos(twoFramed().with(5, [null, id, own, null, null, []])), aTwoFramedVideo, /a second picture in the last frame/],
  ['a first frame with a second picture', twoFramedVideos(twoFramed().with(4, [null, own, id, null, null, []])), aTwoFramedVideo, /a second picture/],
  ['two frames and something more', twoFramedVideos([...twoFramed(), ['x']]), aTwoFramedVideo, /something attached/],
  ['two frames and something after the ratio', twoFramedVideos(twoFramed().with(3, ['x'])), aTwoFramedVideo, /something attached/],
  ['two frames without the ids of the page', twoFramedVideos(twoFramed().with(6, null)), aTwoFramedVideo, /something attached/],
  ['two frames with another model', twoFramedVideos(twoFramed(own, id, 'macaron_cookie_i2v_fl_15s')), aTwoFramedVideo, /the model macaron_cookie_i2v_fl_15s/],
  ['two frames in another ratio', twoFramedVideos(twoFramed().with(2, 1)), aTwoFramedVideo, /another ratio/],
  ['two frames as the procedure of one', body([[twoFramed()], where, [own, 2]], 'eb1hJf'), aTwoFramedVideo, /another procedure/],
  ['a first frame that nobody asked for', body([[framed()], where, [own, 2]], 'YhhmEf'), aVideoLike, /something attached/],
  ['a video of another length', videos(video(undefined, 'omni_15s')), aVideo, /the model omni_15s/],
  ['a video with more outputs', videos(video(), video()), aVideo, /2 outputs, not 1/],
  ['a video in another project', videos(video()), { ...aVideo, project: own }, /another project/],
] as const)
  test(`stops a request with ${name}`, () => {
    assert.throws(() => claim(text, asked), problem);
  });

/** Flow's page with the watcher in it. Gives what the page sends, and what really leaves. */
const pageWith = (t: TestContext, armed?: object) => {
  const left: string[] = [];
  const page: any = { flowGeneration: armed && { ...anImage, state: 'ready', ...armed } };
  page.fetch = async (...args: [Request]) => {
    const request = new Request(...args);
    left.push(`${new URL(request.url).search || new URL(request.url).pathname} ${request.method === 'POST' ? await request.text() : ''}`);
    return new Response('the answer');
  };
  const before = { window: (globalThis as any).window, location: (globalThis as any).location };
  Object.assign(globalThis, { window: page, location: { origin: 'https://flow.google.com' } });
  t.after(() => Object.assign(globalThis, before));
  watchGenerations(['nzlxg', 'WuwhI'], claim);
  const send = (procedure: string, text = 'x=1') => page.fetch(`https://flow.google.com/_/data/batchexecute?rpcids=${procedure}`, { method: 'POST', body: text });
  return { page, left, send, state: () => page.flowGeneration };
};

test('lets the armed generation out once, with our id, and takes its answer', async (t) => {
  const { left, send, state } = pageWith(t, {});
  const both = await Promise.allSettled([send('Z9cAtf', images(image())), send('Z9cAtf', images(image()))]);
  assert.deepEqual(both.map(({ status }) => status).sort(), ['fulfilled', 'rejected']);
  await new Promise((done) => setTimeout(done, 10));
  assert.deepEqual([state().state, state().answer], ['answered', 'the answer']);
  await assert.rejects(send('Z9cAtf', images(image())), /second generation/);
  await assert.rejects(send('newName', images(image())), /newName/);
  assert.equal(left.length, 1);
  assert.match(left[0], new RegExp(id));
  assert.equal(state().state, 'answered');
});

for (const [name, procedure, text, problem] of [
  ['a generation under another name', 'newName', images(image()), /newName, which the server does not know/],
  ["the agent's chat", 'DA4VGb', 'x=1', /DA4VGb/],
  ['a generation together with a harmless request', 'nzlxg,YhhmEf', 'x=1', /nzlxg,YhhmEf/],
  ['another prompt', 'Z9cAtf', images(image([[['x']]])), /another prompt/],
] as const)
  test(`stops ${name}, and then everything that could be one`, async (t) => {
    const { left, send, state } = pageWith(t, {});
    await assert.rejects(send(procedure, text), problem);
    assert.equal(state().state, 'stopped');
    assert.match(state().reason, problem);
    await assert.rejects(send('Z9cAtf', images(image())));
    assert.deepEqual(left, []);
  });

test('stops a POST to another address of Flow, and lets out what is harmless', async (t) => {
  const { page, left, send, state } = pageWith(t, {});
  await send('nzlxg');
  await send('nzlxg,WuwhI');
  await page.fetch('https://flow.google.com/about');
  await page.fetch('https://example.com/log', { method: 'POST', body: 'x' });
  assert.equal(left.length, 4);
  assert.equal(state().state, 'ready');
  await assert.rejects(page.fetch('https://flow.google.com/agent/stream', { method: 'POST', body: 'x' }), /agent\/stream/);
  assert.equal(left.length, 4);
});

test('a person can use the page: without an armed generation everything leaves', async (t) => {
  const { left, send } = pageWith(t);
  await Promise.all([send('Z9cAtf', images(image([[['mine']]]))), send('newName')]);
  assert.equal(left.length, 2);
  assert.match(left[0], new RegExp(own)); // with the id of Flow's page
});

const answer = (line: unknown[]) => `)]}'\n\n965\n${JSON.stringify([line])}\n26\n[["e",4,null,null,1001]]\n`;
test("takes the media ids from Flow's answer", () => {
  const media = ['123e4567-e89b-12d3-a456-426614174002', '123e4567-e89b-12d3-a456-426614174003'];
  const good = answer(['wrb.fr', 'Z9cAtf', JSON.stringify([media.map((id) => [id, project]), []])]);
  assert.deepEqual(outcomeOf(good, 'Z9cAtf'), { state: 'submitted', media_ids: media });
  // Real, from 2026-12-12: the balance, the items, and then the media
  const forVideo = answer(['wrb.fr', 'YhhmEf', JSON.stringify([null, 500, [[own, null, null, ['Boat', [1], null, null, media[0], id]]], media.map((id) => [id, project, own])])]);
  assert.deepEqual(outcomeOf(forVideo, 'YhhmEf'), { state: 'submitted', media_ids: media });
});
test("takes the media ids of an edit from where another video has them, and settles nothing with any other", () => {
  // Real, from 2026-12-13: the item has the job id, and the facts of the new medium have the video that was edited
  const made = [['123e4567-e89b-12d3-a456-426614174002', project, 'item', null, null, [[1], prompt, null, null, null, null, [null, [null, null, [[null, null, null, own]]]]]]];
  const of = (content: unknown) => outcomeOf(answer(['wrb.fr', 'jIps6', JSON.stringify(content)]), 'jIps6');
  assert.deepEqual(of([null, 801, [['item', null, null, ['Replace', [1], null, null, made[0][0], id]]], made]), { state: 'submitted', media_ids: [made[0][0]] });
  // In any other place it can be the video that was edited. The job id finds the edit without it
  for (const other of [[made, []], [null, 500, made], [null, 500, [], []], { made }, [null, made]]) assert.deepEqual(of(other), { state: 'clicked' }, JSON.stringify(other));
});
test("an error in Flow's answer is a refusal", () => {
  assert.deepEqual(outcomeOf(answer(['wrb.fr', 'Z9cAtf', null, null, null, [3, null, [['PUBLIC_ERROR']]]]), 'Z9cAtf'), {
    state: 'refused',
    reason: 'Flow refused it: [3,null,[["PUBLIC_ERROR"]]]',
  });
});
test('an error after which the generation can still run is no refusal', () => {
  for (const code of [2, 4, 13, 14, undefined])
    assert.equal(outcomeOf(answer(['wrb.fr', 'Z9cAtf', null, null, null, code ? [code] : null]), 'Z9cAtf').state, 'clicked', `${code}`);
});
for (const text of ['', '<html>502</html>', answer(['wrb.fr', 'Z9cAtf', '[[["no id"]]]']), answer(['wrb.fr', 'other', null]), `${answer(['wrb.fr', 'Z9cAtf', '[[]]'])}`.slice(0, 30)])
  test(`${JSON.stringify(text.slice(0, 40))} settles nothing`, () => {
    assert.deepEqual(outcomeOf(text, 'Z9cAtf'), { state: 'clicked' });
  });

test('finds the outputs of a click in the project by its id', () => {
  const now = [Math.floor(Date.now() / 1000), 0];
  const medium = (id: string, state: number) => [id, project, 'w', null, null, [[now[0]], null, null, null, null, null, null, null, [state]], [1]];
  const item = (media: string, job?: string) => ['w', null, null, ['title', now, null, null, media, job]];
  const data = [null, [item('a', id), item('b', own), item('c', id), item('d')], [medium('a', 3), medium('b', 3), medium('c', 2)]];
  assert.deepEqual(outputsOf(data, { job: 'other', media_ids: ['d'] }), [{ media_id: 'd', state: null }]);
  assert.deepEqual(outputsOf(data, { job: id }), [{ media_id: 'a', state: 'success' }, { media_id: 'c', state: 'pending' }]);
  assert.deepEqual(outputsOf([], { job: id }), []);
  assert.deepEqual(outputsOf([null, [], []], { job: id }), []);
  assert.deepEqual(['b', 'd', 'x'].map((media) => jobOf(data, media)), [own, null, null]);
  const trashed = [null, [['w', null, null, ['title', now, true, null, 'a', id]]], [medium('a', 3)]];
  assert.deepEqual(outputsOf(trashed, { job: id }), [{ media_id: 'a', state: 'success' }]);
});

test('a project in another shape is an error when the server looks for the outputs of a click, never an empty list', () => {
  const now = [Math.floor(Date.now() / 1000), 0];
  const medium = [id, project, 'w', null, null, [[now[0]], null, null, null, null, null, null, null, [3]], [1]];
  const item: unknown[] = ['w', null, null, ['title', now, null, null, id, id]];
  const shifted = (list: unknown[], at: number) => list.toSpliced(at, 0, null);
  for (const [what, answer] of Object.entries({
    null: null,
    'an object': {},
    'items without facts': [null, [['w', null, null]], [medium]],
    'items in another field': [null, null, [medium], [item]],
    'media in another field': [null, [item], null, [medium]],
    'media with other ids': [null, [item], [[own, ...medium.slice(1)]]],
    'a new field before the media id': [null, [item.with(3, shifted(item[3] as unknown[], 4))], [medium]],
    'a new field before the facts of a medium': [null, [item], [shifted(medium, 5)]],
  }))
    assert.throws(() => outputsOf(answer, { job: id }), /Flow sends what is in a project in a new way \(.+\)\. Correct outputsOf in src\/assets\.ts/, what);
});

const home = mkdtempSync(join(tmpdir(), 'flow-mcp-test.'));
after(() => rmSync(home, { recursive: true }));
const cfg = { generationsDir: join(home, 'generations') } as never;
const generation: Generation = {
  key: 'shot 1/../é',
  job: id,
  asked: { project, prompt, type: 'image', model: 'Nano Banana 3', ratio: '1:1', resolution: '2k', length: null, count: 1 },
  account: 'one@example.com',
  total_credits: 0,
  credits_before: 845,
  clicked_at: '2026-12-12T12:00:00.000Z',
  state: 'clicked',
};

test('a key has one record, which only its owner can read', () => {
  assert.equal(readGeneration(cfg, generation.key), null);
  addGeneration(cfg, generation);
  assert.throws(() => addGeneration(cfg, generation), /EEXIST/);
  updateGeneration(cfg, { ...generation, state: 'submitted', media_ids: ['a'] });
  assert.equal(readGeneration(cfg, generation.key)!.state, 'submitted');
  const files = readdirSync(join(home, 'generations'));
  assert.equal(files.length, 1);
  // Windows has no such mode: there the user's own folder keeps others out, by its access list
  if (process.platform !== 'win32') assert.equal(statSync(join(home, 'generations', files[0])).mode & 0o777, 0o600);
  dropGeneration(cfg, generation.key);
  assert.equal(readGeneration(cfg, generation.key), null);
});

test('one of several outputs has cost its part of the price', () => {
  const paid: Generation = { ...generation, asked: { ...generation.asked, count: 2 }, total_credits: 20, state: 'submitted', credits_after: 825 };
  addGeneration(cfg, paid);
  const ready = () => [{ media_id: 'a', state: 'success' }, { media_id: 'b', state: 'success' }];
  assert.equal(creditsForOne(cfg, id, ready), 10);
  updateGeneration(cfg, { ...paid, credits_after: 800 });
  assert.equal(creditsForOne(cfg, id, ready), 'unknown');
  assert.equal(creditsForOne(cfg, own, ready), null);
  assert.equal(creditsForOne(cfg, null, ready), null);
  dropGeneration(cfg, generation.key);
});

test('a record that was cut off never leads to a click', () => {
  addGeneration(cfg, generation);
  writeFileSync(join(home, 'generations', readdirSync(join(home, 'generations'))[0]), '{"key":');
  assert.throws(() => readGeneration(cfg, generation.key), /can't be read/);
  dropGeneration(cfg, generation.key);
});

const { signal } = new AbortController();
test('a key that was used for another generation is an error that says what differs', async () => {
  addGeneration(cfg, generation);
  const { resolution, length, ...asked } = generation.asked;
  const again = { ...asked, resolution: '2k', max_credits: 0, key: generation.key };
  const turn: Call['turn'] = (work) => work(() => {});
  await assert.rejects(flowGenerate(cfg, { ...again, prompt: 'x', count: 2 }, { turn, signal }), /another generation: prompt was .*, count was 1\.[^]*with one@example\.com[^]*can have spent its price/);
  await assert.rejects(flowGenerate(cfg, { ...again, start_frame: own }, { turn, signal }), /another generation: start_frame was left out\./);
  dropGeneration(cfg, generation.key);
});

test('the same references with a used key are no difference, and in another order they are one', async () => {
  addGeneration(cfg, { ...generation, asked: { ...generation.asked, references: [own, id] } });
  const { resolution, length, ...asked } = generation.asked;
  const again = { ...asked, resolution: '2k', max_credits: 0, key: generation.key };
  const turn: Call['turn'] = (work) => work(() => {});
  await assert.rejects(flowGenerate(cfg, { ...again, prompt: 'x', references: [own, id] }, { turn, signal }), /another generation: prompt was [^,]*\. /);
  await assert.rejects(flowGenerate(cfg, { ...again, references: [id, own] }, { turn, signal }), /another generation: references was \["/);
  dropGeneration(cfg, generation.key);
});

test('a used key with another part of the video is an error that says what differs', async () => {
  const edit = { ...generation.asked, type: 'video' as const, references: [own], video_start: 5, video_end: 9 };
  const { resolution, length, ...asked } = edit;
  const again = { ...asked, resolution: '2k', max_credits: 0, key: generation.key };
  const turn: Call['turn'] = () => assert.fail('waited for the tab');
  addGeneration(cfg, { ...generation, asked: edit });
  await assert.rejects(flowGenerate(cfg, { ...again, video_start: 6 }, { turn, signal }), /another generation: video_start was 5\. /);
  await assert.rejects(flowGenerate(cfg, { ...again, video_end: 10 }, { turn, signal }), /another generation: video_end was 9\. /);
  await assert.rejects(flowGenerate(cfg, { ...again, video_start: undefined }, { turn, signal }), /another generation: video_start was 5\. /);
  await assert.rejects(flowGenerate(cfg, again, { turn: () => Promise.reject(new Error('the same call')), signal }), /^Error: the same call/);
  dropGeneration(cfg, generation.key);
  // A record from before there were seconds
  const { video_start, video_end, ...old } = edit;
  addGeneration(cfg, { ...generation, asked: old });
  await assert.rejects(flowGenerate(cfg, again, { turn, signal }), /another generation: video_start was left out, video_end was left out\. /);
  await assert.rejects(flowGenerate(cfg, { ...again, video_start: undefined, video_end: undefined }, { turn: () => Promise.reject(new Error('the same call')), signal }), /^Error: the same call/);
  dropGeneration(cfg, generation.key);
});

test('a used key with other voices is an error that says what differs, also in another order or case', async () => {
  const two = { ...generation.asked, type: 'video' as const, references: [own], voices: ['Charon', 'Aoede'] };
  const { resolution, length, ...asked } = two;
  const again = { ...asked, resolution: '2k', max_credits: 0, key: generation.key };
  const turn: Call['turn'] = () => assert.fail('waited for the tab');
  addGeneration(cfg, { ...generation, asked: two });
  for (const voices of [['Charon', 'Kore'], ['Charon'], ['Aoede', 'Charon'], ['charon', 'Aoede'], undefined])
    await assert.rejects(flowGenerate(cfg, { ...again, voices }, { turn, signal }), /another generation: voices was \["Charon","Aoede"\]\. /, `${voices}`);
  await assert.rejects(flowGenerate(cfg, again, { turn: () => Promise.reject(new Error('the same call')), signal }), /^Error: the same call/);
  dropGeneration(cfg, generation.key);
  // A record from before there were voices
  const { voices, ...old } = two;
  addGeneration(cfg, { ...generation, asked: old });
  await assert.rejects(flowGenerate(cfg, again, { turn, signal }), /another generation: voices was left out\. /);
  await assert.rejects(flowGenerate(cfg, { ...again, voices: undefined }, { turn: () => Promise.reject(new Error('the same call')), signal }), /^Error: the same call/);
  dropGeneration(cfg, generation.key);
});

test('a used key with another pointer is an error that says that the prompt differs', async () => {
  const two = { ...generation.asked, references: [own, id], prompt: 'the {{1}}' };
  addGeneration(cfg, { ...generation, asked: two });
  const { resolution, length, ...asked } = two;
  const again = { ...asked, resolution: '2k', max_credits: 0, key: generation.key };
  const turn: Call['turn'] = () => assert.fail('waited for the tab');
  await assert.rejects(flowGenerate(cfg, { ...again, prompt: 'the {{2}}' }, { turn, signal }), /another generation: prompt was "the \{\{1\}\}"\. /);
  dropGeneration(cfg, generation.key);
});

test('a used key is an error that names the earlier click, also when the tab never came free', async () => {
  const { resolution, length, ...asked } = generation.asked;
  const again = { ...asked, resolution: '2k', max_credits: 0, key: generation.key };
  const turn = () => Promise.reject(new Error('The Flow tab is in use'));
  await assert.rejects(flowGenerate(cfg, again, { turn, signal }), { message: 'The Flow tab is in use' });
  addGeneration(cfg, generation);
  await assert.rejects(flowGenerate(cfg, again, { turn, signal }), /in use\nThe key "shot 1.*was clicked on[^]*can have spent its price/);
  dropGeneration(cfg, generation.key);
});

test('arguments that are wrong whatever Flow shows are an error at once, without the wait for the tab', async () => {
  const { resolution, length, ...asked } = generation.asked;
  const fresh = { ...asked, resolution: '2k', max_credits: 0, key: 'never used' };
  const turn: Call['turn'] = () => assert.fail('waited for the tab');
  for (const [wrong, problem] of [
    [{ project: 'x' }, /is not a page of Flow/],
    [{ start_frame: own }, /Only a video can begin with a picture/],
    [{ end_frame: own }, /Only a video can end with a picture/],
    [{ type: 'video' as const, end_frame: own }, /ends with a picture only when it begins with one too/],
    [{ type: 'video' as const, start_frame: id, end_frame: own, references: [project] }, /start_frame.*references.*Leave.*out/],
    [{ type: 'video' as const, start_frame: id, references: [own] }, /start_frame.*references.*Leave.*out/],
    [{ references: [own, own] }, /twice/],
    [{ length: 8 }, /An image has no length/],
    [{ prompt: 'the {{1}}' }, /\{\{1\}\}.*no references/],
    [{ prompt: 'the {{2}}', references: [own] }, /\{\{2\}\}.*references has 1 item\./],
    [{ prompt: 'as {{Charon}}', references: [own] }, /\{\{Charon\}\}.*add its name to voices/],
    [{ type: 'video' as const, prompt: 'as {{Kore}}', references: [own], voices: ['Charon'] }, /\{\{Kore\}\}.*add its name to voices/],
    [{ voices: ['Charon'], references: [own] }, /Only a video can have voices/],
  ] as [Partial<GenerateArgs>, RegExp][])
    await assert.rejects(flowGenerate(cfg, { ...fresh, ...wrong }, { turn, signal }), problem, JSON.stringify(wrong));
  const right = { ...fresh, type: 'video' as const, prompt: '{{1}} as {{CHARON}}', references: [own], voices: ['Charon'] };
  await assert.rejects(flowGenerate(cfg, right, { turn: () => Promise.reject(new Error('waits for the tab')), signal }), /waits for the tab/);
  // A used key that asks for something else is one too
  addGeneration(cfg, generation);
  await assert.rejects(flowGenerate(cfg, { ...fresh, key: generation.key, count: 3 }, { turn, signal }), /another generation: count was 1\.[^]*can have spent its price/);
  dropGeneration(cfg, generation.key);
});

type Send = (body?: string, procedure?: string) => Promise<Response>;
/** What can happen at a moment of the call: someone sends a start, loads the page again, or empties the prompt box. */
type Person = { send: Send; reload: () => void; empty: () => void };
type Moment = (person: Person) => unknown;
type FlowTabOptions = {
  left?: () => number;
  account?: () => string;
  busyMs?: number;
  evaluating?: (args: unknown, send: Send) => Promise<unknown>;
} & { [moment in 'typed' | 'balance' | 'tried' | 'unrouted' | 'clicked']?: Moment };

/**
 * Flow's tab from the prompt to the answer. Its page runs the watcher and answers the balance and a generation as Flow did
 * on 2026-12-12, and `onlyReads` decides what leaves until its route is taken away. `left` is how long the turn still has,
 * and `clicked` what Flow's page does on a click of its button. The other moments are those of the call before it. `busyMs` is
 * how long the page answers nothing right before the click.
 */
function flowTab({ left = () => 40_000, account = () => 'one@example.com', busyMs = 0, evaluating = async () => {}, ...moments }: FlowTabOptions = {}) {
  const sent: string[] = [];
  const media = '123e4567-e89b-12d3-a456-426614174002';
  const answers: Record<string, string> = {
    nzlxg: answer(['wrb.fr', 'nzlxg', '[845]']),
    Z9cAtf: answer(['wrb.fr', 'Z9cAtf', JSON.stringify([[[media, project]], []])]),
    jIps6: answer(['wrb.fr', 'jIps6', JSON.stringify([null, 842, [], [[media, project]]])]), // as for another video
  };
  let isRouted = true;
  let text = '';
  const window: any = {
    projectRequest: { url: 'https://flow.google.com/_/data/batchexecute?rpcids=Zzl0ze', headers: [], body: 'f.req=x' },
    fetch: async (...args: [Request]) => {
      const request = new Request(...args);
      const procedure = new URL(request.url).searchParams.get('rpcids')!;
      if (procedure === 'nzlxg') await moments.balance?.(person);
      let leaves = !isRouted;
      const route = { request: () => ({ method: () => request.method, url: () => request.url }), continue: async () => void (leaves = true), abort: async () => {} };
      if (isRouted) await onlyReads(route as never);
      if (!leaves) throw new TypeError('Failed to fetch');
      sent.push(procedure);
      return new Response(answers[procedure] ?? 'the answer');
    },
  };
  // As the page runs them: from their text, with only what the page has
  const scope = { window, location: { origin: 'https://flow.google.com' }, fetch: (...args: [Request]) => window.fetch(...args) };
  const run = (work: Function, ...args: unknown[]) => new Function(...Object.keys(scope), `return ${work}`)(...Object.values(scope))(...args);
  run(watchGenerations, ['nzlxg'], claim);
  const send: Send = (body = images(image()), procedure = 'Z9cAtf') => window.fetch(`https://flow.google.com/_/data/batchexecute?rpcids=${procedure}`, { method: 'POST', body });
  const person: Person = { send, reload: () => void delete window.flowGeneration, empty: () => void (text = '') };
  // The button that starts a generation is the one that the server finds by its role
  const button = { waitFor: async () => {}, click: async (options?: { trial?: boolean }) => void (await moments[options?.trial ? 'tried' : 'clicked']?.(person)) };
  const locator = {
    waitFor: async () => {},
    click: async () => {},
    getByRole: () => button,
    getByLabel: () => locator,
    evaluate: async (work: Function, args: unknown, { timeout = Infinity } = {}) => {
      if (!isRouted && timeout < busyMs) throw new Error(`Timeout ${timeout}ms exceeded.`);
      return run(work, { textContent: text, querySelectorAll: () => [] }, args);
    },
    evaluateAll: async () => [`Google Account: One (${account()})`],
  };
  const page = {
    evaluate: async (work: Function, args: unknown) => (await evaluating(args, send), run(work, structuredClone(args))), // the page gets a copy
    unroute: async (_: string, handler: unknown) => ((isRouted &&= handler !== onlyReads), void (await moments.unrouted?.(person))),
    keyboard: { press: async () => {}, insertText: async (more: string) => ((text += more), void (await moments.typed?.(person))) },
    isClosed: () => false,
    locator: () => locator,
  };
  let extended = 0;
  const tab = { page, labels: { composer: { generate: 'Gerar' } }, account: 'one@example.com', left, extend: () => void extended++ } as never;
  return { tab, page: page as never, window, sent, send, extended: () => extended, isRouted: () => isRouted, media };
}

const call: GenerateArgs = { project, prompt, type: 'image', model: 'Nano Banana 3', ratio: '1:1', resolution: '2k', count: 1, max_credits: 0, key: 'the order of events' };
// Flow's price list has for a model: its name in the request (0), the price by plan (4), and what it can be used with (8)
const quotedAt = (total: number): Quoted => {
  const { project, prompt, length, ...settings } = generation.asked;
  const use = Object.assign([], { 0: 'BELUGA', 4: [[1, [[null, total]]]], 8: [[[[1]]]] });
  return { quote: { total_credits: total, ...settings, length: null }, prices: { plan: 1, models: [Object.assign([], { 5: [['Nano Banana 3', [use]]] })] }, references: [], voices: [] };
};
/** Runs `start`, and gives its answer or error, what the caller was told about the record, and the record itself. */
async function startOn(tab: never, { max_credits = 0, total = 0, quoted = quotedAt(total), client = signal } = {}) {
  let noted: Generation | undefined;
  let hadRecord = false;
  const note = (record: Generation | undefined) => void ((noted = record), (hadRecord ||= !!record));
  const result: any = await start(cfg, { ...call, max_credits }, tab, quoted, client, note).catch((error: Error) => ({ error: error.message }));
  const record = readGeneration(cfg, call.key);
  if (record) dropGeneration(cfg, call.key);
  return { ...result, noted: noted?.state, record: record?.state, hadRecord } as { hadRecord: boolean; error?: string; state?: string; noted?: string; record?: string };
}

test('the prompt is there before the record, the record before the click, and the request of the click leaves', async () => {
  const events: string[] = [];
  const at = (name: string) => () => void events.push(`${name}: ${readGeneration(cfg, call.key) ? 'a record' : 'no record'}, routes ${tab.isRouted() ? 'on' : 'off'}`);
  const tab = flowTab({ typed: at('typed'), balance: at('balance'), tried: at('tried'), clicked: async ({ send }) => (at('clicked')(), void (await send())) });
  const { state, noted, record } = await startOn(tab.tab);
  assert.deepEqual([state, noted, record], ['submitted', 'submitted', 'submitted']);
  assert.deepEqual(events, [
    'typed: no record, routes on',
    'balance: no record, routes on',
    'tried: no record, routes on',
    'clicked: a record, routes off',
    'balance: a record, routes off', // after the click
  ]);
  assert.deepEqual(tab.sent, ['nzlxg', 'Z9cAtf', 'nzlxg']);
});

test('a page that is busy for some seconds before the click gets its click all the same', async () => {
  const { tab, sent } = flowTab({ busyMs: 4_000, clicked: async ({ send }) => void (await send()) });
  const { state, record } = await startOn(tab);
  assert.deepEqual([state, record, sent.includes('Z9cAtf')], ['submitted', 'submitted', true]);
});

test('a page that was busy for too long leaves no time for the click, so nothing is started and the key has no record', async () => {
  let time = 11_000;
  let clicks = 0;
  const { tab, sent } = flowTab({ left: () => time, unrouted: () => void (time = 6_000), clicked: () => clicks++ });
  const { error, noted, record, hadRecord } = await startOn(tab);
  assert.match(error!, /^Too little of the call's time was left to click and see Flow's answer\. Nothing was started, and the key can be used again$/);
  assert.deepEqual([clicks, hadRecord, noted, record, sent.includes('Z9cAtf')], [0, true, undefined, undefined, false]);
});

for (const moment of ['typed', 'balance', 'tried', 'unrouted'] as const)
  test(`a person's start is stopped and ends the call without a record (${moment})`, async () => {
    let clicks = 0;
    let person: Promise<unknown> | undefined;
    const start: Moment = ({ send }) => void (person ??= assert.rejects(send(), /before the server's click/));
    const { tab, sent, send } = flowTab({ [moment]: start, clicked: () => clicks++ });
    const { error, noted, record, hadRecord } = await startOn(tab);
    await person;
    assert.equal(hadRecord, moment === 'unrouted'); // only there it was written, and taken back
    assert.match(error!, /Z9cAtf before the server's click.*Nothing was started, and the key can be used again/);
    await assert.rejects(send()); // the page holds it back until it loads again
    assert.deepEqual([clicks, noted, record, sent.includes('Z9cAtf')], [0, undefined, undefined, false]);
  });

for (const moment of ['typed', 'balance', 'tried'] as const)
  test(`a person's start is stopped also after the page was loaded again, and ends the call without a record (${moment})`, async () => {
    let clicks = 0;
    let person: Promise<unknown> | undefined;
    const start: Moment = ({ send, reload }) => void (person ??= (reload(), assert.rejects(send(images(image([[['mine']]]))), /Failed to fetch/)));
    const { tab, sent, send, isRouted } = flowTab({ [moment]: start, clicked: () => clicks++ });
    const { error, noted, record, hadRecord } = await startOn(tab);
    await person;
    assert.equal(hadRecord, false);
    assert.match(error!, /loaded again during the call.*Nothing was started, and the key can be used again/);
    assert.deepEqual([clicks, noted, record, sent.includes('Z9cAtf'), isRouted()], [0, undefined, undefined, false, true]);
    // When the routes go, to load the page with the earlier settings, a request that comes late is stopped too
    await (tab as any).page.unroute('**/*', onlyReads);
    await assert.rejects(send(), /loaded again/);
  });

for (const moment of ['tried', 'unrouted'] as const)
  test(`a person's click whose start never came leaves nothing to click, and the key has no record (${moment})`, async () => {
    let clicks = 0;
    const { tab, sent, send } = flowTab({ [moment]: ({ empty }: Person) => empty(), clicked: () => clicks++ });
    const { error, noted, record } = await startOn(tab);
    assert.match(error!, /prompt box was emptied.*used the window.*Nothing was started, and the key can be used again/);
    await assert.rejects(send()); // it can still come, as Flow's page asks for a token first
    assert.deepEqual([clicks, noted, record, sent.includes('Z9cAtf')], [0, undefined, undefined, false]);
  });

test('when the page is loaded again after the routes are gone, a start can have left, so the record stays', async () => {
  const { tab } = flowTab({ unrouted: ({ reload }) => reload() });
  const { state, noted, record } = await startOn(tab);
  assert.deepEqual([state, noted, record], ['unknown', 'clicked', 'clicked']);
});

for (const [name, options, limits, problem] of [
  ['a price above max_credits', {}, { total: 1 }, /costs 1 credits, and max_credits is 0/],
  ['a price above the balance', {}, { total: 900, max_credits: 900 }, /costs 900 credits, and the account has 845/],
  ['another account in the window', { account: () => 'two@example.com' }, {}, /account changed during the call/],
  ['too little time for the click', { left: () => 9_000 }, {}, /Too little of the call's time/],
  ['a client that gave up', {}, { client: AbortSignal.abort() }, /^The call or the session ended before the click/],
  ['a part that cannot be typed', { typed: ({ empty }: Person) => (empty(), Promise.reject(new Error('no box'))) }, {}, /^no box\. Nothing was started/],
  ['a price list in another form', {}, { quoted: { ...quotedAt(0), prices: { plan: 1, models: [] } } }, /price list in a new way/],
  ["a person's click that emptied the box", { typed: ({ empty }: Person) => empty(), tried: () => assert.fail('went on') }, {}, /prompt box was emptied.*used the window.*typed before is gone/],
  ["a person's click after the prompt was typed", { balance: ({ empty }: Person) => empty(), tried: () => Promise.reject(new Error('disabled')) }, {}, /prompt box was emptied.*used the window.*can't be clicked/],
] as [string, FlowTabOptions, Parameters<typeof startOn>[1], RegExp][])
  test(`${name} starts nothing, and the key has no record`, async () => {
    let clicks = 0;
    const { tab, sent } = flowTab({ ...options, clicked: () => clicks++ });
    const { error, noted, record, hadRecord } = await startOn(tab, limits);
    assert.equal(hadRecord, false);
    assert.match(error!, problem);
    assert.deepEqual([clicks, noted, record, sent.includes('Z9cAtf')], [0, undefined, undefined, false]);
  });

// Flow's price list for an edit: two names, and the same table with each (see test/quote.test.ts)
const quotedEdit = (part = {}, rate = 24): Quoted => {
  const table = [[[3, 3, 4], [null, 3]], [[3, 10, 4], [null, 10]]];
  const use = (id: string, resolution: number) => Object.assign([], { 0: id, 4: [[3, [[null, 0]]]], 7: [[[[1, 6, 18, 19, 20]]]], 9: 5, 23: [[resolution]], 25: [table] });
  const item = (id: string, type: 'image' | 'video') => ({ id, type, title: 'cup', thumbnail: 'x' });
  return {
    quote: { total_credits: 3, type: 'video', model: 'Omni 1.2 Flash', ratio: '16:9', resolution: '360p', length: 3, count: 1, edit: true, video_start: 0, video_end: 3, ...part },
    prices: { plan: 3, models: [Object.assign([], { 4: [['Omni 1.2 Flash', [use('macaron_cookie_edit', 1), use('macaron_cookie_edit_360p', 4)]]] })] },
    references: [item(id, 'image'), { ...item(own, 'video'), rate }, item(project, 'image')],
    voices: [],
  };
};
const editCall: GenerateArgs = { ...call, type: 'video', model: 'Omni 1.2 Flash', ratio: '16:9', resolution: '360p', references: [id, own, project], max_credits: 3, key: 'an edit' };
const startEdit = (tab: never, args: Partial<GenerateArgs> = {}, quoted = quotedEdit()) => start(cfg, { ...editCall, ...args }, tab, quoted, signal, () => {});

test('an edit needs no length, and only the request with its video, seconds and pictures leaves', async () => {
  const { tab, sent } = flowTab({ clicked: ({ send }) => void send(edits(twoPictures), 'jIps6') });
  const { state, credits_before } = await startEdit(tab);
  assert.deepEqual([state, credits_before, sent], ['submitted', 845, ['nzlxg', 'jIps6', 'nzlxg']]);
  assert.deepEqual(readGeneration(cfg, 'an edit')!.asked, { project, prompt, type: 'video', model: 'Omni 1.2 Flash', ratio: '16:9', resolution: '360p', length: null, count: 1, references: [id, own, project] });
  dropGeneration(cfg, 'an edit');
  // The same model and the same quote, with 10 s in the request
  const longer = flowTab({ clicked: ({ send }) => void send(edits(twoPictures.with(0, cutOf(0, 240, [], [10]))), 'jIps6').catch(() => {}) });
  await assert.rejects(startEdit(longer.tab), /0 to 10 s of the video, not 0 to 3.*Nothing was started, and the key can be used again/);
  assert.deepEqual([longer.sent.includes('jIps6'), readGeneration(cfg, 'an edit')], [false, null]);
  // The seconds and the rate of the request are checked against those of the quote and of the project
  const part = { video_start: 5.5, video_end: 8.75 };
  const asQuoted = flowTab({ clicked: ({ send }) => void send(edits(twoPictures.with(0, cutOf(132, 210, [5, 500000000], [8, 750000000]))), 'jIps6') });
  assert.equal((await startEdit(asQuoted.tab, {}, quotedEdit(part))).state, 'submitted');
  dropGeneration(cfg, 'an edit');
  const uploaded = flowTab({ clicked: ({ send }) => void send(edits(twoPictures.with(0, cutOf(165, 263, [5, 500000000], [8, 766666667]))), 'jIps6') });
  assert.equal((await startEdit(uploaded.tab, {}, quotedEdit(part, 30))).state, 'submitted');
  dropGeneration(cfg, 'an edit');
  // With seconds in the call, the request is compared with those, and not with where the handles stood
  const cut = { video_start: 5.5, video_end: 8.5 };
  const another = flowTab({ clicked: ({ send }) => void send(edits(twoPictures.with(0, cutOf(134, 206, [5, 583333333], [8, 583333333]))), 'jIps6').catch(() => {}) });
  await assert.rejects(startEdit(another.tab, cut, quotedEdit({ video_start: 5.58, video_end: 8.58 })), /5\.583333333 to 8\.583333333 s of the video, not 5\.5 to 8\.5/);
  const laterEnd = flowTab({ clicked: ({ send }) => void send(edits(twoPictures.with(0, cutOf(132, 206, [5, 500000000], [8, 583333333]))), 'jIps6').catch(() => {}) });
  await assert.rejects(startEdit(laterEnd.tab, cut, quotedEdit({ video_start: 5.5, video_end: 8.54 })), /5\.5 to 8\.583333333 s of the video, not 5\.5 to 8\.5/);
  const right = flowTab({ clicked: ({ send }) => void send(edits(twoPictures.with(0, cutOf(132, 204, [5, 500000000], [8, 500000000]))), 'jIps6') });
  assert.equal((await startEdit(right.tab, cut, quotedEdit(cut))).state, 'submitted');
  const { asked: kept } = readGeneration(cfg, 'an edit')!;
  assert.deepEqual([kept.video_start, kept.video_end], [5.5, 8.5]);
  dropGeneration(cfg, 'an edit');
  await assert.rejects(startEdit(flowTab().tab, { resolution: undefined }), /Give the resolution too: Flow shows 360p/);
  await assert.rejects(startEdit(flowTab().tab, { max_credits: 2 }), /costs 3 credits, and max_credits is 2/);
  // Only an edit has the length of its video
  await assert.rejects(startEdit(flowTab().tab, {}, quotedEdit({ edit: undefined })), /Give the length too: Flow shows 3/);
  assert.equal(readGeneration(cfg, 'an edit'), null);
});

test('only the request with the voices that were asked for leaves', async () => {
  const quoted = { ...quotedEdit(), voices: [charon, aoede] };
  const args = { voices: ['Charon', 'aoede'] };
  const right = flowTab({ clicked: ({ send }) => void send(edits(withVoices), 'jIps6') });
  assert.equal((await startEdit(right.tab, args, quoted)).state, 'submitted');
  assert.deepEqual(readGeneration(cfg, 'an edit')!.asked.voices, ['Charon', 'aoede']); // as they were given
  dropGeneration(cfg, 'an edit');
  for (const voices of [null, asSent(['charon']), asSent(['aoede', 'charon'])]) {
    const wrong = flowTab({ clicked: ({ send }) => void send(edits(withVoices.with(9, voices)), 'jIps6').catch(() => {}) });
    await assert.rejects(startEdit(wrong.tab, args, quoted), /the voices .*which are not those.*Nothing was started, and the key can be used again/);
    assert.deepEqual([wrong.sent.includes('jIps6'), readGeneration(cfg, 'an edit')], [false, null]);
  }
  // Also when the composer had other voices than the call, and Flow sends just those
  for (const voices of [[], [charon], [charon, kore], [aoede, charon]]) {
    const wrong = flowTab({ clicked: ({ send }) => void send(edits(withVoices.with(9, voices.length ? asSent(voices.map(({ id }) => id)) : null)), 'jIps6').catch(() => {}) });
    await assert.rejects(startEdit(wrong.tab, args, { ...quotedEdit(), voices }), /the voices .*which are not those/);
    assert.deepEqual([wrong.sent.includes('jIps6'), readGeneration(cfg, 'an edit')], [false, null]);
  }
});

test('only a model at the price of the quote gets out', () => {
  const quoted = quotedAt(2);
  const uses = (quoted.prices.models as any)[0][5][0][1];
  uses.push(Object.assign([], { 0: 'DEARER', 4: [[1, [[null, 5]]]], 8: [[[[1]]]] }));
  assert.deepEqual(armedFor(id, { ...generation.asked, length: null }, partsOf(prompt, 0), quoted).models, ['BELUGA']);
});

test('the page gets the mentions, and the pictures and voices in the order of their last pointer', () => {
  const asked = { ...editCall, resolution: '360p', length: null, voices: ['Charon', 'aoede'], prompt: '{{3}}{{Aoede}}{{1}}{{Charon}}' };
  const armed = armedFor(id, asked, partsOf(asked.prompt, 3, asked.voices), { ...quotedEdit(), voices: [charon, aoede] });
  assert.deepEqual([armed.voices, armed.references, armed.video?.id], [['aoede', 'charon'], [project, id], own]);
  assert.deepEqual(armed.prompt, [[null, [[project, 'cup']]], said(aoede), [null, [[id, 'cup']]], said(charon)]);
});

test("a person's click is seen by what is gone from the prompt box, also when only voices were mentioned", async () => {
  const look = (box: { text: string; mentions: number }, text: string) => {
    const element = { textContent: box.text, querySelectorAll: (selector: string) => (assert.equal(selector, '[data-mention-id]'), Array(box.mentions)) };
    const page = { locator: () => ({ evaluate: async (work: Function, args: unknown) => new Function(`return ${work}`)()(element, structuredClone(args)) }) };
    return isEmptied(page as never, partsOf(text, 2, ['Charon', 'Aoede']));
  };
  for (const [text, mentions] of [['{{Charon}}', 1], ['{{Charon}}{{Aoede}}', 2], ['{{1}}{{Charon}}{{Charon}}', 3], ['{{1}}', 1]] as const) {
    assert.equal(await look({ text: 'Charon', mentions }, text), false, text);
    assert.equal(await look({ text: 'Charon', mentions: mentions - 1 }, text), true, text);
    assert.equal(await look({ text: '', mentions: 0 }, text), true, text);
  }
  assert.equal(await look({ text: '', mentions: 0 }, ' \n'), false); // nothing that could be seen was typed
  assert.equal(await look({ text: 'x', mentions: 0 }, 'x'), false);
  assert.equal(await look({ text: '', mentions: 0 }, 'x'), true);
});

const armed = { ...anImage, state: 'held' as const };
/** As `start` leaves the page for `click`: held, with the prompt in the box. */
const ready = async (page: never) => (await hold(page), await (page as any).keyboard.insertText(prompt));
test('a page that was loaded again is not armed, and gets no click', async () => {
  let clicks = 0;
  const { tab, window } = flowTab({ clicked: () => clicks++ });
  const outcome = await click(tab, armed, signal);
  assert.equal(outcome.state, 'stopped');
  assert.deepEqual([clicks, window.flowGeneration.state], [0, 'stopped']);
});

test('a call that ended before the click starts nothing', async () => {
  let clicks = 0;
  const { tab, page, window } = flowTab({ clicked: () => clicks++ });
  await ready(page);
  assert.deepEqual(await click(tab, armed, AbortSignal.abort()), { state: 'stopped', reason: 'The call or the session ended before the click' });
  assert.deepEqual([clicks, window.flowGeneration.state], [0, 'stopped']);
});

const NO_REQUEST = "The server saw no request of Flow's page after the click";

/** Runs `click` on a clock that the test moves on by 100 ms at a time. Gives its outcome and how long it took. */
async function clickOn(t: TestContext, tab: never, signal = new AbortController().signal) {
  await ready((tab as { page: never }).page);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  let outcome: any;
  void click(tab, armed, signal).then((settled) => (outcome = settled));
  while (!outcome) {
    await new Promise(setImmediate);
    t.mock.timers.tick(100);
  }
  return { outcome, took: Date.now() };
}

test("a click whose request Flow answers is submitted, and the steps after it get the turn's whole time again", async (t) => {
  const { tab, media, extended } = flowTab({ clicked: ({ send }) => void send() });
  const { outcome, took } = await clickOn(t, tab);
  assert.deepEqual(outcome, { state: 'submitted', media_ids: [media] });
  assert.ok(took < 1_000, `took ${took} ms`);
  assert.equal(extended(), 1);
});

test('when no request leaves the page after the click, none can leave after the server gives up', async (t) => {
  const { tab, window, sent, send, extended } = flowTab();
  const { outcome, took } = await clickOn(t, tab);
  // Flow may have sent it in another way, so the key stays used
  assert.deepEqual(outcome, { state: 'clicked', reason: NO_REQUEST });
  assert.ok(took >= 18_000 && took < 19_000, `took ${took} ms`);
  await assert.rejects(send());
  assert.deepEqual(sent, []);
  assert.equal(window.flowGeneration.state, 'stopped');
  assert.equal(extended(), 1);
});

test('a request that leaves just as the server gives up is what the click did', async (t) => {
  const evaluating = async (args: unknown, send: Send) => {
    if (args !== NO_REQUEST) return;
    await send();
    await new Promise(setImmediate); // Flow's answer comes in
  };
  const { tab, media } = flowTab({ evaluating });
  assert.deepEqual((await clickOn(t, tab)).outcome, { state: 'submitted', media_ids: [media] });
});

test('the wait for Flow\'s answer ends before the time limit of the call closes the browser', async (t) => {
  const { tab, window, extended } = flowTab({ left: () => 12_000 - Date.now() });
  const { outcome, took } = await clickOn(t, tab);
  assert.deepEqual(outcome, { state: 'clicked', reason: NO_REQUEST });
  assert.ok(12_000 - took >= 1_500, `took ${took} ms of the 12 s that were left`);
  assert.equal(window.flowGeneration.state, 'stopped');
  assert.equal(extended(), 1);
});

test('with too little time left to see what a click does, or after the client gave up, the last checks give an error', async () => {
  let clicks = 0;
  const { tab, page } = flowTab({ clicked: () => clicks++ });
  await hold(page);
  await requireClickable(tab, signal);
  await assert.rejects(requireClickable(tab, AbortSignal.abort()), /ended before the click/);
  await assert.rejects(requireClickable(flowTab({ left: () => 9_000, clicked: () => clicks++ }).tab, signal), /Too little of the call's time/);
  assert.equal(clicks, 0);
});

test('an abort after the click does not drop the key', async (t) => {
  const client = new AbortController();
  const { tab, window } = flowTab({ clicked: () => client.abort() });
  const { outcome } = await clickOn(t, tab, client.signal);
  assert.deepEqual(outcome, { state: 'clicked', reason: NO_REQUEST });
  assert.equal(window.flowGeneration.state, 'stopped');
});

test('a refusal from claim just as the wait ends keeps its own reason', async (t) => {
  const evaluating = async (args: unknown, send: Send) => {
    if (args !== NO_REQUEST) return;
    await send(images(image([[['wrong prompt']]]))).catch(() => {});
  };
  const { tab } = flowTab({ evaluating });
  const { outcome } = await clickOn(t, tab);
  assert.equal(outcome.state, 'stopped');
  assert.match(outcome.reason, /another prompt/);
});
