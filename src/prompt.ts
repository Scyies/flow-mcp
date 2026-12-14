// The prompt of a generation, and its pointers: {{1}} is the first item of `references`. Flow gets a mention of it there,
// as when a person types @ and picks it.
import type { Item } from './quote.ts';

/** A piece of text, or a mention: the list that has what is mentioned, and its place there, from 0. */
export type Part = { kind: 'text'; text: string } | { kind: 'references'; at: number };

/**
 * The parts of a prompt. `{{` always begins a pointer, so that a typing mistake or a forgotten reference is an error and
 * never paid for. `}}` without it is text: JSON without spaces ends that way, and an agent can write a prompt as JSON.
 */
export function partsOf(prompt: string, references: number): Part[] {
  const wrong = (text: string, what: string) =>
    new Error(`The prompt has ${text}, ${what}. Double braces are only for pointers: {{1}} is the first of references, {{2}} the second. Nothing was started`);
  return prompt
    .split(/\{\{([^]*?)\}\}/) // each second one is what stands between the braces
    .map((part, i): Part => {
      if (i % 2 === 0) {
        const open = part.indexOf('{{');
        if (open >= 0) throw wrong(JSON.stringify(part.slice(open, open + 40)), 'which begins a pointer without }} at its end');
        return { kind: 'text', text: part };
      }
      const pointer = `{{${part.slice(0, 40)}}}`;
      if (!/^[1-9][0-9]*$/.test(part)) throw wrong(pointer, 'which is no pointer');
      if (Number(part) > references) throw wrong(pointer, references ? `and references has ${references} item${references > 1 ? 's' : ''}` : 'and there are no references');
      return { kind: 'references', at: Number(part) - 1 };
    })
    .filter((part) => part.kind !== 'text' || part.text !== '');
}

/** Flow moves a picture to the end of its list with each mention. So first come those without a pointer, then the others by their last one. */
export const orderOf = (references: string[], parts: Part[]): string[] =>
  references
    .map((id, i) => ({ id, last: parts.findLastIndex((part) => part.kind === 'references' && part.at === i) }))
    .sort((a, b) => a.last - b.last)
    .map(({ id }) => id);

/** A part as Flow's request has it: a text, or a mention of a picture with its media id and title. */
export type FlowPart = [string] | [null, [[string, string]]];

export const inFlow = (parts: Part[], lists: { references: Item[] }): FlowPart[] =>
  parts.map((part) => {
    if (part.kind === 'text') return [part.text];
    const { id, title } = lists[part.kind][part.at];
    return [null, [[id, title]]];
  });
