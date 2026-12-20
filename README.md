# dsh-windows-shell — Cmder 风格终端面板

在 DeepSeek Harness 窗口内直接执行本机 shell 命令的终端插件。bash 引擎由 Git for Windows 自动探测提供，终端体验由插件自带的 `shell-profile.sh` 复刻 Cmder 的 `λ` 风格；未找到 bash 时自动回退 cmd / PowerShell。

## 位置

- **默认**：对话输入框下方的常驻终端面板（`conversation.composer.dock`），与对话同宽居中。
- **侧边栏**：点击面板标题栏「移到侧边栏」，终端进入右侧栏「终端」标签页；对话下方留一枚芯片按钮，点它即可移回。
- 位置偏好保存在浏览器 localStorage，刷新后保持。

## 使用

1. **直接在输出区键入**：点击输出区获得焦点后直接打字，按键经约 30ms 合帧转发给 shell，由 conpty 回显（Cmder 式输入体验）；支持 Ctrl+V 粘贴与中文输入法。输出区自动滚动到底部（手动上滚时暂停跟随）。
2. 按钮：**清屏**（仅本地视图）、**重启**（结束当前 shell 并重新启动）、**位置切换**。
3. 对话下方与侧边栏两个视图共享同一台 PTY，内容实时镜像。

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

全部失败时：`auto` 模式回退 cmd/powershell；`bash` 模式在面板输出明确的中文错误提示，不静默降级。

## shell-profile.sh 能力

- `source /etc/profile` 补齐 login 环境（MSYSTEM/PATH）；失败不中断
- `HOME` 兜底（未设置时由 `USERPROFILE` 换算）；PATH 前插 `$HOME/bin`
- winpty 存在时按 Cmder 逻辑包装 `node` / `python` / `ipython` / `php` / `psql`
- Cmder 别名：`ls`、`ll`、`e.`、`gl`、`vi`、`gs`、`gd`、`ga`、`..`、`...`
- git 提示与补全（`__git_ps1`）；history 10000 条、`ignoreboth:erasedups`
- `λ` 提示符：绿色 `user@host`、黄色路径、青色 git 分支

## 接口

宿主在前缀路由 `/plugins/dsh-windows-shell` 下提供（仅接受本机回环 + 同源请求）：

- `GET /stream` — SSE：`backlog` / `data` / `exit` / `state`
- `GET /state` — 当前终端状态
- `POST /write` `{data}` — 原始字节写入 PTY（返回 204）
- `POST /resize` `{cols,rows}` — 调整 PTY 尺寸（返回 204）
- `POST /restart` — 重启终端

## 说明与限制

- 面板为纯文本渲染（已剥离 ANSI 颜色/控制序列），不是完整 xterm 仿真；交互式全屏程序（vim、htop 等）体验受限。
- 终端由独立 node 工作进程（`pty-worker.mjs`）持有 node-pty，与 DSH 宿主进程隔离；重启终端使用 `taskkill /F /T` 兜底，确保 conpty shell 进程树不残留。
- 修改非 `volatile` 配置字段会重启插件并结束当前终端。
- PTY 固定使用经典 conpty（`useConptyDll: false`）：规避 node-pty 1.2.0-beta ConptyDll 模式在 resize 后持续输出 `ESC[6n` 光标查询造成的刷屏与延迟。

## License

MIT
