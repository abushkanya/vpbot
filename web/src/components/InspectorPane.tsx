import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Globe,
  Maximize2,
  Plus,
  RefreshCw,
  Terminal,
  X,
} from 'lucide-react';
import type {
  BotEntity,
  BrowserSession,
  InspectorTab,
  McpServer,
  ServerNode,
} from '../types';
import { TerminalView } from './TerminalView';

interface InspectorPaneProps {
  bot: BotEntity;
  activeTab: InspectorTab;
  allMcps: McpServer[];
  allServers: ServerNode[];
  onChangeTab: (tab: InspectorTab) => void;
  onChangeBrowserEngine: (botId: string, engine: BrowserSession['engine']) => void;
  onOpenBrowser: (botId: string, engine: BrowserSession['engine']) => void;
  onCloseBrowser: (botId: string) => void;
  onToggleBrowserControl: (botId: string, control: 'agent' | 'user') => void;
  onNavigateBrowser: (botId: string, url: string) => void;
  onSaveMemoryFile: (botId: string, fileName: string, content: string) => void;
  onToggleBotMcp: (botId: string, mcpId: string) => void;
  onOpenConsoleSession: (botId: string, serverId: string) => string | undefined;
  onCloseConsoleSession: (botId: string, sessionId: string) => void;
  onToggleConsoleControl: (botId: string, sessionId: string, control: 'agent' | 'user') => void;
  onExitConsoleSession: (botId: string, sessionId: string) => void;
  onClose: () => void;
}

