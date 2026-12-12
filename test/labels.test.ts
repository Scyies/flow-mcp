// Numbers and dates as Flow writes them in each language. The texts are Flow's own: from its page and its code, 2026-12-12.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { labelsFor } from '../src/labels.ts';

const labels = (language: string, asked: string | null = null) => labelsFor({ evaluate: async () => language } as never, asked);
const pt = await labels('pt');
const en = await labels('en');

for (const [{ credits, topUpCredits, parseNumber }, text, expected] of [
  [pt, '845 créditos do Google Flow', 845],
  [pt, '1 crédito do Google Flow', 1],
  [pt, '12.450 créditos do Google Flow', 12450],
  [en, '845 Google Flow credits', 845],
  [en, '1 Google Flow credit', 1],
  [en, '1,234,567 Google Flow credits', 1234567],
  [pt, 'x\n1.200 créditos de IA\ny', 1200],
  [en, 'x\n1,200 AI credits\ny', 1200],
  [pt, '1,200 créditos do Google Flow', null], // the other language's way of writing
  [en, '1.200 Google Flow credits', null],
  [en, '1.200 AI credits', null],
] as const)
  test(`reads ${JSON.stringify(text)} as ${expected}`, () => {
    const digits = (text.match(credits) ?? text.match(topUpCredits))?.[1];
    assert.equal(digits === undefined ? null : parseNumber(digits), expected);
  });

for (const [{ creditsReset, parseDayAndTime }, text, expected] of [
  [pt, 'Redefinição do limite de uso: 6 de jan., 08:36', [0, 6, 8, 36]],
  [pt, 'Redefinição do limite de uso: 31 de dez., 23:05', [11, 31, 23, 5]],
  [en, 'Resets Jan 6 at 8:36 AM', [0, 6, 8, 36]],
  [en, 'Resets Sep 30 at 8:36\u202fPM', [8, 30, 20, 36]],
  [en, 'Resets May 1 at 12:05 AM', [4, 1, 0, 5]],
  [en, 'Resets May 1 at 12:05 PM', [4, 1, 12, 5]],
  [pt, 'Os créditos são atualizados diariamente neste horário: 10:52', [undefined, undefined, 10, 52]], // a free account
  [en, 'Credits refresh daily at 10:52 AM', [undefined, undefined, 10, 52]],
  [en, 'Credits refresh daily at 12:05 AM', [undefined, undefined, 0, 5]],
  [pt, 'Redefinição do limite de uso: 6 de jen., 08:36', null],
  [en, 'Resets Mai 1 at 12:05 PM', null],
  [en, 'Resets Jan 6 at 20:36', null],
] as const)
  test(`reads ${JSON.stringify(text)}`, () => {
    const moment = parseDayAndTime(text.match(creditsReset)![1]);
    assert.deepEqual(moment && [moment.date?.month, moment.date?.day, moment.hour, moment.minute], expected);
  });

test('a language that the server does not know is an error that names the setting', async () => {
  await assert.rejects(labels('es'), /"es".*pt, en.*Set FLOW_MCP_UI_LANG/);
  await assert.rejects(labels('es', 'en'), /FLOW_MCP_UI_LANG is en, but Flow did not follow it/);
});
