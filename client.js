// dsh-windows-shell — web client: terminal panel for composer dock + right sidebar tab.
window.__ModuleLoader__.load({
  id: 'dsh-windows-shell',
  factory(require) {
    const React = require('react');
    const { useState, useEffect, useRef, useCallback } = React;
    const e = React.createElement;

    const NS = 'cmderTerminal';
    const PLACE_KEY = 'dsh.cmderTerminal.place';
    const API = '/plugins/dsh-windows-shell';
    const MAX_CHUNKS = 1500; // rendered span cap
    let t = (k) => k;
    // apply() 时赋值：真正在右侧栏打开终端标签页（openTab 会认领 kind、聚焦并展开侧栏）
    let openCmderTab = null;

    const CSS = `
.dsw-cmder-panel{display:flex;flex-direction:column;gap:8px;
  /* 与对话列同宽并居中：引用 DSH 对话内容宽度变量（默认 748px），窄屏时退化为全宽 */
  width:min(var(--dsh-chat-content-width,748px),100%);margin-inline:auto;min-width:0;
  background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,transparent));
  border:1px solid var(--dsw-alias-border-l2,var(--dsw-alias-border-l1,rgba(127,127,127,.25)));
  border-radius:10px;padding:8px;box-sizing:border-box;font-family:inherit;}
.dsw-cmder-head{display:flex;align-items:center;gap:6px;min-width:0;}
.dsw-cmder-dot{width:8px;height:8px;border-radius:50%;flex:none;background:var(--dsw-alias-border-l2,#888);}
.dsw-cmder-dot.run{background:#34a853;}
.dsw-cmder-dot.stop{background:var(--dsw-alias-state-error-primary,#d93025);}
.dsw-cmder-title{font-size:12px;color:var(--dsw-alias-label-secondary,var(--dsw-alias-label-primary,#666));white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;min-width:0;}
.dsw-cmder-btn{border:none;background:transparent;color:var(--dsw-alias-label-secondary,var(--dsw-alias-label-primary,#666));
  font-size:12px;padding:3px 8px;border-radius:6px;cursor:pointer;white-space:nowrap;flex:none;}
.dsw-cmder-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.15));color:var(--dsw-alias-label-primary,#333);}
.dsw-cmder-chip,.dsw-cmder-mini{display:flex;align-items:center;gap:6px;width:min(var(--dsh-chat-content-width,748px),100%);margin-inline:auto;
  border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.2));
  border-radius:8px;padding:4px 8px;cursor:pointer;color:var(--dsw-alias-label-secondary,#666);font-size:12px;}
.dsw-cmder-chip{background:transparent;}
.dsw-cmder-mini{background:var(--dsw-alias-bg-layer-1,transparent);text-align:left;}
.dsw-cmder-chip:hover,.dsw-cmder-mini:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));}
.dsw-cmder-mini-hint{margin-left:auto;font-size:11px;opacity:.7;}
.dsw-cmder-out{flex:1;min-height:90px;max-height:200px;overflow:auto;margin:0;padding:8px;
  font-family:'Cascadia Mono',Consolas,'Courier New',monospace;font-size:12px;line-height:1.45;
  color:var(--dsw-alias-label-primary,#333);background:var(--dsw-alias-bg-base,transparent);
  border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.15));border-radius:8px;
  white-space:pre-wrap;word-break:break-all;cursor:text;outline:none;}
.dsw-cmder-out:focus{border-color:var(--dsw-alias-border-l4,rgba(76,111,255,.55));}
.dsw-cmder-out::-webkit-scrollbar{width:8px;}
.dsw-cmder-out::-webkit-scrollbar-thumb{background:var(--dsw-alias-scrollbar-bg-l2,rgba(127,127,127,.3));border-radius:4px;}
.dsw-cmder-hint{color:var(--dsw-alias-label-secondary,#888);opacity:.6;font-size:11px;}
.dsw-cmder-cursor{display:inline-block;width:.6em;height:1.15em;margin-left:1px;vertical-align:text-bottom;background:var(--dsw-alias-label-primary,currentColor);opacity:.85;animation:dsw-cmder-blink 1.1s steps(1) infinite;}
@keyframes dsw-cmder-blink{0%,55%{opacity:.85}56%,100%{opacity:.08}}
.dsw-cmder-side{display:flex;flex-direction:column;gap:8px;height:100%;min-height:0;}
.dsw-cmder-side .dsw-cmder-out{flex:1;max-height:none;min-height:0;}
`;

    let styleEl = null;
    function ensureStyle() {
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.textContent = CSS;
        document.head.appendChild(styleEl);
      }
    }

    function getPlace() {
      try {
        const v = localStorage.getItem(PLACE_KEY);
        return v === 'sidebar' ? 'sidebar' : v === 'dock' ? 'dock' : 'collapsed';
      } catch {
        return 'collapsed';
      }
    }
    function setPlace(place) {
      try {
        localStorage.setItem(PLACE_KEY, place);
      } catch {}
      window.dispatchEvent(new CustomEvent('dsh-cmder-place', { detail: place }));
    }
    function usePlace() {
      const [place, setPlaceState] = useState(getPlace);
      useEffect(() => {
        const onChange = (e2) => setPlaceState(e2.detail || getPlace());
        window.addEventListener('dsh-cmder-place', onChange);
        return () => window.removeEventListener('dsh-cmder-place', onChange);
      }, []);
      return place;
    }

    // 键位表提为模块常量，避免每次按键重建
    const CTRL_MAP = {
      c: '\x03', d: '\x04', z: '\x1a', l: '\x0c', u: '\x15', w: '\x17',
      a: '\x01', e: '\x05', k: '\x0b', b: '\x02', f: '\x06', n: '\x0e', p: '\x10', ' ': '\x00',
    };
    const KEY_MAP = {
      Enter: '\r', Backspace: '\x7f', Tab: '\t', Escape: '\x1b',
      ArrowUp: '\x1b[A', ArrowDown: '\x1b[B', ArrowRight: '\x1b[C', ArrowLeft: '\x1b[D',
      Home: '\x1b[H', End: '\x1b[F', Delete: '\x1b[3~', PageUp: '\x1b[5~', PageDown: '\x1b[6~', Insert: '\x1b[2~',
    };

    function GuideIcon() {
      return e('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' },
        e('rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }),
        e('polyline', { points: '7 9 10 12 7 15' }),
        e('line', { x1: 12, y1: 15, x2: 16, y2: 15 }));
    }

    function TerminalPanel({ compact }) {
      const [chunks, setChunks] = useState([]);
      const [alive, setAlive] = useState(null);
      const [label, setLabel] = useState('');
      const [notice, setNotice] = useState('');
      const [focused, setFocused] = useState(false);
      const outRef = useRef(null);
      const stickRef = useRef(true);
      const place = usePlace();

      // SSE 事件经 rAF 合帧：高频输出时每帧只触发一次 setState
      const bufRef = useRef({ appends: [], replaces: new Map() });
      const rafRef = useRef(0);
      const flushBuf = useCallback(() => {
        rafRef.current = 0;
        const { appends, replaces } = bufRef.current;
        bufRef.current = { appends: [], replaces: new Map() };
        if (!appends.length && !replaces.size) return;
        setChunks((prev) => {
          let next = prev;
          if (replaces.size) next = next.map((c) => (replaces.has(c.seq) ? { seq: c.seq, text: replaces.get(c.seq) } : c));
          if (appends.length) {
            next = next.concat(appends);
            if (next.length > MAX_CHUNKS) next = next.slice(next.length - MAX_CHUNKS);
          }
          return next;
        });
      }, []);
      const scheduleFlush = useCallback(() => {
        if (!rafRef.current) rafRef.current = requestAnimationFrame(flushBuf);
      }, [flushBuf]);
      useEffect(() => () => {
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
      }, []);

      useEffect(() => {
        const es = new EventSource(`${API}/stream`);
        es.onmessage = (ev) => {
          let m;
          try {
            m = JSON.parse(ev.data);
          } catch {
            return;
          }
          if (m.type === 'backlog') {
            setChunks(m.chunks || []);
            setAlive(!!m.alive);
            setLabel(m.label || '');
          } else if (m.type === 'data') {
            bufRef.current.appends.push({ seq: m.seq, text: m.text });
            scheduleFlush();
          } else if (m.type === 'replace') {
            bufRef.current.replaces.set(m.seq, m.text);
            scheduleFlush();
          } else if (m.type === 'exit') {
            bufRef.current.appends.push({ seq: m.seq || Date.now(), text: `\n[${t('stateStopped')} code=${m.code}]\n` });
            setAlive(false);
            scheduleFlush();
          } else if (m.type === 'state') {
            setAlive(!!m.alive);
            setLabel(m.label || '');
          }
        };
        es.onerror = () => setAlive(null);
        return () => es.close();
      }, [scheduleFlush]);

      // 自动滚动到底部（用户上滚后暂停跟随）
      useEffect(() => {
        const el = outRef.current;
        if (el && stickRef.current) el.scrollTop = el.scrollHeight;
      });
      const onScroll = () => {
        const el = outRef.current;
        if (el) stickRef.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 24;
      };

      const post = useCallback(async (path, body) => {
        try {
          const res = await fetch(`${API}/${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: body ? JSON.stringify(body) : undefined,
          });
          if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            setNotice(String(data.error || res.status));
          } else {
            setNotice('');
          }
          return res;
        } catch (err) {
          setNotice(String(err));
        }
      }, []);

      // ===== 终端直键输入：按键转发 PTY，由 conpty 回显（cmder 式输入体验） =====
      const keyBufRef = useRef('');
      const keyTimerRef = useRef(null);
      const flushKeys = useCallback(() => {
        const data = keyBufRef.current;
        if (!data) return;
        keyBufRef.current = '';
        if (keyTimerRef.current) { clearTimeout(keyTimerRef.current); keyTimerRef.current = null; }
        post('write', { data });
      }, [post]);
      const sendKey = useCallback((data) => {
        keyBufRef.current += data;
        // 回车立即发送，其余按键 30ms 内合并成一次请求
        if (data.endsWith('\r')) flushKeys();
        else if (!keyTimerRef.current) keyTimerRef.current = setTimeout(flushKeys, 30);
      }, [flushKeys]);
      const onKeyDown = useCallback((ev) => {
        if (ev.metaKey) return; // 浏览器/系统快捷键放行
        const key = ev.key;
        if (ev.ctrlKey && !ev.altKey) {
          // 有选中文本时让 Ctrl+C/A 走浏览器复制
          if ((key === 'c' || key === 'a') && String(window.getSelection?.() || '')) return;
          // Ctrl+V 从剪贴板取文本粘贴（非可编辑元素不触发 paste 事件）
          if (key === 'v') {
            ev.preventDefault();
            navigator.clipboard?.readText?.().then((text) => {
              if (text) sendKey(text.replace(/\r?\n/g, '\r'));
            }).catch(() => {});
            return;
          }
          const mapped = CTRL_MAP[key.toLowerCase()];
          if (mapped !== undefined) {
            ev.preventDefault();
            sendKey(mapped);
          }
          return;
        }
        const mapped = KEY_MAP[key];
        if (mapped !== undefined) {
          ev.preventDefault();
          sendKey(mapped);
          return;
        }
        if (key.length === 1 && !ev.ctrlKey && !ev.altKey) {
          ev.preventDefault();
          sendKey(key);
        }
      }, [sendKey]);
      const onPaste = useCallback((ev) => {
        const text = ev.clipboardData?.getData('text');
        if (text) {
          ev.preventDefault();
          sendKey(text.replace(/\r?\n/g, '\r'));
        }
      }, [sendKey]);
      const onCompositionEnd = useCallback((ev) => {
        if (ev.data) sendKey(ev.data);
      }, [sendKey]);

      // 尺寸去重：只有 cols/rows 真正变化才 POST，避免滚动条出现/消失引发的 resize 风暴
      const lastSizeRef = useRef('');

      const restart = useCallback(async () => {
        setChunks([]);
        stickRef.current = true;
        // 新 PTY 使用配置的默认 cols/rows；清空尺寸签名让下一次 resize 强制发送。
        lastSizeRef.current = '';
        await post('restart');
      }, [post]);

      const resize = useCallback(() => {
        const el = outRef.current;
        if (!el) return;
        const cols = Math.max(20, Math.floor(el.clientWidth / 7.3));
        const rows = Math.max(5, Math.floor(el.clientHeight / 16.5));
        const sig = `${cols}x${rows}`;
        if (sig === lastSizeRef.current) return;
        lastSizeRef.current = sig;
        post('resize', { cols, rows }).catch(() => {});
      }, [post]);

      useEffect(() => {
        const el = outRef.current;
        if (!el || typeof ResizeObserver === 'undefined') return undefined;
        const ro = new ResizeObserver(resize);
        ro.observe(el);
        return () => ro.disconnect();
      }, [resize]);

      const statusClass = alive === null ? '' : alive ? 'run' : 'stop';
      const statusText = alive === null ? t('stateStarting') : alive ? `${t('stateRunning')}${label ? ' · ' + label : ''}` : t('stateStopped');

      const header = e('div', { className: 'dsw-cmder-head' },
        e('span', { className: `dsw-cmder-dot ${statusClass}`, title: statusText }),
        e('span', { className: 'dsw-cmder-title' }, statusText),
        e('button', { className: 'dsw-cmder-btn', onClick: () => setChunks([]), title: t('clear') }, t('clear')),
        e('button', { className: 'dsw-cmder-btn', onClick: restart, title: t('restart') }, t('restart')),
        e('button', {
          className: 'dsw-cmder-btn',
          title: place === 'dock' ? t('toSidebar') : t('toDock'),
          onClick: () => {
            const next = place === 'dock' ? 'sidebar' : 'dock';
            setPlace(next);
            // 切到侧边栏时必须真正打开右侧栏标签页，否则标签栏里看不到
            if (next === 'sidebar' && openCmderTab) openCmderTab();
          },
        }, place === 'dock' ? t('toSidebar') : t('toDock')),
        !compact ? e('button', {
          className: 'dsw-cmder-btn',
          title: t('collapse'),
          onClick: () => setPlace('collapsed'),
        }, '—') : null);

      const output = e('div', {
        className: 'dsw-cmder-out',
        ref: outRef,
        onScroll,
        tabIndex: 0,
        onKeyDown,
        onPaste,
        onCompositionEnd,
        onFocus: () => setFocused(true),
        onBlur: () => setFocused(false),
      },
        !focused ? e('span', { key: '__hint', className: 'dsw-cmder-hint' }, t('clickToType') + '\n') : null,
        chunks.map((c) => e('span', { key: c.seq }, c.text)),
        focused ? e('span', { key: '__cursor', className: 'dsw-cmder-cursor' }) : null);

      const noticeEl = notice ? e('div', { className: 'dsw-cmder-title' }, notice) : null;
      if (compact) {
        return e('div', { className: 'dsw-cmder-side' }, header, output, noticeEl);
      }
      return e('div', { className: 'dsw-cmder-panel' }, header, output, noticeEl);
    }

    // Seat 1: below the composer. Full panel in dock mode; a compact chip once the panel moved to the sidebar;
    // a one-line mini bar when collapsed (click to expand; the shell keeps running in the background).
    function DockEntry() {
      const place = usePlace();
      if (place === 'dock') return e(TerminalPanel, null);
      if (place === 'collapsed') {
        return e('button', {
          className: 'dsw-cmder-mini',
          title: t('expand'),
          onClick: () => setPlace('dock'),
        }, e(GuideIcon), e('span', null, t('tabTitle')), e('span', { className: 'dsw-cmder-mini-hint' }, t('expand')));
      }
      return e('button', {
        className: 'dsw-cmder-chip',
        title: t('toDock'),
        onClick: () => setPlace('dock'),
      }, e(GuideIcon), e('span', null, t('chipBack')));
    }

    // Seat 2: right sidebar tab body — always the full (taller) panel.
    function SidebarBody() {
      return e('div', { className: 'dsw-cmder-side', style: { height: '100%' } }, e(TerminalPanel, { compact: true }));
    }

    return {
      inject: ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs'],
      apply(ctx) {
        ensureStyle();
        const locale = ctx.locale.bind(NS);
        t = locale;

        ctx.effect(() => ctx.locale.register(NS, {
          zh: {
            tabTitle: '终端',
            guideTitle: 'Cmder 终端',
            guideDesc: '在对话下方或侧边栏直接执行本机 shell 命令（cmder）',
            restart: '重启',
            clear: '清屏',
            toSidebar: '移到侧边栏',
            toDock: '移到对话下方',
            chipBack: '终端（点此移回对话下方）',
            clickToType: '点击此处，直接键入命令（Ctrl+C 中断 · Ctrl+V 粘贴 · Tab 补全 · ↑↓ 翻历史）',
            collapse: '收起（后台继续运行）',
            expand: '点击展开终端',
            stateRunning: '运行中',
            stateStopped: '已退出',
            stateStarting: '连接中…',
          },
          en: {
            tabTitle: 'Terminal',
            guideTitle: 'Cmder Terminal',
            guideDesc: 'Run local shell commands (cmder) below the composer or in the sidebar',
            restart: 'Restart',
            clear: 'Clear',
            toSidebar: 'Move to sidebar',
            toDock: 'Move below composer',
            chipBack: 'Terminal (click to move back below composer)',
            clickToType: 'Click here and type directly (Ctrl+C interrupt · Ctrl+V paste · Tab complete · ↑↓ history)',
            collapse: 'Collapse (keeps running in background)',
            expand: 'Click to expand terminal',
            stateRunning: 'Running',
            stateStopped: 'Exited',
            stateStarting: 'Connecting…',
          },
        }));

        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: 'dsh-windows-shell',
          kind: 'cmder',
          priority: 'extension',
          title: () => locale('tabTitle'),
          guide: [{
            order: 60,
            title: () => locale('guideTitle'),
            description: () => locale('guideDesc'),
            icon: GuideIcon(),
          }],
        }));
        openCmderTab = () => {
          try {
            ctx.sidebarRight.openTab('cmder');
          } catch {}
        };

        ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
          { name: 'sidebar.right.pane.tab', key: 'dsh-windows-shell', locale: NS },
          SidebarBody,
        ));

        // 输入框卡片上方的全宽独立行（conversation.input.dock），
        // 与 composer.dock（token 用量 / 缓存命中率条目所在区域）完全分开。
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register(
          { name: 'conversation.input.dock', id: 'cmder-terminal-dock', order: 60, label: () => locale('tabTitle') },
          DockEntry,
        ));
      },
    };
  },
});
