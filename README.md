<p align="center">
  <img src=".github/assets/relay.png" width="92" height="92" alt="Relay">
</p>

# Relay — Different Agents. One Continuous Workflow.
## 让 AI 自由接力，让工作持续向前。

<p align="center">
  <a href="#downloads"><strong>Downloads</strong></a> ·
  <a href="#核心能力与当前状态">核心能力</a> ·
  <a href="#快速体验">快速体验</a> ·
  <a href="#核心引擎">核心引擎</a> ·
  <a href="#从源码构建">从源码构建</a> ·
  <a href="https://github.com/kevinvv03/Relay/issues">反馈问题</a>
</p>

Relay 是一款面向研发者的 AI 群聊协作产品。用户可以接入已有的 Code Agent 或大模型 API，为 AI 成员分配角色，通过群聊、@ 和自主交接完成复杂研发任务，并通过手机远程管理电脑上的 AI 工作。

> **当前进度 · 0.1.0 预览版（`v0.1.0-preview` Pre-release 已发布）**
> 后台服务 `relayd` 已完成向 **TypeScript + Node.js 24（Electron 内置运行时，`node:sqlite` + 私有 Unix Domain Socket）** 的重构，不再打包独立 Python 3.12（DMG 从 **150M → 127M**）。桌面端界面已聚焦为 **2 栏「协作群聊」主布局**（含居中欢迎引导页、群聊顶部轮次与当前执行成员指示，见 PR #31）。已支持**同时自动检测本机原生桌面应用与 CLI**（`Codex 原生应用` / `Codex CLI` / `Antigravity 原生应用` / `Antigravity CLI`）及 OpenAI 兼容 API、**创建群聊并内联创建 AI 成员与绑定角色**、**6 个系统内置基础角色 + 自定义角色**（支持全局与单群聊 **默认 / 增量补充 / 覆盖** 三种提示词模式）、真实 `@点名` 协作、独立只读审查自动交接、暂停/恢复（`chat.resume`）/终止/启动恢复（`recoverStaleRuns`）与验收。手机远程管理、Antigravity Sidecar 真机多轮联调与 Apple 正式公证仍在规划/验证中。

## Downloads

