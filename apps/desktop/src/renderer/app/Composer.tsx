import { useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  Code2,
  FileUp,
  RefreshCw,
  ScanSearch,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { blank, example, type Draft } from "./model";

export function Composer({
  create,
  busy,
  ready,
}: {
  create: (draft: Draft) => Promise<void>;
  busy: boolean;
  ready: boolean;
}) {
  const [draft, set] = useState(blank);
  const [error, warn] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const repair = draft.mode === "repair_review";
  const patch = (p: Partial<Draft>) => {
    set({ ...draft, ...p });
    warn("");
  };
  async function read(f?: File) {
    if (!f) return;
    try {
      if (f.size > 65536) throw Error("请选择不超过 64 KiB 的文本文件。");
      const source = new TextDecoder("utf-8", { fatal: true }).decode(
        await f.arrayBuffer(),
      );
      if (!source.trim() || source.includes("\0"))
        throw Error("文件为空或含有二进制内容。");
      patch({ name: f.name, source, title: draft.title || "检查 " + f.name });
    } catch (e) {
      warn(
        e instanceof TypeError ? "请使用 UTF-8 编码的文本文件。" : String(e),
      );
    }
  }
  return (
    <div className="composer scroll">
      <div className="overline">
        <span className="orb" /> LOCAL WORKSPACE
      </div>
      <h2>开始一次接力</h2>
      <p className="desc">
        带入一份文件或粘贴代码，检查结果和修改记录都保留在本机。
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!draft.source.trim()) return warn("请添加文件内容");
          void create({
            ...draft,
            name: draft.name.trim() || "snippet.txt",
            title: draft.title.trim() || "检查 " + (draft.name || "文本片段"),
            requirement:
              draft.requirement.trim() ||
              (repair
                ? "检查文件结构和空白，生成修复副本。"
                : "检查当前文件，不修改内容。"),
          });
        }}
      >
        <div className="mode">
          {(
            [
              {
                id: "repair_review",
                label: "修复并审查",
                Icon: RefreshCw,
                detail: "整理空白后复核副本",
              },
              {
                id: "review_once",
                label: "只审一次",
                Icon: ScanSearch,
                detail: "保留原文，只查看问题",
              },
            ] as const
          ).map(({ id, label, detail, Icon }) => (
            <button
              type="button"
              key={id}
              aria-pressed={draft.mode === id}
              onClick={() => patch({ mode: id })}
            >
              <Icon size={19} />
              <div>
                <strong>{label}</strong>
                <small>{detail}</small>
              </div>
              {draft.mode === id && <Check size={16} />}
            </button>
          ))}
        </div>
        <label>
          任务名称
          <input
            value={draft.title}
            placeholder="例如，检查导出配置"
            maxLength={70}
            onChange={(e) => patch({ title: e.target.value })}
          />
        </label>
        <label>
          原始要求
          <textarea
            rows={2}
            placeholder="哪些行为需要保留？验收条件是什么？"
            value={draft.requirement}
            maxLength={1000}
            onChange={(e) => patch({ requirement: e.target.value })}
          />
        </label>
        <div className="row">
          <b>工作副本</b>
          <button
            type="button"
            className="link"
            onClick={() => {
              set(example);
              warn("");
            }}
          >
            <Sparkles size={14} />
            填入示例
          </button>
        </div>
        <div
          className="editor"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            void read(e.dataTransfer.files[0]);
          }}
        >
          <div>
            <Code2 size={16} />
            <input
              aria-label="文件名"
              placeholder="文件名，如 main.py"
              value={draft.name}
              maxLength={70}
              onChange={(e) => patch({ name: e.target.value })}
            />
            <button type="button" onClick={() => file.current?.click()}>
              <FileUp size={15} />
              导入文件
            </button>
          </div>
          <input
            ref={file}
            type="file"
            hidden
            onChange={(e) => {
              void read(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <textarea
            aria-label="文件内容"
            spellCheck={false}
            placeholder="粘贴内容，或拖入一个 UTF-8 文本文件（≤ 64 KiB）"
            rows={7}
            value={draft.source}
            onChange={(e) => patch({ source: e.target.value })}
          />
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="row foot">
          <small>
            <ShieldCheck size={15} />
            不执行代码，不覆盖原文件
          </small>
          <button className="primary" disabled={busy || !ready}>
            {repair ? "开始接力" : "开始审查"}
            <ArrowRight size={16} />
          </button>
        </div>
      </form>
    </div>
  );
}
