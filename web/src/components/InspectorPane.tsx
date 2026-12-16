import React, { useState } from 'react';
import { Plus, Terminal, X } from 'lucide-react';
import type {
  BotEntity,
  BrowserSession,
  InspectorTab,
  McpServer,
  ReasoningLevel,
  ServerNode,
  TriggerRule,
  VaultSecret,
} from '../types';
import { TerminalView } from './TerminalView';
import { BrowserPane } from './BrowserPane';
import { BotProfilePane } from './BotProfilePane';
import { Select } from './Select';
import { useI18n } from '../lib/i18n';

interface InspectorPaneProps {
  bot: BotEntity;
  allBots?: BotEntity[];
  activeTab: InspectorTab;
  availableModels: string[];
  reasoningLevels?: ReasoningLevel[];
  reasoningEffort?: ReasoningLevel;
  onChangeReasoningEffort?: (level: ReasoningLevel) => void;
  allMcps: McpServer[];
  allServers: ServerNode[];
  allVault: VaultSecret[];
  botTriggers: TriggerRule[];
  onChangeTab: (tab: InspectorTab) => void;
  onUpdateBot: (botId: string, patch: Partial<BotEntity>) => void;
  onChangeBrowserEngine: (botId: string, engine: BrowserSession['engine']) => void;
  onOpenBrowser: (botId: string, engine: BrowserSession['engine']) => void;
  onCloseBrowser: (botId: string) => void;
  onToggleBrowserControl: (botId: string, control: 'agent' | 'user') => void;
  onNavigateBrowser: (botId: string, url: string) => void;
  onSaveMemoryFile: (botId: string, fileName: string, content: string) => void;
  onAddMemoryFile: (botId: string, fileName: string) => void;
  onRemoveMemoryFile: (botId: string, fileName: string) => void;
  onToggleBotServer: (botId: string, serverId: string) => void;
  onToggleBotMcp: (botId: string, mcpId: string) => void;
  onToggleBotVault: (botId: string, vaultId: string) => void;
  onToggleTrigger: (triggerId: string) => void;
  onRunTriggerNow: (trigger: TriggerRule) => void;
  onOpenConsoleSession: (botId: string, serverId: string) => string | undefined;
  onCloseConsoleSession: (botId: string, sessionId: string) => void;
  onToggleConsoleControl: (botId: string, sessionId: string, control: 'agent' | 'user') => void;
  onExitConsoleSession: (botId: string, sessionId: string) => void;
  canDeleteBot?: boolean;
  onDeleteBot?: (botId: string) => void;
  onClose: () => void;
}