登录有仓库访问权限的 GitHub 账号后，按系统选择下载。Apple Silicon Mac 可直接下载 [`v0.1.0-preview`](https://github.com/kevinvv03/Relay/releases/tag/v0.1.0-preview) 预览版 DMG：

| 系统 | 获取方式 | 桌面端支持情况 |
| :--- | :--- | :--- |
| macOS · Apple Silicon（M 系列） | [下载 DMG（127 MB）][dmg] · [SHA-256][sha] · [源码 ZIP][zip] | 已发布预览包（临时 ad-hoc 签名，未公证） |
| macOS · Intel | [源码 ZIP][zip] | 暂不支持 Intel 打包 |
| Windows | [源码 ZIP][zip] | 仅供查阅，暂无 Windows 构建流程 |
| Linux | [源码 tar.gz][tar] | 可运行离线工程检查，暂无桌面安装包 |

[dmg]: https://github.com/kevinvv03/Relay/releases/download/v0.1.0-preview/Relay-0.1.0-arm64.dmg
[sha]: https://github.com/kevinvv03/Relay/releases/download/v0.1.0-preview/Relay-0.1.0-arm64.dmg.sha256
[zip]: https://github.com/kevinvv03/Relay/archive/main.zip
[tar]: https://github.com/kevinvv03/Relay/archive/main.tar.gz

`Relay-0.1.0-arm64.dmg` SHA-256：`924f013bebd0f75adfd94360e8f0995baea5fbddd0881e12a986327f83cf9d22`

**在其他 Apple Silicon Mac 上打开临时签名包（测试版）：**
当前本地测试包使用 ad-hoc 签名，未经 Apple Developer ID 公证。若首次打开提示“无法验证开发者”，请在终端执行：

```sh
xattr -dr com.apple.quarantine /Applications/Relay.app
```

**如何选择 Mac 版本？** 打开苹果菜单 →「关于本机」。看到「芯片 Apple M…」请选择 Apple Silicon，看到「处理器 Intel…」请选择 Intel。

## 核心能力与当前状态

| 能力 | 状态 | 说明 |
| :--- | :--- | :--- |
| **Codex 原生应用（App Server）** | 已实测真实对话返回 | Node.js RFC 6455 WebSocket 直连 `~/.codex/app-server-control/app-server-control.sock`；打包版 `Relay.app`（`node-24.24.0`）已实测连接本机 Codex App Server `0.180.0` 并返回精确 `RELAY_NATIVE_E2E_OK` |
| **Codex CLI 接入** | 已实测通过 | 保留无头 CLI 通道；打包运行时已检测 `codex-cli 0.179.0`（`Logged in using ChatGPT`），并在隔离 Git 仓库内跑通真实修改、测试、只读审查自动交接与验收 |
| **Antigravity 原生应用（Sidecar）** | 适配器已迁入，待 Sidecar 环境联调 | 已迁入 `nativeAntigravity.ts` 与 `integrations/antigravity/cancel_hook.py`，支持绑定会话、读回执与取消拦截；检测到 `Antigravity 2.42.0` 与 Sidecar `agentapi` |
| **Antigravity CLI（`agy`）接入** | 已实现入口，待真机安装实测 | 保留 CLI 探测与路径配置；未在 `PATH` 找到 `agy` 时诚实报告不可用与提示 |
| **OpenAI 兼容 API 接入** | 已实现，待付费端点实测 | 支持自定义 Base URL、模型名与连通性测试；API Key 使用 Electron `safeStorage` 加密存储，不写入 SQLite |
| **建群内联建人与角色绑定** | 已实测通过 | 创建群聊时直接添加 AI 成员、绑定 Agent 与分配角色，事务持久化且重启可恢复 |
| **角色与提示词库** | 已实测通过 | 内置 6 个基础角色（方案设计者、方案评审者、开发者、代码评审者、测试工程师、通用成员）+ 自定义角色；内置角色提示词支持 **默认 / 增量补充 / 覆盖** 三种配置（支持一键恢复默认） |
| **真实群聊与自主审查交接** | 单轮已真机通过，多轮已自动化验证 | 支持 `chat`（`@` 触发）、`repair_review`（自动交接至 `--ephemeral --sandbox read-only` 审查线程）、`review_once`（只读），顶部显示轮次进度与当前执行成员 |
| **多轮退回返修 / 正式公证 / 手机端** | 自动化已验证，真机待补齐 | 真实 HTTP 多轮返修（`changes_required` → 第 2 轮返修 → `approved` → `accepted`）已通过 `runtime.test.ts`；Antigravity 桌面 Sidecar 回显、Apple 公证与手机远程管理仍待验证 |

## 快速体验

### 真实群聊与角色协作（需本机已登录 `codex` 或配置 OpenAI 兼容 API）

1. 打开侧栏 **Agent 连接** → **检测本机 Agent**，自动发现本机的 **原生应用** 与 **CLI**（`Codex 原生应用`、`Codex CLI`、`Antigravity 原生应用`、`Antigravity CLI`），点击 **确认接入**（也可手动添加 OpenAI 兼容 API）。
2. （可选）打开 **角色与提示词**，查看 6 个系统内置基础角色，按需切换「默认系统提示词 / 系统提示词基础上增量补充 / 覆盖系统提示词」，或新建自定义角色。
3. 点击侧栏 **新建群聊**，填写群名并选择隔离的 Git 项目目录，直接在弹窗内创建成员（如 `@开发者` 绑定 `开发者` 角色、`@代码评审者` 绑定 `代码评审者` 角色）。
4. 在群聊中选择 **修复并审查（自动交接）**，输入任务并 `@开发者`。完成后 Relay 会自动捕获真实 `git diff` 并交由独立只读审查线程复核，最后由你验收。

## 核心引擎

![桌面端通过本机管道与 relayd 通信，relayd 检查副本并把版本和复核依据存入 SQLite。虚线框标出尚未接入的能力](.github/assets/engine.svg)

**每条结论都对应一个版本。** Electron、React 和 TypeScript 构建的桌面端通过受限 IPC 调用内置 Node.js `24.24.0` 运行的 `relayd`（`ELECTRON_RUN_AS_NODE=1` + 私有 `0600` Unix Domain Socket）。SQLite（`node:sqlite`，WAL 模式）保存任务、Agent 连接、角色配置、群聊消息与执行状态；API Key 独立保存在系统安全存储中，仅按目标群成员绑定的 `agentId` 解密传递。应用重启时自动通过 `recoverStaleRuns()` 收敛遗留的 `running` 任务；HTTP 调用支持 `fetch` + `AbortController` 真正中断，并支持 `chat.resume` 恢复暂停的交接流程。开发者不能自行核销审查阻塞项，评审类角色即使在覆盖提示词模式下仍强制保留结构化 JSON 结论约束。

| 策略 | 如何决定下一步 | 接入计划 |
| :--- | :--- | :--- |
| **Goal** | 按验收目标和未解决的问题决定返修、复核或结束 | 一期核心（单轮真实闭环已验证） |
| **Team** | 由负责人分派任务、汇总成员结果 | 后续扩展 |
| **Workflow** | 按预设步骤、条件和依赖推进 | 后续扩展 |
| **Handoff** | 由当前角色选择下一位接手者 | 后续扩展 |

## 从源码构建

以下步骤适用于 Apple Silicon Mac。准备好 Xcode Command Line Tools、Node.js 24.x、pnpm 10.34.5 和 uv 0.12.7（仅用于离线契约检查与构建脚本，**安装包不再打包独立 Python 运行时**）。首次安装依赖和下载 Electron 需要联网。

```sh
uv python install 3.12
export PATH="$(dirname "$(uv python find --managed-python 3.12)"):$PATH"
make doctor
make bootstrap
make check
make package-macos
open build/Relay.app
```

如需生成分发压缩包，退出应用后运行 `make archive-macos`。脚本会验证应用并运行桌面端回归测试，成功后在 `build/` 下生成 `Relay-0.1.0-arm64.zip` 和对应的 `.sha256` 文件。本地构建使用临时签名，未经 Apple 公证。

## 反馈与贡献

请在 [Issues](https://github.com/kevinvv03/Relay/issues) 中附上系统版本、芯片类型、复现步骤和脱敏后的错误信息。提交代码前运行 `make check`，并在 [Pull Request](https://github.com/kevinvv03/Relay/pulls) 中说明改动范围与验证结果。
