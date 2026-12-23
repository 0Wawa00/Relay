# Relay — Different Agents. One Continuous Workflow.
## 让 AI 自由接力，让工作持续向前。

Relay 是一款面向研发者的 AI 群聊协作产品。用户可以接入已有的 Code Agent 或大模型 API，为 AI 成员分配角色，通过群聊、@ 和自主交接完成复杂研发任务，并通过手机远程管理电脑上的 AI 工作。

> **开发进度** · [工程初始化 PR #1](https://github.com/kevinvv03/Relay/pull/1) 提供桌面渲染和后台命令行的冒烟测试。首版计划先支持两个 Code Agent 自主完成修复与审查，后续再扩展到自定义群聊角色、手机远程管理和大模型 API 接入。

## 一次修复如何接力

假设你把 Antigravity 设为开发者，把 Codex 设为审查者。在群里发一条消息：

> **你** · @Antigravity 请修复导出空列表时的崩溃，修好后交给 @Codex 审查。

在这次任务的授权范围内，两位成员可以自主交接，无需你在两个工具之间转发消息。

1. **修复** · Antigravity 在原开发会话中修改代码，提交版本 A1 和测试结果。
2. **审查** · Codex 在独立的只读会话中检查 A1，发现空列表不再崩溃，但导出的文件缺少表头。
3. **返修** · Relay 将这条阻塞问题送回原开发会话。Antigravity 提交 A2，补上表头和回归测试。
4. **复核** · Codex 在新的只读会话中检查 A2，逐项核对旧问题并检查新增风险。阻塞项清零且必测证据齐全后，任务等待你验收。

如果只想了解风险，可以选择**只审一次**。审查报告交给你后，流程就结束，不会自动安排修改。

## 核心技术架构

下图展示目标架构。实线表示首版计划，虚线表示后续扩展。

```mermaid
flowchart TD
    UI["桌面端 · Electron + React + TypeScript"]
    M["手机端 · 查看进度与审批"] -.-> K
    UI <-->|本机 IPC| K
    subgraph D["relayd · Python 3.12 + asyncio"]
        K["编排内核 · 校验权限、版本和预算"]
        P["调度策略 · 提议下一步"]
        A["宿主适配器 · 执行与回报"]
        K -->|任务状态| P
        P -->|动作提案| K
        K -->|授权动作| A
        A -->|执行结果| K
    end
    K <--> S["SQLite · 状态与事件"]
    K --> F["文件系统 · 版本快照与证据"]
    A <--> C["Antigravity · 开发会话"]
    A <--> R["Codex · 只读审查"]
    A -.-> L["大模型 API · 群聊成员"]
```

桌面端通过群聊展示任务进度。用户可以用 @ 点名成员，也可以让成员按角色自主交接。手机配对后，用户可以远程审批或暂停任务，代码和执行环境仍留在电脑上。独立后台 `relayd` 持有任务状态，即使窗口关闭，也能继续处理交接。只有适配器与外部工具通信。

### 四种调度策略

| 策略 | 决定下一步的依据 | 首版范围 |
| --- | --- | --- |
| **Goal** | 目标是否达成、还有哪些阻塞项 | 计划支持修复闭环和单次审查 |
| **Team** | 负责人如何分派工作、汇总成员结果 | 预留接口 |
| **Workflow** | 预先定义的步骤、条件和依赖 | 预留接口 |
| **Handoff** | 当前角色何时将任务交给下一位角色 | 预留接口 |

### 交接与恢复

- **版本一致性** · 审查结果绑定具体快照。A1 的通过结论不能直接用于 A2。
- **权限分离** · 开发者可以提交修复，阻塞项需要独立审查者复核。最终验收由用户决定。
- **人工接管** · 用户接管时暂停自动派发。交还后重新核对工作区版本。如果无法确认外部工具是否已经写入，先核实结果再决定是否重试。

## 快速开始

### 环境准备

已在 macOS Apple Silicon 上验证。请安装 Git、GitHub CLI、Make、Node.js 24.x、pnpm 10.34.5、Python 3.12 和 uv 0.12.7。使用有仓库访问权限的账号登录 GitHub CLI。

### 运行工程检查

以下命令在新目录中检出提供构建脚本的 [PR #1](https://github.com/kevinvv03/Relay/pull/1) 版本。

```sh
gh repo clone kevinvv03/Relay relay-check
cd relay-check
gh pr checkout 1 --detach
make doctor
make bootstrap
make check
.venv/bin/relayd --version
```

`make doctor` 检查工具链和锁文件。`make bootstrap` 安装依赖，首次运行可能需要联网。安装完成后，`make check` 可离线执行静态检查、TypeScript 编译和两端冒烟测试，无需登录任何 Agent。

预期结果为 pytest 和 Vitest 各通过一项测试，最后一条命令输出 `relayd 0.1.0`。

## 反馈与贡献

遇到问题时，请在 [Issues](https://github.com/kevinvv03/Relay/issues) 中附上系统版本、复现步骤和脱敏后的错误信息。提交代码前请运行 `make check`，并在 PR 中说明改动范围和验证结果。
