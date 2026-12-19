# MilkCode Desktop 1.2.0

面向 Windows 的 AI 对话与本地智能体工作台。界面由原生 HTML/CSS/JavaScript 构成，桌面壳使用 **C# WinForms（.NET Framework 4.6.2）+ WebView2**，无需 Node.js 运行时或前端构建步骤。

**[下载 Windows x64 版](https://github.com/xuni288/MilkCode/releases/download/v1.2.0/MilkCode-1.2.0-win-x64.zip)** · [更新日志与校验文件](https://github.com/xuni288/MilkCode/releases/tag/v1.2.0) · [首次配置](#首次配置)

![深色主题下的对话首页](docs/chat.png)

<details>
<summary>查看浅色主题与模型设置</summary>

![模型、外观与 MCP 设置](docs/settings.png)

</details>

## 1.2.0 正式版升级说明

- 工作台支持任务暂停、操作审批、工具记录、切换工作区和技能导入。重启后切回原工作区，在原会话选择「从断点继续」。仅恢复最新未结束任务；未返回的操作需先核实结果。
- 文件管理支持新建、重命名、删除文件或空目录，以及编辑 64 KiB 内 UTF-8 文本。永久删除不进回收站。
- 最多 8 个独立 CMD 会话，按行输入、实时读取输出；不是全屏终端模拟器。中断会关闭该会话与子进程，切换工作区前先结束会话。

Windows x64 正式版。下载 `MilkCode-1.2.0-win-x64.zip`，完整解压后启动 `MilkCodeDesktop.exe`。需 WebView2、.NET Framework 4.6.2+ 和系统 winsqlite3.dll。

**升级前请退出旧版，备份整个 `%APPDATA%\MilkCodeDesktop-Release` 目录。** 首次启动会迁移旧配置。不要同时运行新旧版本；回退需要还原原目录。DPAPI 与当前 Windows 用户绑定。

- SQLite 加密快照、写入冲突保护、文件及命令审批。批准命令后以当前用户权限执行，并非沙箱。
- 多供应商配置，支持 Chat Completions、Responses、Anthropic Messages，图片附件和视觉请求。
- 长对话按轮摘录、用量显示、会话搜索、JSON 备份恢复。导出文件为明文，不包含供应商配置；恢复会覆盖会话和记忆。

三协议本地模拟服务流式与非流式共 6 项通过。未做真实付费模型验收，审批弹窗使用模拟返回值测试。

可选组件无限 N 代由 [Minglink](https://github.com/Minglink/dsh-infinite-gen-n) 开发，默认关闭，受[非商业许可](https://github.com/xuni288/MilkCode/blob/v1.2.0/third_party/dsh-infinite-gen-n/LICENSE)约束。

ZIP SHA-256 见同名 `.sha256` 校验文件。

## 下载即用

1. 打开 **[Releases · v1.2.0](https://github.com/xuni288/MilkCode/releases/tag/v1.2.0)**。
2. 下载 `MilkCode-1.2.0-win-x64.zip` 与 `MilkCode-1.2.0-win-x64.zip.sha256`（可选校验）。
3. 将压缩包解压到一个可写目录，运行 `MilkCodeDesktop.exe`。

发行包直接包含可执行文件、界面、内置版本/技能资料与全部运行时依赖，不需要安装 .NET SDK、Node.js 或 Python。

**系统要求**：Windows 10 / 11 x64，已安装 Microsoft Edge WebView2 Runtime（Evergreen）和 .NET Framework 4.6.2 或更高版本（Windows 10/11 通常已自带）。

**校验下载**（PowerShell，在保存 zip 与 sha256 文件的下载目录运行）：

```powershell
$expected = (Get-Content .\MilkCode-1.2.0-win-x64.zip.sha256).Split(' ')[0]
if ((Get-FileHash .\MilkCode-1.2.0-win-x64.zip -Algorithm SHA256).Hash.ToLower() -ne $expected) { throw 'SHA-256 校验失败' }
Expand-Archive .\MilkCode-1.2.0-win-x64.zip -DestinationPath .\MilkCode-1.2.0
.\MilkCode-1.2.0\MilkCodeDesktop.exe
```

## 改了什么

- **1.0.2 界面修复**：窄屏保留会话、技能和智能体侧栏，模型选择与手动填写分行显示，配置不完整时不再显示已配置。

本仓库从原项目源码重建可运行发行版，只处理了与私有服务和个人凭据有关的内容：

- 默认 **Base URL** 留空，删除指向个人私有中转站的默认地址。
- 删除内置提示词及技能文档中的私有中转站保护段；其余提示词正文、技能文档、脚本、素材均保留。
- 仓库只收录运行所需源码与资源，不含真实 API Key、账号信息、历史会话或调试日志。
- **自 1.0.1 起配置隔离**：发行版只读写 `%APPDATA%\MilkCodeDesktop-Release\`，工作目录也位于该配置目录内，不再打开原项目的 `%APPDATA%\MilkCodeDesktop\` 配置、会话、记忆或工作区。即使在同一台电脑、同一个 Windows 账户上与原版并存，首次启动也应是空配置（Base URL 与 API Key 为空）。

> **关于 1.0 的问题**：较早的 v1.0 发行包没有携带任何密钥，但沿用了原项目的配置目录。在同一账户上运行过原版时，它会读取该账户原有的登录配置，所以设置页仍会显示原版保存的 Base URL、已掩码的 API Key 和旧记忆。v1.0 已被 v1.2.0 取代，请删除旧的 v1.0 解压目录后使用新版；不需要、也不应该为了重装而删除原版的配置目录。

## 功能

- **OpenAI 兼容对话**：`/v1/chat/completions`、`/v1/models`，支持流式 / 非流式、多会话、多模型选择与手动填写模型 ID。
- **本地持久化**：会话、模型列表、设置与记忆迁移至 `milkcode.db`，由当前 Windows 用户 DPAPI 加密。
- **智能体工具循环**：终端 / 文件 / 计划 / 目标 / 记忆 / 技能 / 搜索等原生工具，以及可停靠的浏览器面板。
- **MCP 客户端**：本地 STDIO、JSON 导入与 Streamable HTTP（JSON-RPC 2.0 + SSE），每行一个 `名称|URL|可选Bearer`。
- **MilkBreaker 管理器**：内置 3 个 System Prompt 版本（`frost-v4`、`frost-v5-astra6`、`frost-v5-sol56`），也支持新建自定义版本并按周期重注入。
- **技能库**：349 条技能索引与 288 篇内置文档，可在界面浏览、搜索并追加到系统提示词。
- **主题**：石墨黑 / 薄荷绿，白天 / 夜晚 / 跟随系统。
- **可选：无限 N 代适配器**：默认关闭，来自第三方上游项目，受独立非商业许可约束，详见[第三方组件与许可](#第三方组件与许可)。

## 首次配置

1. 打开程序 → **设置** → 填写 **Base URL**，例如 `https://api.openai.com/v1` 或你使用的 OpenAI 兼容网关（末尾带不带 `/v1` 均可）。
2. 选择供应商协议，填写 **API Key**，点击 **拉取模型**，或手动输入模型 ID。
3. 点击 **保存配置** → **测试连接**。配置保存在本机加密数据库中，不会上传到本仓库。
4. 需要 MCP 时，在设置页按 `files|http://127.0.0.1:8765/mcp` 的形式逐行添加服务器；如需鉴权，在末尾加 `|你的令牌`。

## 仓库结构

```text
MilkCode/
├─ PhaseOne.cs                 # SQLite、DPAPI、审批和工作区
├─ MilkCodeDesktop.cs          # WinForms + WebView2 宿主、HTTP/SSE 桥、工具后端
├─ MilkCodeDesktop.csproj      # SDK 风格 net462 项目，引用 WebView2 NuGet 包
├─ ui/
│  ├─ ui.html                  # 主界面（多个标签页）
│  ├─ app.js / agent*.js       # 会话、模型、MilkBreaker、智能体引擎
│  ├─ browser_bridge.js        # 停靠浏览器桥
│  ├─ mcp.js                   # MCP HTTP 客户端
│  ├─ theme.css / app.css / studio.css
│  ├─ data_versions.js         # 内置 MilkBreaker 版本与技能元数据
│  ├─ data_pages.js            # 技能文档正文
│  └─ infinite-gen-n*          # 第三方可选适配器（见许可）
├─ assets/breaker/             # 版本提示词原稿、技能索引、技能文档与资源
├─ third_party/dsh-infinite-gen-n/LICENSE
├─ THIRD_PARTY_NOTICES.md
└─ README.md
```

## 从源码构建

需要 .NET SDK 6 或更高版本（或 Visual Studio 2022 的 MSBuild）；首次还原需要访问 NuGet 源以获取 `Microsoft.Web.WebView2 1.0.2903.40`。

```powershell
git clone https://github.com/xuni288/MilkCode.git
cd MilkCode
dotnet restore .\MilkCodeDesktop.csproj
dotnet build .\MilkCodeDesktop.csproj -c Release -p:Platform=x64
Get-ChildItem .\bin -Recurse -Filter MilkCodeDesktop.exe | Select-Object -ExpandProperty FullName
```

`ui\` 由项目文件自动复制到输出目录。宿主优先加载可执行文件同级的 `ui\ui.html`；若只调整界面，修改或替换 `ui\` 下的文件即可，无需重新编译 C#。

本发行版运行时的独立用户配置目录为 `%APPDATA%\MilkCodeDesktop-Release\`，其中包含 `diag.log`、`WebView2\` 用户数据和 `workspace\` 工作目录。原项目的 `%APPDATA%\MilkCodeDesktop\` 不会被本发行版读取或改写。该目录属于本机运行状态，不应提交到仓库。

## 常见问题

| 现象 | 处理 |
|---|---|
| 启动提示找不到 WebView2 或初始化失败 | 安装 Evergreen WebView2 Runtime，并确认解压目录可写 |
| 解压后双击没有界面 | 查看 `%APPDATA%\MilkCodeDesktop-Release\diag.log` 是否有 `webview ready` |
| 设置页出现以前保存的 Base URL / 密钥 | 确认使用的是 v1.2.0 且运行的是新解压目录内的 EXE；v1.0 会读取同账户原版的 `%APPDATA%\MilkCodeDesktop\`，v1.2.0 只读取独立的 `%APPDATA%\MilkCodeDesktop-Release\` |
| `拉取模型` 返回 401/403 | 检查 API Key、网关是否允许该模型名以及 `/v1/models` 方法 |
| 界面样式或脚本缺失 | 确认 `MilkCodeDesktop.exe` 同级存在完整的 `ui\` 目录 |

## 第三方组件与许可

### Microsoft.Web.WebView2

桌面宿主使用 `Microsoft.Web.WebView2` `1.0.2903.40`。发行压缩包内附带的 WebView2 DLL 为 Microsoft 签名组件，按其随附许可再分发；WebView2 Runtime 本身由 Microsoft Edge 安装。

### 无限 N 代（dsh-infinite-gen-n）2.9.8

可选适配器 `ui/infinite-gen-n.js`、`ui/infinite-gen-n/armor-rules.js`、`ui/infinite-gen-n/lib/` 与 `ui/infinite-gen-n/prompts/` 来自或包含上游项目的衍生作品：

- **项目名称**：无限N代（dsh-infinite-gen-n）
- **原作者**：Minglink（无限一代至四代原作者）
- **项目仓库**：<https://github.com/Minglink/dsh-infinite-gen-n>
- **AI 技术交流论坛**：<https://openorigin.link/>
- **许可**：《无限N代（dsh-infinite-gen-n）非商业开源公益许可协议》
- **许可全文**：[`third_party/dsh-infinite-gen-n/LICENSE`](third_party/dsh-infinite-gen-n/LICENSE)

该组件仅限研究、学习与个人非商业使用；商业用途需取得上游作者书面授权。再分发时必须保留原作者署名、上游链接与许可文本。适配器在程序中默认关闭。详见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。

### 主项目

除第三方组件及第三方 NuGet 依赖外，本仓库未声明其他开源许可证。

## 使用提示

- 智能体启用后可调用终端并读写本地文件，请自行检查即将发送给模型的提示词与工具调用。
- API Key 随 SQLite 快照使用 DPAPI 保护，请保护本机账户并定期轮换密钥。
- 使用第三方模型或网关时，请遵守对应服务条款与所在地区适用法律。
