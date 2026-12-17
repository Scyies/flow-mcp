import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelsIn } from '../src/models.ts';
import type { Prices } from '../src/quote.ts';

// An entry of Flow's price list (HTrJv), as in test/quote.test.ts
const use = (id: string, credits: number, { video = null as unknown, image = null as unknown, most = null as number | null, length = null as number | null, resolution = null as unknown, voices = null as unknown } = {}) =>
  Object.assign(Array(24).fill(null), { 0: id, 4: [[2, [[null, credits]]]], 7: video, 8: image, 9: most, 16: length, 21: voices, 23: resolution });
const needs = (...lists: number[][]) => [lists.map((list) => [list])];

// Shaped as the real list of 2026-12-16 for plan 2: Omni has no last frame over 10 s, Veo is only 8 s, upsamplers take no prompt
const prices: Prices = {
  plan: 2,
  models: [[null, null, null, [], [
    ['Omni 1.2 Flash', [
      use('t2v_5s', 15, { video: needs([1]), length: 5, resolution: [[1]] }),
      use('t2v_15s_360p', 20, { video: needs([1]), length: 15, resolution: [[4]] }),
      use('i2v_15s', 60, { video: needs([1, 5]), length: 15, resolution: [[1]] }),
      use('i2v_fl_5s', 15, { video: needs([1, 5, 7]), length: 5, resolution: [[1]] }),
      use('r2v_5s', 15, { video: needs([1, 6], [1, 6, 18, 19], [1, 6, 18]), most: 10, voices: [5], length: 5, resolution: [[1]] }),
    ]],
    ['Veo 3.1 - Lite', [
      use('veo_lite', 10, { video: needs([1]), length: 8, resolution: [[1]] }),
      use('veo_interpolation', 10, { video: needs([1, 5, 7]), length: 8, resolution: [[1]] }),
    ]],
    ['Veo 3.1 - Lite [Lower Priority]', [Object.assign(use('low', 0, { video: needs([1]), length: 8, resolution: [[1]] }), { 4: [[1, [[null, 5]]]] })]],
    ['Veo 3.1 - Upsampler 1080P', [use('up', 0, { video: needs([15]), length: 60, resolution: [[2]] })]],
  ], [
    ['🍌 Nano Banana 3', [use('nb3', 0, { image: needs([1]) }), use('nb3_refs', 0, { image: needs([1, 3]), most: 14 })]],
  ]]],
};

test('lists each model of the plan with what it takes and the credits of one output', () => {
  assert.deepEqual(modelsIn(prices), [
    {
      type: 'video',
      model: 'Omni 1.2 Flash',
      modes: {
        prompt: { credits: { '720p': { '5s': 15 }, '360p': { '15s': 20 } } },
        start_frame: { credits: { '720p': { '15s': 60 } } },
        'start_frame+end_frame': { credits: { '720p': { '5s': 15 } } },
        references: { credits: { '720p': { '5s': 15 } }, most_references: 10, most_voices: 5 },
      },
    },
    {
      type: 'video',
      model: 'Veo 3.1 - Lite',
      modes: { prompt: { credits: { '720p': { '8s': 10 } } }, 'start_frame+end_frame': { credits: { '720p': { '8s': 10 } } } },
    },
    { type: 'image', model: 'Nano Banana 3', modes: { prompt: { credits: 0 }, references: { credits: 0, most_references: 14 } } },
  ]);
});

test('a price list in a new shape is an error, never an empty list', () => {
  assert.throws(() => modelsIn({ plan: 2, models: [[null, null, null, [], null, []]] }), /new way.*src\/models.ts/);
});
