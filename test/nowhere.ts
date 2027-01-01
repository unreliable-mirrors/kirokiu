// Comes before all tests, and what they start gets it too. A test that forgets to give its own folders gets these, in
// which nothing can ever be made, as what should be the folder around them is a file.

import { join } from "node:path";

const nowhere = join(import.meta.path, "a test has to give its own folder");
process.env.CLAUDE_CONFIG_DIR = nowhere;
process.env.KIROKIU_HOME = nowhere;