export const InspectorPane: React.FC<InspectorPaneProps> = ({
  bot,
  activeTab,
  allMcps,
  allServers,
  onChangeTab,
  onChangeBrowserEngine,
  onOpenBrowser,
  onCloseBrowser,
  onToggleBrowserControl,
  onNavigateBrowser,
  onSaveMemoryFile,
  onToggleBotMcp,
  onOpenConsoleSession,
  onCloseConsoleSession,
  onToggleConsoleControl,
  onExitConsoleSession,
  onClose,
}) => {
  const [selectedMemIdx, setSelectedMemIdx] = useState(0);
  const [draftContent, setDraftContent] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // Browser interactive state
  const [browserUrlDraft, setBrowserUrlDraft] = useState(bot.browser.url);
  const [browserFullscreen, setBrowserFullscreen] = useState(false);
  const [clickPing, setClickPing] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setBrowserUrlDraft(bot.browser.url);
  }, [bot.id, bot.browser.url]);

  const browserControl = bot.browser.control ?? 'agent';

  const handleBrowserViewportClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (browserControl !== 'user') return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
    setClickPing({ x, y });
    setTimeout(() => setClickPing(null), 450);
  };

  // Interactive console sessions state
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [connectServerId, setConnectServerId] = useState(allServers[0]?.id ?? 'srv-local');
  const [showNewSessionPicker, setShowNewSessionPicker] = useState(false);
  const [sigintSignal, setSigintSignal] = useState(0);

  const activeSession =
    bot.consoleSessions.find((s) => s.id === selectedSessionId) ??
    bot.consoleSessions[0] ??
    null;

  const hasLiveConsole = bot.consoleSessions.some((s) => s.status === 'live');

  const currentMem = bot.memoryFiles[selectedMemIdx] ?? bot.memoryFiles[0];
  const displayMem = draftContent !== null ? draftContent : currentMem?.content ?? '';

  const tabs: { id: InspectorTab; label: string; dot?: boolean }[] = [
    { id: 'console', label: 'Консоль', dot: hasLiveConsole },
    { id: 'browser', label: 'Браузер', dot: bot.browser.active },
    { id: 'memory', label: 'Файлы' },
    { id: 'tools', label: 'Доступ' },
  ];

  const handleSave = () => {
    if (!currentMem) return;
    onSaveMemoryFile(bot.id, currentMem.name, displayMem);
    setDraftContent(null);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1500);
  };

  const handleConnect = (serverId: string) => {
    const newId = onOpenConsoleSession(bot.id, serverId);
    if (newId) setSelectedSessionId(newId);
    setShowNewSessionPicker(false);
  };

  return (
    <aside className="flex flex-col h-full bg-[#FBFBFB] border-l border-zinc-200/70 min-w-0">
      {/* Flat Underline Tabs + Close Button */}
      <div className="h-13 px-3.5 border-b border-zinc-200/70 flex items-center justify-between gap-2 shrink-0">
        <div className="h-full flex items-center gap-4 overflow-x-auto min-w-0">
          {tabs.map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => onChangeTab(t.id)}
                className={`h-full text-xs font-medium border-b-2 transition-colors cursor-pointer shrink-0 flex items-center gap-1.5 ${
                  active
                    ? 'border-zinc-900 text-zinc-900'
                    : 'border-transparent text-zinc-400 hover:text-zinc-700'
                }`}
              >
                <span>{t.label}</span>
                {t.dot && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={onClose}
          title="Закрыть панель"
          className="w-7 h-7 rounded-md hover:bg-zinc-200/60 text-zinc-400 hover:text-zinc-900 flex items-center justify-center transition-colors cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Content */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {/* 1. INTERACTIVE CONSOLE SESSIONS (on-demand PTY) */}
        {activeTab === 'console' && (
          <div className="flex-1 min-h-0 flex flex-col p-3 gap-2.5">
            {!activeSession ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center px-4">
                <Terminal className="w-6 h-6 text-zinc-300 mb-2" />
                <div className="text-xs font-medium text-zinc-600">
                  Нет активных сессий
                </div>
                <div className="text-[11px] text-zinc-400 mt-1 max-w-[230px]">
                  Появляются, когда агент открывает интерактивный шелл или ты подключаешься сам.
                </div>

                <div className="mt-4 flex items-center gap-1.5">
                  <select
                    value={connectServerId}
                    onChange={(e) => setConnectServerId(e.target.value)}
                    className="h-8 px-2 rounded-lg border border-zinc-200 bg-white text-[11px] font-mono text-zinc-700 focus:outline-none focus:border-zinc-400 cursor-pointer"
                  >
                    {allServers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.user}@{s.name.split(' ')[0]}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => handleConnect(connectServerId)}
                    className="h-8 px-3 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium transition-colors cursor-pointer"
                  >
                    Подключиться
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Session tabs + new session button */}
                <div className="flex items-center justify-between gap-1.5 shrink-0">
                  <div className="flex items-center gap-1 overflow-x-auto min-w-0">
                    {bot.consoleSessions.map((s) => {
                      const isSel = s.id === activeSession.id;
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => setSelectedSessionId(s.id)}
                          className={`h-7 px-2 rounded-md text-[11px] font-mono flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer ${
                            isSel
                              ? 'bg-zinc-900 text-white'
                              : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200/70'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              s.status === 'live' ? 'bg-emerald-400' : 'bg-zinc-400'
                            }`}
                          />
                          <span className="truncate max-w-[110px]">{s.title}</span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="relative shrink-0">
                    <button
                      type="button"
                      onClick={() => setShowNewSessionPicker((v) => !v)}
                      title="Открыть новую сессию"
                      className="w-7 h-7 rounded-md hover:bg-zinc-200/70 text-zinc-500 hover:text-zinc-900 flex items-center justify-center transition-colors cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                    {showNewSessionPicker && (
                      <>
                        <div
                          className="fixed inset-0 z-20"
                          onClick={() => setShowNewSessionPicker(false)}
                        />
                        <div className="absolute right-0 top-8 z-30 w-52 rounded-lg border border-zinc-200 bg-white shadow-lg py-1">
                          {allServers.map((srv) => (
                            <button
                              key={srv.id}
                              type="button"
                              onClick={() => handleConnect(srv.id)}
                              className="w-full px-2.5 py-1.5 text-left text-[11px] font-mono text-zinc-700 hover:bg-zinc-100 truncate cursor-pointer"
                            >
                              {srv.user}@{srv.name.split(' ')[0]}
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {/* Active session terminal box */}
                <div className="flex-1 min-h-0 rounded-xl border border-zinc-200/90 bg-zinc-950 text-zinc-100 flex flex-col overflow-hidden">
                  {/* Terminal top bar: host, who controls stdin, takeover / disconnect */}
                  <div className="px-3 py-1.5 border-b border-zinc-800/90 flex items-center justify-between gap-2 text-[11px] shrink-0">
                    <div className="flex items-center gap-2 min-w-0 font-mono text-zinc-400">
                      <span className="truncate">
                        {activeSession.user}@{activeSession.host}
                      </span>
                      <span className="text-zinc-600">·</span>
                      <span
                        className={
                          activeSession.status === 'exited'
                            ? 'text-zinc-500'
                            : activeSession.control === 'agent'
                            ? 'text-sky-400'
                            : 'text-emerald-400'
                        }
                      >
                        {activeSession.status === 'exited'
                          ? 'завершена'
                          : activeSession.control === 'agent'
                          ? 'агент'
                          : 'вы'}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {activeSession.status === 'live' && activeSession.control === 'agent' && (
                        <button
                          type="button"
                          onClick={() =>
                            onToggleConsoleControl(bot.id, activeSession.id, 'user')
                          }
                          className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-[11px] transition-colors cursor-pointer"
                        >
                          Перехватить
                        </button>
                      )}
                      {activeSession.status === 'live' && activeSession.control === 'user' && (
                        <>
                          <button
                            type="button"
                            onClick={() => setSigintSignal((n) => n + 1)}
                            title="Отправить SIGINT (Ctrl+C)"
                            className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-amber-300 font-mono text-[10.5px] transition-colors cursor-pointer"
                          >
                            ^C
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onToggleConsoleControl(bot.id, activeSession.id, 'agent')
                            }
                            className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-[11px] transition-colors cursor-pointer"
                          >
                            Вернуть
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => onCloseConsoleSession(bot.id, activeSession.id)}
                        title="Отключить сессию"
                        className="p-0.5 rounded hover:bg-zinc-800 text-zinc-500 hover:text-zinc-200 transition-colors cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Real xterm.js PTY canvas */}
                  <TerminalView
                    session={activeSession}
                    sigintSignal={sigintSignal}
                    onExitSession={() => onExitConsoleSession(bot.id, activeSession.id)}
                  />

                  {/* Subtle footer only when watching or exited */}
                  {activeSession.status === 'exited' ? (
                    <div className="px-3 py-1.5 border-t border-zinc-800 flex items-center justify-between text-[11px] text-zinc-500 shrink-0">
                      <span>Сессия завершена</span>
                      <button
                        type="button"
                        onClick={() => onCloseConsoleSession(bot.id, activeSession.id)}
                        className="text-zinc-300 hover:text-white cursor-pointer"
                      >
                        Закрыть
                      </button>
                    </div>
                  ) : activeSession.control === 'agent' ? (
                    <button
                      type="button"
                      onClick={() =>
                        onToggleConsoleControl(bot.id, activeSession.id, 'user')
                      }
                      className="px-3 py-1.5 border-t border-zinc-800 text-left text-[11px] text-zinc-500 hover:text-zinc-300 hover:bg-zinc-900/70 transition-colors cursor-pointer shrink-0"
                    >
                      Режим наблюдения · кликни, чтобы перехватить ввод
                    </button>
                  ) : null}
                </div>
              </>
            )}
          </div>
        )}

        {/* 2. BROWSER (on-demand shared browser session) */}
        {activeTab === 'browser' && (
          <div className="flex-1 min-h-0 flex flex-col p-3 gap-2.5 overflow-y-auto">
            {!bot.browser.active ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center px-4">
                <Globe className="w-6 h-6 text-zinc-300 mb-2" />
                <div className="text-xs font-medium text-zinc-600">
                  Браузер не запущен
                </div>
                <div className="text-[11px] text-zinc-400 mt-1 max-w-[230px]">
                  Открывается, когда агент заходит на сайт или ты запускаешь его сам (например, чтобы залогиниться).
                </div>

                <div className="mt-4 flex items-center gap-1.5">
                  <select
                    value={bot.browser.engine}
                    onChange={(e) =>
                      onChangeBrowserEngine(
                        bot.id,
                        e.target.value as BrowserSession['engine']
                      )
                    }
                    className="h-8 px-2 rounded-lg border border-zinc-200 bg-white text-[11px] font-mono text-zinc-700 focus:outline-none focus:border-zinc-400 cursor-pointer"
                  >
                    <option value="patchright-chromium">patchright-chromium</option>
                    <option value="camoufox">camoufox</option>
                    <option value="chromium-cdp">chromium-cdp</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => onOpenBrowser(bot.id, bot.browser.engine)}
                    className="h-8 px-3 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium transition-colors cursor-pointer"
                  >
                    Запустить
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Top control bar */}
                <div className="flex items-center justify-between gap-2 text-[11px] shrink-0">
                  <div className="flex items-center gap-2 min-w-0 font-mono text-zinc-500">
                    <span className="truncate">{bot.browser.engine}</span>
                    <span className="text-zinc-300">·</span>
                    <span
                      className={
                        browserControl === 'agent' ? 'text-sky-600' : 'text-emerald-600 font-medium'
                      }
                    >
                      {browserControl === 'agent' ? 'агент' : 'вы'}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {browserControl === 'agent' ? (
                      <button
                        type="button"
                        onClick={() => onToggleBrowserControl(bot.id, 'user')}
                        className="px-2 py-0.5 rounded-md bg-zinc-900 hover:bg-zinc-800 text-white text-[11px] transition-colors cursor-pointer"
                      >
                        Перехватить
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onToggleBrowserControl(bot.id, 'agent')}
                        className="px-2 py-0.5 rounded-md bg-zinc-200/80 hover:bg-zinc-200 text-zinc-800 text-[11px] transition-colors cursor-pointer"
                      >
                        Вернуть
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setBrowserFullscreen(true)}
                      title="Развернуть на весь экран"
                      className="p-1 rounded-md hover:bg-zinc-200/70 text-zinc-500 hover:text-zinc-900 cursor-pointer"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onCloseBrowser(bot.id)}
                      title="Закрыть браузер"
                      className="p-1 rounded-md hover:bg-zinc-200/70 text-zinc-500 hover:text-zinc-900 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Browser viewport card */}
                <div
                  className={`rounded-xl border bg-white overflow-hidden transition-colors ${
                    browserControl === 'user'
                      ? 'border-emerald-400/80 ring-1 ring-emerald-500/20'
                      : 'border-zinc-200/80'
                  }`}
                >
                  {/* Address bar */}
                  <div className="px-2.5 py-1.5 border-b border-zinc-100 flex items-center justify-between gap-2 text-[11px] font-mono text-zinc-500">
                    {browserControl === 'user' ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          onNavigateBrowser(bot.id, browserUrlDraft);
                        }}
                        className="flex-1 min-w-0"
                      >
                        <input
                          value={browserUrlDraft}
                          onChange={(e) => setBrowserUrlDraft(e.target.value)}
                          className="w-full bg-zinc-50 px-2 py-0.5 rounded border border-zinc-200/80 text-zinc-800 focus:outline-none focus:border-zinc-400"
                        />
                      </form>
                    ) : bot.browser.url.startsWith('http') ? (
                      <a
                        href={bot.browser.url}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1 min-w-0 hover:text-zinc-800 hover:underline underline-offset-2"
                      >
                        <span className="truncate">{bot.browser.url}</span>
                        <ExternalLink className="w-3 h-3 shrink-0" />
                      </a>
                    ) : (
                      <span className="truncate">{bot.browser.url}</span>
                    )}

                    <div className="flex items-center gap-2 shrink-0">
                      {bot.browser.url.startsWith('http') && (
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(bot.browser.url);
                            setCopiedUrl(true);
                            setTimeout(() => setCopiedUrl(false), 1200);
                          }}
                          title="Копировать ссылку"
                          className="hover:text-zinc-800 cursor-pointer"
                        >
                          {copiedUrl ? (
                            <Check className="w-3 h-3 text-emerald-600" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onNavigateBrowser(bot.id, bot.browser.url)}
                        title="Обновить"
                        className="hover:text-zinc-800 cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" />
                      </button>
                    </div>
                  </div>

                  {/* Live viewport */}
                  <div
                    onClick={handleBrowserViewportClick}
                    className={`relative aspect-video bg-zinc-50 flex flex-col items-center justify-center overflow-hidden select-none ${
                      browserControl === 'user' ? 'cursor-crosshair' : ''
                    }`}
                  >
                    {bot.browser.screenshotUrl ? (
                      <img
                        src={bot.browser.screenshotUrl}
                        alt={bot.browser.title}
                        draggable={false}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="px-6 text-center">
                        <div className="text-xs font-medium text-zinc-700">
                          {bot.browser.title}
                        </div>
                        <div className="text-[11px] font-mono text-zinc-400 mt-1">
                          {bot.browser.resolution} · {bot.browser.lastUpdated}
                        </div>
                      </div>
                    )}

                    {clickPing && (
                      <span
                        style={{ left: `${clickPing.x}%`, top: `${clickPing.y}%` }}
                        className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 w-5 h-5 rounded-full border-2 border-emerald-400 bg-emerald-400/20 animate-ping"
                      />
                    )}
                  </div>

                  {/* Watch / interactive footer */}
                  {browserControl === 'agent' ? (
                    <button
                      type="button"
                      onClick={() => onToggleBrowserControl(bot.id, 'user')}
                      className="w-full px-3 py-1.5 border-t border-zinc-100 text-left text-[11px] text-zinc-500 hover:text-zinc-800 hover:bg-zinc-50 transition-colors cursor-pointer"
                    >
                      Режим наблюдения · кликни, чтобы перехватить управление
                    </button>
                  ) : (
                    <div className="px-3 py-1.5 border-t border-zinc-100 flex items-center justify-between text-[11px] text-emerald-700 bg-emerald-50/40">
                      <span>Интерактивный режим (клики и ввод передаются в браузер)</span>
                    </div>
                  )}
                </div>

                {/* Fullscreen interactive modal */}
                {browserFullscreen && (
                  <div
                    className="fixed inset-0 z-50 bg-zinc-950/60 backdrop-blur-[2px] flex items-center justify-center p-6"
                    onClick={() => setBrowserFullscreen(false)}
                  >
                    <div
                      className="w-full max-w-5xl rounded-2xl bg-white border border-zinc-200 shadow-2xl overflow-hidden flex flex-col"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="px-4 py-2.5 border-b border-zinc-200 flex items-center justify-between gap-3 text-xs">
                        <div className="flex items-center gap-2 min-w-0 font-mono text-zinc-600">
                          <span className="truncate">{bot.browser.url}</span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {browserControl === 'agent' ? (
                            <button
                              type="button"
                              onClick={() => onToggleBrowserControl(bot.id, 'user')}
                              className="px-2.5 py-1 rounded-lg bg-zinc-900 text-white text-xs cursor-pointer"
                            >
                              Перехватить
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onToggleBrowserControl(bot.id, 'agent')}
                              className="px-2.5 py-1 rounded-lg bg-zinc-200 text-zinc-800 text-xs cursor-pointer"
                            >
                              Вернуть агенту
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setBrowserFullscreen(false)}
                            className="p-1 rounded-lg hover:bg-zinc-100 text-zinc-500 hover:text-zinc-900 cursor-pointer"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                      <div
                        onClick={handleBrowserViewportClick}
                        className={`relative aspect-video bg-zinc-950 flex items-center justify-center overflow-hidden ${
                          browserControl === 'user' ? 'cursor-crosshair' : ''
                        }`}
                      >
                        {bot.browser.screenshotUrl ? (
                          <img
                            src={bot.browser.screenshotUrl}
                            alt={bot.browser.title}
                            draggable={false}
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <div className="text-zinc-400 text-sm font-mono">
                            {bot.browser.title} ({bot.browser.resolution})
                          </div>
                        )}
                        {clickPing && (
                          <span
                            style={{ left: `${clickPing.x}%`, top: `${clickPing.y}%` }}
                            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 w-6 h-6 rounded-full border-2 border-emerald-400 bg-emerald-400/20 animate-ping"
                          />
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* 4. MEMORY / MD FILES */}
        {activeTab === 'memory' && (
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            <div className="flex items-center gap-1.5 overflow-x-auto">
              {bot.memoryFiles.map((f, idx) => (
                <button
                  key={f.name}
                  onClick={() => {
                    setSelectedMemIdx(idx);
                    setDraftContent(null);
                  }}
                  className={`px-2.5 py-1 rounded-md text-xs font-mono transition-colors cursor-pointer shrink-0 ${
                    idx === selectedMemIdx
                      ? 'bg-zinc-900 text-white'
                      : 'text-zinc-500 hover:bg-zinc-200/60'
                  }`}
                >
                  {f.name}
                </button>
              ))}
            </div>

            {currentMem && (
              <div className="space-y-2">
                <div className="text-[11px] font-mono text-zinc-400 truncate">
                  {currentMem.path}
                </div>
                <textarea
                  value={displayMem}
                  onChange={(e) => setDraftContent(e.target.value)}
                  rows={16}
                  className="w-full font-mono text-xs leading-relaxed text-zinc-800 bg-white border border-zinc-200/80 rounded-xl p-3 focus:outline-none focus:border-zinc-400 resize-y"
                />
                <div className="flex items-center justify-between">
                  <span className="text-xs text-zinc-500">
                    {savedNotice ? 'Сохранено' : ''}
                  </span>
                  <button
                    onClick={handleSave}
                    className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium cursor-pointer"
                  >
                    Сохранить
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 5. TOOLS / ACCESS */}
        {activeTab === 'tools' && (
          <div className="flex-1 overflow-y-auto p-4 space-y-5">
            <div className="space-y-2">
              <div className="text-xs font-medium text-zinc-700">MCP серверы</div>
              <div className="divide-y divide-zinc-200/60 border-y border-zinc-200/60">
                {allMcps.map((mcp) => {
                  const attached = bot.mcpIds.includes(mcp.id);
                  return (
                    <label
                      key={mcp.id}
                      className="py-2 flex items-center justify-between cursor-pointer"
                    >
                      <div className="min-w-0 pr-2">
                        <div className="text-xs font-mono text-zinc-800 truncate">
                          {mcp.name}
                        </div>
                        <div className="text-[11px] text-zinc-400">
                          {mcp.toolsCount} tools · {mcp.transport}
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={attached}
                        onChange={() => onToggleBotMcp(bot.id, mcp.id)}
                        className="accent-zinc-900 w-3.5 h-3.5 cursor-pointer"
                      />
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-zinc-700">SSH доступ</div>
              <div className="space-y-1.5">
                {allServers
                  .filter((s) => bot.serverIds.includes(s.id))
                  .map((s) => (
                    <div
                      key={s.id}
                      className="flex items-center justify-between text-xs py-1"
                    >
                      <span className="text-zinc-800">{s.name}</span>
                      <span className="font-mono text-[11px] text-zinc-400">
                        {s.user}@{s.host}
                      </span>
                    </div>
                  ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
