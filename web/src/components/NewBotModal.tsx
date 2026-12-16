import React, { useState } from 'react';
import { Bot, Check, Users, X } from 'lucide-react';
import type { AvatarShape, BotEntity, RoomDefaultResponder } from '../types';
import { AVATAR_PRESETS } from '../lib/avatarRegistry';
import { BotAvatar } from './BotAvatar';
import { Select } from './Select';
import { useI18n, type TranslationKey } from '../lib/i18n';

interface NewBotModalProps {
  availableModels: string[];
  existingBots: BotEntity[];
  onClose: () => void;
  onCreate: (bot: BotEntity, extra?: { memberIds?: string[] }) => void;
}

const COLORS = ['#60A5FA', '#34D399', '#A78BFA', '#F472B6', '#FBBF24', '#FB7185', '#94A3B8'];

export const NewBotModal: React.FC<NewBotModalProps> = ({
  availableModels,
  existingBots,
  onClose,
  onCreate,
}) => {
  const { t } = useI18n();
  const singleBots = existingBots.filter((b) => b.kind === 'single');
  const [kind, setKind] = useState<'single' | 'group'>('single');
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [model, setModel] = useState(availableModels[0] ?? 'deepseek-chat');
  const [shape, setShape] = useState<AvatarShape>('ghost');
  const [color, setColor] = useState(COLORS[0]);
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>(() =>
    singleBots.slice(0, 2).map((b) => b.id)
  );
  const [responderMode, setResponderMode] = useState<'lead' | 'everyone' | 'mentions'>('lead');
  const [roomBulletin, setRoomBulletin] = useState('');

  const toggleMember = (botId: string) => {
    setSelectedMemberIds((prev) =>
      prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId]
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    if (kind === 'group' && selectedMemberIds.length === 0) return;

    const id = `${kind === 'group' ? 'grp' : 'bot'}-${Date.now()}`;
    const initials = name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? '')
      .join('');

    const chosenBots = selectedMemberIds
      .map((mid) => singleBots.find((b) => b.id === mid))
      .filter((b): b is BotEntity => Boolean(b));

    const defaultResponder: RoomDefaultResponder | undefined =
      kind === 'group'
        ? responderMode === 'everyone'
          ? { kind: 'everyone' }
          : responderMode === 'mentions'
          ? { kind: 'mentions' }
          : chosenBots[0]
          ? { kind: 'member', botId: chosenBots[0].id }
          : { kind: 'everyone' }
        : undefined;

    const newBot: BotEntity = {
      id,
      name: name.trim(),
      kind,
      avatarText: initials || 'B',
      avatarBg: 'bg-zinc-900 text-white',
      avatarShape: shape,
      avatarColor: color,
      role: role.trim() || (kind === 'group' ? t('newBot.roleRoomDefault') : t('newBot.roleAgentDefault')),
      summaryStatus:
        kind === 'group'
          ? t('newBot.roomSummary', { count: chosenBots.length })
          : t('newBot.justCreated'),
      model: kind === 'group' ? chosenBots[0]?.model ?? model : model,
      provider: 'Default',
      status: 'idle',
      members:
        kind === 'group'
          ? chosenBots.map((b) => ({
              id: b.id,
              name: b.name,
              role: b.role,
              model: b.model,
              color: 'text-zinc-800',
              avatarShape: b.avatarShape,
              avatarColor: b.avatarColor,
            }))
          : undefined,
      roomBulletin: kind === 'group' ? roomBulletin.trim() : undefined,
      defaultResponder,
      mcpIds: [],
      serverIds: ['srv-local'],
      messages: [
        {
          id: `init-${Date.now()}`,
          senderRole: 'system',
          senderName: 'vpbot',
          timestamp: t('newBot.now'),
          content:
            kind === 'group'
              ? t('newBot.roomCreatedMsg', { name: name.trim(), members: chosenBots.map((b) => b.name).join(', ') })
              : t('newBot.botCreatedMsg', { name: name.trim(), model }),
        },
      ],
      plan: [],
      subagents: [],
      memoryFiles: [
        {
          name: 'SOUL.md',
          path: `~/.vpbot/bots/${id}/SOUL.md`,
          updatedAt: t('newBot.now'),
          content: t('newBot.defaultSoul', { name: name.trim(), role: role.trim() || t('newBot.universalAgent') }),
        },
      ],
      browser: {
        active: false,
        engine: 'patchright-chromium',
        url: 'about:blank',
        title: t('newBot.browserInactive'),
        resolution: '—',
        lastUpdated: '—',
        mockPageType: 'idle',
      },
      consoleSessions: [],
    };

    onCreate(newBot, kind === 'group' ? { memberIds: selectedMemberIds } : undefined);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-zinc-900/25 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl bg-white border border-zinc-200 shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-zinc-100 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-zinc-900">{t('newBot.title')}</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-zinc-100 text-zinc-400 hover:text-zinc-700 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setKind('single')}
              className={`p-2 rounded-xl border text-xs font-medium flex items-center justify-center gap-2 cursor-pointer ${
                kind === 'single'
                  ? 'border-zinc-900 bg-zinc-900 text-white'
                  : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'
              }`}
            >
              <Bot className="w-4 h-4" /> {t('newBot.agent')}
            </button>
            <button
              type="button"
              onClick={() => setKind('group')}
              className={`p-2 rounded-xl border text-xs font-medium flex items-center justify-center gap-2 cursor-pointer ${
                kind === 'group'
                  ? 'border-zinc-900 bg-zinc-900 text-white'
                  : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'
              }`}
            >
              <Users className="w-4 h-4" /> {t('newBot.room')}
            </button>
          </div>

          {kind === 'single' && (
            <div className="space-y-3 p-3 rounded-xl bg-zinc-50 border border-zinc-200/70">
              <div className="flex items-center justify-center py-1">
                <BotAvatar shape={shape} color={color} size={64} followPointer={true} />
              </div>
              <div className="grid grid-cols-6 gap-1.5">
                {AVATAR_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setShape(p.id as AvatarShape)}
                    title={t(`avatar.${p.id}` as TranslationKey)}
                    className={`py-1.5 rounded-lg flex flex-col items-center gap-0.5 transition-all cursor-pointer ${
                      shape === p.id
                        ? 'bg-white ring-1 ring-zinc-300 shadow-2xs'
                        : 'hover:bg-white/60'
                    }`}
                  >
                    <BotAvatar
                      shape={p.id as AvatarShape}
                      color={color}
                      size={28}
                      still={true}
                    />
                    <span className="text-[9px] text-zinc-500 truncate max-w-full px-0.5">
                      {t(`avatar.${p.id}` as TranslationKey)}
                    </span>
                  </button>
                ))}
              </div>
              <div className="flex items-center justify-center gap-2 pt-1">
                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    className={`w-5 h-5 rounded-full cursor-pointer transition-transform ${
                      color === c ? 'scale-115 ring-2 ring-offset-2 ring-zinc-400' : ''
                    }`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
            </div>
          )}

          <div className="space-y-1">
            <label className="text-xs font-medium text-zinc-700">{t('newBot.name')}</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={kind === 'group' ? t('newBot.namePlaceholderRoom') : t('newBot.namePlaceholderAgent')}
              className="w-full px-3 py-2 rounded-lg border border-zinc-200 text-sm focus:outline-none focus:border-zinc-400"
              autoFocus
            />
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium text-zinc-700">{t('newBot.specialization')}</label>
            <input
              value={role}
              onChange={(e) => setRole(e.target.value)}
              placeholder={t('newBot.specializationPlaceholder')}
              className="w-full px-3 py-2 rounded-lg border border-zinc-200 text-sm focus:outline-none focus:border-zinc-400"
            />
          </div>

          {kind === 'single' ? (
            <div className="space-y-1">
              <label className="text-xs font-medium text-zinc-700">{t('newBot.model')}</label>
              <Select
                value={model}
                options={availableModels.map((m) => ({ value: m, label: m }))}
                onChange={setModel}
                mono
                className="w-full py-2"
              />
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-700">
                  {t('newBot.roomMembers', { count: selectedMemberIds.length })}
                </label>
                {singleBots.length === 0 ? (
                  <div className="text-xs text-zinc-400 p-2.5 rounded-lg border border-zinc-200">
                    {t('newBot.createAgentFirst')}
                  </div>
                ) : (
                  <div className="max-h-40 overflow-y-auto space-y-1 pr-0.5">
                    {singleBots.map((b) => {
                      const active = selectedMemberIds.includes(b.id);
                      return (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => toggleMember(b.id)}
                          className={`w-full px-2.5 py-1.5 rounded-lg border flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                            active
                              ? 'border-zinc-900 bg-zinc-50'
                              : 'border-zinc-200 hover:bg-zinc-50/70'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <BotAvatar
                              shape={b.avatarShape}
                              color={b.avatarColor}
                              size={24}
                              still={true}
                            />
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-zinc-900 truncate">
                                {b.name}
                              </div>
                              <div className="text-[10.5px] font-mono text-zinc-400 truncate">
                                {b.model}
                              </div>
                            </div>
                          </div>
                          {active && <Check className="w-3.5 h-3.5 text-zinc-900 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-zinc-700">
                  {t('newBot.defaultResponder')}
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'lead', label: t('newBot.responderLead') },
                      { id: 'everyone', label: t('newBot.responderEveryone') },
                      { id: 'mentions', label: t('newBot.responderMentions') },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setResponderMode(opt.id)}
                      className={`px-2 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer transition-colors ${
                        responderMode === opt.id
                          ? 'border-zinc-900 bg-zinc-900 text-white'
                          : 'border-zinc-200 text-zinc-600 hover:bg-zinc-50'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-zinc-700">
                  {t('newBot.roomBulletinLabel')}
                </label>
                <textarea
                  value={roomBulletin}
                  onChange={(e) => setRoomBulletin(e.target.value)}
                  rows={2}
                  placeholder={t('newBot.roomBulletinPlaceholder')}
                  className="w-full px-3 py-2 rounded-lg border border-zinc-200 text-xs focus:outline-none focus:border-zinc-400 resize-none"
                />
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-500 hover:bg-zinc-100 cursor-pointer"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium cursor-pointer"
            >
              {t('common.create')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
