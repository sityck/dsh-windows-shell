# Cmder 终端（@local/cmder-terminal）

在 DSH 窗口内直接执行本机 shell 命令的终端面板。bash 侧由 Git for Windows 的 bash.exe 提供引擎（自动探测，不再依赖 cmder 安装目录），终端体验由插件自带的 `shell-profile.sh` 复刻 cmder 的 λ 风格；未找到 bash 时自动回退到 cmd / PowerShell。

## 位置

- **默认**：对话输入框下方的常驻终端面板（`conversation.composer.dock`）。
- **侧边栏**：点击面板标题栏「移到侧边栏」，终端进入右侧栏「终端」标签页；对话下方会显示一枚芯片按钮，点它即可移回。
- 侧边栏标签也可以从右栏「+」引导页的「Cmder 终端」打开。
- 位置偏好保存在浏览器 localStorage（`dsh.cmderTerminal.place`），刷新后保持。

## 使用

1. **直接在输出区键入**：面板是一台直连 PTY 的终端——点击输出区获得焦点后直接打字即可，按键经 30ms 合帧转发给 shell，由 conpty 回显（cmder 式输入体验）；粘贴支持 Ctrl+V 与中文输入法。输出区自动滚动到底部（手动上滚时暂停跟随）。
2. 按钮：**清屏**（仅本地视图）、**重启**（结束当前 shell 并重新启动）、**位置切换**。
3. 同一终端被对话下方与侧边栏两个视图共享（同一个 PTY），内容实时镜像。

## 配置（设置 → 插件 → Cmder 终端）

| 字段 | 说明 | 默认 |
|---|---|---|
| `shellPath` | bash.exe 完整路径（留空自动探测） | 空 |
| `shell` | `auto` / `bash` / `cmd` / `powershell` | `auto` |
| `cwd` | 终端初始工作目录 | 用户主目录 |
| `cols` / `rows` | 初始终端尺寸 | 120 / 30 |
| `stripAnsi` | 剥离 ANSI 转义序列（纯文本面板建议开启） | 开 |
| `useHelperProcess` | 在独立辅助进程中持有 PTY | 开 |

### bash 自动探测顺序

1. `shellPath` 配置项（非空且存在）
2. `C:\Program Files\Git\bin\bash.exe`、`C:\Program Files (x86)\Git\bin\bash.exe`
3. 旧位置 `D:\cmder\vendor\git-for-windows\bin\bash.exe`
4. PATH 上的 `where bash.exe` 第一个结果（跳过 System32 下的 WSL bash）

全部失败返回空：`auto` 模式回退 cmd/powershell；`bash` 模式在面板输出明确的中文错误提示，不静默降级。

### bash 启动方式

检测到 bash 后以 `bash --noprofile --rcfile <插件目录>\shell-profile.sh -i` 启动，环境注入 `TERM=xterm-256color`、`LANG=zh_CN.UTF-8`（不再设置 `CMDER_ROOT`）。cmd/powershell 计划不注入任何 profile 参数。

## 自研 shell-profile.sh 能力清单

- `source /etc/profile`（补齐 login 环境的 MSYSTEM/PATH；失败不中断）
- `HOME` 兜底：未设置时由 `USERPROFILE` 经 `cygpath -u`（或手写 `/c/` 转换）得出
- PATH 前插 `$HOME/bin`（自动创建目录）
- winpty 存在时按 cmder 逻辑包装 `node` / `python` / `ipython` / `php` / `psql`
- 别名：`ls`（cmder 默认参数）、`ll`、`e.`、`gl`、`vi`，以及补充的 `gs`、`gd`、`ga`、`..`、`...`
- 补全：source `/etc/profile.d/git-prompt.sh`（提供 `__git_ps1` 与 git 补全）
- history：`HISTSIZE`/`HISTFILESIZE=10000`、`HISTCONTROL=ignoreboth:erasedups`、`shopt -s histappend`
- λ 提示符：绿色 `user@host`、黄色路径、青色 git 分支、换行 `λ `（面板 stripAnsi 对颜色无影响）

## 接口

宿主在前缀路由 `/plugins/cmder-terminal` 下提供（仅接受本机回环 + 同源请求）：

- `GET /stream` — SSE：`backlog`（历史输出）、`data`（增量）、`exit`、`state`
- `GET /state` — 当前终端状态
- `POST /write` `{data}` — 原始字节写入 PTY（按键/粘贴的唯一入口；成功返回 204 空响应）
- `POST /resize` `{cols,rows}` — 调整 PTY 尺寸（成功返回 204 空响应）
- `POST /restart` — 重启终端

## 说明与限制

- 面板为纯文本渲染（已剥离 ANSI 颜色/控制序列），不是完整 xterm 仿真；交互式全屏程序（vim、htop 等）体验受限。
- 终端由独立 node 工作进程（`pty-worker.mjs`，ELECTRON_RUN_AS_NODE）持有 node-pty，与 DSH 宿主进程隔离；重启终端使用 `taskkill /F /T` 兜底，确保 conpty shell 进程树不残留。
- 修改非 `volatile` 配置字段会重启插件并结束当前终端。
- **鉴权**：新版 DSH 的 Web 路由默认要求浏览器登录（cookie）。本插件路由声明了 `auth` selector——本机回环地址放行为 anonymous，保持本机工具/探针可直接调用；非回环请求仍要求登录。注意 selector 里 `request.url` 是「路径 + 占位 base」，hostname 无意义，真实客户端地址须读 `request.socket.remoteAddress`。
- 已修复的性能问题：node-pty 1.2.0-beta 的 ConptyDll 模式在 resize 后会以 ~2 次/秒持续输出 `ESC[6n` 光标查询，造成输出刷屏与秒级延迟；PTY 现固定使用经典 conpty（`useConptyDll: false`），实测命令回显延迟 15-30ms。
- 其余性能要点：SSE 广播对每条消息只 `JSON.stringify` 一次（逐订阅者写出）；ANSI 剥离正则为模块级常量；`/write`、`/resize` 返回 204 空响应省去 JSON 序列化；bash 探测结果缓存（不再每次启动跑 `where`）；环形缓冲在 chunk 上缓存字节长度。
- 实测基准（bench.mjs，2026-12-20）：单键回显 p50 ≈ 2-3ms；回车→输出 ≈ 100ms（conpty 帧合并所致，无感）；2MB 输出经 SSE 完整送达（≈0.9MB/s 含协议开销）；重启到提示符 <1s。
