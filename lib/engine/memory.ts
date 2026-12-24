import { LARGE_EVENT_BYTES, LARGE_PRACTICE_BYTES_IN_FLIGHT, PRACTICE_BYTES_IN_FLIGHT } from './policy';

/** Keeps count of the practice events one worker is holding, so that strangers can't use up its memory. */
export class PracticeMemory {
  private used = 0;

  /** Makes room for an event, or says there is none. */
  take(size: number): boolean {
    const most = size > LARGE_EVENT_BYTES ? LARGE_PRACTICE_BYTES_IN_FLIGHT : PRACTICE_BYTES_IN_FLIGHT;
    if (this.used + size > most) return false;
    this.used += size;
    return true;
  }

  give(size: number) {
    this.used -= size;
  }
}
