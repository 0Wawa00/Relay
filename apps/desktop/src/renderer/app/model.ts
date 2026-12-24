import type { Mode } from "../../../../../contracts/generated/relay";
export type Draft = {
  name: string;
  title: string;
  mode: Mode;
  requirement: string;
  source: string;
};
export const states = {
  paused: "已暂停",
  pending: "待验收",
  blocked: "有阻塞",
  returned: "已退回",
  accepted: "已完成",
  cancelled: "已终止",
};
export type Row = {
  id: string;
  title: string;
  name: string;
  state: keyof typeof states;
};
export type Task = Row &
  Omit<Draft, "source"> & {
    issues: {
      id: number;
      version: number;
      message: string;
      evidence: string;
    }[];
    revision: number;
    versions: string[];
    diff: string[];
    current: {
      source: string;
      digest: string;
      findings: {
        line: number;
        message: string;
        blocking: boolean;
        code: string;
      }[];
    };
    events: { actor: string; at: string; version: number; message: string }[];
  };
declare global {
  interface Window {
    relay: {
      status(): Promise<{ python: string }>;
      remove(id: string, revision: number): Promise<void>;
      list(): Promise<{ tasks: Row[] }>;
      get(id: string, index: number): Promise<Task>;
      create(params: Draft & { commandId: string }): Promise<Task>;
      update(params: Record<string, unknown>): Promise<Task>;
      save(name: string, source: string): Promise<boolean>;
    };
  }
}
export const blank: Draft = {
  name: "",
  title: "",
  mode: "repair_review",
  requirement: "",
  source: "",
};
export const example: Draft = {
  name: "settings.json",
  title: "整理导出配置",
  mode: "repair_review",
  requirement: "检查 JSON 结构，保留所有配置项，清理行尾空白并补齐末尾换行。",
  source:
    '{\n  "export": {  \n    "format": "csv",\n    "includeHeader": true  \n  }\n}',
};
export function handoff(t: Task, n: number) {
  return [
    `任务：${t.title}`,
    `要求：${t.requirement}`,
    `文件：${t.name} · A${n}`,
    t.mode === "review_once"
      ? "只审查，不修改。请列出问题、依据和验证方法。"
      : "请给出修复后的完整文件和验证说明。",
    ...t.issues
      .filter((i) => !i.evidence)
      .map((i) => `待处理 F${i.id}：${i.message}`),
    ...t.current.findings.map((f) => `L${f.line} ${f.message}`),
    "--- 文件内容 ---",
    t.current.source,
  ].join("\n");
}
