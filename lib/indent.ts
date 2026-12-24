/** Enough for any real payload. Deeper than this, the indentation would outgrow the text. */
const DEEPEST = 50;

/**
 * Lays JSON out over several lines and changes nothing else. `JSON.stringify(JSON.parse(text), null, 2)`
 * would round order ids above 2^53 and turn 1.00 into 1. Text that isn't JSON comes back as it is.
 * Stops at `limit` characters, and says if there was more.
 */
export function indentJson(text: string, limit: number): { text: string; cut: boolean } {
  const upToLimit = (all: string) => ({ text: all.slice(0, limit), cut: all.length > limit });
  try {
    JSON.parse(text);
  } catch {
    return upToLimit(text);
  }
  const out: string[] = [];
  let length = 0;
  let depth = 0;
  let opened = false; // The last token was an opening bracket, so its line isn't started yet.
  const add = (piece: string) => {
    out.push(piece);
    length += piece.length;
  };
  const line = () => add(`\n${'  '.repeat(Math.min(depth, DEEPEST))}`);
  // Strings whole, then brackets and separators, then numbers, true, false and null.
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g)) {
    const closes = token === '}' || token === ']';
    if (closes) depth -= 1;
    if (opened !== closes) line();
    opened = token === '{' || token === '[';
    if (opened) depth += 1;
    add(token === ':' ? ': ' : token);
    if (token === ',') line();
    if (length > limit) break;
  }
  return upToLimit(out.join(''));
}
