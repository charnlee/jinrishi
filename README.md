<div align="center">

<img src="build/icon.png" width="128" alt="今日事图标">

# 今日事 Jinrishi

**记下今天的事，日报和周报交给 AI。**

一个轻量的桌面待办应用：每天一页待办，一键生成日报、周报，<br>
还有一个能直接动手操作应用的对话助手。数据全部存在你自己的电脑上。

![今日事主界面：待办分组与对话助手](docs/screenshots/chat-tools.png)

</div>

## 为什么做这个

写日报、周报的时候，最费劲的不是写，而是回忆「我这周到底干了什么」。

今日事的思路很简单：平时只管随手记待办、勾完成，顺手写一句结果；到了要交报告的时候，AI 根据这些记录直接写好，你只需要看一眼、改两句、复制走。

## 功能

### 每天一页待办

- **分组与折叠**：按项目分组，可折叠、改名、拖拽移动；分组会自动延续到第二天
- **自动顺延**：没做完的事第二天自动带过来，并标出已经顺延了几天
- **完成备注**：勾完成时写一句结果，日报会因此具体得多
- **月历**：哪天有事没做完一目了然，点一下就跳过去

![待办分组](docs/screenshots/todo.png)

### 一键日报、周报

根据当天（或当周）的待办、完成备注和已有日报生成报告。报告模板可以自己改，生成后可以继续编辑、重新生成、一键复制。

![AI 生成的日报](docs/screenshots/report.png)

### 能动手的对话助手

不只是聊天——助手可以通过工具直接操作应用：添加和完成待办、生成报告、切换页面、修改设置。

- **过程可见**：每一步调用了什么工具、传了什么参数、结果如何，都能展开查看
- **危险操作先确认**：删除待办、修改设置默认会先问你，每类操作的权限都可以单独调整
- **可以撤销**：助手做的改动一键撤回

![对话助手的回复](docs/screenshots/chat-markdown.png)

### 命令行：让别的 Agent 也能记待办

在「设置 › 命令行工具」里点「安装」，就能在终端里用 `jrs` 查看和修改待办。Claude Code、Codex 这类能运行命令的 Agent 也可以用它，把做完的事、发现要做的事记进今日事。应用开着时，列表会自动刷新。

```sh
jrs add --done "修复登录页白屏" --tag 开发 --from "Claude Code"   # 记一件做完的事
jrs add "补充登录模块的单元测试" --due 周五                         # 记一条待办，带截止日期
jrs list --open --json                                             # 查看今天没做完的
jrs done 3                                                         # 按编号完成（也可以写内容里的一段文字）
jrs help                                                           # 全部用法
```

- 不用打开应用也能用，规则和界面里一样：截止日期识别、分组、顺延都相同
- Agent 加的待办旁边会标出来源，比如「Claude Code」
- 设置页里有一段现成的说明，复制后贴进 Agent 的配置文件（比如 `CLAUDE.md`、`AGENTS.md`），它就知道什么时候该记一笔
- 命令会装到 `~/.local/bin/jrs`，不需要管理员密码。如果终端提示找不到，设置页会告诉你怎么把这个目录加进 PATH

### 浅色与深色

| 深色主题 | 设置 |
|---|---|
| ![深色主题](docs/screenshots/dark.png) | ![设置页](docs/screenshots/settings.png) |

## 你的数据只在本机

- 待办是每天一个 JSON 文件，报告是 Markdown 文件，随时可以用别的工具打开
- 数据目录可以自己指定，比如放进网盘同步的文件夹
- 没有账号、没有云端；只有在生成报告或使用助手时，相关内容才会发给**你自己配置的**模型服务

## 模型

自带 AI 内核，不需要另外安装任何东西。模型由你自己接入：

- 任何 OpenAI 或 Anthropic 兼容的接口（填 Base URL 和 API Key）
- 或者给内置的服务商直接填 API Key

对话和写报告可以分别选用不同的模型。

## 开始使用

### 下载安装包（macOS，Apple 芯片）

