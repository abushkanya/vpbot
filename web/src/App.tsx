import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  INITIAL_APPS,
  INITIAL_BOTS,
  INITIAL_MCPS,
  INITIAL_PROVIDERS,
  INITIAL_SERVERS,
  INITIAL_TRIGGERS,
  INITIAL_VAULT,
} from './data/mockData';
import type {
  BotEntity,
  BrowserSession,
  DocumentAnnotation,
  FormulaCopyMode,
  InspectorTab,
  McpServer,
  NavSection,
  OpenedDocument,
  ProviderConfig,
  ReasoningLevel,
  PublishedApp,
  ServerNode,
  TriggerRule,
  UserProfile,
  VaultSecret,
} from './types';
import { Sidebar } from './components/Sidebar';
import { ChatPane } from './components/ChatPane';
import { InspectorPane } from './components/InspectorPane';
import { PdfAnnotator } from './components/PdfAnnotator';
import { SettingsModal } from './components/SettingsModal';
import { NewBotModal } from './components/NewBotModal';
import { WorkspacePages } from './components/WorkspacePages';
import { LoginPage } from './components/LoginPage';
import { api } from './lib/api';
import { getIntlLocale, translate } from './lib/i18n';

const nowTime = () =>
  new Date().toLocaleTimeString(getIntlLocale(), { hour: '2-digit', minute: '2-digit' });

