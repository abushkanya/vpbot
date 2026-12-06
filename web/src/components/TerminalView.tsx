import React, { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { ConsoleSession } from '../types';

interface TerminalViewProps {
  botId: string;
  session: ConsoleSession;
  sigintSignal: number;
  onExitSession: () => void;
}

const ANSI_RESET = '\x1b[0m';
const ANSI_DIM = '\x1b[90m';
const ANSI_CMD = '\x1b[96m';
const ANSI_OK = '\x1b[92m';
const ANSI_ERR = '\x1b[93m';
const ANSI_OUT = '\x1b[37m';

function formatPrompt(user: string, host: string) {
  const sym = user === 'root' ? '#' : '$';
  return `\x1b[32m${user}@${host}\x1b[0m:\x1b[34m~\x1b[0m${sym} `;
}

function runMockShellCommand(cmd: string, user: string, host: string): string | '__CLEAR__' | '__EXIT__' {
  const c = cmd.trim();
  if (!c) return '';
  if (c === 'clear') return '__CLEAR__';
  if (c === 'exit' || c === 'logout') return '__EXIT__';
  if (c === 'whoami') return user;
  if (c === 'hostname') return host;
  if (c === 'pwd') return user === 'root' ? '/root' : `/home/${user}`;
  if (c === 'ls' || c.startsWith('ls ')) {
    return 'backups/  deploy.sh  docker-compose.yml  nginx.conf  train_guard_3b.py';
  }
  if (c.startsWith('df')) {
    return [
      'Filesystem      Size  Used Avail Use% Mounted on',
      '/dev/vda1       200G   56G  144G  28% /',
      'tmpfs           7.8G  1.2M  7.8G   1% /dev/shm',
    ].join('\r\n');
  }
  if (c.startsWith('uptime')) {
    return ' 10:28:14 up 18 days,  4:12,  1 user,  load average: 0.24, 0.31, 0.28';
  }
  if (c.includes('nginx -t')) {
    return 'nginx: the configuration file /etc/nginx/nginx.conf syntax is ok\r\nnginx: configuration file /etc/nginx/nginx.conf test is successful';
  }
  if (c === 'help') {
    return 'Локальный PTY-мок (до подключения бэкенда): ls, pwd, whoami, df -h, uptime, nginx -t, clear, exit, Ctrl+C, Ctrl+L';
  }
  return `\x1b[92mexecuted\x1b[0m "${c}" on ${host} (exit 0)`;
}

export const TerminalView: React.FC<TerminalViewProps> = ({
  botId,
  session,
  sigintSignal,
  onExitSession,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const controlRef = useRef(session.control);
  const statusRef = useRef(session.status);
  const onExitRef = useRef(onExitSession);

  controlRef.current = session.control;
  statusRef.current = session.status;
  onExitRef.current = onExitSession;

  const bufferRef = useRef('');
  const historyRef = useRef<string[]>([]);
  const historyIdxRef = useRef(-1);
  const prevControlRef = useRef(session.control);
  const prevSigintRef = useRef(sigintSignal);

  // Mount fresh xterm instance whenever session.id changes
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: session.control === 'user' && session.status === 'live',
      cursorStyle: session.control === 'user' ? 'block' : 'underline',
      fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
      fontSize: 11.5,
      lineHeight: 1.38,
      scrollback: 5000,
      convertEol: true,
      theme: {
        background: '#09090b',
        foreground: '#e4e4e7',
        cursor: '#34d399',
        cursorAccent: '#09090b',
        selectionBackground: 'rgba(96, 165, 250, 0.3)',
        black: '#18181b',
        red: '#f87171',
        green: '#34d399',
        yellow: '#fbbf24',
        blue: '#60a5fa',
        magenta: '#c084fc',
        cyan: '#38bdf8',
        white: '#e4e4e7',
        brightBlack: '#71717a',
        brightRed: '#fca5a5',
        brightGreen: '#6ee7b7',
        brightYellow: '#fde047',
        brightBlue: '#93c5fd',
        brightMagenta: '#d8b4fe',
        brightCyan: '#7dd3fc',
        brightWhite: '#ffffff',
      },
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(el);
    fitAddon.fit();

    termRef.current = term;
    bufferRef.current = '';
    historyRef.current = [];
    historyIdxRef.current = -1;
    prevControlRef.current = session.control;

    const prompt = formatPrompt(session.user, session.host);

    // If session is bound to a real backend serverId, bridge over WebSocket PTY
    let ws: WebSocket | null = null;
    let wsConnected = false;

    if (session.serverId) {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws/console/${encodeURIComponent(
        session.serverId
      )}?bot_id=${encodeURIComponent(botId)}`;
      try {
        ws = new WebSocket(wsUrl);
        wsRef.current = ws;
        ws.onopen = () => {
          wsConnected = true;
          ws?.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
          if (controlRef.current === 'user') term.focus();
        };
        ws.onmessage = (ev) => {
          if (typeof ev.data === 'string') {
            term.write(ev.data);
          }
        };
        ws.onclose = () => {
          if (wsConnected) {
            term.writeln(`\r\n${ANSI_DIM}[disconnected]${ANSI_RESET}`);
            onExitRef.current();
          }
        };
      } catch {
        ws = null;
      }
    }

    if (!session.serverId) {
      // Write initial mock lines
      for (const line of session.lines) {
        const color =
          line.type === 'cmd'
            ? ANSI_CMD
            : line.type === 'ok'
            ? ANSI_OK
            : line.type === 'err'
            ? ANSI_ERR
            : line.type === 'sys'
            ? ANSI_DIM
            : ANSI_OUT;
        term.writeln(`${color}${line.text}${ANSI_RESET}`);
      }

      if (session.control === 'user' && session.status === 'live') {
        term.write(prompt);
        term.focus();
      }
    }

    const replaceInputLine = (nextText: string) => {
      const clearLen = bufferRef.current.length;
      if (clearLen > 0) {
        term.write('\b \b'.repeat(clearLen));
      }
      bufferRef.current = nextText;
      if (nextText) {
        term.write(nextText);
      }
    };

    const dataDisposable = term.onData((data) => {
      if (statusRef.current !== 'live' || controlRef.current !== 'user') {
        return;
      }

      // Live WebSocket PTY mode
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(data);
        return;
      }

      // Ctrl+C
      if (data === '\x03') {
        bufferRef.current = '';
        historyIdxRef.current = -1;
        term.write('^C\r\n' + prompt);
        return;
      }

      // Ctrl+L (clear)
      if (data === '\x0c') {
        term.clear();
        term.write('\x1b[H\x1b[2J' + prompt + bufferRef.current);
        return;
      }

      // Enter
      if (data === '\r') {
        const cmd = bufferRef.current;
        term.write('\r\n');
        bufferRef.current = '';
        historyIdxRef.current = -1;

        if (cmd.trim()) {
          historyRef.current = [cmd, ...historyRef.current];
        }

        const res = runMockShellCommand(cmd, session.user, session.host);
        if (res === '__CLEAR__') {
          term.write('\x1b[H\x1b[2J' + prompt);
          return;
        }
        if (res === '__EXIT__') {
          term.writeln(`${ANSI_DIM}[disconnect] PTY session closed (exit 0)${ANSI_RESET}`);
          onExitRef.current();
          return;
        }
        if (res) {
          term.writeln(res);
        }
        term.write(prompt);
        return;
      }

      // Backspace
      if (data === '\x7f' || data === '\b') {
        if (bufferRef.current.length > 0) {
          bufferRef.current = bufferRef.current.slice(0, -1);
          term.write('\b \b');
        }
        return;
      }

      // Arrow Up (history older)
      if (data === '\x1b[A') {
        if (historyRef.current.length > 0) {
          const nextIdx = Math.min(historyIdxRef.current + 1, historyRef.current.length - 1);
          historyIdxRef.current = nextIdx;
          replaceInputLine(historyRef.current[nextIdx]);
        }
        return;
      }

      // Arrow Down (history newer)
      if (data === '\x1b[B') {
        if (historyIdxRef.current <= 0) {
          historyIdxRef.current = -1;
          replaceInputLine('');
        } else {
          const nextIdx = historyIdxRef.current - 1;
          historyIdxRef.current = nextIdx;
          replaceInputLine(historyRef.current[nextIdx]);
        }
        return;
      }

      // Ignore other ANSI escape sequences (left/right arrows, etc. in mock)
      if (data.startsWith('\x1b')) {
        return;
      }

      // Regular printable chars (including paste)
      const sanitized = data.replace(/\r?\n/g, ' ');
      bufferRef.current += sanitized;
      term.write(sanitized);
    });

    const ro = new ResizeObserver(() => {
      try {
        fitAddon.fit();
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
      } catch {
        // ignore if detached
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      dataDisposable.dispose();
      try {
        ws?.close();
      } catch {
        // ignore
      }
      if (wsRef.current === ws) wsRef.current = null;
      term.dispose();
      termRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id]);

  // React to control handoff (agent <-> user) without resetting terminal buffer
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    if (prevControlRef.current === session.control) return;
    prevControlRef.current = session.control;

    term.options.cursorBlink = session.control === 'user' && session.status === 'live';
    term.options.cursorStyle = session.control === 'user' ? 'block' : 'underline';

    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'control', control: session.control }));
    }

    if (session.control === 'user' && session.status === 'live') {
      bufferRef.current = '';
      term.write(
        `\r\n${ANSI_DIM}[vpbot] ввод передан вам · процесс продолжает работу (Ctrl+C — прервать)${ANSI_RESET}\r\n`
      );
      term.focus();
    } else if (session.control === 'agent' && session.status === 'live') {
      bufferRef.current = '';
      term.write(`\r\n${ANSI_DIM}[vpbot] ввод возвращён агенту${ANSI_RESET}\r\n`);
    }
  }, [session.control, session.status, session.user, session.host]);

  // React to external ^C button click
  useEffect(() => {
    if (sigintSignal === prevSigintRef.current) return;
    prevSigintRef.current = sigintSignal;
    const term = termRef.current;
    if (!term || session.status !== 'live') return;
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send('\x03');
      if (session.control === 'user') term.focus();
      return;
    }
    bufferRef.current = '';
    const prompt = formatPrompt(session.user, session.host);
    term.write('^C\r\n' + (session.control === 'user' ? prompt : ''));
    if (session.control === 'user') term.focus();
  }, [sigintSignal, session.status, session.control, session.user, session.host]);

  return (
    <div
      ref={containerRef}
      onClick={() => {
        if (session.control === 'user' && session.status === 'live') {
          termRef.current?.focus();
        }
      }}
      className="flex-1 min-h-0 w-full bg-[#09090b] px-2.5 py-2 overflow-hidden"
    />
  );
};
