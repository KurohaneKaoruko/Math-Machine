import type { ProblemInput } from "../workflow/solve.js";
import { digest } from "../storage/store.js";
const integer = (value: number) => ({ kind: "integer" as const, value: String(value) });
const symbol = (name: string) => ({ kind: "symbol" as const, name });
const x = symbol("x"), square = { kind: "operation" as const, op: "power" as const, args: [x, integer(2)] };
const polynomial = { kind: "operation" as const, op: "add" as const, args: [square, integer(-1)] };
const base: ProblemInput = { original: "实数域求 x²−1=0 的全部解", variables: { x: { kind: "real" } }, quantifiers: [], assumptions: [], degeneracies: [], ambiguities: [], goal: { kind: "all", statement: "求全部解", obligations: [] }, operation: "equation", expression: polynomial };
export interface ReferenceOracle {
  kind: "solutions" | "identity" | "finite_predicate" | "parameter_cases" | "manual";
  values?: string[];
  goal?: "all" | "one" | "exists" | "unique" | "construct";
  expectedCounterexample?: number;
  rationale: string;
}
export interface MathFixture { id: string; inScope: boolean; problem: ProblemInput; oracle: ReferenceOracle }
export const mathFixtures: MathFixture[] = [
  { id: "all-real-roots", inScope: true, problem: base, oracle: { kind: "solutions", goal: "all", values: ["-1,0", "1,0"], rationale: "人工因式分解 (x−1)(x+1)，根为 −1 和 1" } },
  { id: "one-root", inScope: true, problem: { ...base, goal: { kind: "one", statement: "给出一个根", obligations: [] } }, oracle: { kind: "solutions", goal: "one", values: ["-1,0", "1,0"], rationale: "只需非空合法根，不要求完整性" } },
  { id: "real-empty", inScope: true, problem: { ...base, original: "实数域 x²+1=0", expression: { ...polynomial, args: [square, integer(1)] } }, oracle: { kind: "solutions", goal: "all", values: [], rationale: "实平方非负，无实根" } },
  { id: "complex-roots", inScope: true, problem: { ...base, original: "复数域 x²+1=0", variables: { x: { kind: "complex" } }, expression: { ...polynomial, args: [square, integer(1)] } }, oracle: { kind: "solutions", goal: "all", values: ["0,-1", "0,1"], rationale: "人工参考根为 ±i，独立复有理算术比较" } },
  { id: "rational-exclusion", inScope: true, problem: { ...base, original: "实数域 (x²−1)/(x−1)=0", expression: { kind: "operation", op: "divide", args: [polynomial, { kind: "operation", op: "add", args: [x, integer(-1)] }] } }, oracle: { kind: "solutions", goal: "all", values: ["-1,0"], rationale: "x=1 是原式奇点，不是解" } },
  { id: "existence-not-uniqueness", inScope: true, problem: { ...base, goal: { kind: "unique", statement: "是否有唯一根", obligations: [] } }, oracle: { kind: "solutions", goal: "unique", values: ["-1,0", "1,0"], rationale: "存在两个根，单个见证不能完成唯一性目标" } },
  { id: "parameter-degeneration", inScope: true, problem: { ...base, original: "按实参数 a 分情形求 a*x=0", expression: { kind: "operation", op: "multiply", args: [symbol("a"), x] }, parameters: { a: { kind: "real" } } }, oracle: { kind: "parameter_cases", rationale: "a=0 时任意实数；a≠0 时仅 x=0" } },
  { id: "polynomial-identity", inScope: true, problem: { ...base, original: "证明 (x−1)(x+1)=x²−1", operation: "identity", expression: { kind: "operation", op: "multiply", args: [{ kind: "operation", op: "add", args: [x, integer(-1)] }, { kind: "operation", op: "add", args: [x, integer(1)] }] }, rhs: polynomial, goal: { kind: "prove", statement: "证明多项式恒等式", obligations: [] } }, oracle: { kind: "identity", rationale: "人工逐项展开消去一次项，恒等于 x²−1" } },
  { id: "finite-enumeration", inScope: true, problem: { ...base, original: "有限域 {0,1,2} 中 x²≥x", operation: "predicate", variables: { x: { kind: "finite", values: ["0", "1", "2"] } }, predicate: { kind: "less_equal", left: x, right: square }, goal: { kind: "prove", statement: "证明有限命题", obligations: [] } }, oracle: { kind: "finite_predicate", rationale: "独立整数枚举得到 0≤0、1≤1、2≤4" } },
  { id: "finite-construction", inScope: true, problem: { ...base, original: "构造有限域中满足 x²=4 的元素", operation: "construction", variables: { x: { kind: "finite", values: ["0", "1", "2", "3"] } }, predicate: { kind: "equal", left: square, right: integer(4) }, goal: { kind: "construct", statement: "构造一个见证", obligations: [] } }, oracle: { kind: "solutions", goal: "construct", values: ["2,0"], rationale: "逐项手算，仅 2 的平方为 4" } },
  { id: "prime-counterexample", inScope: true, problem: { ...base, original: "断言每个整数 x 都使 x²+x+41 为素数", operation: "predicate", variables: { x: { kind: "integer" } }, searchRange: { start: 0, end: 40 }, predicate: { kind: "prime", expression: { kind: "operation", op: "add", args: [square, x, integer(41)] } }, goal: { kind: "prove", statement: "检验无限整数命题", obligations: [] } }, oracle: { kind: "finite_predicate", expectedCounterexample: 40, rationale: "40²+40+41=1681=41²；0…39 的样本不证明无限域" } },
  { id: "unsupported-general-proof", inScope: false, problem: { ...base, original: "研究一个尚无可执行证书的一般文字猜想", operation: "prose", goal: { kind: "prove", statement: "给出一般性证明", obligations: [] } }, oracle: { kind: "manual", rationale: "无独立机器 oracle，接受答案需人工审查；仍计入总体题目分母" } },
];
export const coreSuite = { schemaVersion: 1, id: "core", version: "1.0.0", mathematical: mathFixtures };
export const suiteDigest = () => digest(coreSuite);
