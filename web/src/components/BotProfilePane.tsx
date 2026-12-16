import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Crown,
  Folder,
  Play,
  Plus,
  Trash2,
} from 'lucide-react';
import type {
  AvatarShape,
  BotEntity,
  McpServer,
  ReasoningLevel,
  ServerNode,
  TriggerRule,
  VaultSecret,
} from '../types';
import { AVATAR_PRESETS } from '../lib/avatarRegistry';
import { BotAvatar, GroupAvatarCluster } from './BotAvatar';
import { Select } from './Select';
import { translate, useI18n } from '../lib/i18n';
import { api } from '../lib/api';

interface BotProfilePaneProps {
  bot: BotEntity;
  allBots?: BotEntity[];
  availableModels: string[];
  reasoningLevels?: ReasoningLevel[];
  reasoningEffort?: ReasoningLevel;
  onChangeReasoningEffort?: (level: ReasoningLevel) => void;
  allServers: ServerNode[];
  allMcps: McpServer[];
  allVault: VaultSecret[];
  botTriggers: TriggerRule[];
  onUpdateBot: (patch: Partial<BotEntity>) => void;
  onSaveMemoryFile: (fileName: string, content: string) => void;
  onAddMemoryFile: (fileName: string) => void;
  onRemoveMemoryFile: (fileName: string) => void;
  onToggleBotServer: (serverId: string) => void;
  onToggleBotMcp: (mcpId: string) => void;
  onToggleBotVault: (vaultId: string) => void;
  onToggleTrigger: (triggerId: string) => void;
  onRunTriggerNow: (trigger: TriggerRule) => void;
  canDelete?: boolean;
  onDeleteBot?: () => void;
}

const AVATAR_COLORS = [
  '#60A5FA',
  '#34D399',
  '#A78BFA',
  '#F472B6',
  '#FBBF24',
  '#FB7185',
  '#94A3B8',
];

const REASONING_LABELS: Record<ReasoningLevel, string> = {
  none: 'Off',
  minimal: 'Min',
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
};

function byteSizeKb(text: string): number {
  const bytes = new TextEncoder().encode(text).length;
  return Number((bytes / 1024).toFixed(2));
}

function emptyBotDailyTokens(days = 14) {
  const out: { label: string; tokens: number; cost: number }[] = [];
  const now = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    const label =
      i === 0
        ? translate('botProfile.today')
        : `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`;
    out.push({ label, tokens: 0, cost: 0 });
  }
  return out;
}

