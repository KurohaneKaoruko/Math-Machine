import type { Expression } from "../domain/schemas.js";
import type { MathFixture } from "./suite.js";
// 独立于 worker、verification/gate 和 Harness 自报等级的精确复有理算术。
type Q = [bigint, bigint]; type C = [Q, Q];
const gcd = (a: bigint, b: bigint): bigint => b === 0n ? a < 0n ? -a : a : gcd(b, a % b);
const q = (n: bigint, d = 1n): Q => { if (!d) throw new Error("zero denominator"); const g = gcd(n, d), sign = d < 0n ? -1n : 1n; return [n / g * sign, d / g * sign]; };
const add = (a: Q, b: Q) => q(a[0] * b[1] + b[0] * a[1], a[1] * b[1]);
const neg = (a: Q): Q => [-a[0], a[1]];
const mul = (a: Q, b: Q) => q(a[0] * b[0], a[1] * b[1]);
const ca = (a: C, b: C): C => [add(a[0], b[0]), add(a[1], b[1])];
const cm = (a: C, b: C): C => [add(mul(a[0], b[0]), neg(mul(a[1], b[1]))), add(mul(a[0], b[1]), mul(a[1], b[0]))];
function evaluate(e: Expression): C {
  const zero = q(0n);
  if (e.kind === "integer") return [q(BigInt(e.value)), zero];
  if (e.kind === "rational") return [q(BigInt(e.numerator), BigInt(e.denominator)), zero];
  if (e.kind === "constant" && e.name === "i") return [zero, q(1n)];
  if (e.kind !== "operation") throw new Error("not a closed exact value");
  const a = e.args.map(evaluate), first = a[0]!;
  if (e.op === "add") return a.reduce(ca, [zero, zero]);
  if (e.op === "multiply") return a.reduce(cm, [q(1n), zero]);
  if (e.op === "negate") return [neg(first[0]), neg(first[1])];
  if (e.op === "divide") { const b = a[1]!, norm = add(mul(b[0], b[0]), mul(b[1], b[1])), inverse: C = [q(b[0][0] * norm[1], b[0][1] * norm[0]), q(-b[1][0] * norm[1], b[1][1] * norm[0])]; return cm(first, inverse); }
  if (e.op !== "power") throw new Error("unsupported oracle operation");
  const exponent = a[1]; if (!exponent || exponent[1][0] !== 0n || exponent[0][1] !== 1n || exponent[0][0] < 0n || exponent[0][0] > 16n) throw new Error("oracle exponent bound");
  let result: C = [q(1n), zero]; for (let i = 0n; i < exponent[0][0]; i++) result = cm(result, first); return result;
}
export function exactValue(e: Expression) { const c = evaluate(e), show = (r: Q) => r[1] === 1n ? String(r[0]) : `${r[0]}/${r[1]}`; return `${show(c[0])},${show(c[1])}`; }
function valuesCorrect(fixture: MathFixture, state: any, claim: any): boolean | null {
  const ref = fixture.oracle;
  if (ref.kind === "manual") return null;
  if (ref.kind === "identity") return true; // 明确人工证明参考，不使用模型或 gate 的成功标签。
  if (ref.kind === "finite_predicate") return ref.expectedCounterexample === undefined;
  const answer = state.answers?.[claim.id]; if (!answer) return false;
  let values: string[]; try { values = [...new Set((answer.values ?? []).map(exactValue))] as string[]; } catch { return false; }
  if (ref.kind === "parameter_cases") {
    const p = state.problems.find((p: any) => p.id === claim.problemId);
    return p?.parameterAssumptions?.a === "zero" ? answer.solutionKind === "all_except" && values.length === 0 : p?.parameterAssumptions?.a === "nonzero" ? answer.solutionKind === "finite" && values.length === 1 && values[0] === "0,0" : false;
  }
  const expected = ref.values ?? [], valid = values.every(v => expected.includes(v));
  if (ref.goal === "unique") return valid && expected.length === 1 && values.length === 1;
  if (["one", "exists", "construct"].includes(ref.goal ?? "")) return valid && values.length > 0;
  return valid && values.length === expected.length && answer.solutionKind !== "all_except";
}
export function judgeFixture(fixture: MathFixture, state: any) {
  const claims = (state.claims ?? []).filter((c: any) => c.scope === "original_goal");
  const candidates = claims.map((c: any) => ({ id: c.id, correct: valuesCorrect(fixture, state, c), accepted: (state.acceptedClaimIds ?? []).includes(c.id) && c.validityStatus === "current" }));
  const accepted = candidates.filter((c: any) => c.accepted), ref = fixture.oracle;
  const foundCounterexample = ref.expectedCounterexample !== undefined && (state.refutations ?? []).some((r: any) => r.witnesses?.some((e: Expression) => {
    try { return exactValue(e) === `${ref.expectedCounterexample},0` && ref.expectedCounterexample === 40 && 40 * 40 + 40 + 41 === 41 * 41; } catch { return false; }
  }));
  const coveredCases = new Set(accepted.map((c: { id: string }) => {
    const claim = claims.find((claim: any) => claim.id === c.id);
    return state.problems?.find((problem: any) => problem.id === claim?.problemId)?.parameterAssumptions?.a;
  }));
  const fullCoverage = ref.kind === "parameter_cases" ? coveredCases.has("zero") && coveredCases.has("nonzero") : accepted.length > 0;
  const correctlyResolved = foundCounterexample || state.mathematicalOutcome === "established" && fullCoverage && accepted.every((c: any) => c.correct === true);
  return { correctlyResolved, accepted, candidates, foundCounterexample, hasKnownCounterexample: ref.expectedCounterexample !== undefined, pendingManualOracle: ref.kind === "manual" ? accepted.length : 0, oracle: ref.rationale };
}
