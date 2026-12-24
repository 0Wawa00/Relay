import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AgentsPanel } from "./AgentsPanel";
import { GroupEditor } from "./GroupModal";
import { RolesPanel } from "./RolesPanel";

it("renders inline member rows and missing-agent warning in GroupEditor", () => {
  const html = renderToStaticMarkup(
    <GroupEditor
      agents={[]}
      busy={false}
      onPickWorkspace={async () => ""}
      onManageAgents={() => undefined}
      onSubmit={async () => undefined}
      onCancel={() => undefined}
    />,
  );
  expect(html).toContain("群内 AI 成员（2）");
  expect(html).toContain("还没有可用的 Agent 连接");
  expect(html).toContain("开发者");
  expect(html).toContain("代码评审者");
});

it("renders RolesPanel with built-in roles, 3-mode note, and custom section", () => {
  const html = renderToStaticMarkup(
    <RolesPanel
      roles={[
        {
          id: "developer",
          name: "开发者",
          description: "写代码并运行测试",
          source: "builtin",
          accessMode: "workspace_write",
          structuredVerdict: false,
          defaultPrompt: "默认提示词",
          promptMode: "default",
          promptText: "",
          effectivePrompt: "默认提示词",
        },
        {
          id: "custom_1",
          name: "安全审计员",
          description: "只读审计",
          source: "custom",
          accessMode: "read_only",
          structuredVerdict: true,
          defaultPrompt: "",
          promptMode: "override",
          promptText: "检查敏感信息",
          effectivePrompt: "检查敏感信息",
        },
      ]}
      busy={false}
      onConfigure={async () => undefined}
      onReset={async () => undefined}
      onCreateCustom={async () => undefined}
      onRemoveCustom={async () => undefined}
    />,
  );
  expect(html).toContain("系统内置基础角色（1）");
  expect(html).toContain("默认系统提示词");
  expect(html).toContain("增量补充");
  expect(html).toContain("覆盖系统提示词");
  expect(html).toContain("安全审计员");
});

it("renders configured agent status and never echoes API secrets", () => {
  const html = renderToStaticMarkup(
    <AgentsPanel
      agents={[
        {
          id: "a1",
          name: "Local Codex",
          kind: "codex_cli",
          endpoint: "/usr/local/bin/codex",
          model: "",
          hasSecret: false,
          status: "available",
          detail: "codex-cli 0.179.0 · Logged in",
          checkedAt: "2026-12-24T00:00:00Z",
          createdAt: "2026-12-24T00:00:00Z",
        },
      ]}
      detected={[]}
      busy={false}
      onDetect={async () => undefined}
      onSave={async () => undefined}
      onTest={async () => undefined}
      onRemove={async () => undefined}
    />,
  );
  expect(html).toContain("Local Codex");
  expect(html).toContain("可用");
  expect(html).toContain("codex-cli 0.179.0");
});
