import { defineCommand } from "../command.ts";
import { exitCodes } from "../errors.ts";
import { examine } from "../setup/doctor.ts";
import { usualPlaces } from "../setup/places.ts";

const signs = { right: "ok   ", note: "note ", wrong: "WRONG" };

export default defineCommand({
  name: "doctor",
  summary: "says what is wrong, and how to repair it",
  details: "It changes nothing. It ends with 0 if all is well, and with 1 if something has to be repaired.",
  async run() {
    const findings = await examine(usualPlaces(), process.cwd());
    for (const { state, what, repair } of findings) console.log(`${signs[state]}  ${what}.${repair ? `\n       What to do: ${repair}.` : ""}`);
    const count = findings.filter(({ state }) => state === "wrong").length;
    console.log(count === 0 ? "\nAll is well." : `\n${count === 1 ? "1 thing has" : `${count} things have`} to be repaired.`);
    return count === 0 ? 0 : exitCodes.failed;
  },
});
