// @local/cmder-terminal — host side: one persistent cmder-backed PTY + HTTP routes for the web client.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn as cpSpawn, execFile, execFileSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import z from '@deepseek-ai/schemastery';

export const inject = ['subprocess', 'webServer'];

export const Config = z.object({
  shellPath: z.string().default('').description('bash.exe 路径（留空自动探测）'),
  shell: z.union(['auto', 'bash', 'cmd', 'powershell']).default('auto').description('启动的 Shell（auto = 优先 bash）'),
  cwd: z.string().default('').description('终端初始工作目录（留空 = 用户主目录）'),
  cols: z.number().default(120).description('初始列数'),
  rows: z.number().default(30).description('初始行数'),
  stripAnsi: z.boolean().default(true).description('剥离 ANSI 转义序列（纯文本面板建议开启）'),
  useHelperProcess: z.boolean().default(true).description('在独立辅助进程中持有 PTY（隔离宿主主线程，输入输出更跟手）'),
});

// 路由前缀跟随包名：本地开发包与发布包各挂各的路径，互不干扰。
const PKG_NAME = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')).name || 'cmder-terminal';
const PREFIX = `/plugins/${PKG_NAME}`;
const MAX_BUFFER_BYTES = 1024 * 1024; // ring buffer cap
const BACKLOG_BYTES = 200 * 1024; // max backlog sent on SSE connect

