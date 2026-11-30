import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const python = process.env.MATH_MACHINE_PYTHON ?? fileURLToPath(new URL("../../../.math-venv/bin/python", import.meta.url));
const worker = fileURLToPath(new URL("../../../workers/math/worker.py", import.meta.url));
export function calculate(request: object) {
  const p = spawnSync(python, ["-I", worker], { input: JSON.stringify({ schemaVersion: 1, ...request }), encoding: "utf8", env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" }, timeout: 8000 });
  if (p.error) throw p.error;
  return JSON.parse(p.stdout);
}
const integer = (n: number) => ({ kind: "integer", value: String(n) });
const x = { kind: "symbol", name: "x" };
const square = { kind: "operation", op: "power", args: [x, integer(2)] };
const polynomial = (n: number) => ({ kind: "operation", op: "add", args: [square, integer(n)] });
test("new isolated Python environment handshakes with the new worker and locked SymPy", () => {
  const result = calculate({ operation: "handshake" });
  assert.equal(result.ok, true); assert.equal(result.result.sympyVersion, "1.14.0"); assert.equal(result.result.workerVersion, "1.0.0");
});
test("exact polynomial roots respect real/complex domains and original rational exclusions", () => {
  const solve = (expression: object, domain = "real", operation = "solve", values?: object[]) => calculate({ operation, expression, variable: "x", domain, ...(values ? { values } : {}) });
  assert.deepEqual(solve(polynomial(-1)).result.displayValues, ["-1", "1"]);
  assert.deepEqual(solve(polynomial(1)).result.displayValues, []);
  assert.deepEqual(new Set(solve(polynomial(1), "complex").result.displayValues), new Set(["-I", "I"]));
  const rational = { kind: "operation", op: "divide", args: [polynomial(-1), { kind: "operation", op: "add", args: [x, integer(-1)] }] };
  const roots = solve(rational).result;
  assert.deepEqual(roots.displayValues, ["-1"]); assert.deepEqual(roots.excluded, ["1"]); assert.equal(roots.complete, true);
  const checked = solve(rational, "real", "verify_solution", [integer(-1), integer(1)]).result;
  assert.deepEqual(checked.valid, [true, false]); assert.equal(checked.complete, false);
});
test("new worker performs actual exact rational arithmetic", () => {
  const result = calculate({ operation: "evaluate", expression: { kind: "operation", op: "add", args: [{ kind: "rational", numerator: "1", denominator: "3" }, { kind: "rational", numerator: "1", denominator: "6" }] } });
  assert.equal(result.ok, true); assert.equal(result.result.display, "1/2");
});
test("AST is a whitelist: exact complex/integer results, no import, attribute or text evaluation", () => {
  const i = { kind: "constant", name: "i" };
  const complex = calculate({ operation: "evaluate", expression: { kind: "operation", op: "multiply", args: [i, i] } });
  assert.equal(complex.result.display, "-1");
  let deep: any = { kind: "integer", value: "1" };
  for (let n = 0; n < 35; n++) deep = { kind: "operation", op: "negate", args: [deep] };
  const bad = ["__import__('os').system('id')", { kind: "import", name: "os" }, { kind: "symbol", name: "x.__class__" }, { kind: "integer", value: "1".repeat(1025) }, { kind: "symbol", name: "x", attribute: "read" }, deep];
  for (const expression of bad) assert.equal(calculate({ operation: "evaluate", expression }).ok, false);
});
test("actual identity certificates, finite enumeration, witnesses and the n=40 prime counterexample", () => {
  const identity = calculate({ operation: "identity", expression: { kind: "operation", op: "multiply", args: [{ kind: "operation", op: "add", args: [x, integer(-1)] }, { kind: "operation", op: "add", args: [x, integer(1)] }] }, rhs: polynomial(-1) });
  assert.equal(identity.result.equal, true); assert.equal(identity.result.complete, true);
  const predicate = { kind: "prime", expression: { kind: "operation", op: "add", args: [square, x, integer(41)] } };
  const finite = (end: number) => calculate({ operation: "finite_check", variable: "x", predicate, range: { start: 0, end } }).result;
  assert.equal(finite(39).counterexamples.length, 0);
  const extended = finite(40);
  assert.deepEqual(extended.counterexamples, [integer(40)]); assert.equal(extended.scope, "explicit_finite_domain");
  const construction = calculate({ operation: "finite_check", variable: "x", predicate: { kind: "equal", left: square, right: integer(4) }, range: { start: -3, end: 3 } }).result;
  assert.deepEqual(construction.witnesses, [integer(-2), integer(2)]);
});
