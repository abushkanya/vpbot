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
  Plus,
  RotateCw,
  X,
} from 'lucide-react';
import type { BotEntity, BrowserSession, BrowserTabItem } from '../types';
import { Select } from './Select';
import { api } from '../lib/api';
import { translate, useI18n } from '../lib/i18n';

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
      title: browser.title || translate('browser.newTab'),
      url: browser.url || 'https://www.google.com',
    },
  ];
}

const normalizeEngine = (eng: BrowserSession['engine']): 'chromium-stealth' | 'chromium-standard' | 'firefox' => {
  if (eng === 'chromium-standard' || eng === 'chromium-cdp') return 'chromium-standard';
  if (eng === 'firefox' || eng === 'camoufox') return 'firefox';
  return 'chromium-stealth';
};

export const BrowserPane: React.FC<BrowserPaneProps> = ({
  bot,
  onChangeEngine,
  onOpen,
  onCloseBrowser,
  onToggleControl,
  onNavigate,
}) => {
  const { t } = useI18n();
  const [liveBrowser, setLiveBrowser] = useState<BrowserSession>(bot.browser);
  const browser = liveBrowser;
  const control = browser.control ?? 'agent';

  const [urlDraft, setUrlDraft] = useState(browser.url);
  const [editingUrl, setEditingUrl] = useState(false);
  const [loading, setLoading] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [viewportPreset, setViewportPreset] = useState<ViewportPreset>('fill');
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  // User click feedback ripple
  const [clickPing, setClickPing] = useState<{ x: number; y: number; key: number } | null>(null);

  const addressInputRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const [hasCanvasFrame, setHasCanvasFrame] = useState(false);
  const pendingWheelRef = useRef<{ dx: number; dy: number; xPct: number; yPct: number } | null>(null);
  const rafWheelRef = useRef<number | null>(null);

  // Keep liveBrowser synced on bot switch or explicit open/close without overwriting live WS frames
  useEffect(() => {
    setLiveBrowser(bot.browser);
    setHasCanvasFrame(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id, bot.browser.active]);

  useEffect(() => {
    if (bot.browser.control) {
      setLiveBrowser((prev) => ({ ...prev, control: bot.browser.control }));
    }
  }, [bot.browser.control]);

  // OpenMausBot / T3Code-style binary JPEG -> <canvas> painter with client-paced ACK backpressure
  useEffect(() => {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws/browser/${encodeURIComponent(bot.id)}`;
    let closed = false;
    let reconnectTimer: number | null = null;
    let decoding = false;
    let waitingJpeg: ArrayBuffer | null = null;

    const paintJpeg = (jpeg: ArrayBuffer, ws: WebSocket) => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ack' }));
        return;
      }
      decoding = true;
      createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }))
        .then((bitmap) => {
          if (closed) {
            bitmap.close();
            return;
          }
          if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
          }
          ctx.drawImage(bitmap, 0, 0);
          bitmap.close();
          setHasCanvasFrame(true);
        })
        .catch(() => {})
        .finally(() => {
          decoding = false;
          if (!closed && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ack' }));
          }
          const next = waitingJpeg;
          waitingJpeg = null;
          if (next && !closed) paintJpeg(next, ws);
        });
    };

    const connect = () => {
      if (closed) return;
      const ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      ws.onmessage = (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          if (decoding) {
            waitingJpeg = ev.data;
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ack' }));
          } else {
            paintJpeg(ev.data, ws);
          }
          return;
        }
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'state' && msg.state) {
            setLiveBrowser((prev) => ({
              ...prev,
              ...msg.state,
              screenshotUrl: prev.screenshotUrl || msg.state.screenshotUrl,
            }));
          }
        } catch {
          // ignore malformed ws message
        }
      };

      ws.onclose = () => {
        if (wsRef.current === ws) wsRef.current = null;
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 1500);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      waitingJpeg = null;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      try {
        wsRef.current?.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    };
  }, [bot.id]);

  const sendWs = (payload: Record<string, unknown>): boolean => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  };

  useEffect(() => {
    setFullscreen(false);
    setShowMoreMenu(false);
  }, [bot.id]);

  // Keep URL draft synced when not editing
  useEffect(() => {
    if (!editingUrl) {
      setUrlDraft(browser.url);
    }
  }, [browser.url, editingUrl]);

  const tabs = makeDefaultTabs(browser);
  const activeTabId = browser.activeTabId && tabs.some((t) => t.id === browser.activeTabId)
    ? browser.activeTabId
    : tabs[0].id;
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];

  const applyBrowserUpdate = (next: BrowserSession) => {
    setLiveBrowser(next);
    if (!editingUrl) {
      setUrlDraft(next.url);
    }
  };

  const triggerLoad = (rawUrl: string) => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return;
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

    setLoading(true);
    api
      .navigateBrowser(bot.id, normalized)
      .then((next) => {
        applyBrowserUpdate(next);
        onNavigate(next.url || normalized);
      })
      .catch(() => {
        onNavigate(normalized);
      })
      .finally(() => setLoading(false));
  };

  const handleSelectTab = (tab: BrowserTabItem) => {
    setLoading(true);
    api
      .selectBrowserTab(bot.id, tab.id)
      .then((next) => applyBrowserUpdate(next))
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  const handleNewTab = () => {
    setLoading(true);
    if (control === 'agent') {
      onToggleControl('user');
    }
    api
      .newBrowserTab(bot.id, 'https://www.google.com')
      .then((next) => {
        applyBrowserUpdate(next);
        setTimeout(() => addressInputRef.current?.focus(), 40);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  const handleCloseTab = (e: React.MouseEvent, tabId: string) => {
    e.stopPropagation();
    if (tabs.length <= 1) {
      onCloseBrowser();
      return;
    }
    setLoading(true);
    api
      .closeBrowserTab(bot.id, tabId)
      .then((next) => applyBrowserUpdate(next))
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  const handleHistory = (action: 'back' | 'forward' | 'reload') => {
    setLoading(true);
    api
      .historyBrowser(bot.id, action)
      .then((next) => applyBrowserUpdate(next))
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  const mapClientToImagePct = (
    clientX: number,
    clientY: number,
    fallbackEl: HTMLElement
  ): { xPct: number; yPct: number } | null => {
    const canvas = canvasRef.current;
    const targetRect = canvas ? canvas.getBoundingClientRect() : fallbackEl.getBoundingClientRect();
    if (!targetRect.width || !targetRect.height) return null;

    let contentLeft = targetRect.left;
    let contentTop = targetRect.top;
    let contentWidth = targetRect.width;
    let contentHeight = targetRect.height;

    if (canvas && canvas.width > 0 && canvas.height > 0) {
      const imgAspect = canvas.width / canvas.height;
      const boxAspect = targetRect.width / targetRect.height;
      if (boxAspect > imgAspect) {
        contentWidth = targetRect.height * imgAspect;
        contentLeft = targetRect.left + (targetRect.width - contentWidth) / 2;
      } else {
        contentHeight = targetRect.width / imgAspect;
        contentTop = targetRect.top + (targetRect.height - contentHeight) / 2;
      }
    }

    const xPct = ((clientX - contentLeft) / contentWidth) * 100;
    const yPct = ((clientY - contentTop) / contentHeight) * 100;
    if (xPct < 0 || xPct > 100 || yPct < 0 || yPct > 100) return null;
    return { xPct, yPct };
  };

  // Click on live browser canvas maps accurately to Chrome viewport %
  const handleViewportClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (control === 'agent') {
      onToggleControl('user');
    }
    const coords = mapClientToImagePct(e.clientX, e.clientY, e.currentTarget);
    if (!coords) return;

    const containerRect = e.currentTarget.getBoundingClientRect();
    const pingX = ((e.clientX - containerRect.left) / containerRect.width) * 100;
    const pingY = ((e.clientY - containerRect.top) / containerRect.height) * 100;
    setClickPing({ x: pingX, y: pingY, key: Date.now() });
    setTimeout(() => setClickPing(null), 450);

    viewportRef.current?.focus();
    if (!sendWs({ action: 'click', xPct: coords.xPct, yPct: coords.yPct })) {
      api
        .clickBrowser(bot.id, coords.xPct, coords.yPct)
        .then((next) => applyBrowserUpdate(next))
        .catch(() => {});
    }
  };

  // Coalesce wheel deltas to one CDP mouseWheel message per animation frame (OpenMausBot StreamSurface pattern)
  const handleViewportWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (control === 'agent') {
      onToggleControl('user');
    }
    const coords = mapClientToImagePct(e.clientX, e.clientY, e.currentTarget);
    const prev = pendingWheelRef.current;
    pendingWheelRef.current = {
      dx: (prev?.dx ?? 0) + e.deltaX,
      dy: (prev?.dy ?? 0) + e.deltaY,
      xPct: coords?.xPct ?? prev?.xPct ?? 50,
      yPct: coords?.yPct ?? prev?.yPct ?? 50,
    };
    if (rafWheelRef.current === null) {
      rafWheelRef.current = requestAnimationFrame(() => {
        rafWheelRef.current = null;
        const w = pendingWheelRef.current;
        pendingWheelRef.current = null;
        if (w && (w.dx !== 0 || w.dy !== 0)) {
          sendWs({
            action: 'wheel',
            deltaX: Math.round(w.dx),
            deltaY: Math.round(w.dy),
            xPct: w.xPct,
            yPct: w.yPct,
          });
        }
      });
    }
  };

  const handleViewportKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (editingUrl) return;
    const specialKeys = new Set([
      'Enter',
      'Backspace',
      'Tab',
      'Escape',
      'Delete',
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'Home',
      'End',
      'PageUp',
      'PageDown',
    ]);
    if (specialKeys.has(e.key)) {
      e.preventDefault();
      if (control === 'agent') onToggleControl('user');
      sendWs({ action: 'key', key: e.key });
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      if (control === 'agent') onToggleControl('user');
      sendWs({ action: 'type', text: e.key, pressEnter: false });
    }
  };

  // Empty state when browser is not running (0 RAM used)
  if (!browser.active) {
    return (
      <div className="flex-1 min-h-0 flex flex-col items-center justify-center text-center px-4">
        <Globe className="w-6 h-6 text-zinc-300 mb-2" />
        <div className="text-xs font-medium text-zinc-600">{t('browser.notRunning')}</div>
        <div className="text-[11px] text-zinc-400 mt-1 max-w-[235px]">
          {t('browser.notRunningDesc')}
        </div>

        <div className="mt-4 flex items-center gap-1.5">
          <Select
            value={normalizeEngine(browser.engine)}
            options={[
              { value: 'chromium-stealth', label: 'chromium-stealth' },
              { value: 'chromium-standard', label: 'chromium-standard' },
              { value: 'firefox', label: 'firefox' },
            ]}
            onChange={(v) => {
              const nextEng = v as BrowserSession['engine'];
              setLiveBrowser((prev) => ({ ...prev, engine: nextEng }));
              onChangeEngine(nextEng);
            }}
            mono
            className="h-8"
          />
          <button
            type="button"
            onClick={() => onOpen(normalizeEngine(browser.engine))}
            className="h-8 px-3 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium transition-colors cursor-pointer"
          >
            {t('browser.launch')}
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
                  title={t('browser.closeTab')}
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
            title={t('browser.newTab')}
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
              <span>{t('inspector.takeOver')}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onToggleControl('agent')}
              className="h-6 px-2 rounded-md bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/80 text-emerald-800 text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              <span>{t('browser.youReturn')}</span>
            </button>
          )}

          {!isFull ? (
            <button
              type="button"
              onClick={() => setFullscreen(true)}
              title={t('browser.expand')}
              className="w-6 h-6 rounded-md hover:bg-zinc-200/70 text-zinc-500 hover:text-zinc-900 flex items-center justify-center cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setFullscreen(false)}
              title={t('browser.collapse')}
              className="w-6 h-6 rounded-md hover:bg-zinc-200/70 text-zinc-500 hover:text-zinc-900 flex items-center justify-center cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}

          {!isFull && (
            <button
              type="button"
              onClick={onCloseBrowser}
              title={t('browser.closeRam')}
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
            onClick={() => handleHistory('back')}
            title={t('common.back')}
            className="w-6 h-6 rounded-md hover:bg-zinc-100 text-zinc-600 flex items-center justify-center cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => handleHistory('forward')}
            title={t('browser.forward')}
            className="w-6 h-6 rounded-md hover:bg-zinc-100 text-zinc-600 flex items-center justify-center cursor-pointer"
          >
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => handleHistory('reload')}
            title={t('common.refresh')}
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
                title={t('browser.copyUrl')}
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
                title={t('browser.openExternal')}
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
            title={t('browser.settings')}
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
                    {t('browser.viewportSize')}
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        ['fill', t('common.auto')],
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
                    {t('browser.engine')}
                  </div>
                  <div className="space-y-0.5">
                    {(
                      ['chromium-stealth', 'chromium-standard', 'firefox'] as const
                    ).map((eng) => {
                      const active = normalizeEngine(browser.engine) === eng;
                      return (
                        <button
                          key={eng}
                          type="button"
                          onClick={() => {
                            setLiveBrowser((prev) => ({ ...prev, engine: eng }));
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
                  <span>{t('browser.cookieProfile')}</span>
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
          ref={viewportRef}
          tabIndex={0}
          onClick={handleViewportClick}
          onWheel={handleViewportWheel}
          onKeyDown={handleViewportKeyDown}
          className={`relative overflow-hidden select-none bg-white transition-all outline-none ${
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
          <canvas
            ref={canvasRef}
            className={`w-full h-full object-contain bg-zinc-50 ${
              hasCanvasFrame ? 'block' : 'hidden'
            }`}
          />
          {!hasCanvasFrame && browser.screenshotUrl ? (
            <img
              src={browser.screenshotUrl}
              alt={browser.title}
              draggable={false}
              className="w-full h-full object-contain bg-zinc-50"
            />
          ) : !hasCanvasFrame ? (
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
          ) : null}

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