到 [Releases](https://github.com/charnlee/jinrishi/releases/latest) 下载 `Jinrishi-<版本>-arm64.dmg`，打开后把「今日事」拖进「应用程序」。

安装包目前没有代码签名，第一次打开时 macOS 会拦截并提示「已损坏」或「无法验证开发者」。在终端执行下面这行后再打开即可：

```sh
xattr -cr /Applications/今日事.app
```

打开后，到 **设置 › 模型** 添加一个模型服务，日报、周报和助手就可以用了。

Intel 芯片的 Mac、Windows 和 Linux 暂时没有安装包，可以从源码运行。

### 从源码运行

需要 Node.js 22.12 或更高版本：

```sh
git clone https://github.com/charnlee/jinrishi.git
cd jinrishi
npm install --ignore-scripts
npm start
```

首次启动时会自动下载 Electron 运行环境，需要等一会儿。

想打成独立应用：

```sh
npm run pack   # 应用目录，输出到 release/
npm run dist   # 安装包（macOS 为 dmg）
```

> 打出来的应用目前没有代码签名。只在 macOS 上实际运行过，Windows 和 Linux 尚未验证。

### 快捷键

| 快捷键 | 作用 |
|---|---|
| `⌘N` | 新建待办 |
| `⌘1` / `⌘2` / `⌘3` | 待办 / 日报 / 周报 |
| `⌘L` | 打开或关闭助手 |
| `⌘,` | 设置 |
| `⌥Space` | 全局快速添加（可在设置里修改） |

## 接下来

- [x] 让其他 Agent 接入：命令行 `jrs`
- [ ] MCP 服务，方便不能运行命令的客户端接入
- [ ] 菜单栏常驻，需要时才打开主界面
- [ ] 代码签名，以及 Intel Mac、Windows、Linux 的安装包

## 开发

```sh
npm run dev            # 开发模式，界面改动即时刷新
npm run typecheck      # 类型检查
npm run smoke          # 不开界面，用本地假模型把数据层、AI 内核和工具整条链路跑一遍
npm run shots          # 用假模型启动真实应用，自动操作并截图检查
npm run real           # 用真实模型跑一遍核心流程（需在 .env 里写 deepseek_api_key）
npm run readme-shots   # 重新生成本页用到的截图
npm run icon           # 由 build/icon.svg 重新生成应用图标
```

本页的截图由 `npm run readme-shots` 用演示数据和本地假模型自动生成。

| 路径 | 内容 |
|---|---|
| `electron/store.js` | 数据层：每天一个 JSON、每篇报告一个 Markdown、设置 |
| `electron/agent.js` | 封装 AI 内核：模型服务配置、写报告、带工具的对话、确认与撤销 |
| `electron/tools.js` | 助手可以调用的工具 |
| `electron/main.js` | 窗口、全局快捷键、进程间通信 |
| `src/` | 界面（React + TypeScript） |
| `vendor/pi/` | AI 内核 pi 的安装包 |

技术栈：Electron、React、TypeScript、Vite。

<details>
<summary>数据存放位置</summary>

设置和模型配置在系统的应用数据目录下（macOS 为 `~/Library/Application Support/Jinrishi`）。待办和报告默认在其中的 `data/`，可在设置里改到别处。

API Key 用系统钥匙串加密后保存在本机，配置文件里不出现明文；系统不支持加密时退回为仅当前用户可读的明文文件。对话记录也保存在这个目录下，点「新对话」会清空。

</details>

<details>
<summary>升级内置的 pi</summary>

在 pi 仓库里构建后重新打包，再让本项目指向新的安装包：

```sh
cd <pi 仓库> && npm run build
node scripts/pack-packages.mjs --out <本项目>/vendor/pi --skip-build --force
node scripts/use-local-packages.mjs --manifest <本项目>/vendor/pi/manifest.json --consumer <本项目> --package @earendil-works/pi-coding-agent
cd <本项目> && npm install --ignore-scripts
```

</details>

## 致谢

AI 内核使用 [pi](https://github.com/earendil-works/pi)（`@earendil-works/pi-coding-agent`，MIT 许可证，Copyright (c) 2026 Earendil Inc.），以打包好的安装包形式放在 `vendor/pi` 随应用分发，许可证全文见 `vendor/pi/LICENSE`。
