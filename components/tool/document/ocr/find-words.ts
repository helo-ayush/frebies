import type { PageLine, PageResult } from "./model";

/** A found word or phrase: its line, and where along it the match starts and ends. */
export type Match = { page: number; line: PageLine; from: number; to: number };

const plain = (text: string) => text.normalize("NFKC").toLocaleLowerCase();

/** Every place the words appear, page by page. */
export function findWords(results: ReadonlyMap<number, PageResult>, query: string): Match[] {
  const wanted = plain(query.trim().replace(/\s+/g, " "));
  if (!wanted) return [];
  const matches: Match[] = [];
  for (const [page, { lines }] of [...results].sort((a, b) => a[0] - b[0])) {
    for (const line of lines) {
      const starts: number[] = [];
      let text = "";
      for (const word of line.words) {
        if (text) text += " ";
        starts.push(text.length);
        text += plain(word.text);
      }
      /** Distance along the line of a letter position. */
      const at = (position: number) => {
        let index = starts.length - 1;
        while (index > 0 && starts[index] > position) index -= 1;
        const word = line.words[index];
        const length = Math.max(1, plain(word.text).length);
        return word.from + (word.to - word.from) * Math.min(1, (position - starts[index]) / length);
      };
      for (let found = text.indexOf(wanted); found >= 0; found = text.indexOf(wanted, found + wanted.length)) {
        matches.push({ page, line, from: at(found), to: at(found + wanted.length) });
      }
    }
  }
  return matches;
}
