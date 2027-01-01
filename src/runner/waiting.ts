import type { Place } from "../service/turn.ts";
import { reasonInWords, startInWords } from "../words.ts";

/**
 * Says where a run stands in the queue, and again only when its place changes: agents pay for every line. A service
 * that has just begun doesn't know yet what a run will wait for, so what comes after that is said too.
 */
export function makeWaitingLines(say: (line: string) => void, now = Date.now): (place: Place) => void {
  let said: number | "beginning" | null = null;
  return ({ id, place, reasons, expectedStart }) => {
    const isBeginning = reasons[0]?.type === "beginning";
    if (isBeginning ? said !== null : said === place) return;
    said = isBeginning ? "beginning" : place;
    const why = reasons.map(reasonInWords).join(", and ");
    say(`run ${id} waits at place ${place}: ${why}. Expected start: ${startInWords(expectedStart, now())}`);
  };
}
