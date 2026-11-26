import { useEffect, useMemo, useState } from 'react';
import { Menu, X } from 'lucide-react';
import {
  INITIAL_BOTS,
  INITIAL_MCPS,
  INITIAL_PROVIDERS,
  INITIAL_SERVERS,
  INITIAL_TRIGGERS,
} from './data/mockData';
import type {
  BotEntity,
  BrowserSession,
  FormulaCopyMode,
  InspectorTab,
  ServerNode,
  TriggerRule,
} from './types';
import { Sidebar } from './components/Sidebar';
import { ChatPane } from './components/ChatPane';
import { InspectorPane } from './components/InspectorPane';
import { SettingsModal } from './components/SettingsModal';
import { NewBotModal } from './components/NewBotModal';

const nowTime = () =>
  new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

export function App() {
  const [bots, setBots] = useState<BotEntity[]>(INITIAL_BOTS);
  const [servers, setServers] = useState(INITIAL_SERVERS);
  const [mcps, setMcps] = useState(INITIAL_MCPS);
  const [triggers, setTriggers] = useState(INITIAL_TRIGGERS);
  const [providers] = useState(INITIAL_PROVIDERS);

  const [activeBotId, setActiveBotId] = useState<string>('bot-batya');
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('live');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [showNewBotModal, setShowNewBotModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [formulaCopyMode, setFormulaCopyMode] = useState<FormulaCopyMode>('dual');

  // Ctrl+, or Cmd+, opens settings (like Grok Bot)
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

  const availableModels = useMemo(
    () => providers.flatMap((p) => p.models),
    [providers]
  );

  const activeBot = bots.find((b) => b.id === activeBotId) ?? bots[0];

  const handleChangeModel = (botId: string, model: string) => {
    setBots((prev) => prev.map((b) => (b.id === botId ? { ...b, model } : b)));
  };

  const handleSendMessage = (botId: string, text: string, isVoice = false) => {
    setBots((prev) =>
      prev.map((b) =>
        b.id === botId
          ? {
              ...b,
              status: 'working',
              messages: [
                ...b.messages,
                {
                  id: `u-${Date.now()}`,
                  senderRole: 'user',
                  senderName: 'Ты',
                  timestamp: nowTime(),
                  content: text,
                  isVoice,
                },
              ],
            }
          : b
      )
    );

    setTimeout(() => {
      setBots((prev) =>
        prev.map((b) => {
          if (b.id !== botId) return b;
          const isGroup = b.kind === 'group';
          const replySender = isGroup
            ? b.members?.[b.members.length - 1]?.name ?? b.name
            : b.name;
          const replyModel = isGroup
            ? b.members?.[b.members.length - 1]?.model ?? 'deepseek-reasoner'
            : b.model;

          return {
            ...b,
            status: 'idle',
            summaryStatus: `Ответил по: ${text.slice(0, 26)}${text.length > 26 ? '…' : ''}`,
            messages: [
              ...b.messages,
              {
                id: `b-${Date.now()}`,
                senderRole: 'bot',
                senderName: replySender,
                senderBadge: replyModel,
                timestamp: nowTime(),
                content:
                  'Принял. Пока это локальный мок — как только подцепим бэкенд, ответ и стрим терминала/браузера пойдут в реальном времени.',
                toolCalls: [
                  {
                    id: `tc-${Date.now()}`,
                    tool: text.toLowerCase().includes('браузер')
                      ? 'browser.snapshot'
                      : 'ssh.exec',
                    category: text.toLowerCase().includes('браузер') ? 'browser' : 'ssh',
                    input: text,
                    output: 'OK',
                    durationMs: 380,
                    status: 'done',
                  },
                ],
              },
            ],
            terminal: [
              ...b.terminal,
              {
                id: `term-${Date.now()}`,
                host: 'vpbot-host',
                text: `$ # ${text.slice(0, 60)}`,
                type: 'cmd',
              },
              {
                id: `term-ok-${Date.now()}`,
                host: 'vpbot-host',
                text: 'OK',
                type: 'ok',
              },
            ],
          };
        })
      );
    }, 550);
  };

  const handleApproveAction = (
    botId: string,
    messageId: string,
    editedCommand?: string
  ) => {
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

        return {
          ...b,
          status: stillPending ? 'waiting_approval' : 'idle',
          summaryStatus:
            b.id === 'bot-batya'
              ? 'Nginx обновлён · files.vpbot.dev OK'
              : 'Обучение на RTX 4090 запущено',
          messages: [
            ...updatedMsgs,
            {
              id: `apr-done-${Date.now()}`,
              senderRole: 'bot',
              senderName: b.kind === 'group' ? 'Кодер + RunPod' : b.name,
              senderBadge: b.model,
              timestamp: nowTime(),
              content:
                b.id === 'bot-batya'
                  ? 'Готово — nginx -t прошёл, сервис перезагружен. files.vpbot.dev отвечает 200 OK.'
                  : 'Под RTX 4090 поднят, обучение стартовало. Напишу, как веса соберутся.',
            },
          ],
          plan: b.plan.map((p) =>
            p.status === 'in_progress' ? { ...p, status: 'done' as const } : p
          ),
          terminal: [
            ...b.terminal,
            {
              id: `t-exec-${Date.now()}`,
              host: 'vpbot-host',
              text: `$ ${editedCommand ?? 'approved command'}`,
              type: 'cmd',
            },
            {
              id: `t-res-${Date.now()}`,
              host: 'vpbot-host',
              text: 'exit 0',
              type: 'ok',
            },
          ],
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
  };

  const handleSaveMemoryFile = (
    botId: string,
    fileName: string,
    content: string
  ) => {
    setBots((prev) =>
      prev.map((b) =>
        b.id === botId
          ? {
              ...b,
              memoryFiles: b.memoryFiles.map((f) =>
                f.name === fileName
                  ? { ...f, content, updatedAt: nowTime() }
                  : f
              ),
            }
          : b
      )
    );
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
  };

  const handleRunTriggerNow = (trg: TriggerRule) => {
    setActiveBotId(trg.botId);
    setBots((prev) =>
      prev.map((b) =>
        b.id === trg.botId
          ? {
              ...b,
              messages: [
                ...b.messages,
                {
                  id: `trg-run-${Date.now()}`,
                  senderRole: 'system',
                  senderName: 'Trigger',
                  timestamp: nowTime(),
                  content: `Запущен триггер «${trg.name}»`,
                },
              ],
            }
          : b
      )
    );
  };

  const handleAddServer = (
    srv: Omit<ServerNode, 'id' | 'status' | 'cpu' | 'ram' | 'disk'>
  ) => {
    setServers((prev) => [
      ...prev,
      {
        ...srv,
        id: `srv-${Date.now()}`,
        status: 'online',
        cpu: 8,
        ram: 21,
        disk: 15,
      },
    ]);
  };

  return (
    <div className="h-dvh w-screen overflow-hidden bg-white flex flex-col">
      {/* Mobile Header */}
      <div className="lg:hidden h-12 px-3 border-b border-zinc-200/70 flex items-center justify-between bg-[#FBFBFB] shrink-0">
        <button
          onClick={() => setMobileMenuOpen((v) => !v)}
          className="w-8 h-8 rounded-lg hover:bg-zinc-200/60 text-zinc-700 flex items-center justify-center"
        >
          {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
        </button>
        <span className="font-medium text-sm text-zinc-900">{activeBot.name}</span>
        <div className="w-8" />
      </div>

      {/* Main 2 + 6 + 4 Grid */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 relative">
        {/* Mobile Sidebar Drawer */}
        {mobileMenuOpen && (
          <div className="lg:hidden fixed inset-0 z-40 flex">
            <div className="w-64 h-full shadow-xl">
              <Sidebar
                bots={bots}
                activeBotId={activeBotId}
                onSelectBot={(id) => {
                  setActiveBotId(id);
                  setMobileMenuOpen(false);
                }}
                onOpenNewBot={() => {
                  setMobileMenuOpen(false);
                  setShowNewBotModal(true);
                }}
                onOpenSettings={() => {
                  setMobileMenuOpen(false);
                  setShowSettingsModal(true);
                }}
              />
            </div>
            <div
              className="flex-1 bg-zinc-900/15"
              onClick={() => setMobileMenuOpen(false)}
            />
          </div>
        )}

        {/* Left Column (2 / 12) */}
        <div className="hidden lg:block lg:col-span-2 min-h-0 overflow-hidden">
          <Sidebar
            bots={bots}
            activeBotId={activeBotId}
            onSelectBot={setActiveBotId}
            onOpenNewBot={() => setShowNewBotModal(true)}
            onOpenSettings={() => setShowSettingsModal(true)}
          />
        </div>

        {/* Center Chat Column (6 / 12 or 10 / 12) */}
        <div
          className={`min-h-0 overflow-hidden ${
            inspectorOpen ? 'lg:col-span-6' : 'lg:col-span-10'
          }`}
        >
          <ChatPane
            bot={activeBot}
            availableModels={availableModels}
            inspectorOpen={inspectorOpen}
            formulaCopyMode={formulaCopyMode}
            onToggleInspector={() => setInspectorOpen((v) => !v)}
            onChangeModel={handleChangeModel}
            onSendMessage={handleSendMessage}
            onApproveAction={handleApproveAction}
            onRejectAction={handleRejectAction}
            onOpenBrowserInspector={() => {
              setInspectorOpen(true);
              setInspectorTab('live');
            }}
          />
        </div>

        {/* Right Computer / Inspector Column (4 / 12) */}
        {inspectorOpen && (
          <div className="hidden lg:block lg:col-span-4 min-h-0 overflow-hidden">
            <InspectorPane
              bot={activeBot}
              activeTab={inspectorTab}
              allMcps={mcps}
              allServers={servers}
              onChangeTab={setInspectorTab}
              onChangeBrowserEngine={handleChangeBrowserEngine}
              onSaveMemoryFile={handleSaveMemoryFile}
              onToggleBotMcp={handleToggleBotMcp}
            />
          </div>
        )}
      </div>

      {showNewBotModal && (
        <NewBotModal
          availableModels={availableModels}
          onClose={() => setShowNewBotModal(false)}
          onCreate={(newBot) => {
            setBots((prev) => [...prev, newBot]);
            setActiveBotId(newBot.id);
          }}
        />
      )}

      {showSettingsModal && (
        <SettingsModal
          servers={servers}
          mcps={mcps}
          triggers={triggers}
          providers={providers}
          formulaCopyMode={formulaCopyMode}
          onChangeFormulaCopyMode={setFormulaCopyMode}
          onClose={() => setShowSettingsModal(false)}
          onToggleMcp={(id) =>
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
            )
          }
          onToggleTrigger={(id) =>
            setTriggers((prev) =>
              prev.map((t) => (t.id === id ? { ...t, enabled: !t.enabled } : t))
            )
          }
          onRunTriggerNow={handleRunTriggerNow}
          onAddServer={handleAddServer}
        />
      )}
    </div>
  );
}

export default App;
