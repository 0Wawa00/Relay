import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CapabilityPanel, type Access } from "./Capabilities";

const healthy: Access = {
  source: "simulation",
  control: "AUTO",
  capabilities: {
    schemaVersion: 1,
    workspaceId: "fixture",
    canWrite: true,
    canReviewReadOnly: true,
  },
};
it.each([
  [healthy, "能力已确认"],
  [
    { ...healthy, capabilities: { ...healthy.capabilities, canWrite: false } },
    "本地受限",
  ],
  [{ ...healthy, control: "RECONCILING" }, "待确认"],
] as const)("distinguishes workspace evidence %#", (access, label) => {
  const html = renderToStaticMarkup(<CapabilityPanel access={access} />);
  expect(html).toContain(label);
  expect(html).toContain("模拟");
});
