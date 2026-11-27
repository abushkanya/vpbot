import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  Globe,
  Maximize2,
  MoreHorizontal,
  MousePointer2,
  Plus,
  RotateCw,
  X,
} from 'lucide-react';
import type { BotEntity, BrowserSession, BrowserTabItem } from '../types';

interface BrowserPaneProps {
  bot: BotEntity;
  onChangeEngine: (engine: BrowserSession['engine']) => void;
  onOpen: (engine: BrowserSession['engine']) => void;
  onCloseBrowser: () => void;
  onToggleControl: (control: 'agent' | 'user') => void;
  onNavigate: (url: string) => void;
}

type ViewportPreset = 'fill' | 'desktop' | 'mobile';

function makeDefaultTabs(browser: BrowserSession): BrowserTabItem[] {
  if (browser.tabs && browser.tabs.length > 0) return browser.tabs;
  return [
    {
      id: 'tab-1',
      title: browser.title || 'Новая вкладка',
      url: browser.url || 'https://www.google.com',
    },
  ];
}

export const BrowserPane: React.FC<BrowserPaneProps> = ({
  bot,
  onChangeEngine,
  onOpen,
  onCloseBrowser,
  onToggleControl,
  onNavigate,
}) => {
  const { browser } = bot;
  const control = browser.control ?? 'agent';

  const [tabs, setTabs] = useState<BrowserTabItem[]>(() => makeDefaultTabs(browser));
  const [activeTabId, setActiveTabId] = useState<string>(() => makeDefaultTabs(browser)[0].id);
  const [urlDraft, setUrlDraft] = useState(browser.url);
  const [editingUrl, setEditingUrl] = useState(false);
  const [loading, setLoading] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [viewportPreset, setViewportPreset] = useState<ViewportPreset>('fill');
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  // History stack per active session (simple local back/forward)
  const [history, setHistory] = useState<string[]>([browser.url]);
  const [historyIdx, setHistoryIdx] = useState(0);

  // Interactive click ripple & animated AgentCursor
  const [clickPing, setClickPing] = useState<{ x: number; y: number; key: number } | null>(null);
  const [agentCursor, setAgentCursor] = useState<{
    x: number;
    y: number;
    clicking: boolean;
    active: boolean;
  }>({ x: 58, y: 42, clicking: false, active: true });

  const addressInputRef = useRef<HTMLInputElement>(null);

  // Reset local tabs when switching bot
  useEffect(() => {
    const initial = makeDefaultTabs(browser);
    setTabs(initial);
    setActiveTabId(initial[0].id);
    setUrlDraft(browser.url);
    setHistory([browser.url]);
    setHistoryIdx(0);
    setFullscreen(false);
    setShowMoreMenu(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id]);

  // Keep URL draft synced when not editing
  useEffect(() => {
    if (!editingUrl) {
      setUrlDraft(browser.url);
    }
  }, [browser.url, editingUrl]);

  // Subtle autonomous AgentCursor demo animation while agent holds control
  useEffect(() => {
    if (!browser.active || control !== 'agent') return;
    const waypoints = [
      { x: 64, y: 38 },
      { x: 32, y: 55 },
      { x: 52, y: 68 },
      { x: 74, y: 46 },
    ];
    let idx = 0;
    const interval = window.setInterval(() => {
      idx = (idx + 1) % waypoints.length;
      const pt = waypoints[idx];
      setAgentCursor({ x: pt.x, y: pt.y, clicking: false, active: true });
      window.setTimeout(() => {
        setAgentCursor((prev) => ({ ...prev, clicking: true }));
      }, 320);
      window.setTimeout(() => {
        setAgentCursor((prev) => ({ ...prev, clicking: false, active: false }));
      }, 950);
    }, 3600);
    return () => window.clearInterval(interval);
  }, [browser.active, control]);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];

  const triggerLoad = (rawUrl: string, pushHistory = true) => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return;
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const hostTitle = normalized.replace(/^https?:\/\//, '').split('/')[0];

    setLoading(true);
    setTimeout(() => setLoading(false), 380);

    setTabs((prev) =>
      prev.map((t) =>
        t.id === activeTab.id ? { ...t, url: normalized, title: hostTitle } : t
      )
    );
    if (pushHistory) {
      setHistory((prev) => [...prev.slice(0, historyIdx + 1), normalized]);
      setHistoryIdx((idx) => idx + 1);
    }
    onNavigate(normalized);
  };

  const handleSelectTab = (tab: BrowserTabItem) => {
    setActiveTabId(tab.id);
    setUrlDraft(tab.url);
    onNavigate(tab.url);
  };

  const handleNewTab = () => {
    const id = `tab-${Date.now()}`;
    const nextTab: BrowserTabItem = {
      id,
      title: 'Новая вкладка',
      url: 'https://www.google.com',
    };
    setTabs((prev) => [...prev, nextTab]);
    setActiveTabId(id);
    setUrlDraft(nextTab.url);
    onNavigate(nextTab.url);
    if (control === 'agent') {
      onToggleControl('user');
    }
    setTimeout(() => addressInputRef.current?.focus(), 40);
  };

  const handleCloseTab = (e: React.MouseEvent, tabId: string) => {
    e.stopPropagation();
    if (tabs.length <= 1) {
      onCloseBrowser();
      return;
    }
    const next = tabs.filter((t) => t.id !== tabId);
    setTabs(next);
    if (activeTabId === tabId) {
      setActiveTabId(next[next.length - 1].id);
      onNavigate(next[next.length - 1].url);
    }
  };

  const handleBack = () => {
    if (historyIdx <= 0) return;
    const prevUrl = history[historyIdx - 1];
    setHistoryIdx(historyIdx - 1);
    triggerLoad(prevUrl, false);
  };

  const handleForward = () => {
    if (historyIdx >= history.length - 1) return;
    const nextUrl = history[historyIdx + 1];
    setHistoryIdx(historyIdx + 1);
    triggerLoad(nextUrl, false);
  };

  // First click on viewport automatically takes over control (OpenMausBot pattern)
  const handleViewportClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (control === 'agent') {
      onToggleControl('user');
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
    setClickPing({ x, y, key: Date.now() });
    setTimeout(() => setClickPing(null), 450);
  };

  // Empty state when browser is not running (0 RAM used)
  if (!browser.active) {
    return (
      <div className="flex-1 min-h-0 flex flex-col items-center justify-center text-center px-4">
        <Globe className="w-6 h-6 text-zinc-300 mb-2" />
        <div className="text-xs font-medium text-zinc-600">Браузер не запущен</div>
        <div className="text-[11px] text-zinc-400 mt-1 max-w-[235px]">
          Открывается, когда агент заходит на сайт или ты запускаешь его сам (например, чтобы залогиниться).
        </div>

        <div className="mt-4 flex items-center gap-1.5">
          <select
            value={browser.engine}
            onChange={(e) => onChangeEngine(e.target.value as BrowserSession['engine'])}
            className="h-8 px-2 rounded-lg border border-zinc-200 bg-white text-[11px] font-mono text-zinc-700 focus:outline-none focus:border-zinc-400 cursor-pointer"
          >
            <option value="patchright-chromium">patchright-chromium</option>
            <option value="camoufox">camoufox</option>
            <option value="chromium-cdp">chromium-cdp</option>
          </select>
          <button
            type="button"
            onClick={() => onOpen(browser.engine)}
            className="h-8 px-3 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium transition-colors cursor-pointer"
          >
            Запустить
          </button>
        </div>
      </div>
    );
  }

  const renderBrowserSurface = (isFull: boolean) => (
    <div
      className={`flex-1 min-h-0 flex flex-col bg-white overflow-hidden ${
        isFull ? 'h-full' : ''
      }`}
    >
      {/* Row 1: Browser Tabs + Control Gate + Window Actions */}
      <div className="h-9 px-2 border-b border-zinc-200/70 bg-[#FBFBFB] flex items-center justify-between gap-1.5 shrink-0">
        <div className="flex items-center gap-1 overflow-x-auto min-w-0">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTab.id;
            return (
              <div
                key={tab.id}
                onClick={() => handleSelectTab(tab)}
                className={`group h-7 pl-2.5 pr-1.5 rounded-md text-[11px] flex items-center gap-1.5 shrink-0 max-w-[140px] transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-white text-zinc-900 border border-zinc-200/80 shadow-2xs font-medium'
                    : 'text-zinc-500 hover:bg-zinc-200/50 hover:text-zinc-800'
                }`}
              >
                <span className="truncate">{tab.title}</span>
                <button
                  type="button"
                  onClick={(e) => handleCloseTab(e, tab.id)}
                  title="Закрыть вкладку"
                  className="p-0.5 rounded hover:bg-zinc-200/70 text-zinc-400 hover:text-zinc-800 opacity-70 group-hover:opacity-100 cursor-pointer"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            onClick={handleNewTab}
            title="Новая вкладка"
            className="w-6 h-6 rounded-md hover:bg-zinc-200/70 text-zinc-500 hover:text-zinc-900 flex items-center justify-center shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {control === 'agent' ? (
            <button
              type="button"
              onClick={() => onToggleControl('user')}
              className="h-6 px-2 rounded-md bg-zinc-900 hover:bg-zinc-800 text-white text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-sky-400" />
              <span>Перехватить</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onToggleControl('agent')}
              className="h-6 px-2 rounded-md bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/80 text-emerald-800 text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              <span>Вы · Вернуть</span>
            </button>
          )}

          {!isFull ? (
            <button
              type="button"
              onClick={() => setFullscreen(true)}
              title="Развернуть"
              className="w-6 h-6 rounded-md hover:bg-zinc-200/70 text-zinc-500 hover:text-zinc-900 flex items-center justify-center cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setFullscreen(false)}
              title="Свернуть"
              className="w-6 h-6 rounded-md hover:bg-zinc-200/70 text-zinc-500 hover:text-zinc-900 flex items-center justify-center cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}

          {!isFull && (
            <button
              type="button"
              onClick={onCloseBrowser}
              title="Закрыть браузер (освободить RAM)"
              className="w-6 h-6 rounded-md hover:bg-zinc-200/70 text-zinc-400 hover:text-zinc-900 flex items-center justify-center cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Back / Forward / Reload + Address Bar + More Menu */}
      <div className="h-9 px-2 border-b border-zinc-200/70 bg-white flex items-center gap-1 shrink-0">
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={handleBack}
            disabled={historyIdx <= 0}
            title="Назад"
            className="w-6 h-6 rounded-md hover:bg-zinc-100 disabled:opacity-35 text-zinc-600 flex items-center justify-center cursor-pointer disabled:cursor-default"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleForward}
            disabled={historyIdx >= history.length - 1}
            title="Вперёд"
            className="w-6 h-6 rounded-md hover:bg-zinc-100 disabled:opacity-35 text-zinc-600 flex items-center justify-center cursor-pointer disabled:cursor-default"
          >
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => triggerLoad(browser.url, false)}
            title="Обновить"
            className="w-6 h-6 rounded-md hover:bg-zinc-100 text-zinc-600 flex items-center justify-center cursor-pointer"
          >
            <RotateCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* Address Bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            triggerLoad(urlDraft);
            addressInputRef.current?.blur();
          }}
          className="flex-1 min-w-0 flex items-center bg-zinc-100/80 hover:bg-zinc-100 focus-within:bg-white focus-within:ring-1 focus-within:ring-zinc-300 rounded-md px-2 h-6.5 transition-colors"
        >
          <input
            ref={addressInputRef}
            value={editingUrl ? urlDraft : browser.url}
            onChange={(e) => setUrlDraft(e.target.value)}
            onFocus={(e) => {
              setUrlDraft(browser.url);
              setEditingUrl(true);
              queueMicrotask(() => e.target.select());
            }}
            onBlur={() => setEditingUrl(false)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setUrlDraft(browser.url);
                e.currentTarget.blur();
              }
            }}
            className="flex-1 min-w-0 bg-transparent font-mono text-[11px] text-zinc-700 focus:outline-none truncate"
          />
          {browser.url.startsWith('http') && (
            <div className="flex items-center gap-1 ml-1 shrink-0">
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(browser.url);
                  setCopiedUrl(true);
                  setTimeout(() => setCopiedUrl(false), 1200);
                }}
                title="Копировать URL"
                className="p-0.5 text-zinc-400 hover:text-zinc-800 cursor-pointer"
              >
                {copiedUrl ? (
                  <Check className="w-3 h-3 text-emerald-600" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
              </button>
              <a
                href={browser.url}
                target="_blank"
                rel="noreferrer"
                title="Открыть в своём браузере"
                className="p-0.5 text-zinc-400 hover:text-zinc-800"
              >
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          )}
        </form>

        {/* More Menu (Viewport Presets + Engine + Profile) */}
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => setShowMoreMenu((v) => !v)}
            title="Настройки браузера"
            className="w-6 h-6 rounded-md hover:bg-zinc-100 text-zinc-500 hover:text-zinc-900 flex items-center justify-center cursor-pointer"
          >
            <MoreHorizontal className="w-3.5 h-3.5" />
          </button>

          {showMoreMenu && (
            <>
              <div
                className="fixed inset-0 z-20"
                onClick={() => setShowMoreMenu(false)}
              />
              <div className="absolute right-0 top-7.5 z-30 w-56 rounded-xl border border-zinc-200 bg-white shadow-xl p-2 space-y-2.5 text-[11px]">
                <div>
                  <div className="px-1.5 text-[10px] font-medium text-zinc-400 uppercase tracking-wide mb-1">
                    Размер экрана
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        ['fill', 'Авто'],
                        ['desktop', 'Desktop'],
                        ['mobile', 'Mobile'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          setViewportPreset(id);
                          setShowMoreMenu(false);
                        }}
                        className={`py-1 rounded-md text-center cursor-pointer ${
                          viewportPreset === id
                            ? 'bg-zinc-900 text-white font-medium'
                            : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200/70'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="px-1.5 text-[10px] font-medium text-zinc-400 uppercase tracking-wide mb-1">
                    Движок
                  </div>
                  <div className="space-y-0.5">
                    {(
                      ['patchright-chromium', 'camoufox', 'chromium-cdp'] as const
                    ).map((eng) => {
                      const active = browser.engine === eng;
                      return (
                        <button
                          key={eng}
                          type="button"
                          onClick={() => {
                            onChangeEngine(eng);
                            setShowMoreMenu(false);
                          }}
                          className={`w-full px-2 py-1 rounded-md font-mono text-[11px] flex items-center justify-between cursor-pointer transition-colors ${
                            active
                              ? 'bg-zinc-900 text-white'
                              : 'text-zinc-700 hover:bg-zinc-100'
                          }`}
                        >
                          <span>{eng}</span>
                          {active && <Check className="w-3 h-3" />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="pt-1.5 border-t border-zinc-100 px-1.5 flex items-center justify-between text-zinc-500">
                  <span>Профиль кук</span>
                  <span className="font-mono text-zinc-700">{bot.id}</span>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Live Stream Surface (fills 100% remaining height!) */}
      <div
        className={`flex-1 min-h-0 relative flex items-center justify-center overflow-hidden ${
          viewportPreset === 'fill' ? 'bg-zinc-100' : 'bg-zinc-900/95 p-3'
        }`}
      >
        <div
          onClick={handleViewportClick}
          className={`relative overflow-hidden select-none bg-white transition-all ${
            control === 'user'
              ? 'cursor-crosshair ring-1 ring-inset ring-emerald-500/40'
              : 'cursor-pointer'
          } ${
            viewportPreset === 'fill'
              ? 'w-full h-full'
              : viewportPreset === 'desktop'
              ? 'w-full max-w-[960px] aspect-[16/10] rounded-lg shadow-xl'
              : 'h-full max-h-[680px] aspect-[9/19.5] rounded-2xl shadow-xl border-4 border-zinc-800'
          }`}
        >
          {browser.screenshotUrl ? (
            <img
              src={browser.screenshotUrl}
              alt={browser.title}
              draggable={false}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center bg-zinc-50 px-6 text-center">
              <Globe className="w-7 h-7 text-zinc-300 mb-2" />
              <div className="text-xs font-medium text-zinc-700">{browser.title}</div>
              <div className="text-[11px] font-mono text-zinc-400 mt-1">
                {browser.url}
              </div>
              <div className="text-[10.5px] text-zinc-400 mt-2">
                {viewportPreset === 'fill' ? 'fill-viewport' : viewportPreset} ·{' '}
                {browser.engine}
              </div>
            </div>
          )}

          {/* Animated Agent Cursor (fades when idle, disappears when user takes over) */}
          {control === 'agent' && (
            <div
              className="pointer-events-none absolute left-0 top-0 z-20 transition-all duration-300 ease-out"
              style={{
                left: `${agentCursor.x}%`,
                top: `${agentCursor.y}%`,
                opacity: agentCursor.active ? 1 : 0.35,
              }}
            >
              {agentCursor.clicking && (
                <span className="absolute -left-1.5 -top-1.5 w-5 h-5 rounded-full bg-sky-500/30 animate-ping" />
              )}
              <MousePointer2
                className="w-4 h-4 text-sky-600 fill-white drop-shadow"
                strokeWidth={2}
              />
            </div>
          )}

          {/* User click feedback ripple */}
          {clickPing && (
            <span
              key={clickPing.key}
              style={{ left: `${clickPing.x}%`, top: `${clickPing.y}%` }}
              className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 w-5 h-5 rounded-full border-2 border-emerald-400 bg-emerald-400/25 animate-ping z-20"
            />
          )}
        </div>
      </div>
    </div>
  );

  return (
    <>
      {renderBrowserSurface(false)}

      {fullscreen && (
        <div
          className="fixed inset-0 z-50 bg-zinc-950/60 backdrop-blur-[2px] flex items-center justify-center p-5"
          onClick={() => setFullscreen(false)}
        >
          <div
            className="w-full h-full max-w-6xl max-h-[90vh] rounded-2xl border border-zinc-200 shadow-2xl overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            {renderBrowserSurface(true)}
          </div>
        </div>
      )}
    </>
  );
};