export function App() {
  const [bots, setBots] = useState<BotEntity[]>(INITIAL_BOTS);
  const [servers, setServers] = useState(INITIAL_SERVERS);
  const [mcps, setMcps] = useState<McpServer[]>(INITIAL_MCPS);
  const [triggers, setTriggers] = useState(INITIAL_TRIGGERS);
  const [apps, setApps] = useState<PublishedApp[]>(INITIAL_APPS);
  const [providers, setProviders] = useState<ProviderConfig[]>(INITIAL_PROVIDERS);
  const [vault, setVault] = useState<VaultSecret[]>(INITIAL_VAULT);
  const [userProfile, setUserProfile] = useState<UserProfile>({
    name: 'Nyaa',
    about:
      '- 15 years of software engineering & DevOps experience.\n- Primary host: VPS 4 vCPU / 16 GB RAM / 200 GB NVMe.\n- Timezone: UTC+9.\n- Flight preferences: direct flights, departure no earlier than 08:00.',
    allowAgentsToEditAbout: true,
    globalRules:
      '- Be concise, direct, and skip corporate fluff.\n- Always request HITL approval before mutating commands on servers or spending money (RunPod).\n- Use connected MCP servers for Gmail, Google Drive, and TikTok instead of the browser.',
  });

  const parseUrlRoute = () => {
    const path = window.location.pathname.replace(/\/+$/, '') || '/';
    const params = new URLSearchParams(window.location.search);
    const settingsOpen = params.get('settings') === '1' || path === '/settings';
    if (path === '/automations') {
      return { section: 'automations' as NavSection, botId: null as string | null, settingsOpen };
    }
    if (path === '/apps') {
      return { section: 'apps' as NavSection, botId: null as string | null, settingsOpen };
    }
    if (path === '/mcp') {
      return { section: 'mcp' as NavSection, botId: null as string | null, settingsOpen };
    }
    const botMatch = path.match(/^\/bots\/([^/]+)$/);
    return {
      section: 'chat' as NavSection,
      botId: botMatch ? decodeURIComponent(botMatch[1]) : null,
      settingsOpen,
    };
  };

  const initialRoute = parseUrlRoute();
  const [activeBotId, setActiveBotId] = useState<string>(initialRoute.botId || 'main');
  const [activeSection, setActiveSection] = useState<NavSection>(initialRoute.section);
  const [inspectorOpen, setInspectorOpen] = useState(
    () => (typeof window !== 'undefined' ? window.innerWidth >= 1024 : true)
  );
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('console');
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = Number(localStorage.getItem('vpbot_sidebar_w'));
    return Number.isFinite(saved) && saved >= 185 && saved <= 500 ? saved : 235;
  });
  const [docPaneWidth, setDocPaneWidth] = useState(() => {
    const saved = Number(localStorage.getItem('vpbot_doc_w'));
    return Number.isFinite(saved) && saved >= 280 ? saved : 480;
  });
  const [inspectorWidth, setInspectorWidth] = useState(() => {
    const savedSide = Number(localStorage.getItem('vpbot_sidebar_w'));
    const sideW = Number.isFinite(savedSide) && savedSide >= 185 && savedSide <= 500 ? savedSide : 235;
    const saved = Number(localStorage.getItem('vpbot_inspector_w'));
    const avail = Math.max(600, window.innerWidth - sideW);
    if (Number.isFinite(saved) && saved >= 260) {
      return Math.min(saved, Math.max(360, avail - 300));
    }
    return Math.max(360, Math.round(avail / 2));
  });

  useEffect(() => {
    localStorage.setItem('vpbot_sidebar_w', String(sidebarWidth));
  }, [sidebarWidth]);

  useEffect(() => {
    localStorage.setItem('vpbot_doc_w', String(docPaneWidth));
  }, [docPaneWidth]);

  useEffect(() => {
    localStorage.setItem('vpbot_inspector_w', String(inspectorWidth));
  }, [inspectorWidth]);
  const [openedDoc, setOpenedDoc] = useState<OpenedDocument | null>(null);
  const [annotations, setAnnotations] = useState<DocumentAnnotation[]>([]);
  const [mobileScreen, setMobileScreen] = useState<'list' | 'detail'>('list');
  const [showNewBotModal, setShowNewBotModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(initialRoute.settingsOpen);

  const [authChecked, setAuthChecked] = useState(false);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [authenticated, setAuthenticated] = useState(true);
  const [authVersion, setAuthVersion] = useState(0);
  const [previewLogin, setPreviewLogin] = useState(
    () => typeof window !== 'undefined' && window.location.pathname === '/login'
  );
  const isPoppingRef = useRef(false);

  // Sync browser URL with active section, active bot, mobile screen, inspector, and settings modal
  useEffect(() => {
    if (previewLogin || !authChecked || (authEnabled && !authenticated)) return;
    const isMobile = typeof window !== 'undefined' && window.innerWidth < 1024;
    const basePath =
      isMobile && mobileScreen === 'list'
        ? '/'
        : activeSection === 'chat'
        ? `/bots/${encodeURIComponent(activeBotId)}`
        : `/${activeSection}`;
    const hash = isMobile && mobileScreen === 'detail' && inspectorOpen ? '#inspector' : '';
    const targetUrl = `${basePath}${showSettingsModal ? '?settings=1' : ''}${hash}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const state = { mobileScreen, inspectorOpen };

    if (isPoppingRef.current) {
      isPoppingRef.current = false;
      return;
    }

    if (currentUrl !== targetUrl) {
      // On initial mount/redirect from '/' on desktop, replace instead of pushing a dead entry
      if (!isMobile && window.location.pathname === '/' && !window.history.state) {
        window.history.replaceState(state, '', targetUrl);
      } else {
        window.history.pushState(state, '', targetUrl);
      }
    }
  }, [
    activeSection,
    activeBotId,
    showSettingsModal,
    mobileScreen,
    inspectorOpen,
    previewLogin,
    authChecked,
    authEnabled,
    authenticated,
  ]);

  useEffect(() => {
    const onPopState = (e: PopStateEvent) => {
      isPoppingRef.current = true;
      const isMobile = window.innerWidth < 1024;
      const r = parseUrlRoute();
      const st = (e.state || {}) as { mobileScreen?: 'list' | 'detail'; inspectorOpen?: boolean };

      setShowSettingsModal(r.settingsOpen);

      if (isMobile) {
        const atRoot = window.location.pathname === '/' && r.section === 'chat' && !r.botId;
        const nextMobileScreen: 'list' | 'detail' =
          st.mobileScreen ?? (atRoot ? 'list' : 'detail');
        const nextInspector =
          nextMobileScreen === 'detail' &&
          (st.inspectorOpen ?? window.location.hash === '#inspector');

        setMobileScreen(nextMobileScreen);
        setInspectorOpen(nextInspector);
        setActiveSection(nextMobileScreen === 'list' ? 'chat' : r.section);
        if (r.botId) setActiveBotId(r.botId);
      } else {
        setActiveSection(r.section);
        if (r.botId) setActiveBotId(r.botId);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const [backendOnline, setBackendOnline] = useState(false);

  // Refresh workspace data whenever Settings modal opens so bot edits to USER.md / RULES.md / Vault / Providers appear immediately
  useEffect(() => {
    if (!showSettingsModal || !backendOnline) return;
    api
      .bootstrap()
      .then((data) => {
        if (data.userProfile) setUserProfile(data.userProfile);
        if (data.providers) setProviders(data.providers);
        if (data.vault) setVault(data.vault);
        if (data.servers) setServers(data.servers);
        if (data.mcps) setMcps(data.mcps);
      })
      .catch(() => {});
  }, [showSettingsModal, backendOnline]);

  // Refresh MCP list immediately when an OAuth popup completes
  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.data?.type === 'vpbot-mcp-oauth-done') {
        api
          .bootstrap()
          .then((data) => {
            if (data.mcps) setMcps(data.mcps);
          })
          .catch(() => {});
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);
  const [theme, setTheme] = useState<'light' | 'dark' | 'system'>(() => {
    const saved = localStorage.getItem('vpbot_theme');
    return saved === 'dark' || saved === 'light' || saved === 'system' ? saved : 'system';
  });

  useEffect(() => {
    localStorage.setItem('vpbot_theme', theme);
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const isDark = theme === 'dark' || (theme === 'system' && mq.matches);
      document.documentElement.classList.toggle('dark', isDark);
      const themeMeta = document.querySelector('meta[name="theme-color"]');
      if (themeMeta) {
        themeMeta.setAttribute('content', isDark ? '#0e0f12' : '#ffffff');
      }
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);

  const [formulaCopyMode, setFormulaCopyMode] = useState<FormulaCopyMode>('dual');
  const [guardModel, setGuardModel] = useState('deepseek-chat');
  const [guardMode, setGuardMode] = useState<'auto' | 'strict' | 'off'>('auto');
  const [reviewerModel, setReviewerModel] = useState('deepseek-chat');
  const [summarizerModel, setSummarizerModel] = useState('deepseek-chat');
  const [contextWindowTokens, setContextWindowTokens] = useState(500000);
  const [compactThresholdTokens, setCompactThresholdTokens] = useState(400000);
  const [searchProvider, setSearchProvider] = useState<
    'duckduckgo' | 'tavily' | 'brave' | 'serper' | 'searxng'
  >('duckduckgo');
  const [searchApiKeyMasked, setSearchApiKeyMasked] = useState('');
  const [searchBaseUrl, setSearchBaseUrl] = useState('');
  const [asrProvider, setAsrProvider] = useState<'groq' | 'openai' | 'custom' | 'off'>('groq');
  const [asrModel, setAsrModel] = useState('whisper-large-v3-turbo');
  const [asrApiKeyMasked, setAsrApiKeyMasked] = useState('');
  const [asrBaseUrl, setAsrBaseUrl] = useState('');
  const [publicUrl, setPublicUrl] = useState('');
  const [timezone, setTimezone] = useState('Asia/Tokyo');
  const [logoutToast, setLogoutToast] = useState(false);
  const streamControllersRef = useRef<Record<string, AbortController>>({});

  const bgPollTimerRef = useRef<number | null>(null);

  const reattachBotStream = useCallback(
    (botId: string, botSnapshot?: { name: string; model: string; kind: 'single' | 'group' }) => {
      if (streamControllersRef.current[botId]) return;
      const ctrl = new AbortController();
      streamControllersRef.current[botId] = ctrl;
      const streamMsgId = `reattach-${botId}-${Date.now()}`;
      let activeStreamId = botSnapshot?.kind === 'group' ? '' : streamMsgId;
      let placeholderAdded = false;

      const ensurePlaceholder = () => {
        if (placeholderAdded || !activeStreamId) return;
        placeholderAdded = true;
        setBots((prev) =>
          prev.map((b) => {
            if (b.id !== botId) return b;
            // Remove any stale streaming placeholder before inserting the replayed live one
            const cleanMsgs = b.messages.filter((m) => !m.isStreaming);
            return {
              ...b,
              status: 'working',
              messages: [
                ...cleanMsgs,
                {
                  id: activeStreamId,
                  senderRole: 'bot',
                  senderName: botSnapshot?.name || b.name,
                  senderBadge: botSnapshot?.model || b.model,
                  timestamp: nowTime(),
                  content: '',
                  reasoning: '',
                  toolCalls: [],
                  segments: [],
                  isStreaming: true,
                },
              ],
            };
          })
        );
      };

      const appendSeg = (
        segs: NonNullable<BotEntity['messages'][number]['segments']> | undefined,
        kind: 'reasoning' | 'text',
        delta: string
      ) => {
        const list = segs ? [...segs] : [];
        const last = list[list.length - 1];
        if (last && last.type === kind) {
          list[list.length - 1] = { type: kind, text: last.text + delta };
        } else {
          list.push({ type: kind, text: delta });
        }
        return list;
      };

      api.attachBotStream(botId, {
        signal: ctrl.signal,
        onTurnStart: (ev) => {
          activeStreamId = ev.messageId;
          placeholderAdded = true;
          setBots((prev) =>
            prev.map((b) => {
              if (b.id !== botId) return b;
              if (b.messages.some((m) => m.id === ev.messageId)) return b;
              return {
                ...b,
                status: 'working',
                messages: [
                  ...b.messages,
                  {
                    id: ev.messageId,
                    senderRole: 'bot',
                    senderName: ev.senderName,
                    senderBadge: ev.senderBadge,
                    senderColor: ev.senderColor,
                    timestamp: ev.timestamp || nowTime(),
                    content: '',
                    reasoning: '',
                    toolCalls: [],
                    segments: [],
                    isStreaming: true,
                  },
                ],
              };
            })
          );
        },
        onTurnDone: (ev) => {
          const targetId = activeStreamId;
          setBots((prev) =>
            prev.map((b) =>
              b.id === botId
                ? {
                    ...b,
                    summaryStatus: ev.summaryStatus,
                    messages: b.messages.map((m) =>
                      m.id === targetId ? { ...ev.assistantMessage, isStreaming: false } : m
                    ),
                  }
                : b
            )
          );
        },
        onTurnPass: (msgId) => {
          setBots((prev) =>
            prev.map((b) =>
              b.id === botId
                ? { ...b, messages: b.messages.filter((m) => m.id !== msgId) }
                : b
            )
          );
        },
        onToken: (delta) => {
          ensurePlaceholder();
          const targetId = activeStreamId;
          setBots((prev) =>
            prev.map((b) =>
              b.id === botId
                ? {
                    ...b,
                    messages: b.messages.map((m) =>
                      m.id === targetId
                        ? {
                            ...m,
                            content: m.content + delta,
                            segments: appendSeg(m.segments, 'text', delta),
                          }
                        : m
                    ),
                  }
                : b
            )
          );
        },
        onReasoning: (delta) => {
          ensurePlaceholder();
          const targetId = activeStreamId;
          setBots((prev) =>
            prev.map((b) =>
              b.id === botId
                ? {
                    ...b,
                    messages: b.messages.map((m) =>
                      m.id === targetId
                        ? {
                            ...m,
                            reasoning: (m.reasoning ?? '') + delta,
                            segments: appendSeg(m.segments, 'reasoning', delta),
                          }
                        : m
                    ),
                  }
                : b
            )
          );
        },
        onToolCall: (tc) => {
          ensurePlaceholder();
          const targetId = activeStreamId;
          setBots((prev) =>
            prev.map((b) =>
              b.id === botId
                ? {
                    ...b,
                    messages: b.messages.map((m) =>
                      m.id === targetId
                        ? {
                            ...m,
                            toolCalls: [...(m.toolCalls ?? []), tc],
                            segments: [...(m.segments ?? []), { type: 'tool', toolCall: tc }],
                          }
                        : m
                    ),
                  }
                : b
            )
          );
        },
        onPlan: (plan) => {
          setBots((prev) =>
            prev.map((b) => (b.id === botId ? { ...b, plan } : b))
          );
        },
        onDone: (payload) => {
          delete streamControllersRef.current[botId];
          const targetId = activeStreamId;
          setBots((prev) =>
            prev.map((b) => {
              if (b.id !== botId) return b;
              const nextMsgs =
                payload.assistantMessage && targetId
                  ? b.messages.map((m) =>
                      m.id === targetId
                        ? { ...payload.assistantMessage!, isStreaming: false }
                        : m
                    )
                  : b.messages.filter((m) => !m.isStreaming);
              return {
                ...b,
                status: 'idle',
                summaryStatus: payload.summaryStatus || b.summaryStatus,
                memoryFiles: payload.memoryFiles ?? b.memoryFiles,
                messages: nextMsgs,
              };
            })
          );
          api.bootstrap().then((fresh) => {
            if (fresh?.bots) {
              setBots((cur) => {
                const curMap = new Map(cur.map((b) => [b.id, b]));
                return fresh.bots.map((fb) => {
                  const ex = curMap.get(fb.id);
                  if (ex && streamControllersRef.current[fb.id]) return ex;
                  return ex ? { ...fb, browser: ex.browser, consoleSessions: fb.consoleSessions.length > 0 ? fb.consoleSessions : ex.consoleSessions } : fb;
                });
              });
            }
          }).catch(() => {});
        },
        onIdle: () => {
          delete streamControllersRef.current[botId];
          // Backend run already finished — pull final persisted state
          api.bootstrap().then((fresh) => {
            if (fresh?.bots) {
              setBots((cur) => {
                const curMap = new Map(cur.map((b) => [b.id, b]));
                return fresh.bots.map((fb) => {
                  const ex = curMap.get(fb.id);
                  if (ex && streamControllersRef.current[fb.id]) return ex;
                  return ex ? { ...fb, browser: ex.browser, consoleSessions: fb.consoleSessions.length > 0 ? fb.consoleSessions : ex.consoleSessions } : fb;
                });
              });
            }
          }).catch(() => {});
        },
        onAbort: () => {
          delete streamControllersRef.current[botId];
        },
        onDisconnect: () => {
          delete streamControllersRef.current[botId];
        },
        onError: () => {
          delete streamControllersRef.current[botId];
        },
      });
    },
    []
  );

  const syncBotsFromServer = useCallback(async () => {
    try {
      const fresh = await api.bootstrap();
      if (!fresh) return false;
      setMcps(fresh.mcps);
      setTriggers(fresh.triggers);
      setApps(fresh.apps);
      if (fresh.userProfile) setUserProfile(fresh.userProfile);
      setBots((cur) => {
        const curMap = new Map(cur.map((b) => [b.id, b]));
        return fresh.bots.map((fb) => {
          const existing = curMap.get(fb.id);
          // Don't clobber a bot that is actively streaming over a live SSE connection right now
          if (existing && streamControllersRef.current[fb.id]) {
            return existing;
          }
          return existing
            ? {
                ...fb,
                browser: existing.browser,
                consoleSessions:
                  fb.consoleSessions.length > 0
                    ? fb.consoleSessions
                    : existing.consoleSessions,
              }
            : fb;
        });
      });
      // Immediately re-attach live SSE stream for any bot currently working in the background
      for (const fb of fresh.bots) {
        if (fb.status === 'working' && !streamControllersRef.current[fb.id]) {
          reattachBotStream(fb.id, { name: fb.name, model: fb.model, kind: fb.kind });
        }
      }
      return fresh.bots.some(
        (b) => b.status === 'working' || (b.pendingDelegations ?? 0) > 0
      );
    } catch {
      return false;
    }
  }, [reattachBotStream]);

  const startBgResyncPolling = useCallback(() => {
    if (bgPollTimerRef.current !== null) return;
    const tick = async () => {
      if (document.visibilityState !== 'visible') {
        bgPollTimerRef.current = window.setTimeout(tick, 2000);
        return;
      }
      const anyWorking = await syncBotsFromServer();
      if (anyWorking) {
        bgPollTimerRef.current = window.setTimeout(tick, 1800);
      } else {
        bgPollTimerRef.current = null;
      }
    };
    bgPollTimerRef.current = window.setTimeout(tick, 800);
  }, [syncBotsFromServer]);

  // When returning to mobile PWA / tab from background, immediately resync messages & status
  useEffect(() => {
    if (!backendOnline) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        syncBotsFromServer().then((anyWorking) => {
          if (anyWorking) startBgResyncPolling();
        });
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      if (bgPollTimerRef.current !== null) {
        clearTimeout(bgPollTimerRef.current);
        bgPollTimerRef.current = null;
      }
    };
  }, [backendOnline, syncBotsFromServer, startBgResyncPolling]);

  const handleStopGeneration = (botId: string) => {
    if (bgPollTimerRef.current !== null) {
      clearTimeout(bgPollTimerRef.current);
      bgPollTimerRef.current = null;
    }
    const ctrl = streamControllersRef.current[botId];
    if (ctrl) {
      ctrl.abort();
      delete streamControllersRef.current[botId];
    }
    if (backendOnline) {
      api.stopBot(botId).catch(() => {});
    }
    setBots((prev) =>
      prev.map((b) =>
        b.id === botId
          ? {
              ...b,
              status: 'idle',
              summaryStatus: translate('app.stoppedByUser'),
              messages: b.messages.map((m) =>
                m.isStreaming
                  ? {
                      ...m,
                      isStreaming: false,
                      content: m.content
                        ? `${m.content}\n\n${translate('app.stoppedInline')}`
                        : translate('app.stoppedByUserInline'),
                    }
                  : m
              ),
            }
          : b
      )
    );
  };

  // Check auth status and hydrate workspace from live FastAPI backend on startup
  useEffect(() => {
    let cancelled = false;
    api
      .authStatus()
      .then((st) => {
        if (cancelled) return null;
        setAuthEnabled(st.authEnabled);
        setAuthenticated(st.authenticated);
        setAuthChecked(true);
        if (st.authEnabled && !st.authenticated) return null;
        return api.bootstrap();
      })
      .catch(() => {
        if (cancelled) return null;
        setAuthChecked(true);
        return api.bootstrap();
      })
      .then((data) => {
        if (cancelled || !data) return;
        setBackendOnline(true);
        setUserProfile(data.userProfile);
        setGuardModel(data.systemSettings.guardModel);
        if (data.systemSettings.guardMode) setGuardMode(data.systemSettings.guardMode);
        setReviewerModel(data.systemSettings.reviewerModel);
        setSummarizerModel(data.systemSettings.summarizerModel);
        setFormulaCopyMode(data.systemSettings.formulaCopyMode);
        if (data.systemSettings.contextWindowTokens) {
          setContextWindowTokens(data.systemSettings.contextWindowTokens);
        }
        if (data.systemSettings.compactThresholdTokens) {
          setCompactThresholdTokens(data.systemSettings.compactThresholdTokens);
        }
        if (data.systemSettings.searchProvider) {
          setSearchProvider(data.systemSettings.searchProvider);
        }
        if (data.systemSettings.searchApiKeyMasked !== undefined) {
          setSearchApiKeyMasked(data.systemSettings.searchApiKeyMasked);
        }
        if (data.systemSettings.searchBaseUrl !== undefined) {
          setSearchBaseUrl(data.systemSettings.searchBaseUrl);
        }
        if (data.systemSettings.asrProvider) {
          setAsrProvider(data.systemSettings.asrProvider);
        }
        if (data.systemSettings.asrModel) {
          setAsrModel(data.systemSettings.asrModel);
        }
        if (data.systemSettings.asrApiKeyMasked !== undefined) {
          setAsrApiKeyMasked(data.systemSettings.asrApiKeyMasked);
        }
        if (data.systemSettings.asrBaseUrl !== undefined) {
          setAsrBaseUrl(data.systemSettings.asrBaseUrl);
        }
        if (data.systemSettings.publicUrl !== undefined) {
          setPublicUrl(data.systemSettings.publicUrl);
        }
        if (data.systemSettings.timezone) {
          setTimezone(data.systemSettings.timezone);
        }
        setProviders(data.providers);
        if (data.bots.length > 0) {
          setBots(data.bots);
          setActiveBotId((cur) =>
            data.bots.some((b) => b.id === cur) ? cur : data.bots[0].id
          );
        }
        setServers(data.servers);
        setMcps(data.mcps);
        setVault(data.vault);
        setTriggers(data.triggers);
        setApps(data.apps);
        // If user reloaded (F5) while a bot is still running in the background, re-attach live stream immediately
        for (const fb of data.bots) {
          if (fb.status === 'working' && !streamControllersRef.current[fb.id]) {
            reattachBotStream(fb.id, { name: fb.name, model: fb.model, kind: fb.kind });
          }
        }
        if (
          data.bots.some(
            (b) => b.status === 'working' || (b.pendingDelegations ?? 0) > 0
          )
        ) {
          startBgResyncPolling();
        }
      })
      .catch(() => {
        // Fallback silently to local demo state if backend is offline
      });
    return () => {
      cancelled = true;
    };
  }, [authVersion]);

  // One-shot initial browser state sync when opening Browser tab or switching bots (live frames come via WebSocket)
  useEffect(() => {
    if (!backendOnline || !inspectorOpen || inspectorTab !== 'browser') return;
    let cancelled = false;
    api
      .getBrowser(activeBotId)
      .then((br) => {
        if (cancelled) return;
        setBots((prev) =>
          prev.map((b) =>
            b.id === activeBotId ? { ...b, browser: { ...b.browser, ...br } } : b
          )
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [backendOnline, inspectorOpen, inspectorTab, activeBotId]);

  // Ctrl+, or Cmd+, opens settings
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault();
        setShowSettingsModal((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Only enabled models appear across the entire UI
  const enabledModels = useMemo(() => {
    const list = providers.flatMap((p) =>
      p.models.filter((m) => m.enabled).map((m) => m.id)
    );
    return list.length > 0 ? list : ['mimo-v2-pro'];
  }, [providers]);

  const [reasoningByBot, setReasoningByBot] = useState<Record<string, ReasoningLevel>>(() => {
    try {
      return JSON.parse(localStorage.getItem('vpbot_reasoning_by_bot') || '{}');
    } catch {
      return {};
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('vpbot_reasoning_by_bot', JSON.stringify(reasoningByBot));
    } catch {
      // ignore storage quota errors
    }
  }, [reasoningByBot]);

  const activeBot = bots.find((b) => b.id === activeBotId) ?? bots[0];

  const activeReasoningLevels = useMemo<ReasoningLevel[]>(() => {
    if (!activeBot) return ['none', 'low', 'medium', 'high'];
    const prov = providers.find((p) => p.models.some((m) => m.id === activeBot.model));
    if (!prov?.reasoningConfig) {
      return ['none', 'low', 'medium', 'high'];
    }
    return prov.reasoningConfig.mode === 'disabled' ? [] : prov.reasoningConfig.levels;
  }, [providers, activeBot]);

  const activeReasoningEffort = useMemo<ReasoningLevel>(() => {
    const serverSaved = activeBot?.reasoningEffort ?? undefined;
    if (serverSaved && activeReasoningLevels.includes(serverSaved)) return serverSaved;
    const saved = activeBot ? reasoningByBot[activeBot.id] : undefined;
    if (saved && activeReasoningLevels.includes(saved)) return saved;
    const preferred: ReasoningLevel[] = ['high', 'medium', 'low', 'max', 'xhigh', 'minimal', 'none'];
    return preferred.find((p) => activeReasoningLevels.includes(p)) ?? activeReasoningLevels[0] ?? 'high';
  }, [activeBot, reasoningByBot, activeReasoningLevels]);

  const setActiveReasoningEffort = (lvl: ReasoningLevel) => {
    if (!activeBot) return;
    setReasoningByBot((prev) => ({ ...prev, [activeBot.id]: lvl }));
    setBots((prev) =>
      prev.map((b) => (b.id === activeBot.id ? { ...b, reasoningEffort: lvl } : b))
    );
    if (backendOnline) {
      api.patchBot(activeBot.id, { reasoningEffort: lvl }).catch(() => {});
    }
  };

  const handleChangeModel = (botId: string, model: string) => {
    setBots((prev) => prev.map((b) => (b.id === botId ? { ...b, model } : b)));
    if (backendOnline) {
      api.patchBot(botId, { model }).catch(() => {});
    }
  };

  const handleSendMessage = async (
    botId: string,
    text: string,
    isVoice = false,
    reasoningEffort?: string
  ) => {
    if (streamControllersRef.current[botId]) return;
    const trimmedLower = text.trim().toLowerCase();
    const isSlashControl =
      trimmedLower === '/clear' ||
      trimmedLower.startsWith('/clear ') ||
      trimmedLower === '/compact' ||
      trimmedLower.startsWith('/compact ');
    const optimisticId = `u-${Date.now()}`;
    const targetBot = bots.find((b) => b.id === botId);
    setBots((prev) =>
      prev.map((b) =>
        b.id === botId
          ? {
              ...b,
              status: 'working',
              messages: isSlashControl
                ? b.messages
                : [
                    ...b.messages,
                    {
                      id: optimisticId,
                      senderRole: 'user',
                      senderName: translate('app.you'),
                      timestamp: nowTime(),
                      content: text,
                      isVoice,
                    },
                  ],
            }
          : b
      )
    );

    if (backendOnline) {
      const isGroup = targetBot?.kind === 'group';
      const initialStreamId = `b-stream-${Date.now()}`;
      let activeStreamId = isGroup ? '' : initialStreamId;

      if (!isGroup) {
        setBots((prev) =>
          prev.map((b) =>
            b.id === botId
              ? {
                  ...b,
                  messages: [
                    ...b.messages,
                    {
                      id: initialStreamId,
                      senderRole: 'bot',
                      senderName: b.name,
                      senderBadge: targetBot?.model ?? b.model,
                      timestamp: nowTime(),
                      content: '',
                      reasoning: '',
                      isStreaming: true,
                      toolCalls: [],
                    },
                  ],
                }
              : b
          )
        );
      }

      const controller = new AbortController();
      streamControllersRef.current[botId] = controller;

      await api.streamMessage(botId, text, {
        isVoice,
        model: isGroup ? undefined : targetBot?.model,
        reasoningEffort,
        signal: controller.signal,
        onTurnStart: (ev) => {
          activeStreamId = ev.messageId;
          setBots((prev) =>
            prev.map((b) =>
              b.id === botId
                ? {
                    ...b,
                    summaryStatus: translate('app.senderReplying', { name: ev.senderName }),
                    messages: [
                      ...b.messages,
                      {
                        id: ev.messageId,
                        senderRole: 'bot',
                        senderName: ev.senderName,
                        senderBadge: ev.senderBadge,
                        senderColor: ev.senderColor,
                        timestamp: ev.timestamp || nowTime(),
                        content: '',
                        reasoning: '',
                        isStreaming: true,
                        toolCalls: [],
                      },
                    ],
                  }
                : b
            )
          );
        },
        onTurnPass: (msgId) => {
          setBots((prev) =>
            prev.map((b) =>
              b.id === botId
                ? { ...b, messages: b.messages.filter((m) => m.id !== msgId) }
                : b
            )
          );
        },
        onTurnDone: (ev) => {
          const targetId = activeStreamId;
          setBots((prev) =>
            prev.map((b) =>
              b.id === botId
                ? {
                    ...b,
                    summaryStatus: ev.summaryStatus,
                    messages: b.messages.map((m) =>
                      m.id === targetId ? ev.assistantMessage : m
                    ),
                  }
                : b
            )
          );
        },
        onReasoning: (delta) => {
          const targetId = activeStreamId;
          if (!targetId) return;
          setBots((prev) =>
            prev.map((b) =>
              b.id === botId
                ? {
                    ...b,
                    messages: b.messages.map((m) => {
                      if (m.id !== targetId) return m;
                      const prevSegs = m.segments ?? [];
                      const last = prevSegs[prevSegs.length - 1];
                      const nextSegs =
                        last && last.type === 'reasoning'
                          ? [...prevSegs.slice(0, -1), { type: 'reasoning' as const, text: last.text + delta }]
                          : [...prevSegs, { type: 'reasoning' as const, text: delta }];
                      return {
                        ...m,
                        reasoning: (m.reasoning ?? '') + delta,
                        segments: nextSegs,
                      };
                    }),
                  }
                : b
            )
          );
        },
        onToken: (delta) => {
          const targetId = activeStreamId;
          if (!targetId) return;
          setBots((prev) =>
            prev.map((b) =>
              b.id === botId
                ? {
                    ...b,
                    messages: b.messages.map((m) => {
                      if (m.id !== targetId) return m;
                      const prevSegs = m.segments ?? [];
                      const last = prevSegs[prevSegs.length - 1];
                      const nextSegs =
                        last && last.type === 'text'
                          ? [...prevSegs.slice(0, -1), { type: 'text' as const, text: last.text + delta }]
                          : [...prevSegs, { type: 'text' as const, text: delta }];
                      return { ...m, content: m.content + delta, segments: nextSegs };
                    }),
                  }
                : b
            )
          );
        },
        onToolCall: (tc) => {
          const targetId = activeStreamId;
          if (!targetId) return;
          setBots((prev) =>
            prev.map((b) =>
              b.id === botId
                ? {
                    ...b,
                    messages: b.messages.map((m) =>
                      m.id === targetId
                        ? {
                            ...m,
                            toolCalls: [...(m.toolCalls ?? []), tc],
                            segments: [...(m.segments ?? []), { type: 'tool' as const, toolCall: tc }],
                          }
                        : m
                    ),
                  }
                : b
            )
          );
          // Live-update Browser pane immediately whenever agent uses browser tools
          if (tc.category === 'browser') {
            api
              .getBrowser(botId)
              .then((br) => {
                setBots((prev) =>
                  prev.map((b) =>
                    b.id === botId ? { ...b, browser: { ...b.browser, ...br } } : b
                  )
                );
              })
              .catch(() => {});
          }
          // Live-update Console pane immediately whenever agent opens/writes/closes a shared PTY
          if (tc.tool.startsWith('console.')) {
            api
              .getConsoleSessions(botId)
              .then((sessions) => {
                setBots((prev) =>
                  prev.map((b) =>
                    b.id === botId ? { ...b, consoleSessions: sessions } : b
                  )
                );
              })
              .catch(() => {});
          }
        },
        onBlock: (blk) => {
          const targetId = activeStreamId;
          if (!targetId) return;
          setBots((prev) =>
            prev.map((b) =>
              b.id === botId
                ? {
                    ...b,
                    messages: b.messages.map((m) =>
                      m.id === targetId
                        ? { ...m, blocks: [...(m.blocks ?? []), blk] }
                        : m
                    ),
                  }
                : b
            )
          );
        },
        onPlan: (plan) => {
          setBots((prev) =>
            prev.map((b) => (b.id === botId ? { ...b, plan } : b))
          );
        },
        onApproval: (approval) => {
          const targetId = activeStreamId;
          if (!targetId) return;
          setBots((prev) =>
            prev.map((b) =>
              b.id === botId
                ? {
                    ...b,
                    status: 'waiting_approval',
                    messages: b.messages.map((m) =>
                      m.id === targetId ? { ...m, approval } : m
                    ),
                  }
                : b
            )
          );
        },
        onSecretRequest: (secretRequest) => {
          const targetId = activeStreamId;
          if (!targetId) return;
          setBots((prev) =>
            prev.map((b) =>
              b.id === botId
                ? {
                    ...b,
                    messages: b.messages.map((m) =>
                      m.id === targetId ? { ...m, secretRequest } : m
                    ),
                  }
                : b
            )
          );
        },
        onAbort: () => {
          delete streamControllersRef.current[botId];
        },
        onDone: (res) => {
          delete streamControllersRef.current[botId];
          setBots((prev) =>
            prev.map((b) => {
              if (b.id !== botId) return b;
              let nextMessages = b.messages;
              if (!isGroup && res.assistantMessage) {
                nextMessages = b.messages.map((m) =>
                  m.id === initialStreamId ? res.assistantMessage! : m
                );
              } else if (
                isGroup &&
                res.assistantMessage &&
                res.assistantMessage.senderRole === 'system' &&
                !b.messages.some((m) => m.id === res.assistantMessage!.id)
              ) {
                nextMessages = [...b.messages, res.assistantMessage];
              }
              return {
                ...b,
                status:
                  res.assistantMessage?.approval?.status === 'pending'
                    ? 'waiting_approval'
                    : 'idle',
                summaryStatus: res.summaryStatus,
                memoryFiles: res.memoryFiles,
                messages: nextMessages,
              };
            })
          );
          api
            .getBrowser(botId)
            .then((br) => {
              if (br && br.active) {
                setBots((prev) =>
                  prev.map((b) =>
                    b.id === botId ? { ...b, browser: { ...b.browser, ...br } } : b
                  )
                );
              }
            })
            .catch(() => {});
          api
            .bootstrap()
            .then((fresh) => {
              setMcps(fresh.mcps);
              setTriggers(fresh.triggers);
              setServers(fresh.servers);
              setApps(fresh.apps);
              // Merge any newly created bots/groups without losing local transient UI state
              setBots((cur) => {
                const curMap = new Map(cur.map((b) => [b.id, b]));
                return fresh.bots.map((fb) => {
                  const existing = curMap.get(fb.id);
                  if (existing && streamControllersRef.current[fb.id]) {
                    return existing;
                  }
                  return existing
                    ? {
                        ...fb,
                        browser: existing.browser,
                        consoleSessions:
                          fb.consoleSessions.length > 0
                            ? fb.consoleSessions
                            : existing.consoleSessions,
                      }
                    : fb;
                });
              });
              // Re-attach to any bot started in the background (e.g. via fire-and-forget delegation)
              for (const fb of fresh.bots) {
                if (fb.status === 'working' && !streamControllersRef.current[fb.id]) {
                  reattachBotStream(fb.id, { name: fb.name, model: fb.model, kind: fb.kind });
                }
              }
              if (
                fresh.bots.some(
                  (b) => b.status === 'working' || (b.pendingDelegations ?? 0) > 0
                )
              ) {
                startBgResyncPolling();
              }
            })
            .catch(() => {});
        },
        onDisconnect: () => {
          delete streamControllersRef.current[botId];
          // Backend task continues running even when mobile PWA is backgrounded;
          // silently poll & sync instead of flashing a red NetworkError.
          setBots((prev) =>
            prev.map((b) =>
              b.id === botId
                ? { ...b, status: 'working', summaryStatus: translate('app.workingBackground') }
                : b
            )
          );
          startBgResyncPolling();
        },
        onError: (errMsg) => {
          const targetId = activeStreamId;
          setBots((prev) =>
            prev.map((b) => {
              if (b.id !== botId) return b;
              const hasTarget = targetId && b.messages.some((m) => m.id === targetId);
              return {
                ...b,
                status: 'error',
                messages: hasTarget
                  ? b.messages.map((m) =>
                      m.id === targetId
                        ? {
                            ...m,
                            isStreaming: false,
                            isError: true,
                            content: errMsg,
                          }
                        : m
                    )
                  : [
                      ...b.messages,
                      {
                        id: `err-${Date.now()}`,
                        senderRole: 'bot',
                        senderName: b.name,
                        timestamp: nowTime(),
                        content: errMsg,
                        isError: true,
                      },
                    ],
              };
            })
          );
        },
      });
      return;
    }

    setTimeout(() => {
      setBots((prev) =>
        prev.map((b) => {
          if (b.id !== botId) return b;
          return {
            ...b,
            status: 'idle',
            summaryStatus: translate('app.repliedTo', {
              text: `${text.slice(0, 26)}${text.length > 26 ? '…' : ''}`,
            }),
            messages: [
              ...b.messages,
              {
                id: `b-${Date.now()}`,
                senderRole: 'bot',
                senderName: b.name,
                senderBadge: b.model,
                timestamp: nowTime(),
                content: translate('app.mockOfflineReply'),
              },
            ],
          };
        })
      );
    }, 400);
  };

  const handleApproveAction = (
    botId: string,
    messageId: string,
    editedCommand?: string
  ) => {
    if (backendOnline) {
      setBots((prev) =>
        prev.map((b) =>
          b.id === botId
            ? {
                ...b,
                status: 'working',
                messages: b.messages.map((m) =>
                  m.id === messageId && m.approval
                    ? {
                        ...m,
                        approval: {
                          ...m.approval,
                          command: editedCommand ?? m.approval.command,
                          status: 'approved' as const,
                        },
                      }
                    : m
                ),
              }
            : b
        )
      );
      api
        .resolveApproval(botId, messageId, 'approved', editedCommand)
        .then((res) => {
          setBots((prev) =>
            prev.map((b) => {
              if (b.id !== botId) return b;
              const updatedMsgs = b.messages.map((m) =>
                m.id === messageId && m.approval
                  ? {
                      ...m,
                      approval: res.approval ?? {
                        ...m.approval,
                        command: editedCommand ?? m.approval.command,
                        status: 'approved' as const,
                      },
                    }
                  : m
              );
              const stillPending = updatedMsgs.some(
                (m) => m.approval && m.approval.status === 'pending'
              );
              return {
                ...b,
                status: res.continued
                  ? 'working'
                  : stillPending
                  ? 'waiting_approval'
                  : 'idle',
                messages: res.resultMessage
                  ? [...updatedMsgs, res.resultMessage]
                  : updatedMsgs,
              };
            })
          );
          if (res.continued) {
            const snap = bots.find((b) => b.id === botId);
            reattachBotStream(
              botId,
              snap ? { name: snap.name, model: snap.model, kind: snap.kind } : undefined
            );
          }
        })
        .catch(() => {
          setBots((prev) =>
            prev.map((b) => (b.id === botId ? { ...b, status: 'idle' } : b))
          );
        });
      return;
    }

    setBots((prev) =>
      prev.map((b) => {
        if (b.id !== botId) return b;
        const updatedMsgs = b.messages.map((m) =>
          m.id === messageId && m.approval
            ? {
                ...m,
                approval: {
                  ...m.approval,
                  command: editedCommand ?? m.approval.command,
                  status: 'approved' as const,
                },
              }
            : m
        );

        const stillPending = updatedMsgs.some(
          (m) => m.approval && m.approval.status === 'pending'
        );

        const completedSteps = b.plan.map((p) => ({
          ...p,
          status: 'done' as const,
        }));

        return {
          ...b,
          status: stillPending ? 'waiting_approval' : 'idle',
          summaryStatus:
            b.id === 'main'
              ? 'Nginx updated · files.vpbot.dev OK'
              : 'RTX 4090 training started',
          messages: [
            ...updatedMsgs,
            {
              id: `apr-done-${Date.now()}`,
              senderRole: 'bot',
              senderName: b.kind === 'group' ? 'Coder + RunPod' : b.name,
              senderBadge: b.model,
              timestamp: nowTime(),
              content:
                b.id === 'main'
                  ? 'Done — `nginx -t` passed, service reloaded. `files.vpbot.dev` returns 200 OK.'
                  : 'RTX 4090 pod is up and training started. I will notify you when weights finish.',
              completedPlan: completedSteps.length > 0 ? completedSteps : undefined,
            },
          ],
          plan: [],
        };
      })
    );
  };

  const handleRejectAction = (botId: string, messageId: string) => {
    setBots((prev) =>
      prev.map((b) => {
        if (b.id !== botId) return b;
        const updatedMsgs = b.messages.map((m) =>
          m.id === messageId && m.approval
            ? { ...m, approval: { ...m.approval, status: 'rejected' as const } }
            : m
        );
        const stillPending = updatedMsgs.some(
          (m) => m.approval && m.approval.status === 'pending'
        );
        return {
          ...b,
          status: stillPending ? 'waiting_approval' : 'idle',
          messages: updatedMsgs,
        };
      })
    );
    if (backendOnline) {
      api.resolveApproval(botId, messageId, 'rejected').catch(() => {});
    }
  };

  const handleChangeBrowserEngine = (
    botId: string,
    engine: BrowserSession['engine']
  ) => {
    setBots((prev) =>
      prev.map((b) =>
        b.id === botId ? { ...b, browser: { ...b.browser, engine } } : b
      )
    );
    if (backendOnline) {
      api.patchBot(botId, { browserEngine: engine }).catch(() => {});
    }
  };

  const handleOpenBrowser = (botId: string, engine: BrowserSession['engine']) => {
    if (backendOnline) {
      api
        .openBrowser(botId, engine)
        .then((br) =>
          setBots((prev) =>
            prev.map((b) => (b.id === botId ? { ...b, browser: { ...b.browser, ...br } } : b))
          )
        )
        .catch(() => {});
      return;
    }
    setBots((prev) =>
      prev.map((b) =>
        b.id === botId
          ? {
              ...b,
              browser: {
                ...b.browser,
                active: true,
                control: 'user',
                engine,
                url: b.browser.url.startsWith('http')
                  ? b.browser.url
                  : 'https://www.google.com',
                title:
                  b.browser.url.startsWith('http') &&
                  b.browser.title !== 'Browser inactive' &&
                  b.browser.title !== 'Браузер не активен'
                    ? b.browser.title
                    : translate('browser.newTab'),
                resolution: '1920×1080',
                lastUpdated: nowTime(),
              },
            }
          : b
      )
    );
  };

  const handleCloseBrowser = (botId: string) => {
    if (backendOnline) {
      api
        .closeBrowser(botId)
        .then((br) =>
          setBots((prev) =>
            prev.map((b) => (b.id === botId ? { ...b, browser: { ...b.browser, ...br } } : b))
          )
        )
        .catch(() => {});
      return;
    }
    setBots((prev) =>
      prev.map((b) =>
        b.id === botId
          ? {
              ...b,
              browser: {
                ...b.browser,
                active: false,
                control: 'agent',
              },
            }
          : b
      )
    );
  };

  const handleToggleBrowserControl = (
    botId: string,
    control: 'agent' | 'user'
  ) => {
    setBots((prev) =>
      prev.map((b) =>
        b.id === botId ? { ...b, browser: { ...b.browser, control } } : b
      )
    );
    if (backendOnline) {
      api.setBrowserControl(botId, control).catch(() => {});
    }
  };

  const handleNavigateBrowser = (botId: string, rawUrl: string) => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return;
    const url = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    // BrowserPane already calls api.navigateBrowser; keep App state in sync without a duplicate POST
    setBots((prev) =>
      prev.map((b) =>
        b.id === botId
          ? {
              ...b,
              browser: {
                ...b.browser,
                url,
                title: url.replace(/^https?:\/\//, '').split('/')[0],
                lastUpdated: nowTime(),
              },
            }
          : b
      )
    );
  };

  const handleUpdateBot = (botId: string, patch: Partial<BotEntity>) => {
    setBots((prev) => prev.map((b) => (b.id === botId ? { ...b, ...patch } : b)));
    if (backendOnline) {
      const apiPatch: Record<string, unknown> = { ...(patch as Record<string, unknown>) };
      if (Array.isArray(patch.members)) {
        apiPatch.memberIds = patch.members
          .map((m) => m.id)
          .filter((id): id is string => Boolean(id));
        delete apiPatch.members;
      }
      api.patchBot(botId, apiPatch).catch(() => {});
    }
  };

  const handleSaveMemoryFile = (
    botId: string,
    fileName: string,
    content: string
  ) => {
    setBots((prev) =>
      prev.map((b) => {
        if (b.id !== botId) return b;
        const exists = b.memoryFiles.some((f) => f.name === fileName);
        return {
          ...b,
          memoryFiles: exists
            ? b.memoryFiles.map((f) =>
                f.name === fileName
                  ? { ...f, content, updatedAt: nowTime() }
                  : f
              )
            : [
                ...b.memoryFiles,
                {
                  name: fileName,
                  path: `~/.vpbot/bots/${botId}/${fileName}`,
                  updatedAt: nowTime(),
                  content,
                },
              ],
        };
      })
    );
    if (backendOnline) {
      api.saveMemoryFile(botId, fileName, content).catch(() => {});
    }
  };

  const handleAddMemoryFile = (botId: string, fileName: string) => {
    const initialContent = `# ${fileName.replace(/\.md$/i, '')}\n\n`;
    setBots((prev) =>
      prev.map((b) => {
        if (b.id !== botId) return b;
        if (b.memoryFiles.some((f) => f.name === fileName)) return b;
        return {
          ...b,
          memoryFiles: [
            ...b.memoryFiles,
            {
              name: fileName,
              path: `~/.vpbot/bots/${botId}/${fileName}`,
              updatedAt: nowTime(),
              content: initialContent,
            },
          ],
        };
      })
    );
    if (backendOnline) {
      api.saveMemoryFile(botId, fileName, initialContent).catch(() => {});
    }
  };

  const handleRemoveMemoryFile = (botId: string, fileName: string) => {
    setBots((prev) =>
      prev.map((b) =>
        b.id === botId
          ? {
              ...b,
              memoryFiles: b.memoryFiles.filter((f) => f.name !== fileName),
            }
          : b
      )
    );
    if (backendOnline) {
      api.deleteMemoryFile(botId, fileName).catch(() => {});
    }
  };

  const handleToggleBotServer = (botId: string, serverId: string) => {
    setBots((prev) =>
      prev.map((b) => {
        if (b.id !== botId) return b;
        const exists = b.serverIds.includes(serverId);
        return {
          ...b,
          serverIds: exists
            ? b.serverIds.filter((id) => id !== serverId)
            : [...b.serverIds, serverId],
        };
      })
    );
    if (backendOnline) {
      api.toggleBotAccess(botId, 'server', serverId).catch(() => {});
    }
  };

  const handleToggleBotMcp = (botId: string, mcpId: string) => {
    setBots((prev) =>
      prev.map((b) => {
        if (b.id !== botId) return b;
        const exists = b.mcpIds.includes(mcpId);
        return {
          ...b,
          mcpIds: exists
            ? b.mcpIds.filter((id) => id !== mcpId)
            : [...b.mcpIds, mcpId],
        };
      })
    );
    if (backendOnline) {
      api.toggleBotAccess(botId, 'mcp', mcpId).catch(() => {});
    }
  };

  const handleToggleBotVault = (botId: string, vaultId: string) => {
    setBots((prev) =>
      prev.map((b) => {
        if (b.id !== botId) return b;
        const list = b.vaultIds ?? [];
        const exists = list.includes(vaultId);
        return {
          ...b,
          vaultIds: exists
            ? list.filter((id) => id !== vaultId)
            : [...list, vaultId],
        };
      })
    );
    if (backendOnline) {
      api.toggleBotAccess(botId, 'vault', vaultId).catch(() => {});
    }
  };

  const handleRunTriggerNow = (trg: TriggerRule) => {
    setActiveBotId(trg.botId);
    setActiveSection('chat');
    setBots((prev) =>
      prev.map((b) =>
        b.id === trg.botId
          ? {
              ...b,
              status: backendOnline ? 'working' : b.status,
              messages: [
                ...b.messages,
                {
                  id: `trg-run-${Date.now()}`,
                  senderRole: 'system',
                  senderName: 'Trigger',
                  timestamp: nowTime(),
                  content: translate('app.triggerFired', { name: trg.name }),
                },
              ],
            }
          : b
      )
    );
    if (backendOnline) {
      api
        .runTriggerNow(trg.id)
        .then((res) => {
          setTriggers((prev) =>
            prev.map((t) =>
              t.id === trg.id
                ? { ...t, lastRun: res.lastRun, lastStatus: res.lastStatus }
                : t
            )
          );
          setBots((prev) =>
            prev.map((b) =>
              b.id === trg.botId
                ? {
                    ...b,
                    status: 'idle',
                    messages: res.assistantMessage
                      ? [...b.messages, res.assistantMessage]
                      : b.messages,
                  }
                : b
            )
          );
        })
        .catch(() => {
          setBots((prev) =>
            prev.map((b) => (b.id === trg.botId ? { ...b, status: 'idle' } : b))
          );
        });
    }
  };

  const handleServerCreated = (srv: ServerNode) => {
    setServers((prev) => (prev.some((s) => s.id === srv.id) ? prev : [...prev, srv]));
  };

  const handleServerUpdated = (srv: ServerNode) => {
    setServers((prev) => prev.map((s) => (s.id === srv.id ? srv : s)));
  };

  const handleAddProvider = (name: string, baseUrl: string, apiKey: string) => {
    if (backendOnline) {
      api
        .addProvider(name, baseUrl, apiKey)
        .then((created) => {
          setProviders((prev) => [...prev, created]);
        })
        .catch(() => {});
      return;
    }
    const masked = apiKey
      ? `${apiKey.slice(0, 4)}••••••••${apiKey.slice(-4)}`
      : 'no-key';
    setProviders((prev) => [
      ...prev,
      {
        id: `prov-${Date.now()}`,
        name,
        baseUrl,
        apiKeyMasked: masked,
        models: [
          { id: `${name.toLowerCase().replace(/\s+/g, '-')}-default`, enabled: true },
        ],
        active: true,
        latencyMs: 280,
      },
    ]);
  };

  const handleToggleProviderModel = (providerId: string, modelId: string) => {
    setProviders((prev) =>
      prev.map((p) =>
        p.id === providerId
          ? {
              ...p,
              models: p.models.map((m) =>
                m.id === modelId ? { ...m, enabled: !m.enabled } : m
              ),
            }
          : p
      )
    );
    if (backendOnline) {
      api.toggleProviderModel(providerId, modelId).catch(() => {});
    }
  };

  const handleAddProviderModel = (providerId: string, modelId: string) => {
    setProviders((prev) =>
      prev.map((p) =>
        p.id === providerId && !p.models.some((m) => m.id === modelId)
          ? { ...p, models: [...p.models, { id: modelId, enabled: true }] }
          : p
      )
    );
    if (backendOnline) {
      api.addProviderModel(providerId, modelId).catch(() => {});
    }
  };

  const handleRemoveProviderModel = (providerId: string, modelId: string) => {
    setProviders((prev) =>
      prev.map((p) =>
        p.id === providerId
          ? { ...p, models: p.models.filter((m) => m.id !== modelId) }
          : p
      )
    );
    if (backendOnline) {
      api.removeProviderModel(providerId, modelId).catch(() => {});
    }
  };

  const handleRefreshProviderModels = async (providerId: string) => {
    if (!backendOnline) {
      return {
        models: [],
        live: false,
        count: 0,
        error: translate('app.backendUnavailable'),
      };
    }
    try {
      const res = await api.refreshProviderModels(providerId);
      if (res.live && res.models && res.models.length > 0) {
        setProviders((prev) =>
          prev.map((p) =>
            p.id === providerId
              ? {
                  ...p,
                  models: res.models,
                  ...(res.latencyMs != null ? { latencyMs: res.latencyMs } : {}),
                }
              : p
          )
        );
      }
      return res;
    } catch (err) {
      return {
        models: [],
        live: false,
        count: 0,
        error: err instanceof Error ? err.message : translate('app.refreshModelsError'),
      };
    }
  };

  const handleUpdateProviderReasoning = (
    providerId: string,
    reasoningConfig: NonNullable<ProviderConfig['reasoningConfig']>
  ) => {
    setProviders((prev) =>
      prev.map((p) => (p.id === providerId ? { ...p, reasoningConfig } : p))
    );
    if (backendOnline) {
      api.updateProviderReasoning(providerId, reasoningConfig).catch(() => {});
    }
  };

  const handleSubmitSecret = (
    botId: string,
    messageId: string,
    saveToVault: boolean,
    values?: Record<string, string>
  ) => {
    if (backendOnline) {
      setBots((prev) =>
        prev.map((b) =>
          b.id === botId
            ? {
                ...b,
                messages: b.messages.map((m) =>
                  m.id === messageId && m.secretRequest
                    ? {
                        ...m,
                        secretRequest: {
                          ...m.secretRequest,
                          status: 'submitted' as const,
                        },
                      }
                    : m
                ),
              }
            : b
        )
      );
      api
        .submitSecret(botId, messageId, values ?? {}, saveToVault, false)
        .then((res) => {
          setBots((prev) =>
            prev.map((b) => {
              if (b.id !== botId) return b;
              const updatedMsgs = b.messages.map((m) =>
                m.id === messageId && m.secretRequest
                  ? {
                      ...m,
                      secretRequest: res.secretRequest ?? {
                        ...m.secretRequest,
                        status: 'submitted' as const,
                      },
                    }
                  : m
              );
              const note = res.saved
                ? translate('app.secretSavedVault', { ref: res.ref ?? 'vault' })
                : res.ephemeral
                ? translate('app.secretSavedSession', { ref: res.ref ?? 'vault' })
                : translate('app.secretAcceptedNoSave');
              return {
                ...b,
                messages: [
                  ...updatedMsgs,
                  {
                    id: `sec-done-${Date.now()}`,
                    senderRole: 'system' as const,
                    senderName: 'Vault',
                    timestamp: nowTime(),
                    content: note,
                  },
                ],
              };
            })
          );
          if (res.saved) {
            api
              .bootstrap()
              .then((fresh) => {
                setVault(fresh.vault);
              })
              .catch(() => {});
          }
          if (res.saved || res.ephemeral) {
            const refLabel = res.ref ? ` (\`${res.ref}\`)` : '';
            void handleSendMessage(
              botId,
              res.saved
                ? translate('app.secretContinueVault', { ref: refLabel })
                : translate('app.secretContinueSession', { ref: refLabel }),
              false
            );
          }
        })
        .catch(() => {});
      return;
    }

    setBots((prev) =>
      prev.map((b) => {
        if (b.id !== botId) return b;
        const updatedMsgs = b.messages.map((m) =>
          m.id === messageId && m.secretRequest
            ? {
                ...m,
                secretRequest: { ...m.secretRequest, status: 'submitted' as const },
              }
            : m
        );
        return {
          ...b,
          messages: [
            ...updatedMsgs,
            {
              id: `sec-done-${Date.now()}`,
              senderRole: 'bot',
              senderName: b.name,
              senderBadge: b.model,
              timestamp: nowTime(),
              content: saveToVault
                ? translate('app.secretMockSaved')
                : translate('app.secretMockSession'),
            },
          ],
        };
      })
    );
  };

  const handleCancelSecret = (botId: string, messageId: string) => {
    setBots((prev) =>
      prev.map((b) =>
        b.id === botId
          ? {
              ...b,
              messages: b.messages.map((m) =>
                m.id === messageId && m.secretRequest
                  ? {
                      ...m,
                      secretRequest: { ...m.secretRequest, status: 'cancelled' as const },
                    }
                  : m
              ),
            }
          : b
      )
    );
    if (backendOnline) {
      api.submitSecret(botId, messageId, {}, false, true).catch(() => {});
    }
  };

  const startDragResize = (side: 'left' | 'doc' | 'right', e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW =
      side === 'left'
        ? sidebarWidth
        : side === 'doc'
        ? docPaneWidth
        : inspectorWidth;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startX;
      if (side === 'left') {
        const maxLeft = Math.max(240, window.innerWidth - 420);
        setSidebarWidth(Math.max(185, Math.min(maxLeft, startW + dx)));
      } else if (side === 'doc') {
        const rightReserved = inspectorOpen ? inspectorWidth : 0;
        const maxDoc = Math.max(360, window.innerWidth - sidebarWidth - rightReserved - 300);
        setDocPaneWidth(Math.max(280, Math.min(maxDoc, startW - dx)));
      } else {
        const docReserved = openedDoc ? docPaneWidth : 0;
        const maxRight = Math.max(360, window.innerWidth - sidebarWidth - docReserved - 300);
        setInspectorWidth(Math.max(260, Math.min(maxRight, startW - dx)));
      }
    };

    const onUp = () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleOpenConsoleSession = (botId: string, serverId: string) => {
    const srv = servers.find((s) => s.id === serverId) ?? servers[0];
    if (!srv) return;
    const newId = `cs-${Date.now()}`;
    setBots((prev) =>
      prev.map((b) =>
        b.id === botId
          ? {
              ...b,
              consoleSessions: [
                ...b.consoleSessions,
                {
                  id: newId,
                  serverId: srv.id,
                  title: srv.name.split(' ')[0],
                  host: srv.name.split(' ')[0],
                  user: srv.user,
                  status: 'live',
                  control: 'user',
                  startedAt: nowTime(),
                  lines: [
                    {
                      id: `l-${Date.now()}`,
                      text: `[connect] PTY session opened on ${srv.user}@${srv.host}`,
                      type: 'sys',
                    },
                  ],
                },
              ],
            }
          : b
      )
    );
    return newId;
  };

  const handleCloseConsoleSession = (botId: string, sessionId: string) => {
    const target = bots
      .find((b) => b.id === botId)
      ?.consoleSessions.find((s) => s.id === sessionId);
    setBots((prev) =>
      prev.map((b) =>
        b.id === botId
          ? {
              ...b,
              consoleSessions: b.consoleSessions.filter((s) => s.id !== sessionId),
            }
          : b
      )
    );
    if (backendOnline && target?.serverId) {
      api.closeConsoleSession(botId, target.serverId).catch(() => {});
    }
  };

  const handleToggleConsoleControl = (
    botId: string,
    sessionId: string,
    control: 'agent' | 'user'
  ) => {
    const target = bots
      .find((b) => b.id === botId)
      ?.consoleSessions.find((s) => s.id === sessionId);
    setBots((prev) =>
      prev.map((b) =>
        b.id === botId
          ? {
              ...b,
              consoleSessions: b.consoleSessions.map((s) =>
                s.id === sessionId ? { ...s, control } : s
              ),
            }
          : b
      )
    );
    if (backendOnline && target?.serverId) {
      api.setConsoleControl(botId, target.serverId, control).catch(() => {});
    }
  };

  const handleMarkConsoleExited = (botId: string, sessionId: string) => {
    setBots((prev) =>
      prev.map((b) =>
        b.id === botId
          ? {
              ...b,
              consoleSessions: b.consoleSessions.map((s) =>
                s.id === sessionId ? { ...s, status: 'exited' } : s
              ),
            }
          : b
      )
    );
  };

  const handleLogout = () => {
    if (backendOnline && authEnabled) {
      api
        .logout()
        .finally(() => {
          setAuthenticated(false);
        });
      return;
    }
    setLogoutToast(true);
    setTimeout(() => setLogoutToast(false), 2000);
  };

  if (!authChecked) {
    return <div className="h-dvh w-screen bg-[#FBFBFB]" />;
  }

  if (previewLogin || (authEnabled && !authenticated)) {
    return (
      <LoginPage
        onSuccess={() => {
          setPreviewLogin(false);
          setAuthenticated(true);
          setAuthVersion((v) => v + 1);
          const isMobile = window.innerWidth < 1024;
          window.history.replaceState(
            { mobileScreen: isMobile ? 'list' : 'detail', inspectorOpen: !isMobile },
            '',
            isMobile ? '/' : `/bots/${encodeURIComponent(activeBotId)}`
          );
        }}
      />
    );
  }

  return (
    <div className="h-full w-full overflow-hidden bg-white flex flex-col">
      {/* Main Resizable Split Workspace */}
      <div className="flex-1 min-h-0 flex relative overflow-hidden">
        {/* Mobile Full-Screen Bot/Room List (Telegram-style home screen) */}
        {mobileScreen === 'list' && (
          <div className="lg:hidden w-full h-full overflow-hidden">
            <Sidebar
              bots={bots}
              activeBotId={activeBotId}
              activeSection={activeSection}
              userName={userProfile.name}
              userAvatarUrl={userProfile.avatarUrl}
              onSelectBot={(id) => {
                setActiveBotId(id);
                setActiveSection('chat');
                setInspectorOpen(false);
                setMobileScreen('detail');
              }}
              onSelectSection={(sec) => {
                setActiveSection(sec);
                setInspectorOpen(false);
                setMobileScreen('detail');
              }}
              onOpenNewBot={() => setShowNewBotModal(true)}
              onOpenSettings={() => setShowSettingsModal(true)}
              theme={theme}
              onToggleTheme={() =>
                setTheme((prev) => {
                  const isDark =
                    prev === 'dark' ||
                    (prev === 'system' &&
                      window.matchMedia('(prefers-color-scheme: dark)').matches);
                  return isDark ? 'light' : 'dark';
                })
              }
              onLogout={handleLogout}
            />
          </div>
        )}

        {/* Left Resizable Sidebar (Desktop) */}
        <div
          className="hidden lg:block h-full shrink-0 overflow-hidden"
          style={{ width: sidebarWidth }}
        >
          <Sidebar
            bots={bots}
            activeBotId={activeBotId}
            activeSection={activeSection}
            userName={userProfile.name}
            userAvatarUrl={userProfile.avatarUrl}
            onSelectBot={setActiveBotId}
            onSelectSection={setActiveSection}
            onOpenNewBot={() => setShowNewBotModal(true)}
            onOpenSettings={() => setShowSettingsModal(true)}
            theme={theme}
            onToggleTheme={() =>
              setTheme((prev) => {
                const isDark =
                  prev === 'dark' ||
                  (prev === 'system' &&
                    window.matchMedia('(prefers-color-scheme: dark)').matches);
                return isDark ? 'light' : 'dark';
              })
            }
            onLogout={handleLogout}
          />
        </div>

        {/* Left Resize Handle */}
        <div
          onMouseDown={(e) => startDragResize('left', e)}
          title={translate('app.dragResizeWidth')}
          className="hidden lg:block w-1 -ml-0.5 cursor-col-resize hover:bg-blue-400/50 active:bg-blue-500/60 transition-colors shrink-0 z-10"
        />

        {/* Center + Right Columns */}
        {activeSection === 'chat' ? (
          <>
            <div
              className={`${
                mobileScreen === 'list' ? 'hidden lg:block' : 'block'
              } flex-1 min-w-0 h-full overflow-hidden`}
            >
              <ChatPane
                bot={activeBot}
                userName={userProfile.name}
                onMobileBack={() => {
                  setInspectorOpen(false);
                  setMobileScreen('list');
                }}
                availableModels={enabledModels}
                reasoningLevels={activeReasoningLevels}
                reasoningEffort={activeReasoningEffort}
                onChangeReasoningEffort={setActiveReasoningEffort}
                inspectorOpen={inspectorOpen}
                formulaCopyMode={formulaCopyMode}
                annotations={annotations}
                onClearAnnotations={() => setAnnotations([])}
                onRemoveAnnotation={(id) =>
                  setAnnotations((prev) => prev.filter((a) => a.id !== id))
                }
                onToggleInspector={() => setInspectorOpen((v) => !v)}
                onChangeModel={handleChangeModel}
                onSendMessage={handleSendMessage}
                onStopGeneration={handleStopGeneration}
                onApproveAction={handleApproveAction}
                onRejectAction={handleRejectAction}
                onSubmitSecret={handleSubmitSecret}
                onCancelSecret={handleCancelSecret}
                onUpdateGoal={(botId, goal) => {
                  setBots((prev) =>
                    prev.map((b) => (b.id === botId ? { ...b, goal } : b))
                  );
                  if (backendOnline) {
                    api.patchBot(botId, { goal: goal ?? null }).catch(() => {});
                  }
                }}
                onLoadMoreMessages={async (botId) => {
                  if (!backendOnline) return;
                  const target = bots.find((b) => b.id === botId);
                  const oldestId = target?.messages[0]?.id;
                  if (!oldestId) return;
                  const res = await api.getBotMessages(botId, oldestId, 80);
                  setBots((prev) =>
                    prev.map((b) => {
                      if (b.id !== botId) return b;
                      const seen = new Set(b.messages.map((m) => m.id));
                      const older = res.messages.filter((m) => !seen.has(m.id));
                      return {
                        ...b,
                        messages: [...older, ...b.messages],
                        hasMoreMessages: res.hasMore,
                      };
                    })
                  );
                }}
                onOpenDocument={(doc) => setOpenedDoc(doc)}
                onOpenBrowserInspector={() => {
                  setInspectorOpen(true);
                  setInspectorTab('browser');
                }}
              />
            </div>

            {/* Dynamic 3rd Column: Document / PDF Viewer (appears only when opened) */}
            {openedDoc && (
              <>
                <div
                  onMouseDown={(e) => startDragResize('doc', e)}
                  title={translate('app.dragResizeDocWidth')}
                  className="hidden lg:block w-1 -mr-0.5 cursor-col-resize hover:bg-blue-400/50 active:bg-blue-500/60 transition-colors shrink-0 z-10"
                />
                <div
                  className="hidden lg:flex flex-col h-full shrink-0 overflow-hidden border-l border-zinc-200/70 bg-white"
                  style={{ width: docPaneWidth }}
                >
                  <PdfAnnotator
                    title={openedDoc.title}
                    url={openedDoc.url}
                    annotations={annotations}
                    onAddAnnotation={(ann) =>
                      setAnnotations((prev) => [
                        ...prev,
                        { ...ann, id: `ann-${Date.now()}` },
                      ])
                    }
                    onRemoveAnnotation={(id) =>
                      setAnnotations((prev) => prev.filter((a) => a.id !== id))
                    }
                    onClose={() => setOpenedDoc(null)}
                  />
                </div>
              </>
            )}

            {/* 4th Column: Bot Inspector (Console / Browser / Files / Access) */}
            {inspectorOpen && (
              <>
                {/* Right Resize Handle (Desktop) */}
                <div
                  onMouseDown={(e) => startDragResize('right', e)}
                  title={translate('app.dragResizeWidth')}
                  className="hidden lg:block w-1 -mr-0.5 cursor-col-resize hover:bg-blue-400/50 active:bg-blue-500/60 transition-colors shrink-0 z-10"
                />
                {/* Desktop Split + Mobile Full-Screen Overlay */}
                <div
                  className={`${
                    mobileScreen === 'list' ? 'hidden lg:block' : 'block'
                  } fixed inset-0 z-40 bg-white lg:static lg:inset-auto lg:z-auto lg:h-full lg:shrink-0 overflow-hidden`}
                  style={
                    typeof window !== 'undefined' && window.innerWidth >= 1024
                      ? { width: inspectorWidth }
                      : undefined
                  }
                >
                  <InspectorPane
                    bot={activeBot}
                    allBots={bots}
                    activeTab={inspectorTab}
                    availableModels={enabledModels}
                    reasoningLevels={activeReasoningLevels}
                    reasoningEffort={activeReasoningEffort}
                    onChangeReasoningEffort={setActiveReasoningEffort}
                    allMcps={mcps}
                    allServers={servers}
                    allVault={vault}
                    botTriggers={triggers.filter((t) => t.botId === activeBot.id)}
                    onChangeTab={setInspectorTab}
                    onUpdateBot={handleUpdateBot}
                    onChangeBrowserEngine={handleChangeBrowserEngine}
                    onOpenBrowser={handleOpenBrowser}
                    onCloseBrowser={handleCloseBrowser}
                    onToggleBrowserControl={handleToggleBrowserControl}
                    onNavigateBrowser={handleNavigateBrowser}
                    onSaveMemoryFile={handleSaveMemoryFile}
                    onAddMemoryFile={handleAddMemoryFile}
                    onRemoveMemoryFile={handleRemoveMemoryFile}
                    onToggleBotServer={handleToggleBotServer}
                    onToggleBotMcp={handleToggleBotMcp}
                    onToggleBotVault={handleToggleBotVault}
                    onToggleTrigger={(id) => {
                      setTriggers((prev) =>
                        prev.map((t) =>
                          t.id === id ? { ...t, enabled: !t.enabled } : t
                        )
                      );
                      if (backendOnline) api.toggleTrigger(id).catch(() => {});
                    }}
                    onRunTriggerNow={handleRunTriggerNow}
                    onOpenConsoleSession={handleOpenConsoleSession}
                    onCloseConsoleSession={handleCloseConsoleSession}
                    onToggleConsoleControl={handleToggleConsoleControl}
                    onExitConsoleSession={handleMarkConsoleExited}
                    canDeleteBot={bots.length > 1}
                    onDeleteBot={(botId) => {
                      setBots((prev) => {
                        const next = prev.filter((b) => b.id !== botId);
                        if (activeBotId === botId && next[0]) {
                          setActiveBotId(next[0].id);
                        }
                        return next;
                      });
                      if (backendOnline) api.deleteBot(botId).catch(() => {});
                    }}
                    onClose={() => setInspectorOpen(false)}
                  />
                </div>
              </>
            )}
          </>
        ) : (
          <div
            className={`${
              mobileScreen === 'list' ? 'hidden lg:flex' : 'flex'
            } flex-1 min-w-0 h-full overflow-hidden`}
          >
            <WorkspacePages
              section={activeSection}
              bots={bots}
              triggers={triggers}
              apps={apps}
              mcps={mcps}
              publicUrl={publicUrl}
              onBackToChat={() => {
                setActiveSection('chat');
                setMobileScreen('list');
              }}
              onToggleTrigger={(id) => {
                setTriggers((prev) =>
                  prev.map((t) => (t.id === id ? { ...t, enabled: !t.enabled } : t))
                );
                if (backendOnline) api.toggleTrigger(id).catch(() => {});
              }}
              onRunTriggerNow={handleRunTriggerNow}
              onAddTrigger={(trg) => {
                if (backendOnline) {
                  api
                    .createTrigger(trg)
                    .then((created) => setTriggers((prev) => [created, ...prev]))
                    .catch(() => {});
                  return;
                }
                setTriggers((prev) => [
                  {
                    ...trg,
                    id: `trg-${Date.now()}`,
                    lastRun: translate('app.neverRun'),
                    lastStatus: 'ok',
                  },
                  ...prev,
                ]);
              }}
              onUpdateTrigger={(id, patch) => {
                setTriggers((prev) =>
                  prev.map((t) => (t.id === id ? { ...t, ...patch } : t))
                );
                if (backendOnline) {
                  api
                    .updateTrigger(id, patch)
                    .then((updated) =>
                      setTriggers((prev) =>
                        prev.map((t) => (t.id === id ? updated : t))
                      )
                    )
                    .catch(() => {});
                }
              }}
              onRemoveTrigger={(id) => {
                setTriggers((prev) => prev.filter((t) => t.id !== id));
                if (backendOnline) api.deleteTrigger(id).catch(() => {});
              }}
              onToggleAppStatus={(id) =>
                setApps((prev) =>
                  prev.map((a) =>
                    a.id === id
                      ? { ...a, status: a.status === 'running' ? 'stopped' : 'running' }
                      : a
                  )
                )
              }
              onRemoveApp={(id) => {
                setApps((prev) => prev.filter((a) => a.id !== id));
                if (backendOnline) api.deleteApp(id).catch(() => {});
              }}
              onToggleMcp={(id) => {
                setMcps((prev) =>
                  prev.map((m) =>
                    m.id === id
                      ? {
                          ...m,
                          enabled: !m.enabled,
                          status: !m.enabled ? 'connected' : 'disconnected',
                        }
                      : m
                  )
                );
                if (backendOnline) {
                  api.toggleMcp(id).catch(() => {});
                }
              }}
              onUpdateMcp={(id, patch) => {
                setMcps((prev) =>
                  prev.map((m) => (m.id === id ? { ...m, ...patch } : m))
                );
                if (backendOnline) {
                  api
                    .updateMcp(id, patch)
                    .then((updated) =>
                      setMcps((prev) =>
                        prev.map((m) => (m.id === id ? updated : m))
                      )
                    )
                    .catch(() => {});
                }
              }}
              onTestMcp={async (id) => {
                if (!backendOnline) return;
                const res = await api.testMcp(id);
                setMcps((prev) =>
                  prev.map((m) =>
                    m.id === id
                      ? { ...m, status: res.status, toolsCount: res.toolsCount }
                      : m
                  )
                );
                if (res.error) throw new Error(res.error);
              }}
              onRemoveMcp={(id) => {
                setMcps((prev) => prev.filter((m) => m.id !== id));
                setBots((prev) =>
                  prev.map((b) => ({
                    ...b,
                    mcpIds: b.mcpIds.filter((mid) => mid !== id),
                  }))
                );
                if (backendOnline) api.deleteMcp(id).catch(() => {});
              }}
              onAddMcp={(mcp) => {
                if (backendOnline) {
                  api
                    .addMcp(mcp)
                    .then((created) => setMcps((prev) => [created, ...prev]))
                    .catch(() => {});
                  return;
                }
                setMcps((prev) => [
                  {
                    ...mcp,
                    id: `mcp-${Date.now()}`,
                    toolsCount: 4,
                    status: 'connected',
                  },
                  ...prev,
                ]);
              }}
            />
          </div>
        )}
      </div>

      {showNewBotModal && (
        <NewBotModal
          availableModels={enabledModels}
          existingBots={bots}
          onClose={() => setShowNewBotModal(false)}
          onCreate={(newBot, extra) => {
            if (backendOnline) {
              api
                .createBot({
                  name: newBot.name,
                  kind: newBot.kind,
                  role: newBot.role,
                  model: newBot.model,
                  avatarShape: newBot.avatarShape,
                  avatarColor: newBot.avatarColor,
                  memberIds: extra?.memberIds,
                  roomBulletin: newBot.roomBulletin,
                  defaultResponder: newBot.defaultResponder,
                })
                .then((created) => {
                  setBots((prev) => [...prev, created]);
                  setActiveBotId(created.id);
                  setActiveSection('chat');
                })
                .catch(() => {});
              return;
            }
            setBots((prev) => [...prev, newBot]);
            setActiveBotId(newBot.id);
            setActiveSection('chat');
          }}
        />
      )}

      {showSettingsModal && (
        <SettingsModal
          userProfile={userProfile}
          servers={servers}
          providers={providers}
          vault={vault}
          enabledModels={enabledModels}
          formulaCopyMode={formulaCopyMode}
          theme={theme}
          onChangeTheme={setTheme}
          guardModel={guardModel}
          guardMode={guardMode}
          reviewerModel={reviewerModel}
          summarizerModel={summarizerModel}
          contextWindowTokens={contextWindowTokens}
          compactThresholdTokens={compactThresholdTokens}
          searchProvider={searchProvider}
          searchApiKeyMasked={searchApiKeyMasked}
          searchBaseUrl={searchBaseUrl}
          onChangeSearchProvider={(p) => {
            setSearchProvider(p);
            if (backendOnline) api.patchSystemSettings({ searchProvider: p }).catch(() => {});
          }}
          onSaveSearchConfig={(apiKey, baseUrl) => {
            setSearchBaseUrl(baseUrl);
            if (backendOnline) {
              const patch: Record<string, string> = { searchBaseUrl: baseUrl };
              if (apiKey !== undefined) patch.searchApiKey = apiKey;
              api
                .patchSystemSettings(patch)
                .then((res) => {
                  if (res.searchApiKeyMasked !== undefined) {
                    setSearchApiKeyMasked(res.searchApiKeyMasked);
                  }
                })
                .catch(() => {});
            }
          }}
          asrProvider={asrProvider}
          asrModel={asrModel}
          asrApiKeyMasked={asrApiKeyMasked}
          asrBaseUrl={asrBaseUrl}
          publicUrl={publicUrl}
          timezone={timezone}
          onSaveDomainAndTimezone={(nextUrl, nextTz) => {
            setPublicUrl(nextUrl);
            setTimezone(nextTz);
            if (backendOnline) {
              api.patchSystemSettings({ publicUrl: nextUrl, timezone: nextTz }).catch(() => {});
            }
          }}
          onChangeAsrProvider={(p) => {
            setAsrProvider(p);
            const nextModel =
              p === 'openai'
                ? 'gpt-4o-mini-transcribe'
                : p === 'groq'
                ? 'whisper-large-v3-turbo'
                : asrModel;
            setAsrModel(nextModel);
            if (backendOnline) {
              api.patchSystemSettings({ asrProvider: p, asrModel: nextModel }).catch(() => {});
            }
          }}
          onChangeAsrModel={(m) => {
            setAsrModel(m);
            if (backendOnline) api.patchSystemSettings({ asrModel: m }).catch(() => {});
          }}
          onSaveAsrConfig={(apiKey, baseUrl, model) => {
            setAsrBaseUrl(baseUrl);
            setAsrModel(model);
            if (backendOnline) {
              const patch: Record<string, string> = {
                asrBaseUrl: baseUrl,
                asrModel: model,
              };
              if (apiKey !== undefined) patch.asrApiKey = apiKey;
              api
                .patchSystemSettings(patch)
                .then((res) => {
                  if (res.asrApiKeyMasked !== undefined) {
                    setAsrApiKeyMasked(res.asrApiKeyMasked);
                  }
                })
                .catch(() => {});
            }
          }}
          onChangeUserProfile={(nextProfile) => {
            setUserProfile(nextProfile);
            if (backendOnline) {
              api.updateProfile(nextProfile).catch(() => {});
            }
          }}
          onChangeFormulaCopyMode={(m) => {
            setFormulaCopyMode(m);
            if (backendOnline) api.patchSystemSettings({ formulaCopyMode: m }).catch(() => {});
          }}
          onChangeGuardModel={(m) => {
            setGuardModel(m);
            if (backendOnline) api.patchSystemSettings({ guardModel: m }).catch(() => {});
          }}
          onChangeGuardMode={(m) => {
            setGuardMode(m);
            if (backendOnline) api.patchSystemSettings({ guardMode: m }).catch(() => {});
          }}
          onChangeReviewerModel={(m) => {
            setReviewerModel(m);
            if (backendOnline) api.patchSystemSettings({ reviewerModel: m }).catch(() => {});
          }}
          onChangeSummarizerModel={(m) => {
            setSummarizerModel(m);
            if (backendOnline) api.patchSystemSettings({ summarizerModel: m }).catch(() => {});
          }}
          onChangeContextWindowTokens={(n) => {
            setContextWindowTokens(n);
            if (backendOnline) api.patchSystemSettings({ contextWindowTokens: n }).catch(() => {});
          }}
          onChangeCompactThresholdTokens={(n) => {
            setCompactThresholdTokens(n);
            if (backendOnline) api.patchSystemSettings({ compactThresholdTokens: n }).catch(() => {});
          }}
          onAddProvider={handleAddProvider}
          onUpdateProvider={(providerId, patch) => {
            setProviders((prev) =>
              prev.map((p) =>
                p.id === providerId
                  ? {
                      ...p,
                      ...(patch.name ? { name: patch.name } : {}),
                      ...(patch.baseUrl ? { baseUrl: patch.baseUrl } : {}),
                    }
                  : p
              )
            );
            if (backendOnline) {
              api
                .updateProvider(providerId, patch)
                .then((updated) =>
                  setProviders((prev) =>
                    prev.map((p) => (p.id === providerId ? updated : p))
                  )
                )
                .catch(() => {});
            }
          }}
          onRemoveProvider={(providerId) => {
            setProviders((prev) => prev.filter((p) => p.id !== providerId));
            if (backendOnline) {
              api.removeProvider(providerId).catch(() => {});
            }
          }}
          onToggleProviderModel={handleToggleProviderModel}
          onAddProviderModel={handleAddProviderModel}
          onRemoveProviderModel={handleRemoveProviderModel}
          onRefreshProviderModels={handleRefreshProviderModels}
          onUpdateProviderReasoning={handleUpdateProviderReasoning}
          onAddVaultSecret={(sec) => {
            if (backendOnline) {
              api
                .addVaultSecret({
                  ref: sec.ref,
                  kind: sec.kind,
                  domains: sec.domains,
                  fields: sec.fields,
                  payload: sec.payload,
                })
                .then((created) => setVault((prev) => [created, ...prev]))
                .catch(() => {});
              return;
            }
            setVault((prev) => [
              {
                id: `sec-${Date.now()}`,
                ref: sec.ref,
                kind: sec.kind,
                domains: sec.domains,
                fields: sec.fields,
                updatedAt: translate('newBot.now'),
              },
              ...prev,
            ]);
          }}
          onRemoveVaultSecret={(id) => {
            setVault((prev) => prev.filter((s) => s.id !== id));
            if (backendOnline) api.removeVaultSecret(id).catch(() => {});
          }}
          onServerCreated={handleServerCreated}
          onServerUpdated={handleServerUpdated}
          onRemoveServer={(id) => {
            setServers((prev) => prev.filter((s) => s.id !== id));
            if (backendOnline) api.deleteServer(id).catch(() => {});
          }}
          onConfigureServerWithBot={(hostName, hostAddr) => {
            const mainId = bots.find((b) => b.isOrchestrator || b.id === 'main')?.id ?? 'main';
            setActiveBotId(mainId);
            setActiveSection('chat');
            handleSendMessage(
              mainId,
              translate('app.configureHostPrompt', { name: hostName, addr: hostAddr })
            );
          }}
          onClose={() => setShowSettingsModal(false)}
        />
      )}

      {logoutToast && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 px-3.5 py-2 rounded-xl bg-zinc-900 text-white text-xs shadow-lg">
          {translate('app.demoSessionEnded')}
        </div>
      )}
    </div>
  );
}

export default App;
