<p align="center">
  <img src=".github/assets/relay.png" width="92" height="92" alt="Relay">
</p>

# Relay — Different Agents. One Continuous Workflow.
## 让 AI 自由接力，让工作持续向前。

<p align="center">
  <a href="#downloads"><strong>Downloads</strong></a> ·
  <a href="#快速体验">快速体验</a> ·
  <a href="#核心引擎">核心引擎</a> ·
  <a href="#从源码构建">从源码构建</a> ·
  <a href="https://github.com/kevinvv03/Relay/issues">反馈问题</a>
</p>

Relay 是一款面向研发者的 AI 群聊协作产品。用户可以接入已有的 Code Agent 或大模型 API，为 AI 成员分配角色，通过群聊、@ 和自主交接完成复杂研发任务，并通过手机远程管理电脑上的 AI 工作。

> **当前进度 · 0.1.0 本地预览版**
> 现在可以离线检查文件副本、比较版本、跟踪阻塞项并导出验收结果。上面描述的 AI 群聊、自主交接和手机远程管理仍在规划中。体验示例无需 API 密钥。

## Downloads

登录有仓库访问权限的 GitHub 账号后，按系统选择下载。当前提供 [桌面预览版源码](https://github.com/kevinvv03/Relay/tree/42d4caf341e195d2ef79c650c1a1a90ead41b4c0)，[Releases](https://github.com/kevinvv03/Relay/releases) 暂无预编译安装包。

| 系统 | 下载 | 桌面端支持情况 |
| :--- | :--- | :--- |
| macOS · Apple Silicon（M 系列） | [下载源码 ZIP][zip] | 已验证，可[在本机构建并运行](#从源码构建) |
| macOS · Intel | [下载源码 ZIP][zip] | 暂不支持 Intel 打包 |
| Windows | [下载源码 ZIP][zip] | 仅供查阅，暂无 Windows 构建流程 |
| Linux | [下载源码 tar.gz][tar] | 可运行离线工程检查，暂无桌面安装包 |

[zip]: https://github.com/kevinvv03/Relay/archive/42d4caf341e195d2ef79c650c1a1a90ead41b4c0.zip
[tar]: https://github.com/kevinvv03/Relay/archive/42d4caf341e195d2ef79c650c1a1a90ead41b4c0.tar.gz

**如何选择 Mac 版本？** 打开苹果菜单 →「关于本机」。看到「芯片 Apple M…」请选择 Apple Silicon，看到「处理器 Intel…」请选择 Intel。

## 快速体验

启动 Relay 后，试着整理一份 JSON 配置，看看每次改动如何影响检查结果。

1. 在 **新建任务** 中选择 **修复并审查**，点击 **填入示例** → **开始接力**。
2. 打开 **版本差异**，对比原始副本 A1 和整理后的 A2。示例的两条建议分别对应行尾空白和文件末尾缺少换行。
3. 在 **检查报告** 确认 A2 没有遗留问题，点击 **验收 A2**，再将结果导出到新文件。原文件保持不变。

![Relay 工作区中，settings.json 从 A1 的两条建议到 A2 的零条建议，等待用户验收](.github/assets/workspace.png)

| 你想做什么 | 选择的模式 | Relay 会做什么 |
| :--- | :--- | :--- |
| 只了解风险 | **只审一次** | 检查原始副本并生成报告，保留原文 |
| 修改后再确认 | **修复并审查** | 自动补齐末尾换行、清理 TXT 和 JSON 的行尾空白。其他问题可手动修改后提交新版 |

本地规则可以识别 Python 语法错误、JSON 格式问题和合并冲突标记，不会执行导入的代码。每个任务支持一个不超过 64 KiB 的 UTF-8 文件，最多保留 30 个版本。任务内容以明文保存在本机 SQLite 中，请勿导入密钥或敏感数据。

## 核心引擎

![桌面端通过本机管道与 relayd 通信，relayd 检查副本并把版本和复核依据存入 SQLite。虚线框标出尚未接入的能力](.github/assets/engine.svg)

**每条结论都对应一个版本。** Electron、React 和 TypeScript 构建的桌面端展示差异与报告。Python 服务 `relayd` 保存每版快照，并在提交新版时清空旧的复核依据。即使 A1 的阻塞项已经复核，验收 A2 前仍需根据新内容重新确认。

### AI 接力将如何工作

以修复导出功能为例，下面是规划中的群聊流程。

> **你** · @开发者 请修复导出空列表时的崩溃，保留 CSV 表头，修好后交给 @审查者。

开发者提交 A1 和测试结果。审查者在独立的只读会话中发现，导出已不再崩溃，但表头丢失。Relay 将这条阻塞项交回开发者。开发者提交 A2 后，审查者在新的只读会话中复核表头和回归测试，最后由你验收。

调度策略负责提出下一步。编排内核核对角色权限、版本与预算后，才由适配器调用外部工具。开发者不能自行关闭自己的阻塞项。

| 策略 | 如何决定下一步 | 接入计划 |
| :--- | :--- | :--- |
| **Goal** | 按验收目标和未解决的问题决定返修、复核或结束 | 优先支持修复闭环和单次审查 |
| **Team** | 由负责人分派任务、汇总成员结果 | 后续扩展 |
| **Workflow** | 按预设步骤、条件和依赖推进 | 后续扩展 |
| **Handoff** | 由当前角色选择下一位接手者 | 后续扩展 |

## 从源码构建

以下步骤适用于 Apple Silicon Mac。请使用 [Downloads](#downloads) 中的源码，解压后在包含 `Makefile` 的目录打开终端。预览版对应 [PR #11](https://github.com/kevinvv03/Relay/pull/11) 的提交 `42d4caf`。

准备好 Xcode Command Line Tools、Node.js 24.x、pnpm 10.34.5 和 uv 0.12.7。打包需要 uv 安装的可迁移 Python 3.12。首次安装依赖和下载 Electron 需要联网。

```sh
uv python install 3.12
export PATH="$(dirname "$(uv python find --managed-python 3.12)"):$PATH"
make doctor
make bootstrap
make check
make package-macos
open build/Relay.app
```

如需生成分发文件，退出应用后运行 `make archive-macos`。脚本会验证应用并运行桌面测试，成功后在 `build/` 下生成 `Relay-0.1.0-arm64.zip` 和对应的 `.sha256` 文件。本地构建使用临时签名，未经 Apple 公证。

## 反馈与贡献

请在 [Issues](https://github.com/kevinvv03/Relay/issues) 中附上系统版本、芯片类型、复现步骤和脱敏后的错误信息。提交代码前运行 `make check`，并在 [Pull Request](https://github.com/kevinvv03/Relay/pulls) 中说明改动范围与验证结果。