export const InspectorPane: React.FC<InspectorPaneProps> = ({
  bot,
  allBots = [],
  activeTab,
  availableModels,
  reasoningLevels,
  reasoningEffort,
  onChangeReasoningEffort,
  allMcps,
  allServers,
  allVault,
  botTriggers,
  onChangeTab,
  onUpdateBot,
  onChangeBrowserEngine,
  onOpenBrowser,
  onCloseBrowser,
  onToggleBrowserControl,
  onNavigateBrowser,
  onSaveMemoryFile,
  onAddMemoryFile,
  onRemoveMemoryFile,
  onToggleBotServer,
  onToggleBotMcp,
  onToggleBotVault,
  onToggleTrigger,
  onRunTriggerNow,
  onOpenConsoleSession,
  onCloseConsoleSession,
  onToggleConsoleControl,
  onExitConsoleSession,
  canDeleteBot,
  onDeleteBot,
  onClose,
}) => {
  const { t } = useI18n();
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

  const tabs: { id: InspectorTab; label: string; dot?: boolean }[] = [
    { id: 'console', label: t('inspector.tabConsole'), dot: hasLiveConsole },
    { id: 'browser', label: t('inspector.tabBrowser'), dot: bot.browser.active },
    { id: 'bot', label: bot.kind === 'group' ? t('inspector.tabRoom') : t('inspector.tabBot') },
  ];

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
          title={t('inspector.closePanel')}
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
                  {t('inspector.noSessions')}
                </div>
                <div className="text-[11px] text-zinc-400 mt-1 max-w-[230px]">
                  {t('inspector.noSessionsDesc')}
                </div>

                <div className="mt-4 flex items-center gap-1.5">
                  <Select
                    value={connectServerId}
                    options={allServers.map((s) => ({
                      value: s.id,
                      label: `${s.user}@${s.name.split(' ')[0]}`,
                    }))}
                    onChange={setConnectServerId}
                    mono
                    className="h-8"
                  />
                  <button
                    type="button"
                    onClick={() => handleConnect(connectServerId)}
                    className="h-8 px-3 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium transition-colors cursor-pointer"
                  >
                    {t('inspector.connect')}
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
                      title={t('inspector.openNewSession')}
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
                          ? t('inspector.sessionExited')
                          : activeSession.control === 'agent'
                          ? t('inspector.sessionAgent')
                          : t('inspector.sessionYou')}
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
                          {t('inspector.takeOver')}
                        </button>
                      )}
                      {activeSession.status === 'live' && activeSession.control === 'user' && (
                        <>
                          <button
                            type="button"
                            onClick={() => setSigintSignal((n) => n + 1)}
                            title={t('inspector.sendSigint')}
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
                            {t('inspector.handBack')}
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => onCloseConsoleSession(bot.id, activeSession.id)}
                        title={t('inspector.disconnectSession')}
                        className="p-0.5 rounded hover:bg-zinc-800 text-zinc-500 hover:text-zinc-200 transition-colors cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Real xterm.js PTY canvas */}
                  <TerminalView
                    botId={bot.id}
                    session={activeSession}
                    sigintSignal={sigintSignal}
                    onExitSession={() => onExitConsoleSession(bot.id, activeSession.id)}
                  />

                  {/* Subtle footer only when watching or exited */}
                  {activeSession.status === 'exited' ? (
                    <div className="px-3 py-1.5 border-t border-zinc-800 flex items-center justify-between text-[11px] text-zinc-500 shrink-0">
                      <span>{t('inspector.sessionEnded')}</span>
                      <button
                        type="button"
                        onClick={() => onCloseConsoleSession(bot.id, activeSession.id)}
                        className="text-zinc-300 hover:text-white cursor-pointer"
                      >
                        {t('common.close')}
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
                      {t('inspector.observeBanner')}
                    </button>
                  ) : null}
                </div>
              </>
            )}
          </div>
        )}

        {/* 2. BROWSER (full-height OpenMausBot-style shared browser) */}
        {activeTab === 'browser' && (
          <BrowserPane
            bot={bot}
            onChangeEngine={(engine) => onChangeBrowserEngine(bot.id, engine)}
            onOpen={(engine) => onOpenBrowser(bot.id, engine)}
            onCloseBrowser={() => onCloseBrowser(bot.id)}
            onToggleControl={(control) => onToggleBrowserControl(bot.id, control)}
            onNavigate={(url) => onNavigateBrowser(bot.id, url)}
          />
        )}

        {/* 3. BOT PROFILE / SETTINGS / MEMORY / ACCESS / USAGE */}
        {activeTab === 'bot' && (
          <BotProfilePane
            bot={bot}
            allBots={allBots}
            availableModels={availableModels}
            reasoningLevels={reasoningLevels}
            reasoningEffort={reasoningEffort}
            onChangeReasoningEffort={onChangeReasoningEffort}
            allServers={allServers}
            allMcps={allMcps}
            allVault={allVault}
            botTriggers={botTriggers}
            onUpdateBot={(patch) => onUpdateBot(bot.id, patch)}
            onSaveMemoryFile={(fileName, content) =>
              onSaveMemoryFile(bot.id, fileName, content)
            }
            onAddMemoryFile={(fileName) => onAddMemoryFile(bot.id, fileName)}
            onRemoveMemoryFile={(fileName) => onRemoveMemoryFile(bot.id, fileName)}
            onToggleBotServer={(serverId) => onToggleBotServer(bot.id, serverId)}
            onToggleBotMcp={(mcpId) => onToggleBotMcp(bot.id, mcpId)}
            onToggleBotVault={(vaultId) => onToggleBotVault(bot.id, vaultId)}
            onToggleTrigger={onToggleTrigger}
            onRunTriggerNow={onRunTriggerNow}
            canDelete={canDeleteBot}
            onDeleteBot={onDeleteBot ? () => onDeleteBot(bot.id) : undefined}
          />
        )}
      </div>
    </aside>
  );
};
