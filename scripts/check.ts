// Everything that must be green before a push: typecheck and all tests, at the same time.
// The tests print as they go, and the typecheck waits for its turn to print.

const root = `${import.meta.dir}/..`;

const typecheck = Bun.spawn([process.execPath, "run", "typecheck"], { cwd: root, stdout: "pipe", stderr: "pipe" });
const typecheckOutput = Promise.all([new Response(typecheck.stdout).text(), new Response(typecheck.stderr).text()]);
const tests = Bun.spawn([process.execPath, "run", "test"], { cwd: root, stdout: "inherit", stderr: "inherit" });

const testsPassed = (await tests.exited) === 0;
const typecheckPassed = (await typecheck.exited) === 0;

if (!typecheckPassed) console.log(`\n${(await typecheckOutput).join("").trim()}`);
console.log(`\ntypecheck: ${typecheckPassed ? "passed" : "FAILED"}\ntests: ${testsPassed ? "passed" : "FAILED"}`);
process.exitCode = testsPassed && typecheckPassed ? 0 : 1;