function fmtTokens(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

export const BotProfilePane: React.FC<BotProfilePaneProps> = ({
  bot,
  allBots = [],
  availableModels,
  reasoningLevels = [],
  reasoningEffort = 'high',
  onChangeReasoningEffort,
  allServers,
  allMcps,
  allVault,
  botTriggers,
  onUpdateBot,
  onSaveMemoryFile,
  onAddMemoryFile,
  onRemoveMemoryFile,
  onToggleBotServer,
  onToggleBotMcp,
  onToggleBotVault,
  onToggleTrigger,
  onRunTriggerNow,
  canDelete = false,
  onDeleteBot,
}) => {
  const { t } = useI18n();
  const [editingAvatar, setEditingAvatar] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);

  // Mind / Files accordion & editor state
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savedFile, setSavedFile] = useState<string | null>(null);
  const [addingFile, setAddingFile] = useState(false);
  const [newFileName, setNewFileName] = useState('');

  // Access sub-tab
  const [accessTab, setAccessTab] = useState<'servers' | 'mcp' | 'vault'>('servers');

  // Usage hover
  const [hoverDayIdx, setHoverDayIdx] = useState<number | null>(null);

  // Group room bulletin draft & member selector popover
  const [bulletinDraft, setBulletinDraft] = useState(bot.roomBulletin ?? '');
  const [bulletinSaved, setBulletinSaved] = useState(false);
  const [membersMenuOpen, setMembersMenuOpen] = useState(false);
  const membersMenuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    setBulletinDraft(bot.roomBulletin ?? '');
    setMembersMenuOpen(false);
  }, [bot.id, bot.roomBulletin]);
  useEffect(() => {
    if (!membersMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (membersMenuRef.current && !membersMenuRef.current.contains(e.target as Node)) {
        setMembersMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [membersMenuOpen]);

  const singleBots = allBots.filter((b) => b.kind === 'single');
  const currentMemberIds = (bot.members ?? [])
    .map((m) => m.id)
    .filter((id): id is string => Boolean(id));

  const handleToggleRoomMember = (target: BotEntity) => {
    const exists = currentMemberIds.includes(target.id);
    const nextIds = exists
      ? currentMemberIds.filter((id) => id !== target.id)
      : [...currentMemberIds, target.id];
    const nextMembers = nextIds
      .map((id) => singleBots.find((b) => b.id === id))
      .filter((b): b is BotEntity => Boolean(b))
      .map((b) => ({
        id: b.id,
        name: b.name,
        role: b.role,
        model: b.model,
        color: 'text-zinc-800',
        avatarShape: b.avatarShape,
        avatarColor: b.avatarColor,
      }));
    const nextResponder =
      bot.defaultResponder?.kind === 'member' && !nextIds.includes(bot.defaultResponder.botId)
        ? nextIds[0]
          ? { kind: 'member' as const, botId: nextIds[0] }
          : { kind: 'everyone' as const }
        : bot.defaultResponder;
    onUpdateBot({
      members: nextMembers,
      ...(nextResponder ? { defaultResponder: nextResponder } : {}),
    });
  };

  const isOrchestrator = bot.isOrchestrator ?? Boolean(bot.pinned && bot.kind === 'single');
  const workspaceDir = bot.workspaceDir ?? `~/.vpbot/bots/${bot.id.replace(/^bot-/, '')}`;
  const memoryLimitKb = bot.memoryLimitKb ?? 16;

  const soulFile = bot.memoryFiles.find((f) => f.name.toUpperCase() === 'SOUL.MD');
  const rulesFile = bot.memoryFiles.find((f) => f.name.toUpperCase() === 'RULES.MD');
  const memoryFile = bot.memoryFiles.find((f) => f.name.toUpperCase() === 'MEMORY.MD');
  const topicFiles = bot.memoryFiles.filter(
    (f) =>
      f.name.toUpperCase() !== 'SOUL.MD' &&
      f.name.toUpperCase() !== 'RULES.MD' &&
      f.name.toUpperCase() !== 'MEMORY.MD'
  );

  const memoryUsedKb = memoryFile ? byteSizeKb(memoryFile.content) : 0;
  const memoryPct = Math.min(100, Math.round((memoryUsedKb / memoryLimitKb) * 100));
  const memoryEstTokens = Math.round((memoryUsedKb * 1024) / 3.5);

  const [dailyUsage, setDailyUsage] = useState<{ label: string; tokens: number; cost: number }[]>(
    () => emptyBotDailyTokens(14)
  );

  useEffect(() => {
    let active = true;
    api
      .getUsage({ botId: bot.id, days: 14 })
      .then((res) => {
        if (!active) return;
        setDailyUsage(
          res.days.map((d) => ({
            label: d.label,
            tokens: d.inputTokens + d.outputTokens,
            cost: d.costUsd,
          }))
        );
      })
      .catch(() => {
        if (active) setDailyUsage(emptyBotDailyTokens(14));
      });
    return () => {
      active = false;
    };
  }, [bot.id, bot.messages.length]);
  const maxDayTokens = Math.max(...dailyUsage.map((d) => d.tokens), 1);
  const totalTokens = dailyUsage.reduce((acc, d) => acc + d.tokens, 0);
  const totalCost = dailyUsage.reduce((acc, d) => acc + d.cost, 0);
  const activeDay = hoverDayIdx !== null ? dailyUsage[hoverDayIdx] : null;

  const vaultIds = bot.vaultIds ?? [];

  const handleSaveFile = (fileName: string, currentContent: string) => {
    const val = drafts[fileName] ?? currentContent;
    onSaveMemoryFile(fileName, val);
    setSavedFile(fileName);
    setTimeout(() => setSavedFile((prev) => (prev === fileName ? null : prev)), 1300);
  };

  const handleCreateTopicFile = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = newFileName.trim();
    if (!raw) return;
    const normalized = raw.toLowerCase().endsWith('.md') ? raw : `${raw}.md`;
    onAddMemoryFile(normalized);
    setNewFileName('');
    setAddingFile(false);
    setOpenFile(normalized);
  };

  const renderInlineEditor = (fileName: string, content: string) => {
    const value = drafts[fileName] ?? content;
    return (
      <div className="pt-2 space-y-2">
        <textarea
          value={value}
          onChange={(e) =>
            setDrafts((prev) => ({ ...prev, [fileName]: e.target.value }))
          }
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
              e.preventDefault();
              handleSaveFile(fileName, content);
            }
          }}
          rows={7}
          className="w-full font-mono text-[11.5px] leading-relaxed text-zinc-800 bg-white border border-zinc-200 rounded-lg p-2.5 focus:outline-none focus:border-zinc-400 resize-y"
        />
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-emerald-600">
            {savedFile === fileName ? t('common.saved') : ''}
          </span>
          <button
            type="button"
            onClick={() => handleSaveFile(fileName, content)}
            className="px-2.5 py-1 rounded-md bg-zinc-900 hover:bg-zinc-800 text-white font-medium cursor-pointer"
          >
            {t('common.save')}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-zinc-200/70 text-xs">
      {/* 1. IDENTITY (Avatar, Name, Role, Orchestrator) */}
      <section className="p-4 space-y-3">
        <div className="flex items-center gap-3">
          {bot.kind === 'group' ? (
            <div className="shrink-0">
              <GroupAvatarCluster members={bot.members} />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setEditingAvatar((v) => !v)}
              title={t('botProfile.changeAvatar')}
              className="relative group shrink-0 rounded-full cursor-pointer"
            >
              <BotAvatar
                shape={bot.avatarShape}
                color={bot.avatarColor}
                size={44}
                status={bot.status}
              />
              <span className="absolute inset-0 rounded-full bg-zinc-900/0 group-hover:bg-zinc-900/20 transition-colors" />
            </button>
          )}

          <div className="flex-1 min-w-0 space-y-1">
            <input
              value={bot.name}
              onChange={(e) => onUpdateBot({ name: e.target.value })}
              className="w-full text-sm font-semibold text-zinc-900 bg-transparent border-b border-transparent hover:border-zinc-200 focus:border-zinc-400 focus:outline-none pb-0.5 truncate"
            />
            <input
              value={bot.role}
              onChange={(e) => onUpdateBot({ role: e.target.value })}
              placeholder={bot.kind === 'group' ? t('botProfile.roomDescPlaceholder') : t('botProfile.botRolePlaceholder')}
              className="w-full text-[11px] text-zinc-500 bg-transparent border-b border-transparent hover:border-zinc-200 focus:border-zinc-400 focus:outline-none pb-0.5 truncate"
            />
          </div>
        </div>

        {/* Inline Avatar Picker */}
        {editingAvatar && (
          <div className="p-2.5 rounded-xl border border-zinc-200 bg-white space-y-2.5">
            <div className="grid grid-cols-6 gap-1.5">
              {AVATAR_PRESETS.map((preset) => {
                const active = bot.avatarShape === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => onUpdateBot({ avatarShape: preset.id as AvatarShape })}
                    className={`p-1 rounded-lg border flex items-center justify-center cursor-pointer transition-colors ${
                      active
                        ? 'border-zinc-900 bg-zinc-50'
                        : 'border-transparent hover:bg-zinc-100'
                    }`}
                  >
                    <BotAvatar
                      shape={preset.id as AvatarShape}
                      color={bot.avatarColor ?? '#60A5FA'}
                      size={28}
                    />
                  </button>
                );
              })}
            </div>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                {AVATAR_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => onUpdateBot({ avatarColor: c })}
                    style={{ backgroundColor: c }}
                    className={`w-4.5 h-4.5 rounded-full cursor-pointer transition-transform ${
                      bot.avatarColor === c ? 'ring-2 ring-offset-1 ring-zinc-900 scale-110' : ''
                    }`}
                  />
                ))}
              </div>
              <button
                type="button"
                onClick={() => setEditingAvatar(false)}
                className="text-[11px] text-zinc-500 hover:text-zinc-900 cursor-pointer"
              >
                {t('common.done')}
              </button>
            </div>
          </div>
        )}

        {/* Orchestrator toggle */}
        {bot.kind === 'single' && (
          <label className="flex items-center justify-between gap-2 pt-0.5 cursor-pointer">
            <div className="flex items-center gap-1.5 min-w-0">
              <Crown
                className={`w-3.5 h-3.5 shrink-0 ${
                  isOrchestrator ? 'text-amber-500' : 'text-zinc-400'
                }`}
              />
              <div className="min-w-0">
                <div className="text-zinc-800 font-medium">{t('botProfile.mainOrchestrator')}</div>
                <div className="text-[10.5px] text-zinc-400">
                  {t('botProfile.canDelegate')}
                </div>
              </div>
            </div>
            <input
              type="checkbox"
              checked={isOrchestrator}
              onChange={(e) =>
                onUpdateBot({
                  isOrchestrator: e.target.checked,
                  pinned: e.target.checked,
                })
              }
              className="accent-zinc-900 w-3.5 h-3.5 cursor-pointer shrink-0"
            />
          </label>
        )}
      </section>

      {/* 1.5 GROUP ROOM SETTINGS */}
      {bot.kind === 'group' && (
        <section className="p-4 space-y-3.5">
          <div className="text-[11px] font-medium text-zinc-400 uppercase tracking-wide">
            {t('botProfile.roomSettings')}
          </div>

          {/* Room members multi-select dropdown */}
          <div className="space-y-1.5" ref={membersMenuRef}>
            <div className="text-zinc-600 font-medium">
              {t('botProfile.membersCount', { count: currentMemberIds.length })}
            </div>
            <div className="relative">
              <button
                type="button"
                onClick={() => setMembersMenuOpen((v) => !v)}
                className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white hover:border-zinc-300 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                  {(bot.members ?? []).length === 0 ? (
                    <span className="text-zinc-400">{t('botProfile.selectMembers')}</span>
                  ) : (
                    (bot.members ?? []).map((m) => (
                      <span
                        key={m.id ?? m.name}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-zinc-100 text-zinc-800 text-[11px] font-medium"
                      >
                        <BotAvatar
                          shape={m.avatarShape}
                          color={m.avatarColor}
                          size={14}
                          still={true}
                        />
                        <span className="truncate max-w-[100px]">{m.name}</span>
                      </span>
                    ))
                  )}
                </div>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-zinc-400 shrink-0 transition-transform ${
                    membersMenuOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {membersMenuOpen && (
                <div className="absolute left-0 right-0 top-full mt-1 rounded-xl border border-zinc-200 bg-white shadow-lg z-30 py-1 max-h-56 overflow-y-auto">
                  {singleBots.length === 0 ? (
                    <div className="px-3 py-2 text-[11px] text-zinc-400">
                      {t('botProfile.noAvailableBots')}
                    </div>
                  ) : (
                    singleBots.map((sb) => {
                      const active = currentMemberIds.includes(sb.id);
                      return (
                        <button
                          key={sb.id}
                          type="button"
                          onClick={() => handleToggleRoomMember(sb)}
                          className="w-full px-2.5 py-1.5 flex items-center gap-2.5 text-left hover:bg-zinc-50 transition-colors cursor-pointer"
                        >
                          <span
                            className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors ${
                              active
                                ? 'bg-zinc-900 border-zinc-900 text-white'
                                : 'border-zinc-300 bg-white'
                            }`}
                          >
                            {active && <Check className="w-3 h-3" />}
                          </span>
                          <BotAvatar
                            shape={sb.avatarShape}
                            color={sb.avatarColor}
                            size={20}
                            still={true}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-medium text-zinc-900 truncate">
                              {sb.name}
                            </div>
                            <div className="text-[10px] font-mono text-zinc-400 truncate">
                              {sb.model}
                            </div>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Default responder */}
          <div className="space-y-1.5">
            <div className="text-zinc-600 font-medium">{t('newBot.defaultResponder')}</div>
            <Select
              value={
                bot.defaultResponder?.kind === 'everyone'
                  ? 'everyone'
                  : bot.defaultResponder?.kind === 'mentions'
                  ? 'mentions'
                  : bot.defaultResponder?.kind === 'member'
                  ? `member:${bot.defaultResponder.botId}`
                  : currentMemberIds[0]
                  ? `member:${currentMemberIds[0]}`
                  : 'everyone'
              }
              options={[
                ...(bot.members ?? [])
                  .filter((m) => m.id)
                  .map((m) => ({
                    value: `member:${m.id}`,
                    label: t('botProfile.leadMember', { name: m.name }),
                  })),
                { value: 'everyone', label: t('newBot.responderEveryone') },
                { value: 'mentions', label: t('botProfile.responderMentionsFull') },
              ]}
              onChange={(val) => {
                if (val === 'everyone') {
                  onUpdateBot({ defaultResponder: { kind: 'everyone' } });
                } else if (val === 'mentions') {
                  onUpdateBot({ defaultResponder: { kind: 'mentions' } });
                } else if (val.startsWith('member:')) {
                  onUpdateBot({
                    defaultResponder: { kind: 'member', botId: val.slice('member:'.length) },
                  });
                }
              }}
              className="w-full py-1.5"
            />
          </div>

          {/* Max @mention hops */}
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-zinc-600 font-medium">{t('botProfile.mentionHops')}</span>
              <div className="flex items-center gap-0.5 bg-zinc-100 p-0.5 rounded-lg">
                {[0, 1, 2, 3, 4, 5].map((n) => {
                  const active = (bot.roomMaxHops ?? 3) === n;
                  return (
                    <button
                      key={n}
                      type="button"
                      onClick={() => onUpdateBot({ roomMaxHops: n })}
                      className={`w-6 py-0.5 rounded-md text-[10.5px] font-mono cursor-pointer transition-colors ${
                        active
                          ? 'bg-white text-zinc-900 shadow-2xs font-medium'
                          : 'text-zinc-500 hover:text-zinc-800'
                      }`}
                    >
                      {n}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="text-[10.5px] text-zinc-400">
              {t('botProfile.mentionHopsDesc')}
            </div>
          </div>

          {/* Room bulletin */}
          <div className="space-y-1.5">
            <div className="text-zinc-600 font-medium">{t('botProfile.bulletin')}</div>
            <textarea
              value={bulletinDraft}
              onChange={(e) => setBulletinDraft(e.target.value)}
              rows={4}
              placeholder={t('botProfile.bulletinPlaceholder')}
              className="w-full text-[11.5px] leading-relaxed text-zinc-800 bg-white border border-zinc-200 rounded-lg p-2 focus:outline-none focus:border-zinc-400 resize-y"
            />
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-emerald-600">
                {bulletinSaved ? t('common.saved') : ''}
              </span>
              <button
                type="button"
                onClick={() => {
                  onUpdateBot({ roomBulletin: bulletinDraft });
                  setBulletinSaved(true);
                  setTimeout(() => setBulletinSaved(false), 1300);
                }}
                className="px-2.5 py-1 rounded-md bg-zinc-900 hover:bg-zinc-800 text-white font-medium cursor-pointer"
              >
                {t('common.save')}
              </button>
            </div>
          </div>
        </section>
      )}

      {/* 2. MODEL & WORKSPACE */}
      <section className="p-4 space-y-3">
        <div className="text-[11px] font-medium text-zinc-400 uppercase tracking-wide">
          {t('botProfile.modelAndEnv')}
        </div>

        <div className="space-y-2.5">
          {bot.kind === 'single' && (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-600">{t('newBot.model')}</span>
                <Select
                  value={bot.model}
                  options={availableModels.map((m) => ({ value: m, label: m }))}
                  onChange={(m) => onUpdateBot({ model: m })}
                  mono
                  className="max-w-[195px] py-1"
                />
              </div>

              {reasoningLevels.length > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-600">{t('botProfile.reasoning')}</span>
                  <div className="flex items-center gap-0.5 bg-zinc-100 p-0.5 rounded-lg flex-wrap justify-end">
                    {reasoningLevels.map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() => onChangeReasoningEffort?.(lvl)}
                        className={`px-1.5 py-0.5 rounded-md text-[10.5px] font-mono cursor-pointer transition-colors ${
                          reasoningEffort === lvl
                            ? 'bg-white text-zinc-900 shadow-2xs font-medium'
                            : 'text-zinc-500 hover:text-zinc-800'
                        }`}
                      >
                        {REASONING_LABELS[lvl] ?? lvl}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          <div className="space-y-1">
            <div className="flex items-center justify-between text-zinc-600">
              <span className="flex items-center gap-1.5">
                <Folder className="w-3.5 h-3.5 text-zinc-400" />
                {t('botProfile.workspaceDir')}
              </span>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(workspaceDir);
                  setCopiedPath(true);
                  setTimeout(() => setCopiedPath(false), 1200);
                }}
                title={t('botProfile.copyPath')}
                className="text-zinc-400 hover:text-zinc-800 cursor-pointer"
              >
                {copiedPath ? (
                  <Check className="w-3 h-3 text-emerald-600" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
              </button>
            </div>
            <input
              value={workspaceDir}
              onChange={(e) => onUpdateBot({ workspaceDir: e.target.value })}
              className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white font-mono text-[11px] text-zinc-700 focus:outline-none focus:border-zinc-400"
            />
          </div>
        </div>
      </section>

      {/* 3. SOUL, MEMORY & TOPIC FILES */}
      <section className="p-4 space-y-3">
        <div className="text-[11px] font-medium text-zinc-400 uppercase tracking-wide">
          {t('botProfile.soulMemoryFiles')}
        </div>

        {/* SOUL.md */}
        <div className="rounded-xl border border-zinc-200/80 bg-white px-3 py-2">
          <button
            type="button"
            onClick={() =>
              setOpenFile((prev) => (prev === 'SOUL.md' ? null : 'SOUL.md'))
            }
            className="w-full flex items-center justify-between text-left cursor-pointer"
          >
            <div className="flex items-center gap-1.5">
              {openFile === 'SOUL.md' ? (
                <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-zinc-400" />
              )}
              <span className="font-medium text-zinc-900">{t('botProfile.soul')}</span>
              <span className="font-mono text-[10.5px] text-zinc-400">SOUL.md</span>
            </div>
            <span className="text-[10.5px] text-zinc-400">
              {soulFile ? `${byteSizeKb(soulFile.content)} KB` : t('botProfile.empty')}
            </span>
          </button>
          {openFile === 'SOUL.md' &&
            renderInlineEditor('SOUL.md', soulFile?.content ?? `# ${bot.name}\n\n`)}
        </div>

        {/* RULES.md */}
        <div className="rounded-xl border border-zinc-200/80 bg-white px-3 py-2">
          <button
            type="button"
            onClick={() =>
              setOpenFile((prev) => (prev === 'RULES.md' ? null : 'RULES.md'))
            }
            className="w-full flex items-center justify-between text-left cursor-pointer"
          >
            <div className="flex items-center gap-1.5">
              {openFile === 'RULES.md' ? (
                <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-zinc-400" />
              )}
              <span className="font-medium text-zinc-900">{t('botProfile.rules')}</span>
              <span className="font-mono text-[10.5px] text-zinc-400">RULES.md</span>
            </div>
            <span className="text-[10.5px] text-zinc-400">
              {rulesFile ? `${byteSizeKb(rulesFile.content)} KB` : t('botProfile.empty')}
            </span>
          </button>
          {openFile === 'RULES.md' &&
            renderInlineEditor(
              'RULES.md',
              rulesFile?.content ?? t('botProfile.defaultRules')
            )}
        </div>

        {/* MEMORY.md + capacity bar */}
        <div className="rounded-xl border border-zinc-200/80 bg-white px-3 py-2 space-y-2">
          <button
            type="button"
            onClick={() =>
              setOpenFile((prev) => (prev === 'MEMORY.md' ? null : 'MEMORY.md'))
            }
            className="w-full flex items-center justify-between text-left cursor-pointer"
          >
            <div className="flex items-center gap-1.5">
              {openFile === 'MEMORY.md' ? (
                <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-zinc-400" />
              )}
              <span className="font-medium text-zinc-900">{t('botProfile.memory')}</span>
              <span className="font-mono text-[10.5px] text-zinc-400">MEMORY.md</span>
            </div>
            <span className="font-mono text-[10.5px] text-zinc-500 tabular-nums">
              {memoryUsedKb} / {memoryLimitKb} KB
            </span>
          </button>

          <div className="space-y-1">
            <div className="h-1.5 rounded-full bg-zinc-100 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  memoryPct > 85 ? 'bg-amber-500' : 'bg-zinc-900'
                }`}
                style={{ width: `${Math.max(memoryPct, memoryUsedKb > 0 ? 4 : 0)}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[10.5px] text-zinc-400">
              <span>{t('botProfile.memoryTokens', { count: memoryEstTokens })}</span>
              <span>{t('botProfile.memoryLimitPct', { pct: memoryPct })}</span>
            </div>
          </div>

          {openFile === 'MEMORY.md' &&
            renderInlineEditor('MEMORY.md', memoryFile?.content ?? t('botProfile.defaultMemory'))}
        </div>

        {/* Topic files */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-zinc-500">{t('botProfile.topicFiles')}</span>
            <button
              type="button"
              onClick={() => setAddingFile((v) => !v)}
              className="text-[11px] text-zinc-500 hover:text-zinc-900 flex items-center gap-0.5 cursor-pointer"
            >
              <Plus className="w-3 h-3" /> {t('botProfile.file')}
            </button>
          </div>

          {addingFile && (
            <form onSubmit={handleCreateTopicFile} className="flex gap-1.5">
              <input
                value={newFileName}
                onChange={(e) => setNewFileName(e.target.value)}
                placeholder="DEPLOY.md"
                autoFocus
                className="flex-1 px-2 py-1 rounded-lg border border-zinc-200 bg-white font-mono text-[11px] focus:outline-none focus:border-zinc-400"
              />
              <button
                type="submit"
                className="px-2.5 py-1 rounded-lg bg-zinc-900 text-white text-[11px] cursor-pointer"
              >
                {t('common.create')}
              </button>
            </form>
          )}

          {topicFiles.length === 0 ? (
            <div className="text-[11px] text-zinc-400">{t('botProfile.noExtraFiles')}</div>
          ) : (
            <div className="space-y-1">
              {topicFiles.map((f) => {
                const isOpen = openFile === f.name;
                return (
                  <div
                    key={f.name}
                    className="rounded-lg border border-zinc-200/70 bg-white px-2.5 py-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setOpenFile(isOpen ? null : f.name)}
                        className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                      >
                        {isOpen ? (
                          <ChevronDown className="w-3 h-3 text-zinc-400 shrink-0" />
                        ) : (
                          <ChevronRight className="w-3 h-3 text-zinc-400 shrink-0" />
                        )}
                        <span className="font-mono text-[11px] text-zinc-800 truncate">
                          {f.name}
                        </span>
                      </button>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="text-[10px] font-mono text-zinc-400">
                          {byteSizeKb(f.content)} KB
                        </span>
                        <button
                          type="button"
                          onClick={() => onRemoveMemoryFile(f.name)}
                          title={t('botProfile.deleteFile')}
                          className="p-0.5 text-zinc-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                    {isOpen && renderInlineEditor(f.name, f.content)}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* 4. ACCESS (Servers, MCP, Vault) */}
      <section className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-zinc-400 uppercase tracking-wide">
            {t('botProfile.access')}
          </span>
          <div className="flex items-center gap-0.5 bg-zinc-100 p-0.5 rounded-lg text-[11px]">
            {(
              [
                ['servers', t('botProfile.hostsCount', { count: bot.serverIds.length })],
                ['mcp', `MCP (${bot.mcpIds.length})`],
                ['vault', t('botProfile.vaultCount', { count: vaultIds.length })],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setAccessTab(id)}
                className={`px-2 py-0.5 rounded-md cursor-pointer transition-colors ${
                  accessTab === id
                    ? 'bg-white text-zinc-900 shadow-2xs font-medium'
                    : 'text-zinc-500 hover:text-zinc-800'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {accessTab === 'servers' && (
          <div className="divide-y divide-zinc-200/60 border-y border-zinc-200/60">
            {allServers.map((s) => {
              const allowed = bot.serverIds.includes(s.id);
              return (
                <label
                  key={s.id}
                  className="py-2 flex items-center justify-between gap-2 cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-zinc-800 truncate">{s.name}</div>
                    <div className="font-mono text-[10.5px] text-zinc-400 truncate">
                      {s.user}@{s.host}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={allowed}
                    onChange={() => onToggleBotServer(s.id)}
                    className="accent-zinc-900 w-3.5 h-3.5 cursor-pointer shrink-0"
                  />
                </label>
              );
            })}
          </div>
        )}

        {accessTab === 'mcp' && (
          <div className="divide-y divide-zinc-200/60 border-y border-zinc-200/60">
            {allMcps.map((mcp) => {
              const allowed = bot.mcpIds.includes(mcp.id);
              return (
                <label
                  key={mcp.id}
                  className="py-2 flex items-center justify-between gap-2 cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="font-mono text-zinc-800 truncate">{mcp.name}</div>
                    <div className="text-[10.5px] text-zinc-400">
                      {mcp.toolsCount} tools · {mcp.transport}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={allowed}
                    onChange={() => onToggleBotMcp(mcp.id)}
                    className="accent-zinc-900 w-3.5 h-3.5 cursor-pointer shrink-0"
                  />
                </label>
              );
            })}
          </div>
        )}

        {accessTab === 'vault' && (
          <div className="divide-y divide-zinc-200/60 border-y border-zinc-200/60">
            {allVault.map((sec) => {
              const allowed = vaultIds.includes(sec.id);
              return (
                <label
                  key={sec.id}
                  className="py-2 flex items-center justify-between gap-2 cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="font-mono text-zinc-800 truncate">{sec.ref}</div>
                    <div className="font-mono text-[10.5px] text-zinc-400 truncate">
                      {sec.domains.join(', ')}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={allowed}
                    onChange={() => onToggleBotVault(sec.id)}
                    className="accent-zinc-900 w-3.5 h-3.5 cursor-pointer shrink-0"
                  />
                </label>
              );
            })}
          </div>
        )}
      </section>

      {/* 5. BOT AUTOMATIONS */}
      <section className="p-4 space-y-2.5">
        <div className="text-[11px] font-medium text-zinc-400 uppercase tracking-wide">
          {t('botProfile.automationsCount', { count: botTriggers.length })}
        </div>

        {botTriggers.length === 0 ? (
          <div className="text-[11px] text-zinc-400">
            {t('botProfile.noTriggers')}
          </div>
        ) : (
          <div className="space-y-1.5">
            {botTriggers.map((trg) => (
              <div
                key={trg.id}
                className="p-2.5 rounded-xl border border-zinc-200/80 bg-white flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="font-medium text-zinc-800 truncate">{trg.name}</div>
                  <div className="font-mono text-[10.5px] text-zinc-400 truncate">
                    {trg.schedule}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onRunTriggerNow(trg)}
                    title={t('botProfile.runNow')}
                    className="p-1 rounded-md hover:bg-zinc-100 text-zinc-500 hover:text-zinc-900 cursor-pointer"
                  >
                    <Play className="w-3 h-3" />
                  </button>
                  <input
                    type="checkbox"
                    checked={trg.enabled}
                    onChange={() => onToggleTrigger(trg.id)}
                    className="accent-zinc-900 w-3.5 h-3.5 cursor-pointer"
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 6. TOKEN USAGE CHART (14 days) */}
      <section className="p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-zinc-400 uppercase tracking-wide">
            {t('botProfile.tokens14d')}
          </span>
          <span className="font-mono text-[11px] text-zinc-700 tabular-nums">
            {activeDay
              ? `${activeDay.label}: ${fmtTokens(activeDay.tokens)} · $${activeDay.cost.toFixed(2)}`
              : `${fmtTokens(totalTokens)} · $${totalCost.toFixed(2)}`}
          </span>
        </div>

        <div
          className="h-16 flex items-end gap-1 pt-1"
          onMouseLeave={() => setHoverDayIdx(null)}
        >
          {dailyUsage.map((d, idx) => {
            const pct =
              d.tokens === 0
                ? 4
                : Math.max(10, Math.round((d.tokens / maxDayTokens) * 100));
            const isHovered = hoverDayIdx === idx;
            return (
              <div
                key={d.label}
                onMouseEnter={() => setHoverDayIdx(idx)}
                className="flex-1 h-full flex items-end cursor-pointer"
              >
                <div
                  style={{ height: `${pct}%` }}
                  className={`w-full rounded-t-xs transition-colors ${
                    isHovered
                      ? 'bg-zinc-900'
                      : d.tokens === 0
                      ? 'bg-zinc-200/70'
                      : 'bg-zinc-400/90 hover:bg-zinc-600'
                  }`}
                />
              </div>
            );
          })}
        </div>
        <div className="flex items-center justify-between text-[10px] font-mono text-zinc-400">
          <span>{dailyUsage[0]?.label}</span>
          <span>{dailyUsage[dailyUsage.length - 1]?.label}</span>
        </div>
      </section>

      {/* 7. DELETE BOT */}
      {canDelete && onDeleteBot && (
        <section className="p-4">
          {!confirmDelete ? (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="w-full py-1.5 rounded-lg text-zinc-400 hover:text-red-600 hover:bg-red-50/70 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {bot.kind === 'group' ? t('botProfile.deleteRoom') : t('botProfile.deleteBot')}
            </button>
          ) : (
            <div className="flex items-center justify-between gap-2">
              <span className="text-red-600 font-medium">{t('botProfile.deleteConfirm', { name: bot.name })}</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="px-2.5 py-1 rounded-md text-zinc-500 hover:bg-zinc-100 cursor-pointer"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDelete(false);
                    onDeleteBot();
                  }}
                  className="px-2.5 py-1 rounded-md bg-red-600 hover:bg-red-700 text-white font-medium cursor-pointer"
                >
                  {t('common.delete')}
                </button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
