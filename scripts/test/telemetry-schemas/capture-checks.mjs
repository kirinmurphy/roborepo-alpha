import assert from "node:assert/strict";
import { generateId } from "../../cli/telemetry-schemas/id.mjs";
import { validateCaptureV3 } from "../../cli/telemetry-schemas/capture-schema-v3.mjs";

export function testCaptureV3Validation() {
  const baseRecord = { schema: 3, ts: new Date().toISOString(), harness: "claude", event: "PostToolUse" };
  assert.deepEqual(validateCaptureV3(baseRecord), baseRecord, "a v3 record without optional fields is valid");
  assert.throws(() => validateCaptureV3({ ...baseRecord, schema: 2 }), /unsupported capture schema version/);

  const v3Record = {
    ...baseRecord,
    capture_id: generateId("cap"),
    call_id: "toolu_abc123",
    operation: { category: "test", scope: "targeted", exit_status: "pass" },
    phase: { name: "debugging", source: "inferred", confidence: 0.8, classifier_version: 1 },
    intervening: {
      edit_since_last_test: true,
      changed_file_count: 2,
      changed_file_categories: ["code", "doc"],
      diff_fingerprint: "abc123",
      diff_fingerprint_changed: true,
      targeted_test_ran_since_last_full: false,
      failure_signature_changed: true,
    },
  };
  assert.deepEqual(validateCaptureV3(v3Record), v3Record);
  assert.throws(
    () => validateCaptureV3({ ...v3Record, operation: { ...v3Record.operation, category: "nonsense" } }),
    /unknown operation category/,
  );
  assert.throws(() => validateCaptureV3({ ...baseRecord, schema: 4 }), /unsupported capture schema version/);
  assert.throws(
    () => validateCaptureV3({ ...v3Record, intervening: { ...v3Record.intervening, changed_file_count: "two" } }),
    /changed_file_count must be an integer/,
  );
  assert.throws(
    () => validateCaptureV3({ ...v3Record, intervening: { ...v3Record.intervening, unknown_field: 1 } }),
    /unknown capture intervening field/,
  );

  // Counter, context size and model calls are optional: a record written before they existed has
  // none of them and still validates, and a record may carry them as unknown.
  const olderRecord = { ...v3Record, session: { model: "claude-test", assistant_turns: 4, tool_calls: 3, mcp_calls: 0, max_output_tokens: 90 } };
  assert.deepEqual(validateCaptureV3(olderRecord), olderRecord, "a record without the counter fields is valid");
  const measured = { ...olderRecord, counter: "a1b2c3", session: { ...olderRecord.session, model_calls: 4, context_tokens: 18_000 } };
  assert.deepEqual(validateCaptureV3(measured), measured);
  const unmeasured = { ...olderRecord, counter: null, session: { ...olderRecord.session, model_calls: 0, context_tokens: null } };
  assert.deepEqual(validateCaptureV3(unmeasured), unmeasured);
  assert.throws(() => validateCaptureV3({ ...measured, counter: 7 }), /counter must be a non-empty string/);
  assert.throws(() => validateCaptureV3({ ...measured, session: { ...measured.session, context_tokens: -1 } }), /context_tokens must be a non-negative integer/);
  assert.throws(() => validateCaptureV3({ ...measured, session: { ...measured.session, model_calls: 1.5 } }), /model_calls must be a non-negative integer/);

  // Cache lifetimes are optional: a record written before they were kept has only their sum.
  const tokens = { input: 10, output: 5, cache_creation: 300, cache_read: 0, total: 315 };
  for (const lifetimes of [{}, { cache_creation_5m: 100, cache_creation_1h: 200 }, { cache_creation_1h: 0 }]) {
    const withTokens = { ...olderRecord, tokens: { ...tokens, ...lifetimes } };
    assert.deepEqual(validateCaptureV3(withTokens), withTokens);
  }
  for (const field of ["cache_creation_5m", "cache_creation_1h"]) {
    for (const value of [-1, 1.5, "100"]) {
      assert.throws(() => validateCaptureV3({ ...olderRecord, tokens: { ...tokens, [field]: value } }), new RegExp(`${field} must be a non-negative integer`));
    }
  }

  // Loaded skills are optional too: absent and null both mean unknown, an empty list means none.
  for (const skills_loaded of [null, [], ["code-style", "plugin:skill"]]) {
    const withSkills = { ...olderRecord, session: { ...olderRecord.session, skills_loaded } };
    assert.deepEqual(validateCaptureV3(withSkills), withSkills);
  }
  for (const skills_loaded of ["code-style", [""], [7]]) {
    assert.throws(() => validateCaptureV3({ ...olderRecord, session: { ...olderRecord.session, skills_loaded } }), /skills_loaded must be an array of skill names/);
  }
}
