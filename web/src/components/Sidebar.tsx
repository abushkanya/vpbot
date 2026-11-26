import React, { useState } from 'react';
import { Plus, Search, Settings } from 'lucide-react';
import type { BotEntity } from '../types';
import { BotAvatar, GroupAvatarCluster } from './BotAvatar';

interface SidebarProps {
  bots: BotEntity[];
  activeBotId: string;
  onSelectBot: (botId: string) => void;
  onOpenNewBot: () => void;
  onOpenSettings: () => void;
}

const JuicyCrown: React.FC = () => (
  <svg
    width="17"
    height="17"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className="vp-crown shrink-0"
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="vp-crown-grad" x1="3" y1="5" x2="21" y2="20" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#FDE047" />
        <stop offset="50%" stopColor="#F59E0B" />
        <stop offset="100%" stopColor="#D97706" />
      </linearGradient>
    </defs>
    <path
      d="M3.5 17.5L2.2 8.2C2.05 7.2 3.25 6.6 3.95 7.3L8.2 11.2L11.2 5.4C11.55 4.7 12.45 4.7 12.8 5.4L15.8 11.2L20.05 7.3C20.75 6.6 21.95 7.2 21.8 8.2L20.5 17.5C20.38 18.35 19.65 19 18.8 19H5.2C4.35 19 3.62 18.35 3.5 17.5Z"
      fill="url(#vp-crown-grad)"
      stroke="#B45309"
      strokeWidth="1.2"
      strokeLinejoin="round"
    />
    <circle cx="12" cy="4.2" r="1.4" fill="#FDE047" />
    <circle cx="3" cy="6.6" r="1.15" fill="#FCD34D" />
    <circle cx="21" cy="6.6" r="1.15" fill="#FCD34D" />
    <path
      d="M6.5 15.8H17.5"
      stroke="#FEF3C7"
      strokeWidth="1.3"
      strokeLinecap="round"
      opacity="0.85"
    />
  </svg>
);

