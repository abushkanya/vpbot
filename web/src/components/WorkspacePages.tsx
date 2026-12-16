import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BotEntity,
  McpServer,
  NavSection,
  PublishedApp,
  TriggerRule,
} from '../types';
import { AddMcpModal, type AddMcpPayload } from './AddMcpModal';
import { Select } from './Select';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';

interface WorkspacePagesProps {
  section: Exclude<NavSection, 'chat'>;
  bots: BotEntity[];
  triggers: TriggerRule[];
  apps: PublishedApp[];
  mcps: McpServer[];
  publicUrl?: string;
  onBackToChat: () => void;
  onToggleTrigger: (id: string) => void;
  onRunTriggerNow: (trg: TriggerRule) => void;
  onAddTrigger: (trg: Omit<TriggerRule, 'id' | 'lastRun' | 'lastStatus'>) => void;
  onUpdateTrigger: (
    id: string,
    patch: Partial<Omit<TriggerRule, 'id' | 'lastRun' | 'lastStatus'>>
  ) => void;
  onRemoveTrigger: (id: string) => void;
  onToggleAppStatus: (id: string) => void;
  onRemoveApp: (id: string) => void;
  onToggleMcp: (id: string) => void;
  onAddMcp: (mcp: AddMcpPayload) => void;
  onUpdateMcp: (id: string, patch: { name?: string; description?: string }) => void;
  onTestMcp: (id: string) => Promise<void>;
  onRemoveMcp: (id: string) => void;
}