// 模块级常量：PTY 每次输出事件都会调用，避免逐事件重建正则。
const RE_CSI = /\x1b\[[0-9;?]*[0-9A-Za-z]/g; // CSI sequences
const RE_OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g; // OSC sequences
const RE_ESC = /\x1b[@-Z\\-_]/g; // other escapes
const RE_CRLF = /\r\n/g;
const RE_CR = /\r/g;

function stripAnsi(value) {
  const s = String(value);
  return s.replace(RE_CSI, '').replace(RE_OSC, '').replace(RE_ESC, '').replace(RE_CRLF, '\n').replace(RE_CR, '');
}

function isLoopback(req) {
  const ra = req.socket.remoteAddress || '';
  return ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // same-origin GET/POST may omit it
  try {
    return new URL(origin).host === (req.headers.host || '');
  } catch {
    return false;
  }
}

export function apply(ctx, config) {
  const state = {
    handle: null,
    alive: false,
    label: '',
    chunks: [], // { seq, text }
    bytes: 0,
    seq: 0,
    subscribers: new Set(), // SSE res objects
    starting: false,
  };

  const pushChunk = (text) => {
    const bytes = Buffer.byteLength(text, 'utf8');
    const chunk = { seq: ++state.seq, text, bytes };
    state.chunks.push(chunk);
    state.bytes += bytes;
    while (state.bytes > MAX_BUFFER_BYTES && state.chunks.length > 1) {
      const dropped = state.chunks.shift();
      state.bytes -= dropped.bytes;
    }
    return chunk;
  };

  const pluginDir = path.dirname(fileURLToPath(import.meta.url));
  const profilePath = path.join(pluginDir, 'shell-profile.sh');

  // 自动探测 bash.exe：① 配置项 ② Program Files 标准位置 ③ D 盘 cmder 旧位置 ④ PATH（排除 WSL System32 bash）
  const fileExists = (p) => {
    try { return !!p && fs.existsSync(p) && fs.statSync(p).isFile(); } catch { return false; }
  };
  let cachedBashPath; // undefined = 未探测；'' = 探测失败也缓存，避免每次启动都跑 where
  const detectBash = () => {
    const configured = (config.shellPath || '').trim();
    if (configured) {
      // 配置变化时以配置为准，且不再缓存空结果
      if (fileExists(configured)) {
        cachedBashPath = configured;
        return configured;
      }
    } else if (cachedBashPath !== undefined) {
      return cachedBashPath;
    }
    const candidates = [
      'C:\\Program Files\\Git\\bin\\bash.exe',
      'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
      'D:\\cmder\\vendor\\git-for-windows\\bin\\bash.exe',
    ];
    for (const c of candidates) {
      if (fileExists(c)) return c;
    }
    try {
      const out = execFileSync('where', ['bash.exe'], { windowsHide: true, encoding: 'utf8' });
      for (const line of String(out).split(/\r?\n/)) {
        const p = line.trim();
        if (!p || /system32/i.test(p)) continue;
        if (fileExists(p)) return p;
      }
    } catch {}
    cachedBashPath = '';
    return '';
  };

  const shellPlans = () => {
    const bashExe = detectBash();
    // TERM 必须显式设置：readline（Delete/方向键/Home/End）依赖 terminfo，
    // 没有它 bash 退回 dumb 终端，\x1b[3~ 等序列不会被解析。
    const baseEnv = { TERM: 'xterm-256color', LANG: 'zh_CN.UTF-8' };
    const bashPlan = bashExe
      ? {
          argv: [bashExe, '--noprofile', '--rcfile', profilePath.split('\\').join('/'), '-i'],
          env: { ...baseEnv },
          label: 'dsh bash',
        }
      : null;
    const plans = {
      bash: bashPlan,
      cmd: { argv: ['cmd.exe'], env: { ...baseEnv }, label: 'cmd' },
      powershell: { argv: ['powershell.exe', '-NoLogo'], env: { ...baseEnv }, label: 'powershell' },
    };
    let order;
    const mode = config.shell || 'auto';
    if (mode === 'bash') order = ['bash', 'powershell'];
    else if (mode === 'cmd') order = ['cmd', 'powershell'];
    else if (mode === 'powershell') order = ['powershell'];
    else order = bashExe ? ['bash', 'cmd', 'powershell'] : ['powershell'];
    return order.map((k) => plans[k]).filter((p) => p && p.argv[0]);
  };

  const resolveCwd = () => {
    const wanted = (config.cwd || '').trim();
    if (wanted && fs.existsSync(wanted) && fs.statSync(wanted).isDirectory()) return wanted;
    return os.homedir();
  };

  async function spawnTerminal() {
    if (state.alive || state.starting) return;
    state.starting = true;
    try {
      const cwd = resolveCwd();
      const cols = Math.max(20, config.cols | 0 || 120);
      const rows = Math.max(5, config.rows | 0 || 30);
      let lastError;
      const plans = shellPlans();
      // shell=bash 时探测失败：明确报错，不静默降级到 powershell。
      if ((config.shell || 'auto') === 'bash' && !plans.some((p) => p.label === 'dsh bash')) {
        const msg = '[bash 未找到] 未检测到可用的 bash.exe。请在插件设置中填写 shellPath（bash.exe 完整路径），或安装 Git for Windows 后重启终端。\n';
        pushChunk(msg);
        broadcast({ type: 'data', seq: state.seq, text: msg });
        broadcast({ type: 'state', alive: false, label: 'bash-missing' });
        state.starting = false;
        return;
      }
      for (const plan of plans) {
        try {
          const handle = config.useHelperProcess !== false
            ? await spawnHelperTerminal(plan, cwd, cols, rows)
            : await ctx.subprocess.spawnTerminal({
                argv: plan.argv,
                cwd,
                env: plan.env,
                cols,
                rows,
                terminalType: 'xterm-256color',
                graceMs: 1000,
              });
          state.handle = handle;
          state.alive = true;
          state.label = plan.label + (handle.helper ? '（独立进程）' : '');
          state.chunks = [];
          state.bytes = 0;
          state.seq = 0;
          pushChunk(`[${plan.label} @ ${cwd}]\n`);
          broadcast({ type: 'data', seq: state.seq, text: `[${plan.label} @ ${cwd}]\n` });
          handle.output.on('data', (text) => {
            const clean = config.stripAnsi ? stripAnsi(String(text)) : String(text);
            if (!clean) return;
            // ConPTY repaints a partially-typed line as "previous + more": coalesce instead of appending duplicates.
            const last = state.chunks[state.chunks.length - 1];
            if (last && !last.text.endsWith('\n') && clean.startsWith(last.text)) {
              last.text = clean;
              broadcast({ type: 'replace', seq: last.seq, text: clean });
              return;
            }
            broadcast({ type: 'data', ...pushChunk(clean) });
          });
          handle.done.then((outcome) => {
            broadcast({ type: 'exit', code: outcome?.exitCode, seq: ++state.seq });
          }).catch(() => {
            // 优雅关闭偶发失败不打扰用户；下方 finally 统一复位。
          }).finally(() => {
            state.alive = false;
            state.handle = null;
            broadcast({ type: 'state', alive: false, label: state.label });
          });
          broadcast({ type: 'state', alive: true, label: state.label });
          return;
        } catch (error) {
          lastError = error;
        }
      }
      const msg = `[启动失败] ${lastError?.message || lastError}\n`;
      broadcast({ type: 'data', ...pushChunk(msg) });
      broadcast({ type: 'state', alive: false, label: 'failed' });
    } finally {
      state.starting = false;
    }
  }

  // ---- Helper-process PTY ------------------------------------------------
  // node-pty 的 conpty 回调跑在持有它的进程里。放宿主进程时，输出投递会被宿主
  // 主线程的繁忙时段拖慢（实测数秒级抖动）。这里把 PTY 挪进一个独立的
  // ELECTRON_RUN_AS_NODE 辅助进程：stdin/stdout 走原始字节，ipc 走控制消息。
  function findNodePtyPath() {
    const exeDir = path.dirname(process.execPath); // DSH 安装目录
    const candidates = [
      path.join(exeDir, 'resources', 'app.asar.unpacked', 'dsh', 'node_modules', 'node-pty'),
      path.join(exeDir, 'resources', 'app.asar', 'dsh', 'node_modules', 'node-pty'),
    ];
    for (const dir of candidates) {
      try {
        const pkg = path.join(dir, 'package.json');
        if (fs.existsSync(pkg)) {
          const json = JSON.parse(fs.readFileSync(pkg, 'utf8'));
          const entry = json.main || 'index.js';
          const full = path.join(dir, entry);
          if (fs.existsSync(full)) return full;
        }
      } catch {}
    }
    return '';
  }

  async function spawnHelperTerminal(plan, cwd, cols, rows) {
    const nodePtyPath = findNodePtyPath();
    if (!nodePtyPath) throw new Error('node-pty not found for helper process');
    const workerPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pty-worker.mjs');
    const child = cpSpawn(process.execPath, [workerPath], {
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true,
    });
    const output = new PassThrough();
    child.stdout.on('data', (d) => output.write(d));
    let childError = '';
    child.stderr.on('data', (d) => { childError = (childError + String(d)).slice(-4000); });
    const done = new Promise((resolve) => {
      let exitInfo = null;
      const finish = () => resolve(exitInfo || { exitCode: null, signal: null });
      child.on('message', (msg) => {
        if (msg?.type === 'exit') { exitInfo = { exitCode: msg.exitCode, signal: msg.signal }; }
      });
      child.on('close', finish);
      child.on('error', () => resolve({ exitCode: null, signal: null }));
    });
    const handle = {
      helper: true,
      pid: 0,
      output,
      done,
      write: (data) => new Promise((resolve, reject) => {
        if (child.stdin.destroyed) return reject(new Error('helper stdin closed'));
        child.stdin.write(Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8'), (err) => (err ? reject(err) : resolve()));
      }),
      resize: (c, r) => { try { child.send({ type: 'resize', cols: c | 0, rows: r | 0 }); } catch {} },
      terminate: async () => {
        try { child.send({ type: 'kill' }); } catch {}
        try { child.kill(); } catch {}
      },
    };
    // wait for ready
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('helper init timeout' + (childError ? `: ${childError}` : ''))), 8000);
      const onMessage = (msg) => {
        if (msg?.type === 'ready') { handle.pid = msg.pid; clearTimeout(timer); child.off('message', onMessage); resolve(); }
        else if (msg?.type === 'error') { clearTimeout(timer); child.off('message', onMessage); reject(new Error('helper: ' + msg.message)); }
      };
      child.on('message', onMessage);
      child.on('close', () => { clearTimeout(timer); reject(new Error('helper exited during init' + (childError ? `: ${childError}` : ''))); });
      try {
        child.send({ type: 'init', nodePtyPath, file: plan.argv[0], args: plan.argv.slice(1), cwd, env: plan.env, cols, rows });
      } catch (error) {
        clearTimeout(timer); reject(error);
      }
    });
    return handle;
  }

  async function terminate() {
    const handle = state.handle;
    state.handle = null;
    state.alive = false;
    if (!handle) return;
    const pid = handle.pid;
    try {
      await handle.terminate();
    } catch {}
    // 兜底：conpty 优雅关闭在 Windows 上偶发杀不掉 shell 进程树，强制结束。
    if (pid) {
      try {
        await new Promise((resolve) => {
          execFile('taskkill', ['/F', '/T', '/PID', String(pid)], { windowsHide: true }, () => resolve());
        });
      } catch {}
    }
  }

  function sendSse(res, message) {
    res.write(`data: ${JSON.stringify(message)}\n\n`);
  }

  /** 一条消息只序列化一次，逐订阅者写出（广播高频输出时避免 N 次 stringify）。 */
  function broadcast(message) {
    if (state.subscribers.size === 0) return;
    const payload = `data: ${JSON.stringify(message)}\n\n`;
    for (const res of state.subscribers) {
      try {
        res.write(payload);
      } catch {}
    }
  }

  function handleStream(req, res) {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    // backlog (tail capped)
    const backlog = [];
    let size = 0;
    for (let i = state.chunks.length - 1; i >= 0; i--) {
      const chunk = state.chunks[i];
      size += chunk.bytes;
      backlog.unshift(chunk);
      if (size > BACKLOG_BYTES) break;
    }
    sendSse(res, { type: 'backlog', chunks: backlog, alive: state.alive, label: state.label });
    state.subscribers.add(res);
    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {}
    }, 15000);
    req.on('close', () => {
      clearInterval(heartbeat);
      state.subscribers.delete(res);
    });
  }

  async function readBody(req, limit = 64 * 1024) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const parts = [];
      req.on('data', (d) => {
        size += d.length;
        if (size > limit) {
          reject(new Error('body too large'));
          req.destroy();
          return;
        }
        parts.push(d);
      });
      req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
      req.on('error', reject);
    });
  }

  function json(res, status, payload) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
  }

  const route = {
    kind: 'prefix',
    path: PREFIX,
    // 新版 DSH 默认所有路由 auth:'required'（浏览器 cookie 登录）。回环地址放行为
    // anonymous，保持本机工具/探针可直接调用；非回环仍要求登录。
    // 注意：request.url 是路径 + 占位 base（http://x），hostname 无意义；
    // 真实客户端地址在 request.socket.remoteAddress。
    auth(request) {
      try {
        const ra = String(request.socket?.remoteAddress || '').replace(/^::ffff:/, '');
        if (ra === '127.0.0.1' || ra === '::1' || ra === 'localhost') return 'anonymous';
      } catch {}
      return 'required';
    },
    async handler(req, res) {
      if (!isLoopback(req) || !sameOrigin(req)) {
        json(res, 403, { error: 'forbidden' });
        return;
      }
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const sub = url.pathname.slice(PREFIX.length) || '/';
      try {
        if (req.method === 'GET' && sub === '/stream') {
          await spawnTerminal();
          handleStream(req, res);
          return;
        }
        if (req.method === 'GET' && sub === '/state') {
          await spawnTerminal();
          json(res, 200, { alive: state.alive, label: state.label });
          return;
        }
        if (req.method === 'POST' && sub === '/write') {
          const body = JSON.parse((await readBody(req)) || '{}');
          if (!state.handle) {
            json(res, 409, { error: 'terminal not running' });
            return;
          }
          await state.handle.write(String(body.data ?? ''));
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.method === 'POST' && sub === '/resize') {
          const body = JSON.parse((await readBody(req)) || '{}');
          if (state.handle) state.handle.resize(Math.max(20, body.cols | 0), Math.max(5, body.rows | 0));
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.method === 'POST' && sub === '/restart') {
          await terminate();
          await spawnTerminal();
          json(res, 200, { ok: true, alive: state.alive, label: state.label });
          return;
        }
        json(res, 404, { error: 'not found' });
      } catch (error) {
        try {
          json(res, 400, { error: String(error?.message || error) });
        } catch {}
      }
    },
  };

  ctx.effect(() => {
    const disposer = ctx.webServer.register(route);
    return () => {
      try {
        disposer();
      } catch {}
      terminate();
    };
  }, 'cmder-terminal routes + pty');
}
