// The prompt of a generation, and its pointers: {{1}} is the first item of `references`, and {{Charon}} a voice of `voices`.
// Flow gets a mention of it there, as when a person types @ and picks it.
import type { Quoted } from './quote.ts';

/** What a pointer can mean. These are the names of the lists in a call, and of those with Flow's items in `Quoted`. */
type Kind = 'references' | 'voices';
/** A piece of text, or a mention: the list that has what is mentioned, and its place there, from 0. */
export type Part = { kind: 'text'; text: string } | { kind: Kind; at: number };

/** A voice has one name, whatever its case. Flow writes it with a capital, and its id without. */
export const voiceId = (name: string): string => name.toLowerCase();

/**
 * The parts of a prompt. `{{` always begins a pointer, so that a typing mistake or a forgotten reference is an error and
 * never paid for. `}}` without it is text: JSON without spaces ends that way, and an agent can write a prompt as JSON.
 */
export function partsOf(prompt: string, references: number, voices: string[] = []): Part[] {
  const wrong = (text: string, what: string) =>
    new Error(
      `The prompt has ${text}, ${what}. Double braces are only for pointers: {{1}} is the first of references, {{2}} the second, ` +
        'and {{Charon}} the voice of that name in voices. Nothing was started',
    );
  return prompt
    .split(/\{\{([^]*?)\}\}/) // each second one is what stands between the braces
    .map((part, i): Part => {
      if (i % 2 === 0) {
        const open = part.indexOf('{{');
        if (open >= 0) throw wrong(JSON.stringify(part.slice(open, open + 40)), 'which begins a pointer without }} at its end');
        return { kind: 'text', text: part };
      }
      const pointer = `{{${part.slice(0, 40)}}}`;
      if (!/^[1-9][0-9]*$/.test(part)) {
        const at = voices.findIndex((name) => voiceId(name) === voiceId(part));
        if (at < 0) throw wrong(pointer, 'which is not the number of a reference and not in voices. If it is a voice, add its name to voices, and write it without spaces');
        return { kind: 'voices', at };
      }
      if (Number(part) > references) throw wrong(pointer, references ? `and references has ${references} item${references > 1 ? 's' : ''}` : 'and there are no references');
      return { kind: 'references', at: Number(part) - 1 };
    })
    .filter((part) => part.kind !== 'text' || part.text !== '');
}

/** Where the prompt points at this item last, or -1. */
const lastPointer = (parts: Part[], kind: Kind, at: number) => parts.findLastIndex((part) => part.kind === kind && part.at === at);

/** Those of a list that the prompt points at. */
export const mentionedIn = (parts: Part[], kind: Kind, ids: string[] = []): string[] => ids.filter((_, i) => lastPointer(parts, kind, i) >= 0);

/**
 * Flow moves a picture to the end of its list with each mention, and a voice to the end of the voices. So first come those
 * without a pointer, then the others by their last one.
 */
export const orderOf = (ids: string[], parts: Part[], kind: Kind): string[] =>
  ids
    .map((id, i) => ({ id, last: lastPointer(parts, kind, i) }))
    .sort((a, b) => a.last - b.last)
    .map(({ id }) => id);

/** A part as Flow's request has it: a text, or a mention with the id and the title, of a picture or of a voice. */
export type FlowPart = [string] | [null, [[string, string]] | [null, [string, string]]];

export const inFlow = (parts: Part[], lists: Pick<Quoted, Kind>): FlowPart[] =>
  parts.map((part) => {
    if (part.kind === 'text') return [part.text];
    const { id, type, title } = lists[part.kind][part.at];
    return [null, type === 'voice' ? [null, [id, title]] : [[id, title]]];
  });
