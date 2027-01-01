import { join } from "node:path";

/** Where the processes of `child.ts` write down who they are. */
export const childrenFolder = (home: string) => join(home, "children");
