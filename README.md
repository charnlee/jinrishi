# 今日事（toduo-app）

轻量待办桌面应用：每天记待办，AI 生成日报和周报，对话侧边栏可以直接操控应用。

AI 内核是 [pi](https://pi.dev)，以安装包的形式放在 `vendor/pi/` 里随应用一起分发，不依赖本机安装的 pi，也不读取 `~/.pi` 的配置。

## 运行

```sh
npm install --ignore-scripts   # pi 从 vendor/pi 安装
npm run dev                    # 开发模式，界面改动即时刷新
npm start                      # 构建界面后启动
```

第一次使用先到「设置 › 模型」添加一个模型服务（自定义接口，或给内置服务商填 API Key），日报周报和对话才能用。

## 检查

```sh
npm run typecheck   # 界面的类型检查
npm run smoke       # 不开界面，用本地假模型把数据层、pi、工具整条链路跑一遍
npm run shots       # 用假模型启动真实应用，自动操作并截图到 shots/
```

## 打包

```sh
npm run pack   # 打出未签名的应用目录 release/<平台>/
npm run dist   # 打出安装包（macOS 为 dmg）
```

目前没有应用图标，也没有代码签名。

## 结构

| 路径 | 内容 |
|---|---|
| `electron/store.js` | 数据层：每天一个 JSON、每篇报告一个 Markdown、设置 |
| `electron/agent.js` | 封装 pi：模型服务配置、写报告、带工具的对话、确认与撤销 |
| `electron/tools.js` | 对话里模型可调用的 11 个工具 |
| `electron/main.js` | 窗口、全局快捷键、IPC |
| `src/` | 界面（React + TypeScript） |
| `vendor/pi/` | pi 的安装包，由 pi 仓库的 `scripts/pack-packages.mjs` 生成 |

## 数据位置

设置、模型配置（含 API Key，明文保存、仅当前用户可读）在系统的应用数据目录下（macOS 为 `~/Library/Application Support/Toduo`）。待办和报告默认在其中的 `data/`，可在设置里改到别处。

## 升级内置的 pi

在 pi 仓库里构建后重新打包，再让本项目指向新的安装包：

```sh
cd <pi 仓库> && npm run build
node scripts/pack-packages.mjs --out <本项目>/vendor/pi --skip-build --force
node scripts/use-local-packages.mjs --manifest <本项目>/vendor/pi/manifest.json --consumer <本项目> --package @earendil-works/pi-coding-agent
cd <本项目> && npm install --ignore-scripts
```

## 第三方组件

AI 内核使用 pi（`@earendil-works/pi-coding-agent`）（MIT 许可证，Copyright (c) 2026 Earendil Inc.），以打包好的 tarball 形式放在 `vendor/pi`，许可证全文见 `vendor/pi/LICENSE`。
