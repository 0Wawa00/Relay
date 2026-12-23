import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Ajv } from "ajv";
import type { RelayMessage } from "../../contracts/generated/relay.js";

function load(name: string) {
  const path = new URL(`../../contracts/v1/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(path, "utf8"));
}

const validate = new Ajv({ strict: true, ownProperties: true })
  .compile<RelayMessage>(load("relay.schema"));

for (const group of ["valid", "invalid"]) {
  const examples = Object.entries(load(group));
  assert.ok(examples.length > 0);
  for (const [name, value] of examples) {
    test(`${group}: ${name}`, () => {
      const accepted = validate(value);
      assert.equal(accepted, group === "valid", JSON.stringify(validate.errors));
      if (accepted) {
        const message: RelayMessage = value;
        assert.deepEqual(JSON.parse(JSON.stringify(message)), value);
      }
    });
  }
}
