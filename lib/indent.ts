/**
 * Lays JSON out over several lines and changes nothing else. `JSON.stringify(JSON.parse(text), null, 2)`
 * would round order ids above 2^53 and turn 1.00 into 1. Text that isn't JSON comes back as it is.
 */
export function indentJson(text: string): string {
  try {
    JSON.parse(text);
  } catch {
    return text;
  }
  const out: string[] = [];
  let depth = 0;
  let opened = false; // The last token was an opening bracket, so its line isn't started yet.
  const line = () => out.push('\n', '  '.repeat(depth));
  // Strings whole, then brackets and separators, then numbers, true, false and null.
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g)) {
    const closes = token === '}' || token === ']';
    if (closes) depth -= 1;
    if (opened !== closes) line();
    opened = token === '{' || token === '[';
    if (opened) depth += 1;
    out.push(token === ':' ? ': ' : token);
    if (token === ',') line();
  }
  return out.join('');
}
