import type {
  Capabilities,
  Control,
} from "../../../../../contracts/generated/relay";
import { CircleCheck, CirclePause, ShieldAlert } from "lucide-react";

export const sections = ["本地项目", "协作动态", "审查证据"] as const;

export type Access = {
  source: "local" | "native" | "simulation";
  control: Control;
  capabilities: Capabilities;
};

export function availability({ control, capabilities, source }: Access) {
  if (control !== "AUTO")
    return {
      label: "待确认",
      message: "请先核对工作区状态，再交还控制权。",
      Icon: CirclePause,
    };
  if (
    source === "local" ||
    !capabilities.canWrite ||
    !capabilities.canReviewReadOnly
  )
    return {
      label: "本地受限",
      message: "未连接外部 Agent。可在本机检查副本，原文件保持不变。",
      Icon: ShieldAlert,
    };
  return {
    label: "能力已确认",
    message: "已确认写入范围与只读审查权限。",
    Icon: CircleCheck,
  };
}

export function CapabilityPanel({ access }: { access: Access }) {
  const { label, message, Icon } = availability(access);
  return (
    <section className="capability">
      <strong>
        <Icon size={16} /> {access.source === "simulation" ? "模拟 · " : ""}
        {label}
      </strong>
      <p>{message}</p>
    </section>
  );
}
