import React, { useState } from 'react';
import { Check, Copy, ExternalLink, RefreshCw } from 'lucide-react';
import type {
  BotEntity,
  BrowserSession,
  InspectorTab,
  McpServer,
  ServerNode,
} from '../types';

interface InspectorPaneProps {
  bot: BotEntity;
  activeTab: InspectorTab;
  allMcps: McpServer[];
  allServers: ServerNode[];
  onChangeTab: (tab: InspectorTab) => void;
  onChangeBrowserEngine: (botId: string, engine: BrowserSession['engine']) => void;
  onSaveMemoryFile: (botId: string, fileName: string, content: string) => void;
  onToggleBotMcp: (botId: string, mcpId: string) => void;
}

export const InspectorPane: React.FC<InspectorPaneProps> = ({
  bot,
  activeTab,
  allMcps,
  allServers,
  onChangeTab,
  onChangeBrowserEngine,
  onSaveMemoryFile,
  onToggleBotMcp,
}) => {
  const [selectedMemIdx, setSelectedMemIdx] = useState(0);
  const [draftContent, setDraftContent] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const currentMem = bot.memoryFiles[selectedMemIdx] ?? bot.memoryFiles[0];
  const displayMem = draftContent !== null ? draftContent : currentMem?.content ?? '';

  const tabs: { id: InspectorTab; label: string }[] = [
    { id: 'live', label: 'Компьютер' },
    { id: 'plan', label: 'Задачи' },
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

  return (
    <aside className="flex flex-col h-full bg-[#FBFBFB] border-l border-zinc-200/70 min-w-0">
      {/* Flat Underline Tabs */}
      <div className="h-13 px-4 border-b border-zinc-200/70 flex items-center gap-5 shrink-0">
        {tabs.map((t) => {
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => onChangeTab(t.id)}
              className={`h-full text-xs font-medium border-b-2 transition-colors cursor-pointer ${
                active
                  ? 'border-zinc-900 text-zinc-900'
                  : 'border-transparent text-zinc-400 hover:text-zinc-700'
              }`}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {activeTab === 'live' && (
          <>
            {/* Browser */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-zinc-700">Браузер</span>
                <select
                  value={bot.browser.engine}
                  onChange={(e) =>
                    onChangeBrowserEngine(
                      bot.id,
                      e.target.value as BrowserSession['engine']
                    )
                  }
                  className="text-[11px] font-mono text-zinc-500 hover:text-zinc-900 bg-transparent focus:outline-none cursor-pointer"
                >
                  <option value="patchright-chromium">patchright-chromium</option>
                  <option value="camoufox">camoufox</option>
                  <option value="chromium-cdp">chromium-cdp</option>
                </select>
              </div>

              <div className="rounded-xl border border-zinc-200/80 bg-white overflow-hidden">
                <div className="px-3 py-1.5 border-b border-zinc-100 flex items-center justify-between gap-2 text-[11px] font-mono text-zinc-400">
                  {bot.browser.url.startsWith('http') ? (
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
                        className="hover:text-zinc-700 cursor-pointer"
                      >
                        {copiedUrl ? (
                          <Check className="w-3 h-3 text-emerald-600" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                      </button>
                    )}
                    <button
                      title="Обновить"
                      className="hover:text-zinc-700 cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {/* Live browser screenshot viewport */}
                <div className="aspect-video bg-zinc-50 flex flex-col items-center justify-center overflow-hidden">
                  {bot.browser.active && bot.browser.screenshotUrl ? (
                    <img
                      src={bot.browser.screenshotUrl}
                      alt={bot.browser.title}
                      className="w-full h-full object-cover"
                    />
                  ) : bot.browser.active ? (
                    <div className="px-6 text-center">
                      <div className="text-xs font-medium text-zinc-700">
                        {bot.browser.title}
                      </div>
                      <div className="text-[11px] font-mono text-zinc-400 mt-1">
                        {bot.browser.resolution} · {bot.browser.lastUpdated}
                      </div>
                    </div>
                  ) : (
                    <span className="text-xs text-zinc-400">Браузер не открыт</span>
                  )}
                </div>
              </div>
            </div>

            {/* Terminal */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-zinc-700">Терминал</span>
                <span className="text-[11px] font-mono text-zinc-400">
                  {bot.terminal[0]?.host ?? 'vpbot-host'}
                </span>
              </div>

              <div className="rounded-xl border border-zinc-200/80 bg-white p-3 font-mono text-[11.5px] leading-relaxed space-y-1 max-h-64 overflow-y-auto">
                {bot.terminal.length === 0 ? (
                  <div className="text-zinc-400">Нет вывода</div>
                ) : (
                  bot.terminal.map((line) => (
                    <div
                      key={line.id}
                      className={
                        line.type === 'cmd'
                          ? 'text-zinc-900 font-medium'
                          : line.type === 'ok'
                          ? 'text-emerald-700'
                          : line.type === 'err'
                          ? 'text-red-600'
                          : 'text-zinc-500'
                      }
                    >
                      {line.text}
                    </div>
                  ))
                )}
              </div>
            </div>
          </>
        )}

        {activeTab === 'plan' && (
          <div className="space-y-5">
            <div className="space-y-2">
              <div className="text-xs font-medium text-zinc-700">Шаги</div>
              {bot.plan.length === 0 ? (
                <div className="text-xs text-zinc-400">Активного плана нет</div>
              ) : (
                <div className="space-y-2">
                  {bot.plan.map((step) => (
                    <div key={step.id} className="flex items-start gap-2.5 text-xs">
                      <span
                        className={`mt-1 w-1.5 h-1.5 rounded-full shrink-0 ${
                          step.status === 'done'
                            ? 'bg-zinc-300'
                            : step.status === 'in_progress'
                            ? 'bg-zinc-900'
                            : 'bg-zinc-200'
                        }`}
                      />
                      <span
                        className={
                          step.status === 'done'
                            ? 'text-zinc-400 line-through'
                            : 'text-zinc-800'
                        }
                      >
                        {step.title}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {bot.subagents.length > 0 && (
              <div className="space-y-2 pt-3 border-t border-zinc-200/70">
                <div className="text-xs font-medium text-zinc-700">Субагенты</div>
                <div className="space-y-2">
                  {bot.subagents.map((sa) => (
                    <div
                      key={sa.id}
                      className="flex items-baseline justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-medium text-zinc-800">{sa.name}</span>
                        <span className="text-zinc-400"> — {sa.task}</span>
                      </div>
                      <span className="font-mono text-[10.5px] text-zinc-400 shrink-0">
                        {sa.model}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'memory' && (
          <div className="space-y-3">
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

        {activeTab === 'tools' && (
          <div className="space-y-5">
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
