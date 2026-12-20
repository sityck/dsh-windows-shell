// pty-worker.mjs — owns the node-pty conpty instance in a helper node process,
// so terminal output callbacks are NOT delayed by the DSH host main thread.
// Protocol:
//   stdin  : raw bytes  → pty.write
//   stdout : raw bytes  ← pty output
//   ipc    : {type:'init', nodePtyPath, file, args, cwd, env, cols, rows}
//            {type:'resize', cols, rows}
//            {type:'kill'}
//            ← {type:'ready', pid} | {type:'exit', exitCode, signal} | {type:'error', message}
import { createRequire } from 'node:module';

let term = null;

process.on('message', (msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'init') {
    try {
      const pty = createRequire(import.meta.url)(msg.nodePtyPath);
      term = pty.spawn(msg.file, msg.args, {
        name: 'xterm-256color',
        cols: msg.cols || 120,
        rows: msg.rows || 30,
        cwd: msg.cwd,
        env: msg.env || {},
        encoding: null, // deliver Buffer
        // 经典 conpty。不要启用 useConptyDll：DLL 模式在 resize 后会以 ~2 次/秒的频率
        // 持续输出 ESC[6n 光标查询（node-pty 1.2.0-beta 已知行为），造成输出刷屏与延迟。
        useConptyDll: false,
      });
      term.onData((d) => {
        process.stdout.write(Buffer.isBuffer(d) ? d : Buffer.from(String(d), 'utf8'));
      });
      term.onExit(({ exitCode, signal }) => {
        try { process.send({ type: 'exit', exitCode, signal }); } catch {}
        setTimeout(() => process.exit(0), 150);
      });
      try { process.send({ type: 'ready', pid: term.pid }); } catch {}
    } catch (error) {
      try { process.send({ type: 'error', message: String(error?.message || error) }); } catch {}
      setTimeout(() => process.exit(1), 100);
    }
  } else if (msg.type === 'resize' && term) {
    try { term.resize(msg.cols | 0, msg.rows | 0); } catch {}
  } else if (msg.type === 'kill' && term) {
    try { term.kill(); } catch {}
    setTimeout(() => process.exit(0), 400);
  }
});

process.stdin.on('data', (d) => {
  if (term) {
    try { term.write(d); } catch {}
  }
});
process.stdin.resume();
