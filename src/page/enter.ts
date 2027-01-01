// The browser has just been let in. This keeps the key, and leaves for the dashboard without a trace of the ticket in
// the address or behind the back button.

import { keepKey } from "./connection.ts";

keepKey(document.querySelector<HTMLMetaElement>('meta[name="kirokiu-key"]')!.content);
location.replace("/");
