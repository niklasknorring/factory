import assert from "node:assert/strict";
import test from "node:test";
import { agentFor, agentNames, agentProfileOptions } from "../src/agents/registry.ts";

test("profile choices contain CLI defaults and validated tool presets for each agent", () => {
  for (const name of agentNames()) {
    const options = agentProfileOptions(name);
    assert.ok(options.models.some((model) => model.value === ""), `${name} has a CLI-default model choice`);
    assert.ok(options.efforts.length, `${name} has effort choices`);

    for (const preset of options.toolPresets) {
      const errors = agentFor(name).checkLoop(
        {
          agent: name,
          command: "agent",
          gate: "test",
          timeoutSeconds: 60,
          stallSeconds: 60,
          allowedTools: [...preset.allowedTools],
          disallowedTools: [...preset.disallowedTools],
        },
        "test",
      );
      assert.deepEqual(errors, [], `${name} preset ${preset.id} is accepted by its adapter`);
    }
  }
});

test("profile model choices include only the documented Copilot CLI examples", () => {
  const values = agentProfileOptions("copilot").models.map((model) => model.value);
  assert.deepEqual(values, ["", "gpt-6-astra", "claude-haiku-4.5", "gpt-5.3-codex"]);
});
