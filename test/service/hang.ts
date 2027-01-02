import { join } from "node:path";

/** While this is there, the service of `main.ts` does nothing at all. */
export const hangFile = (home: string) => join(home, "hang");
/** It is there once that has begun. */
export const hangsFile = (home: string) => join(home, "hangs");