export const WorkspacePages: React.FC<WorkspacePagesProps> = ({
  section,
  bots,
  triggers,
  apps,
  mcps,
  publicUrl = '',
  onBackToChat,
  onToggleTrigger,
  onRunTriggerNow,
  onAddTrigger,
  onUpdateTrigger,
  onRemoveTrigger,
  onToggleAppStatus,
  onRemoveApp,
  onToggleMcp,
  onAddMcp,
  onUpdateMcp,
  onTestMcp,
  onRemoveMcp,
}) => {
  const { t } = useI18n();
  const [mcpQuery, setMcpQuery] = useState('');
  const [mcpFilter, setMcpFilter] = useState<'all' | 'enabled'>('all');
  const [showAddMcpModal, setShowAddMcpModal] = useState(false);
  const [oauthBusyId, setOauthBusyId] = useState<string | null>(null);
  const [testingMcpId, setTestingMcpId] = useState<string | null>(null);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [editingMcpId, setEditingMcpId] = useState<string | null>(null);
  const [editingMcpDesc, setEditingMcpDesc] = useState('');

  // Add / edit automation modal state
  const [showAddTrgModal, setShowAddTrgModal] = useState(false);
  const [editingTriggerId, setEditingTriggerId] = useState<string | null>(null);
  const [trgName, setTrgName] = useState('');
  const [trgType, setTrgType] = useState<TriggerRule['type']>('cron');
  const [trgSchedule, setTrgSchedule] = useState('0 9 * * *');
  const [trgScriptPath, setTrgScriptPath] = useState('~/.vpbot/triggers/check.py');
  const [trgInterval, setTrgInterval] = useState('every 5m');
  const [trgBotId, setTrgBotId] = useState(bots[0]?.id ?? 'main');
  const [trgPrompt, setTrgPrompt] = useState('');
  const [expandedTriggers, setExpandedTriggers] = useState<Record<string, boolean>>({});
  const [copiedWebhookId, setCopiedWebhookId] = useState<string | null>(null);

  const buildWebhookFullUrl = (schedule: string, webhookSecret?: string | null) => {
    let s = schedule.trim().replace(/^(POST|GET|PUT|PATCH)\s+/i, '').trim();
    const suffix = webhookSecret ? `?token=${encodeURIComponent(webhookSecret)}` : '';
    if (/^https?:\/\//i.test(s)) return s.includes('?') ? s : `${s}${suffix}`;
    s = s.replace(/^\/+/, '');
    if (!s.toLowerCase().startsWith('hooks/')) s = `hooks/${s}`;
    const base = (publicUrl || (typeof window !== 'undefined' ? window.location.origin : '')).replace(/\/+$/, '');
    return `${base}/${s}${suffix}`;
  };

  const openCreateTriggerModal = () => {
    setEditingTriggerId(null);
    setTrgName('');
    setTrgType('cron');
    setTrgSchedule('0 9 * * *');
    setTrgScriptPath('~/.vpbot/triggers/check.py');
    setTrgInterval('every 5m');
    setTrgBotId(bots[0]?.id ?? 'main');
    setTrgPrompt('');
    setShowAddTrgModal(true);
  };

  const openEditTriggerModal = (trg: TriggerRule) => {
    setEditingTriggerId(trg.id);
    setTrgName(trg.name);
    setTrgType(trg.type);
    if (trg.type === 'event' && trg.schedule.includes('·')) {
      const [intv, sp] = trg.schedule.split('·').map((s) => s.trim());
      setTrgInterval(intv || 'every 5m');
      setTrgScriptPath(sp || '~/.vpbot/triggers/check.py');
      setTrgSchedule(trg.schedule);
    } else {
      setTrgSchedule(trg.schedule);
    }
    setTrgBotId(trg.botId);
    setTrgPrompt(trg.prompt);
    setShowAddTrgModal(true);
  };

  const handleSaveTrigger = (e: React.FormEvent) => {
    e.preventDefault();
    if (!trgName.trim() || !trgPrompt.trim()) return;
    const targetBot = bots.find((b) => b.id === trgBotId) ?? bots[0];
    const finalSchedule =
      trgType === 'event'
        ? `${trgInterval} · ${trgScriptPath.trim() || 'check.py'}`
        : trgSchedule.trim() ||
          (trgType === 'cron' ? '0 9 * * *' : 'POST /hooks/custom');
    const payload = {
      name: trgName.trim(),
      type: trgType,
      schedule: finalSchedule,
      botId: targetBot?.id ?? 'main',
      botName: targetBot?.name ?? 'VPBot',
      prompt: trgPrompt.trim(),
    };
    if (editingTriggerId) {
      onUpdateTrigger(editingTriggerId, payload);
    } else {
      onAddTrigger({ ...payload, enabled: true });
    }
    setEditingTriggerId(null);
    setTrgName('');
    setTrgSchedule('0 9 * * *');
    setTrgScriptPath('~/.vpbot/triggers/check.py');
    setTrgInterval('every 5m');
    setTrgPrompt('');
    setShowAddTrgModal(false);
  };

  const filteredMcps = useMemo(() => {
    const q = mcpQuery.trim().toLowerCase();
    return mcps.filter((m) => {
      if (mcpFilter === 'enabled' && !m.enabled) return false;
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.description.toLowerCase().includes(q) ||
        m.endpoint.toLowerCase().includes(q)
      );
    });
  }, [mcps, mcpQuery, mcpFilter]);

  const title =
    section === 'automations'
      ? t('sidebar.automations')
      : section === 'apps'
      ? t('workspace.publishedApps')
      : t('sidebar.mcpServers');

  return (
    <main className="flex-1 w-full h-full flex flex-col bg-white min-w-0">
      {/* Minimal Header */}
      <header className="h-13 px-6 border-b border-zinc-200/70 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={onBackToChat}
            className="w-7 h-7 rounded-lg hover:bg-zinc-100 text-zinc-500 hover:text-zinc-900 flex items-center justify-center transition-colors cursor-pointer"
            title={t('workspace.backToChat')}
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <h1 className="text-sm font-semibold text-zinc-900 truncate">{title}</h1>
          {section === 'mcp' && (
            <span className="text-xs font-mono text-zinc-400">
              {t('workspace.mcpsActiveCount', {
                active: mcps.filter((m) => m.enabled).length,
                total: mcps.length,
              })}
            </span>
          )}
        </div>

        {section === 'automations' && (
          <button
            onClick={openCreateTriggerModal}
            className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> {t('common.create')}
          </button>
        )}

        {section === 'mcp' && (
          <button
            onClick={() => setShowAddMcpModal(true)}
            className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> {t('workspace.connectMcp')}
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
                {t('workspace.automationsDesc')}
              </p>
              <div className="divide-y divide-zinc-200/70 border-y border-zinc-200/70">
                {triggers.map((trg) => {
                  const isLong = trg.prompt.length > 180 || trg.prompt.includes('\n');
                  const isExpanded = Boolean(expandedTriggers[trg.id]);
                  return (
                    <div
                      key={trg.id}
                      className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
                    >
                      <div className="space-y-1.5 flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-medium text-zinc-900">{trg.name}</span>
                          <span className="font-mono text-[11px] text-zinc-400">
                            {trg.schedule}
                          </span>
                          <span className="text-xs text-zinc-500">→ {trg.botName}</span>
                        </div>
                        {trg.type === 'webhook' && (
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <code className="text-[11px] font-mono px-2 py-0.5 rounded bg-zinc-100 text-zinc-700 break-all">
                              {buildWebhookFullUrl(trg.schedule, trg.webhookSecret)}
                            </code>
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard.writeText(
                                  buildWebhookFullUrl(trg.schedule, trg.webhookSecret)
                                );
                                setCopiedWebhookId(trg.id);
                                setTimeout(
                                  () => setCopiedWebhookId((prev) => (prev === trg.id ? null : prev)),
                                  1400
                                );
                              }}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 cursor-pointer"
                            >
                              {copiedWebhookId === trg.id ? (
                                <>
                                  <Check className="w-3 h-3 text-emerald-600" /> {t('common.copied')}
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" /> URL
                                </>
                              )}
                            </button>
                          </div>
                        )}
                        <p
                          className={`text-xs text-zinc-500 leading-relaxed break-words [overflow-wrap:anywhere] ${
                            isExpanded ? 'whitespace-pre-wrap' : 'line-clamp-2'
                          }`}
                        >
                          {trg.prompt}
                        </p>
                        {isLong && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedTriggers((prev) => ({
                                ...prev,
                                [trg.id]: !prev[trg.id],
                              }))
                            }
                            className="text-[11px] text-zinc-400 hover:text-zinc-700 cursor-pointer"
                          >
                            {isExpanded ? t('workspace.collapsePrompt') : t('workspace.showFullPrompt')}
                          </button>
                        )}
                        <div className="text-[11px] text-zinc-400">
                          {t('workspace.lastRun', { value: trg.lastRun })}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0 pt-0.5">
                        <button
                          onClick={() => onRunTriggerNow(trg)}
                          className="px-2.5 py-1.5 rounded-lg border border-zinc-200 hover:bg-zinc-50 text-xs text-zinc-700 flex items-center gap-1 cursor-pointer"
                        >
                          <Play className="w-3 h-3" /> {t('workspace.run')}
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditTriggerModal(trg)}
                          title={t('workspace.editAutomation')}
                          className="p-1.5 rounded-lg border border-zinc-200 hover:bg-zinc-50 text-zinc-500 hover:text-zinc-900 cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <input
                          type="checkbox"
                          checked={trg.enabled}
                          onChange={() => onToggleTrigger(trg.id)}
                          className="accent-zinc-900 w-4 h-4 cursor-pointer"
                        />
                        <button
                          type="button"
                          onClick={() => onRemoveTrigger(trg.id)}
                          title={t('workspace.deleteAutomation')}
                          className="p-1 text-zinc-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {/* PUBLISHED APPS */}
          {section === 'apps' && (
            <>
              <p className="text-xs text-zinc-500">
                {t('workspace.appsDesc')}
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
                        {t('workspace.appMeta', {
                          server: app.serverName,
                          port: app.port,
                          by: app.createdBy,
                          updated: app.updatedAt,
                        })}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <a
                        href={`${app.ssl ? 'https://' : 'http://'}${app.domain}`}
                        target="_blank"
                        rel="noreferrer"
                        className="px-2.5 py-1.5 rounded-lg border border-zinc-200 hover:bg-zinc-50 text-xs text-zinc-700 flex items-center gap-1"
                      >
                        {t('common.open')} <ExternalLink className="w-3 h-3" />
                      </a>
                      <button
                        onClick={() => onToggleAppStatus(app.id)}
                        className="px-2.5 py-1.5 rounded-lg border border-zinc-200 hover:bg-zinc-50 text-xs text-zinc-700 flex items-center gap-1 cursor-pointer"
                      >
                        {app.status === 'running' ? (
                          <>
                            <Square className="w-3 h-3" /> {t('common.stop')}
                          </>
                        ) : (
                          <>
                            <Play className="w-3 h-3" /> {t('workspace.start')}
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveApp(app.id)}
                        title={t('workspace.deleteApp')}
                        className="p-1.5 text-zinc-400 hover:text-red-600 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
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
              {/* Search & Status Filter */}
              <div className="flex items-center justify-between gap-3">
                <div className="relative flex-1 max-w-md">
                  <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    value={mcpQuery}
                    onChange={(e) => setMcpQuery(e.target.value)}
                    placeholder={t('workspace.searchMcp')}
                    className="w-full h-9 pl-8 pr-3 rounded-lg border border-zinc-200 bg-[#FAFAFA] focus:bg-white focus:border-zinc-400 text-xs focus:outline-none"
                  />
                </div>

                <div className="inline-flex rounded-lg bg-zinc-100 p-0.5 text-xs shrink-0">
                  <button
                    onClick={() => setMcpFilter('all')}
                    className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
                      mcpFilter === 'all'
                        ? 'bg-white text-zinc-900 font-medium shadow-2xs'
                        : 'text-zinc-500 hover:text-zinc-800'
                    }`}
                  >
                    {t('common.all')}
                  </button>
                  <button
                    onClick={() => setMcpFilter('enabled')}
                    className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
                      mcpFilter === 'enabled'
                        ? 'bg-white text-zinc-900 font-medium shadow-2xs'
                        : 'text-zinc-500 hover:text-zinc-800'
                    }`}
                  >
                    {t('workspace.activeFilter')}
                  </button>
                </div>
              </div>

              {oauthError && (
                <div className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between gap-2">
                  <span className="break-words">{oauthError}</span>
                  <button
                    type="button"
                    onClick={() => setOauthError(null)}
                    className="text-red-400 hover:text-red-700 cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Clean Dense MCP List */}
              <div className="divide-y divide-zinc-200/70 border-y border-zinc-200/70">
                {filteredMcps.length === 0 ? (
                  <div className="py-10 text-center text-xs text-zinc-400">
                    {t('workspace.nothingFound')}
                  </div>
                ) : (
                  filteredMcps.map((mcp) => (
                    <div
                      key={mcp.id}
                      className="py-3.5 flex items-center justify-between gap-4"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-sm font-medium text-zinc-900">
                            {mcp.name}
                          </span>
                          <span className="text-[11px] font-mono text-zinc-400">
                            {mcp.transport} · {mcp.toolsCount} tools
                          </span>
                        </div>
                        {editingMcpId === mcp.id ? (
                          <div className="flex items-center gap-1.5 pt-1 max-w-2xl">
                            <input
                              type="text"
                              autoFocus
                              value={editingMcpDesc}
                              onChange={(e) => setEditingMcpDesc(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  onUpdateMcp(mcp.id, { description: editingMcpDesc.trim() });
                                  setEditingMcpId(null);
                                } else if (e.key === 'Escape') {
                                  setEditingMcpId(null);
                                }
                              }}
                              placeholder={t('workspace.mcpDescPlaceholder')}
                              className="flex-1 min-w-0 px-2.5 py-1 rounded-md border border-zinc-300 bg-white text-xs text-zinc-900 focus:outline-none focus:border-zinc-500"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                onUpdateMcp(mcp.id, { description: editingMcpDesc.trim() });
                                setEditingMcpId(null);
                              }}
                              title={t('workspace.saveDesc')}
                              className="p-1.5 rounded-md bg-zinc-900 text-white hover:bg-zinc-800 cursor-pointer shrink-0"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingMcpId(null)}
                              title={t('common.cancel')}
                              className="p-1.5 rounded-md border border-zinc-200 text-zinc-500 hover:text-zinc-900 hover:bg-zinc-50 cursor-pointer shrink-0"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div
                            onClick={() => {
                              setEditingMcpId(mcp.id);
                              setEditingMcpDesc(mcp.description || '');
                            }}
                            title={t('workspace.clickToEditDesc')}
                            className="text-xs text-zinc-500 hover:text-zinc-800 cursor-pointer transition-colors"
                          >
                            {mcp.description || t('workspace.addDesc')}
                          </div>
                        )}
                        <div className="font-mono text-[11px] text-zinc-400 truncate">
                          {mcp.endpoint}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {mcp.status === 'connected' ? (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200/70 text-[11px] font-medium">
                            {t('workspace.connected')}
                          </span>
                        ) : (
                          (mcp.authType === 'oauth' || mcp.status === 'needs_auth') && (
                          <button
                            type="button"
                            disabled={oauthBusyId === mcp.id}
                            onClick={async () => {
                              setOauthError(null);
                              setOauthBusyId(mcp.id);
                              // Open popup synchronously on user gesture so browsers never block it
                              const popup = window.open('about:blank', '_blank');
                              try {
                                const res = await api.startMcpOAuth(mcp.id);
                                if (res.authorizationUrl) {
                                  if (popup && !popup.closed) {
                                    popup.location.href = res.authorizationUrl;
                                  } else {
                                    window.location.href = res.authorizationUrl;
                                  }
                                } else {
                                  popup?.close();
                                  setOauthError(t('workspace.oauthNoUrl'));
                                }
                              } catch (err) {
                                popup?.close();
                                setOauthError(
                                  err instanceof Error
                                    ? err.message
                                    : t('workspace.oauthStartError')
                                );
                              } finally {
                                setOauthBusyId(null);
                              }
                            }}
                            className="px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 disabled:opacity-60 text-white text-[11px] font-medium cursor-pointer transition-colors"
                          >
                            {oauthBusyId === mcp.id ? t('workspace.opening') : t('workspace.authorize')}
                          </button>
                          )
                        )}
                        <button
                          type="button"
                          disabled={testingMcpId === mcp.id}
                          onClick={async () => {
                            setOauthError(null);
                            setTestingMcpId(mcp.id);
                            try {
                              await onTestMcp(mcp.id);
                            } catch (err) {
                              setOauthError(
                                err instanceof Error ? err.message : t('workspace.mcpTestError')
                              );
                            } finally {
                              setTestingMcpId(null);
                            }
                          }}
                          title={t('workspace.testAndRefreshTools')}
                          className="p-1 text-zinc-400 hover:text-zinc-900 disabled:opacity-50 cursor-pointer shrink-0"
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${testingMcpId === mcp.id ? 'animate-spin' : ''}`}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingMcpId(mcp.id);
                            setEditingMcpDesc(mcp.description || '');
                          }}
                          title={t('workspace.editMcpDesc')}
                          className="p-1 text-zinc-400 hover:text-zinc-900 cursor-pointer shrink-0"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <input
                          type="checkbox"
                          checked={mcp.enabled}
                          onChange={() => onToggleMcp(mcp.id)}
                          className="accent-zinc-900 w-4 h-4 cursor-pointer shrink-0"
                        />
                        <button
                          type="button"
                          onClick={() => onRemoveMcp(mcp.id)}
                          title={t('workspace.deleteMcp')}
                          className="p-1 text-zinc-400 hover:text-red-600 cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {showAddMcpModal && (
        <AddMcpModal
          publicUrl={publicUrl}
          onClose={() => setShowAddMcpModal(false)}
          onAdd={onAddMcp}
        />
      )}

      {showAddTrgModal && (
        <div
          className="fixed inset-0 z-50 bg-zinc-900/25 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => setShowAddTrgModal(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white border border-zinc-200 shadow-2xl overflow-hidden text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-zinc-200/70 flex items-center justify-between">
              <span className="text-sm font-semibold text-zinc-900">
                {editingTriggerId ? t('workspace.editAutomation') : t('workspace.newAutomation')}
              </span>
              <button
                type="button"
                onClick={() => setShowAddTrgModal(false)}
                className="p-1 rounded-lg hover:bg-zinc-100 text-zinc-400 hover:text-zinc-900 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveTrigger} className="p-5 space-y-3.5">
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-500 block">{t('newBot.name')}</label>
                <input
                  value={trgName}
                  onChange={(e) => setTrgName(e.target.value)}
                  placeholder={t('workspace.automationNamePlaceholder')}
                  autoFocus
                  required
                  className="w-full px-3 py-2 rounded-lg border border-zinc-200 focus:outline-none focus:border-zinc-400"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-500 block">{t('workspace.type')}</label>
                  <Select
                    value={trgType}
                    options={[
                      { value: 'cron', label: t('workspace.typeCron') },
                      { value: 'event', label: t('workspace.typeScript') },
                      { value: 'webhook', label: 'Webhook (HTTP)' },
                    ]}
                    onChange={(v) => {
                      const t = v as TriggerRule['type'];
                      setTrgType(t);
                      if (t === 'cron') setTrgSchedule('0 9 * * *');
                      if (t === 'webhook') setTrgSchedule('POST /hooks/my-hook');
                    }}
                    className="w-full py-2"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-500 block">{t('inspector.tabBot')}</label>
                  <Select
                    value={trgBotId}
                    options={bots.map((b) => ({ value: b.id, label: b.name }))}
                    onChange={setTrgBotId}
                    className="w-full py-2"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] text-zinc-500 block">
                  {trgType === 'cron'
                    ? t('workspace.scheduleCron')
                    : trgType === 'webhook'
                    ? 'Webhook URL'
                    : t('workspace.checkScript')}
                </label>

                {trgType === 'cron' && (
                  <>
                    <div className="flex flex-wrap gap-1">
                      {[
                        [t('workspace.presetHourly'), '0 * * * *'],
                        [t('workspace.presetDaily9'), '0 9 * * *'],
                        [t('workspace.presetWeekdays9'), '0 9 * * 1-5'],
                        [t('workspace.presetSun12'), '0 12 * * 0'],
                      ].map(([label, expr]) => (
                        <button
                          key={expr}
                          type="button"
                          onClick={() => setTrgSchedule(expr)}
                          className={`px-2 py-1 rounded-md text-[11px] cursor-pointer transition-colors ${
                            trgSchedule === expr
                              ? 'bg-zinc-900 text-white'
                              : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200/70'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <input
                      value={trgSchedule}
                      onChange={(e) => setTrgSchedule(e.target.value)}
                      placeholder="0 9 * * *"
                      className="w-full px-3 py-2 rounded-lg border border-zinc-200 font-mono focus:outline-none focus:border-zinc-400"
                    />
                  </>
                )}

                {trgType === 'webhook' && (
                  <div className="flex items-center rounded-lg border border-zinc-200 overflow-hidden focus-within:border-zinc-400">
                    <span className="px-2.5 py-2 bg-zinc-50 border-r border-zinc-200 font-mono text-[11px] text-zinc-500 shrink-0">
                      POST /hooks/
                    </span>
                    <input
                      value={trgSchedule.replace(/^POST \/hooks\//, '')}
                      onChange={(e) =>
                        setTrgSchedule(
                          `POST /hooks/${e.target.value.replace(/[^a-zA-Z0-9_-]/g, '')}`
                        )
                      }
                      placeholder="gmail-inbound"
                      className="flex-1 px-2.5 py-2 font-mono text-xs focus:outline-none"
                    />
                  </div>
                )}

                {trgType === 'event' && (
                  <div className="space-y-2">
                    <div className="flex gap-2">
                      <input
                        value={trgScriptPath}
                        onChange={(e) => setTrgScriptPath(e.target.value)}
                        placeholder="~/.vpbot/triggers/check.py"
                        className="flex-1 px-3 py-2 rounded-lg border border-zinc-200 font-mono text-xs focus:outline-none focus:border-zinc-400"
                      />
                      <Select
                        value={trgInterval}
                        options={[
                          { value: 'every 1m', label: t('workspace.every1m') },
                          { value: 'every 5m', label: t('workspace.every5m') },
                          { value: 'every 15m', label: t('workspace.every15m') },
                          { value: 'every 1h', label: t('workspace.every1h') },
                        ]}
                        onChange={setTrgInterval}
                        mono
                        className="w-24 py-2 shrink-0"
                      />
                    </div>
                    <div className="text-[10.5px] font-mono text-zinc-400">
                      stdout: <span className="text-zinc-600">DO NOT TRIGGER</span>{t('workspace.scriptSkipHint')}
                      <span className="text-zinc-600">TRIGGER: ...</span>{t('workspace.scriptTriggerHint')}
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <label className="text-[11px] text-zinc-500 block">{t('workspace.botInstruction')}</label>
                <textarea
                  value={trgPrompt}
                  onChange={(e) => setTrgPrompt(e.target.value)}
                  rows={5}
                  required
                  placeholder={t('workspace.botInstructionPlaceholder')}
                  className="w-full px-3 py-2 rounded-lg border border-zinc-200 focus:outline-none focus:border-zinc-400 resize-y"
                />
              </div>

              <div className="pt-1 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddTrgModal(false)}
                  className="px-3 py-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 cursor-pointer"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium cursor-pointer"
                >
                  {editingTriggerId ? t('common.save') : t('common.create')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </main>
  );
};
