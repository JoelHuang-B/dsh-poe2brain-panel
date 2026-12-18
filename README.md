# PoE2 面板（dsh-poe2brain-panel）

DeepSeek Harness（DSH）Web 右侧栏的《流放之路 2》角色、构筑与国服装备面板。当前版本 **0.3.0-rc.14**（预发布）。

面板把角色快照、构筑草稿、装备试穿、做装求解与国服市集查询放进同一个侧栏页签；启用 AI 工具后，聊天中的只读分析、候选池与预算方案与侧栏共用同一份内存工作区。

## 功能

- **角色** — 国服 WeGame 角色分享链接导入／刷新、多角色名册、任务奖励自选、角色体检、精魂核算。
- **提升** — 国服市集找装、一键／粘贴试穿、符文排行、整套预算方案（买／做组合、挂单成本、提升前后对照），以及由 AI 用完整引擎整套试算并写入的方案档位。
- **试构筑** — 草稿、换装、天赋轮盘、分享码、按场景（刷图／首领）比较。
- **做装备** — 做装求解与事后核对、路线复盘、加入候选池。
- **版本与数据** — pob2 CLI／引擎、poe2brain 与数据版本检查；可更新项由用户手动触发。
- **配套 AI 工具（默认关闭）** — `poe2_panel_read`（只读分析、草稿列表、工作区读取、审批后的单部位市集查询）、`poe2_panel_update_pool`（管理候选池）、`poe2_panel_record_plan`（记录整套试算过的预算方案档位）。

## 外部依赖

本仓库只包含 DSH 插件源码，不包含以下第三方组件（需自行安装）：

- **pob2 CLI 与 PoB2 引擎** — `pob4agents2`（GPL-3.0-only）。面板通过 `pobBin` 或环境变量 `POE2_COMPANION_POB_BIN` 指向已安装的 `pob2.exe`，通过 `engineDir` 指向引擎目录（默认 `%LOCALAPPDATA%/pob4agents2/engine`）。
- **poe2brain** — <https://github.com/lifan-builds/poe2brain>（GPL-3.0-only），辅助引擎；通过 `brainBin` 或 `POE2_COMPANION_BRAIN_BIN` 指定。
- 可用的 DSH 宿主与 Web GUI；测试使用 Node.js 内置 `node --test`。

国服市集查询会读取用户级环境变量 `POB2_CN_POESESSID`（仅本机临时查询使用，不写入仓库、不写入配置文件、不回显）。请勿在仓库中放置任何凭据。

## 安装（概要）

1. 将本目录放入 DSH profile 的插件目录（本地包安装或 symlink 到 `...\.dsh\profiles\<profile>\node_modules\@local\dsh-poe2brain-panel`）。
2. 在 profile 的 Cordis 配置里启用插件 `poe2brain-panel`（`@local/dsh-poe2brain-panel`），并设置 `pobBin`、`brainBin`、`engineDir` 等本机路径。
3. 重启 DSH 宿主后，在 Web GUI 右侧栏打开「PoE2 面板」页签。

安装、配置、备份与回退边界的完整说明见 [`docs/DETAIL.md`](docs/DETAIL.md)。

## 主要配置项

| 配置 | 默认 | 说明 |
|---|---|---|
| `enableAiTool` | 关 | 是否注册三个 AI 工具（只读、候选池、记录预算方案彼此分离）。 |
| `allowCnTrade` | 关 | 允许 AI 工具在逐次批准后做单部位国服市集查询（需同时启用 `enableAiTool` 与 DSH 审批）。 |
| `pobBin` | 环境变量 `POE2_COMPANION_POB_BIN` | `pob2.exe` 路径。 |
| `brainBin` | 环境变量 `POE2_COMPANION_BRAIN_BIN` | poe2brain CLI 路径。 |
| `engineDir` | `%LOCALAPPDATA%/pob4agents2/engine` | PoB2 引擎目录。 |
| `legacyCharacterFile` | — | 旧面板角色分享来源（可选，只读）。 |
| `retainLegacyCharacterSource` | 关 | 经同意时保留旧来源副本，以便卸载旧版后仍能刷新。 |

其余配置（`league`、`questCorrections`、`legacyWorkbenchFile`、`brainSupportEngineDir` 等）见 docs/DETAIL.md。

## 测试

```bash
node --check *.js
node --test tests/*.test.js
# 真实 PoB2 往返（需已安装引擎与 CLI）：
POE2_COMPANION_CLI_PROBE=1 node --test tests/isolated-cli.test.js
```

未设置 `POE2_COMPANION_CLI_PROBE` 时，真实 PoB2 往返用例会被跳过；其余用例为不依赖引擎与网络的无头测试。

## 说明

- 本项目是非官方的玩家工具，与 Grinding Gear Games、腾讯无关。《流放之路 2》及相关素材的版权归其权利人所有。
- 面板不会下单、私聊、自动操作游戏或修改角色配置；所有试算均为只读，结果仅供参考。
- 市集价格、库存与规则以游戏内为准。

## License

MIT
