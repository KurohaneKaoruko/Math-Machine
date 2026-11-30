import test from "node:test";
import assert from "node:assert/strict";
import { checkFormalCertificate, formalCapability, validateFormalMetadata } from "../../src/verification/formal.js";
import { assertEpistemicState } from "../../src/domain/states.js";
test("self-reported Lean success, source code and uninstalled kernels cannot acquire formal status", () => {
  assert.equal(formalCapability().available, false);
  for (const value of [{ success: true, kernel: "Lean" }, "by decide", { executable: "/usr/bin/lean", exitCode: 0 }]) {
    assert.throws(() => checkFormalCertificate(value), /unavailable/); assert.throws(() => validateFormalMetadata(value), /Invalid/);
  }
  assert.throws(() => assertEpistemicState({ claims: [{ verificationMethod: "formal" }] }), /no executed proof-kernel/);
});
