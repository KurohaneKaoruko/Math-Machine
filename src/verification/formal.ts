import { arr, int, lit, obj, str, compile, type Static } from "@earendil-works/pi-schema";

const hash = () => str({ pattern: "^[a-f0-9]{64}$" });
/** 未来适配器的必要元数据，不是模型提交即可兑现的证书。 */
export const FormalCertificateSchema = obj({
  schemaVersion: lit(1), problemId: str({ minLength: 1 }), problemVersion: int({ minimum: 1 }),
  branchId: str({ minLength: 1 }), claimId: str({ minLength: 1 }), claimVersion: int({ minimum: 1 }),
  normalizedProposition: str({ minLength: 1 }), propositionSha256: hash(), assumptionsSha256: hash(),
  kernel: obj({ name: str({ minLength: 1 }), version: str({ minLength: 1 }), executableSha256: hash() }),
  attemptId: str({ minLength: 1 }), exitCode: lit(0), proofArtifactPath: str({ minLength: 1 }), proofSha256: hash(),
  checkedObligations: arr(str({ minLength: 1 }), { minItems: 1, uniqueItems: true }),
});
export type FormalCertificate = Static<typeof FormalCertificateSchema>;
export function validateFormalMetadata(value: unknown): asserts value is FormalCertificate {
  if (!compile(FormalCertificateSchema).check(value)) throw new Error("Invalid formal certificate metadata");
}
export function formalCapability() {
  return { available: false as const, reason: "未配置并实际执行可信证明内核；模型声明、Lean 代码或路径存在不构成形式化验证。" };
}
export function checkFormalCertificate(_value: unknown): never {
  throw new Error(`Formal verification unavailable: ${formalCapability().reason}`);
}
