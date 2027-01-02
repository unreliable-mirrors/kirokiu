// The calls to Windows that Bun has no function for. Opened only when one is needed.

import { dlopen } from "bun:ffi";

// Handles are numbers here, as -1 (this process) doesn't fit in a pointer.
const open = () =>
  dlopen("kernel32.dll", {
    OpenProcess: { args: ["u32", "i32", "u32"], returns: "i64" },
    QueryFullProcessImageNameW: { args: ["i64", "u32", "ptr", "ptr"], returns: "i32" },
    CloseHandle: { args: ["i64"], returns: "i32" },
    GetProcessTimes: { args: ["i64", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
    K32GetProcessMemoryInfo: { args: ["i64", "ptr", "u32"], returns: "i32" },
    GetExitCodeProcess: { args: ["i64", "ptr"], returns: "i32" },
    GetCurrentProcess: { args: [], returns: "i64" },
    GetCurrentThread: { args: [], returns: "i64" },
    GetThreadPriority: { args: ["i64"], returns: "i32" },
    SetThreadPriority: { args: ["i64", "i32"], returns: "i32" },
    IsProcessInJob: { args: ["i64", "i64", "ptr"], returns: "i32" },
    CreateJobObjectW: { args: ["ptr", "ptr"], returns: "i64" },
    SetInformationJobObject: { args: ["i64", "i32", "ptr", "u32"], returns: "i32" },
    AssignProcessToJobObject: { args: ["i64", "i64"], returns: "i32" },
    TerminateProcess: { args: ["i64", "u32"], returns: "i32" },
    ExitProcess: { args: ["u32"], returns: "void" },
    QueryInformationJobObject: { args: ["i64", "i32", "ptr", "u32", "ptr"], returns: "i32" },
    PowerCreateRequest: { args: ["ptr"], returns: "i64" },
    PowerSetRequest: { args: ["i64", "i32"], returns: "i32" },
    GetSystemPowerStatus: { args: ["ptr"], returns: "i32" },
    GlobalMemoryStatusEx: { args: ["ptr"], returns: "i32" },
    CreateProcessW: {
      args: ["ptr", "ptr", "ptr", "ptr", "i32", "u32", "ptr", "ptr", "ptr", "ptr"],
      returns: "i32",
    },
  }).symbols;

const openNt = () =>
  dlopen("ntdll.dll", {
    NtQueryInformationProcess: { args: ["i64", "i32", "ptr", "u32", "ptr"], returns: "i32" },
  }).symbols;
let openedNt: ReturnType<typeof openNt> | undefined;
export const ntdll = () => (openedNt ??= openNt());

let opened: ReturnType<typeof open> | undefined;
export const kernel32 = () => (opened ??= open());
