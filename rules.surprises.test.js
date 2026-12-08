// The reader's two scripts, wired in as a gate.
//
// `rules.surprises.js` states an expectation per check and prints SURPRISE for any row that does not
// match. On its own it cannot fail: it prints the count and exits 0, so a rule regression shows up
// in the log and the job still goes green. This wrapper is what makes a SURPRISE fail the step.
//
// `rules.behaviour.js` has no expectations at all: it records ALLOW/DENY for the rows the reader
// wanted to see. It is evidence, not a gate, so this only asserts that it runs to completion and
// prints its table; adding expectations to it is what would make it protect anything.
const { test } = require("node:test");
const { spawnSync } = require("node:child_process");

function run(script) {
  const run = spawnSync(process.execPath, [script], { encoding: "utf8", timeout: 180000 });
  const output = `${run.stdout || ""}${run.stderr || ""}`;
  return { status: run.status, output };
}

test("the rules reader reports no surprises", () => {
  const { status, output } = run("rules.surprises.js");
  const surprises = output.split("\n").filter((line) => line.includes("SURPRISE"));
  if (surprises.length > 0) {
    throw new Error(`the rules reader found ${surprises.length} surprises:\n${surprises.join("\n")}`);
  }
  if (status !== 0) {
    throw new Error(`the rules reader exited ${status}:\n${output.slice(-2000)}`);
  }
  if (!/\d+ checks, 0 surprises/.test(output)) {
    throw new Error(`the rules reader did not report a clean run:\n${output.slice(-2000)}`);
  }
});

test("the behaviour reader still runs and prints its table", () => {
  const { status, output } = run("rules.behaviour.js");
  if (status !== 0) {
    throw new Error(`the behaviour reader exited ${status}:\n${output.slice(-2000)}`);
  }
  if (!/ALLOW|DENY/.test(output)) {
    throw new Error(`the behaviour reader printed no rows:\n${output.slice(-2000)}`);
  }
});
