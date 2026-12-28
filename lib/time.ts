// A <input type="datetime-local"> knows no time zone. The address and the server only take exact moments,
// so the browser changes one into the other here and nothing else has to guess.

const INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/;

/** An exact moment in the years that the boxes on Events take, or undefined. A time without a zone could be anyone's, so it isn't one. */
export function readInstant(text: unknown): string | undefined {
  if (typeof text !== 'string' || !INSTANT.test(text)) return undefined;
  // JavaScript reads 31 February as 3 March.
  const day = new Date(`${text.slice(0, 10)}T00:00Z`);
  const time = Date.parse(text);
  if (Number.isNaN(time) || Number.isNaN(day.getTime()) || day.getUTCDate() !== Number(text.slice(8, 10))) return undefined;
  const instant = new Date(time).toISOString();
  return /^2\d{3}-/.test(instant) ? instant : undefined;
}

/** What she picked, in this browser's time zone, as an exact moment. */
export const fromInput = (picked: string): string => new Date(picked).toISOString();

/** The other way round. Empty if the address holds something that isn't a moment. */
export function toInput(instant: string): string {
  const read = readInstant(instant);
  if (!read) return '';
  const time = new Date(read);
  const two = (value: number) => String(value).padStart(2, '0');
  const year = String(time.getFullYear()).padStart(4, '0');
  return `${year}-${two(time.getMonth() + 1)}-${two(time.getDate())}T${two(time.getHours())}:${two(time.getMinutes())}`;
}
