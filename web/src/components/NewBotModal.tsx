import React, { useState } from 'react';
import { Bot, Users, X } from 'lucide-react';
import type { AvatarShape, BotEntity } from '../types';
import { AVATAR_PRESETS } from '../lib/avatarRegistry';
import { BotAvatar } from './BotAvatar';

interface NewBotModalProps {
  availableModels: string[];
  onClose: () => void;
  onCreate: (bot: BotEntity) => void;
}

const COLORS = ['#60A5FA', '#34D399', '#A78BFA', '#F472B6', '#FBBF24', '#FB7185', '#94A3B8'];

export const NewBotModal: React.FC<NewBotModalProps> = ({
  availableModels,
  onClose,
  onCreate,
}) => {
  const [kind, setKind] = useState<'single' | 'group'>('single');
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [model, setModel] = useState(availableModels[0] ?? 'mimo-v2-pro');
  const [shape, setShape] = useState<AvatarShape>('ghost');
  const [color, setColor] = useState(COLORS[0]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    const id = `${kind === 'group' ? 'grp' : 'bot'}-${Date.now()}`;
    const initials = name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? '')
      .join('');

    const newBot: BotEntity = {
      id,
      name: name.trim(),
      kind,
      avatarText: initials || 'B',
      avatarBg: 'bg-zinc-900 text-white',
      avatarShape: shape,
      avatarColor: color,
      role: role.trim() || (kind === 'group' ? 'Мультиагентная комната' : 'Персональный агент'),
      summaryStatus: kind === 'group' ? 'Комната готова к задачам' : 'Только создан · ждёт задачу',
      model: kind === 'group' ? 'multi-model' : model,
      provider: 'OpenRouter',
      status: 'idle',
      members:
        kind === 'group'
          ? [
              {
                name: 'Аналитик',
                role: 'Ресерч',
                model: 'gemini-2.5-pro',
                color: 'text-blue-600',
                avatarShape: 'brain',
                avatarColor: '#F472B6',
              },
              {
                name: 'Кодер',
                role: 'Реализация',
                model: 'deepseek-reasoner',
                color: 'text-emerald-600',
                avatarShape: 'rocket',
                avatarColor: '#34D399',
              },
            ]
          : undefined,
      mcpIds: ['mcp-telegram'],
      serverIds: ['srv-local'],
      messages: [
        {
          id: `init-${Date.now()}`,
          senderRole: 'system',
          senderName: 'vpbot',
          timestamp: 'Сейчас',
          content:
            kind === 'group'
              ? `Комната «${name.trim()}» создана`
              : `Бот «${name.trim()}» запущен на ${model}`,
        },
      ],
      plan: [],
      subagents: [],
      memoryFiles: [
        {
          name: 'SOUL.md',
          path: `~/.vpbot/bots/${id}/SOUL.md`,
          updatedAt: 'Сейчас',
          content: `# ${name.trim()}\n\nРоль: ${role.trim() || 'Универсальный агент'}.\n`,
        },
      ],
      browser: {
        active: false,
        engine: 'patchright-chromium',
        url: 'about:blank',
        title: 'Браузер не активен',
        resolution: '—',
        lastUpdated: '—',
        mockPageType: 'idle',
      },
      consoleSessions: [],
    };

    onCreate(newBot);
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
          <h2 className="text-sm font-semibold text-zinc-900">Новый бот или комната</h2>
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
              <Bot className="w-4 h-4" /> Агент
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
              <Users className="w-4 h-4" /> Комната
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
                    title={p.label}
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
                      {p.label}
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
            <label className="text-xs font-medium text-zinc-700">Название</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={kind === 'group' ? 'например: R&D лаборатория' : 'например: Призрак'}
              className="w-full px-3 py-2 rounded-lg border border-zinc-200 text-sm focus:outline-none focus:border-zinc-400"
              autoFocus
            />
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium text-zinc-700">Специализация</label>
            <input
              value={role}
              onChange={(e) => setRole(e.target.value)}
              placeholder="SSH, браузер, MCP..."
              className="w-full px-3 py-2 rounded-lg border border-zinc-200 text-sm focus:outline-none focus:border-zinc-400"
            />
          </div>

          {kind === 'single' && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-zinc-700">Модель</label>
              <select
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-zinc-200 text-xs font-mono bg-white focus:outline-none focus:border-zinc-400"
              >
                {availableModels.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-500 hover:bg-zinc-100 cursor-pointer"
            >
              Отмена
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium cursor-pointer"
            >
              Создать
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
