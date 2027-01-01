// Makes what a command printed into text to read: without colours, and without what would move a cursor or turn around
// the order of letters. It comes in pieces, which may be cut anywhere.

/** Colours and other orders to a terminal, and titles and links for its window. */
const orders = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[PX^_][^\x1b]*\x1b\\|[ -/]*[0-Z\\^-~])/g;
/** The beginning of one at the end of a piece, or a line that goes back to its beginning, maybe only to end there. */
const unfinished = /(?:\x1b(?:\[[0-?]*[ -/]*|[\]PX^_][^\x07\x1b]*\x1b?|[ -/]*)?|\r)$/;
const longestOrder = 4_096;
/** All but tab and the end of a line. And what turns letters around, or can't be seen. */
const invisible = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

export class OutputText {
  #rest = "";

  add(piece: string): string {
    const text = this.#rest + piece;
    const at = text.search(unfinished);
    this.#rest = at >= 0 && text.length - at <= longestOrder ? text.slice(at) : "";
    const whole = this.#rest ? text.slice(0, at) : text;
    // A progress bar writes over its line again and again. Here each time is a line of its own.
    return whole.replace(orders, "").replace(/\r\n?/g, "\n").replace(invisible, "");
  }
}
