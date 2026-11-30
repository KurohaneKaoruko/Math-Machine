import { solve, resume, demoDriverFactory } from "../../dist/src/api/index.js";
import { readFileSync } from "node:fs";
const directory = process.argv[2];
const state = process.argv[3] === "resume" ? await resume({ directory, driverFactory: demoDriverFactory }) : await solve({ directory, problem: JSON.parse(readFileSync(new URL("../../examples/new-harness/equation.json", import.meta.url), "utf8")), driverFactory: demoDriverFactory });
console.log(JSON.stringify({ lifecycle: state.lifecycle, mathematicalOutcome: state.mathematicalOutcome }));
