import { join } from "node:path";

/** What `fast.ts` takes for the battery. */
export const powerFile = (home: string): string => join(home, "power.json");
