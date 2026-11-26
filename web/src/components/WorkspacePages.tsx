import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ExternalLink,
  Play,
  Plus,
  Search,
  Square,
} from 'lucide-react';
import type { McpServer, NavSection, PublishedApp, TriggerRule } from '../types';

interface WorkspacePagesProps {
  section: Exclude<NavSection, 'chat'>;
  triggers: TriggerRule[];
  apps: PublishedApp[];
  mcps: McpServer[];
  onBackToChat: () => void;
  onToggleTrigger: (id: string) => void;
  onRunTriggerNow: (trg: TriggerRule) => void;
  onToggleAppStatus: (id: string) => void;
  onToggleMcp: (id: string) => void;
  onAddMcp: (mcp: Omit<McpServer, 'id' | 'toolsCount' | 'status'>) => void;
}

export const WorkspacePages: React.FC<WorkspacePagesProps> = ({
  section,
  triggers,
  apps,
  mcps,
  onBackToChat,
  onToggleTrigger,
  onRunTriggerNow,
  onToggleAppStatus,
  onToggleMcp,
  onAddMcp,
}) => {
  const [mcpQuery, setMcpQuery] = useState('');
  const [mcpFilter, setMcpFilter] = useState<string>('Все');
  const [showAddMcp, setShowAddMcp] = useState(false);
  const [newMcpName, setNewMcpName] = useState('');
  const [newMcpEndpoint, setNewMcpEndpoint] = useState('');
  const [newMcpTransport, setNewMcpTransport] = useState<'stdio' | 'sse' | 'http'>('http');

  const categories = ['Все', 'Включённые', 'Google', 'DevOps', 'Медиа', 'GPU', 'Мессенджеры'];

  const filteredMcps = useMemo(() => {
    const q = mcpQuery.trim().toLowerCase();
    return mcps.filter((m) => {
      if (mcpFilter === 'Включённые' && !m.enabled) return false;
      if (mcpFilter !== 'Все' && mcpFilter !== 'Включённые' && m.category !== mcpFilter) {
        return false;
      }
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.description.toLowerCase().includes(q) ||
        m.endpoint.toLowerCase().includes(q)
      );
    });
  }, [mcps, mcpQuery, mcpFilter]);

  const handleCreateMcp = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMcpName.trim() || !newMcpEndpoint.trim()) return;
    onAddMcp({
      name: newMcpName.trim(),
      description: 'Пользовательский MCP-сервер',
      category: 'DevOps',
      transport: newMcpTransport,
      endpoint: newMcpEndpoint.trim(),
      enabled: true,
    });
    setNewMcpName('');
    setNewMcpEndpoint('');
    setShowAddMcp(false);
  };

  const title =
    section === 'automations'
      ? 'Автоматизации'
      : section === 'apps'
      ? 'Опубликованные приложения'
      : 'MCP серверы';

  return (
    <main className="h-full flex flex-col bg-white min-w-0">
      {/* Minimal Header */}
      <header className="h-13 px-6 border-b border-zinc-200/70 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={onBackToChat}
            className="w-7 h-7 rounded-lg hover:bg-zinc-100 text-zinc-500 hover:text-zinc-900 flex items-center justify-center transition-colors cursor-pointer"
            title="Вернуться в чат"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <h1 className="text-sm font-semibold text-zinc-900 truncate">{title}</h1>
          {section === 'mcp' && (
            <span className="text-xs font-mono text-zinc-400">
              {mcps.filter((m) => m.enabled).length} / {mcps.length} активны
            </span>
          )}
        </div>

        {section === 'mcp' && (
          <button
            onClick={() => setShowAddMcp((v) => !v)}
            className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> Подключить MCP
          </button>
        )}
      </header>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-6 py-6">
        <div className="max-w-4xl mx-auto space-y-5">
          {/* AUTOMATIONS */}
          {section === 'automations' && (
            <>
              <p className="text-xs text-zinc-500">
                Кроны, входящие вебхуки и фоновые правила. Каждый триггер пробуждает нужного бота или комнату.
              </p>
              <div className="divide-y divide-zinc-200/70 border-y border-zinc-200/70">
                {triggers.map((trg) => (
                  <div
                    key={trg.id}
                    className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium text-zinc-900">{trg.name}</span>
                        <span className="font-mono text-[11px] text-zinc-400">
                          {trg.schedule}
                        </span>
                        <span className="text-xs text-zinc-500">→ {trg.botName}</span>
                      </div>
                      <p className="text-xs text-zinc-500">{trg.prompt}</p>
                      <div className="text-[11px] text-zinc-400">
                        Последний запуск: {trg.lastRun}
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <button
                        onClick={() => onRunTriggerNow(trg)}
                        className="px-2.5 py-1.5 rounded-lg border border-zinc-200 hover:bg-zinc-50 text-xs text-zinc-700 flex items-center gap-1 cursor-pointer"
                      >
                        <Play className="w-3 h-3" /> Запустить
                      </button>
                      <input
                        type="checkbox"
                        checked={trg.enabled}
                        onChange={() => onToggleTrigger(trg.id)}
                        className="accent-zinc-900 w-4 h-4 cursor-pointer"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {/* PUBLISHED APPS */}
          {section === 'apps' && (
            <>
              <p className="text-xs text-zinc-500">
                Сайты, файловые серверы и дашборды, которые боты развернули на твоих VPS через Nginx.
              </p>
              <div className="divide-y divide-zinc-200/70 border-y border-zinc-200/70">
                {apps.map((app) => (
                  <div
                    key={app.id}
                    className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            app.status === 'running' ? 'bg-emerald-500' : 'bg-zinc-300'
                          }`}
                        />
                        <span className="text-sm font-medium text-zinc-900">{app.name}</span>
                        <span className="font-mono text-xs text-zinc-500">
                          {app.ssl ? 'https://' : 'http://'}
                          {app.domain}
                        </span>
                      </div>
                      <div className="text-xs text-zinc-400 font-mono">
                        {app.serverName}:{app.port} · создал: {app.createdBy} · {app.updatedAt}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <a
                        href={`https://${app.domain}`}
                        target="_blank"
                        rel="noreferrer"
                        className="px-2.5 py-1.5 rounded-lg border border-zinc-200 hover:bg-zinc-50 text-xs text-zinc-700 flex items-center gap-1"
                      >
                        Открыть <ExternalLink className="w-3 h-3" />
                      </a>
                      <button
                        onClick={() => onToggleAppStatus(app.id)}
                        className="px-2.5 py-1.5 rounded-lg border border-zinc-200 hover:bg-zinc-50 text-xs text-zinc-700 flex items-center gap-1 cursor-pointer"
                      >
                        {app.status === 'running' ? (
                          <>
                            <Square className="w-3 h-3" /> Стоп
                          </>
                        ) : (
                          <>
                            <Play className="w-3 h-3" /> Старт
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {/* DEDICATED MCP PAGE (built to scale to 400+ MCPs) */}
          {section === 'mcp' && (
            <>
              {showAddMcp && (
                <form
                  onSubmit={handleCreateMcp}
                  className="p-4 rounded-xl border border-zinc-200 bg-[#FAFAFA] grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end"
                >
                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-500">Название</label>
                    <input
                      value={newMcpName}
                      onChange={(e) => setNewMcpName(e.target.value)}
                      placeholder="github-mcp"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white text-xs font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-500">Транспорт</label>
                    <select
                      value={newMcpTransport}
                      onChange={(e) =>
                        setNewMcpTransport(e.target.value as 'stdio' | 'sse' | 'http')
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white text-xs font-mono"
                    >
                      <option value="http">http</option>
                      <option value="sse">sse</option>
                      <option value="stdio">stdio</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-500">Endpoint / команда</label>
                    <input
                      value={newMcpEndpoint}
                      onChange={(e) => setNewMcpEndpoint(e.target.value)}
                      placeholder="http://127.0.0.1:8120/mcp"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white text-xs font-mono"
                    />
                  </div>
                  <button
                    type="submit"
                    className="px-3 py-1.5 rounded-lg bg-zinc-900 text-white text-xs font-medium cursor-pointer"
                  >
                    Сохранить
                  </button>
                </form>
              )}

              {/* Search & Category Filter */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="relative flex-1 max-w-sm">
                  <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    value={mcpQuery}
                    onChange={(e) => setMcpQuery(e.target.value)}
                    placeholder="Поиск среди MCP (имя, описание, URL)..."
                    className="w-full h-9 pl-8 pr-3 rounded-lg border border-zinc-200 bg-[#FAFAFA] focus:bg-white focus:border-zinc-400 text-xs focus:outline-none"
                  />
                </div>

                <div className="flex items-center gap-1 overflow-x-auto">
                  {categories.map((cat) => (
                    <button
                      key={cat}
                      onClick={() => setMcpFilter(cat)}
                      className={`px-2.5 py-1 rounded-lg text-xs transition-colors cursor-pointer shrink-0 ${
                        mcpFilter === cat
                          ? 'bg-zinc-900 text-white font-medium'
                          : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900'
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>
              </div>

              {/* Clean Dense MCP List */}
              <div className="divide-y divide-zinc-200/70 border-y border-zinc-200/70">
                {filteredMcps.length === 0 ? (
                  <div className="py-10 text-center text-xs text-zinc-400">
                    Ничего не найдено
                  </div>
                ) : (
                  filteredMcps.map((mcp) => (
                    <div
                      key={mcp.id}
                      className="py-3.5 flex items-center justify-between gap-4"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-sm font-medium text-zinc-900">
                            {mcp.name}
                          </span>
                          <span className="text-[11px] font-mono text-zinc-400">
                            {mcp.transport} · {mcp.toolsCount} tools
                          </span>
                          <span className="text-[11px] text-zinc-400">· {mcp.category}</span>
                        </div>
                        <div className="text-xs text-zinc-500">{mcp.description}</div>
                        <div className="font-mono text-[11px] text-zinc-400 truncate">
                          {mcp.endpoint}
                        </div>
                      </div>

                      <input
                        type="checkbox"
                        checked={mcp.enabled}
                        onChange={() => onToggleMcp(mcp.id)}
                        className="accent-zinc-900 w-4 h-4 cursor-pointer shrink-0"
                      />
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </main>
  );
};