export const Sidebar: React.FC<SidebarProps> = ({
  bots,
  activeBotId,
  onSelectBot,
  onOpenNewBot,
  onOpenSettings,
}) => {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();

  const matches = (b: BotEntity) => b.name.toLowerCase().includes(q);

  const mainBot = bots.find((b) => b.id === 'bot-batya');
  const otherBots = bots.filter(
    (b) => b.kind === 'single' && b.id !== 'bot-batya' && matches(b)
  );
  const groupRooms = bots.filter((b) => b.kind === 'group' && matches(b));

  return (
    <aside className="flex flex-col h-full bg-[#FBFBFB] border-r border-zinc-200/70 select-none">
      {/* Top Bar */}
      <div className="h-13 px-3.5 flex items-center justify-between shrink-0">
        <span className="font-semibold text-[15px] tracking-tight text-zinc-900">
          vpbot
        </span>
        <button
          onClick={onOpenNewBot}
          title="Новый бот или комната"
          className="w-7 h-7 rounded-md hover:bg-zinc-200/60 text-zinc-600 hover:text-zinc-900 flex items-center justify-center transition-colors cursor-pointer"
        >
          <Plus className="w-4 h-4" />
        </button>
      </div>

      {/* Search */}
      <div className="px-3 pb-3 shrink-0">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Поиск"
            className="w-full h-8 pl-8 pr-2.5 rounded-lg bg-zinc-200/50 focus:bg-white focus:ring-1 focus:ring-zinc-300 text-xs text-zinc-800 placeholder:text-zinc-400 focus:outline-none transition-all"
          />
        </div>
      </div>

      {/* Roster */}
      <div className="flex-1 overflow-y-auto px-2.5 space-y-5">
        {/* Main Orchestrator: Батя — clean, borderless, juicy animated crown */}
        {mainBot && matches(mainBot) && (
          <div>
            <button
              onClick={() => onSelectBot(mainBot.id)}
              className={`w-full text-left px-2.5 py-2.5 rounded-2xl transition-all cursor-pointer ${
                activeBotId === mainBot.id
                  ? 'bg-white shadow-[0_1px_4px_rgba(0,0,0,0.06)]'
                  : 'bg-zinc-200/35 hover:bg-white/90'
              }`}
            >
              <div className="flex items-center gap-3">
                <BotAvatar
                  shape={mainBot.avatarShape}
                  color={mainBot.avatarColor}
                  status={mainBot.status}
                  size={44}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[14.5px] font-semibold text-zinc-900 truncate">
                      {mainBot.name}
                    </span>
                    <JuicyCrown />
                  </div>
                  <div className="text-[11.5px] text-zinc-500 truncate mt-0.5">
                    {mainBot.status === 'working'
                      ? 'Думает над задачей…'
                      : mainBot.summaryStatus}
                  </div>
                </div>
              </div>
            </button>
          </div>
        )}

        {/* Secondary Agents */}
        {otherBots.length > 0 && (
          <div className="space-y-1">
            <div className="px-2 text-[11px] font-medium text-zinc-400">
              Агенты
            </div>
            <div className="space-y-0.5">
              {otherBots.map((bot) => {
                const isSelected = activeBotId === bot.id;
                const needsApproval = bot.messages.some(
                  (m) => m.approval?.status === 'pending'
                );

                return (
                  <button
                    key={bot.id}
                    onClick={() => onSelectBot(bot.id)}
                    className={`w-full text-left px-2 py-2 rounded-xl flex items-center gap-2.5 transition-colors cursor-pointer ${
                      isSelected ? 'bg-zinc-200/70' : 'hover:bg-zinc-200/40'
                    }`}
                  >
                    <BotAvatar
                      shape={bot.avatarShape}
                      color={bot.avatarColor}
                      status={bot.status}
                      size={32}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[13px] font-medium text-zinc-800 truncate">
                          {bot.name}
                        </span>
                        {needsApproval && (
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
                        )}
                      </div>
                      <div className="text-[11px] text-zinc-500 truncate mt-0.5">
                        {bot.status === 'working' ? 'Выполняет…' : bot.summaryStatus}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Rooms — clean, cohesive with the rest of the sidebar */}
        {groupRooms.length > 0 && (
          <div className="space-y-1">
            <div className="px-2 text-[11px] font-medium text-zinc-400">
              Комнаты
            </div>
            <div className="space-y-0.5">
              {groupRooms.map((grp) => {
                const isSelected = activeBotId === grp.id;
                const needsApproval = grp.messages.some(
                  (m) => m.approval?.status === 'pending'
                );

                return (
                  <button
                    key={grp.id}
                    onClick={() => onSelectBot(grp.id)}
                    className={`w-full text-left px-2.5 py-2.5 rounded-xl transition-colors cursor-pointer space-y-1.5 ${
                      isSelected ? 'bg-zinc-200/70' : 'hover:bg-zinc-200/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-medium text-zinc-900 truncate">
                        {grp.name}
                      </span>
                      <GroupAvatarCluster
                        members={grp.members}
                        waiting={needsApproval}
                      />
                    </div>
                    <div className="text-[11px] text-zinc-500 truncate">
                      {grp.status === 'working' ? 'Обсуждают задачу…' : grp.summaryStatus}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Settings Trigger */}
      <div className="p-2 border-t border-zinc-200/60 shrink-0">
        <button
          onClick={onOpenSettings}
          className="w-full px-2.5 py-2 rounded-lg hover:bg-zinc-200/50 text-zinc-600 hover:text-zinc-900 flex items-center justify-between text-xs transition-colors cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Settings className="w-4 h-4 text-zinc-500" />
            <span>Настройки и VPS</span>
          </span>
          <span className="text-[10px] text-zinc-400 font-mono">Ctrl+,</span>
        </button>
      </div>
    </aside>
  );
};
