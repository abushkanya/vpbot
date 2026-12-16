import React, { useEffect, useRef, useState } from 'react';
import {
  AppWindow,
  ChevronsUpDown,
  LogOut,
  Moon,
  Plug,
  Plus,
  Search,
  Settings,
  Sun,
  Zap,
} from 'lucide-react';
import type { BotEntity, NavSection } from '../types';
import { BotAvatar, GroupAvatarCluster } from './BotAvatar';
import { translate, useI18n } from '../lib/i18n';

interface SidebarProps {
  bots: BotEntity[];
  activeBotId: string;
  activeSection: NavSection;
  userName: string;
  userAvatarUrl?: string;
  onSelectBot: (botId: string) => void;
  onSelectSection: (section: NavSection) => void;
  onOpenNewBot: () => void;
  onOpenSettings: () => void;
  theme: 'light' | 'dark' | 'system';
  onToggleTheme: () => void;
  onLogout: () => void;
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

const cleanSummary = (s: string) =>
  s
    .replace(/!\[[^\]]*\]\([^)]+\)/g, translate('sidebar.photoPlaceholder'))
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`#>~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

export const Sidebar: React.FC<SidebarProps> = ({
  bots,
  activeBotId,
  activeSection,
  userName,
  userAvatarUrl,
  onSelectBot,
  onSelectSection,
  onOpenNewBot,
  onOpenSettings,
  theme,
  onToggleTheme,
  onLogout,
}) => {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const q = query.trim().toLowerCase();
  const matches = (b: BotEntity) => b.name.toLowerCase().includes(q);

  const mainBot = bots.find((b) => b.isOrchestrator || b.id === 'main');
  const otherBots = bots.filter(
    (b) => b.kind === 'single' && b.id !== mainBot?.id && matches(b)
  );
  const groupRooms = bots.filter((b) => b.kind === 'group' && matches(b));

  const pickBot = (id: string) => {
    onSelectBot(id);
    onSelectSection('chat');
  };

  return (
    <aside className="flex flex-col h-full bg-[#FBFBFB] border-r border-zinc-200/70 select-none">
      {/* Top Bar */}
      <div className="h-13 px-3.5 flex items-center justify-between shrink-0">
        <span className="font-semibold text-[15px] tracking-tight text-zinc-900">
          vpbot
        </span>
        <button
          onClick={onOpenNewBot}
          title={t('sidebar.newBotOrRoom')}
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
            placeholder={t('common.search')}
            className="w-full h-8 pl-8 pr-2.5 rounded-lg bg-zinc-200/50 focus:bg-white focus:ring-1 focus:ring-zinc-300 text-xs text-zinc-800 placeholder:text-zinc-400 focus:outline-none transition-all"
          />
        </div>
      </div>

      {/* Roster */}
      <div className="flex-1 overflow-y-auto px-2.5 space-y-5">
        {/* Main Orchestrator: VPBot */}
        {mainBot && matches(mainBot) && (
          <div>
            <button
              onClick={() => pickBot(mainBot.id)}
              className={`w-full text-left px-2.5 py-2.5 rounded-2xl transition-all cursor-pointer ${
                activeSection === 'chat' && activeBotId === mainBot.id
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
                      ? t('sidebar.thinking')
                      : cleanSummary(mainBot.summaryStatus)}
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
              {t('sidebar.agents')}
            </div>
            <div className="space-y-0.5">
              {otherBots.map((bot) => {
                const isSelected = activeSection === 'chat' && activeBotId === bot.id;
                const needsApproval = bot.messages.some(
                  (m) => m.approval?.status === 'pending'
                );

                return (
                  <button
                    key={bot.id}
                    onClick={() => pickBot(bot.id)}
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
                        {bot.status === 'working' ? t('sidebar.working') : cleanSummary(bot.summaryStatus)}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Rooms */}
        {groupRooms.length > 0 && (
          <div className="space-y-1">
            <div className="px-2 text-[11px] font-medium text-zinc-400">
              {t('sidebar.rooms')}
            </div>
            <div className="space-y-0.5">
              {groupRooms.map((grp) => {
                const isSelected = activeSection === 'chat' && activeBotId === grp.id;
                const needsApproval = grp.messages.some(
                  (m) => m.approval?.status === 'pending'
                );

                return (
                  <button
                    key={grp.id}
                    onClick={() => pickBot(grp.id)}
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
                      {grp.status === 'working' ? t('sidebar.discussing') : cleanSummary(grp.summaryStatus)}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Workspace Links + User Profile Popover */}
      <div className="p-2 border-t border-zinc-200/60 space-y-0.5 shrink-0">
        <button
          onClick={() => onSelectSection('automations')}
          className={`w-full px-2.5 py-1.5 rounded-lg flex items-center gap-2 text-xs transition-colors cursor-pointer ${
            activeSection === 'automations'
              ? 'bg-zinc-200/80 text-zinc-900 font-medium'
              : 'text-zinc-600 hover:bg-zinc-200/50 hover:text-zinc-900'
          }`}
        >
          <Zap className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
          <span className="truncate">{t('sidebar.automations')}</span>
        </button>

        <button
          onClick={() => onSelectSection('apps')}
          className={`w-full px-2.5 py-1.5 rounded-lg flex items-center gap-2 text-xs transition-colors cursor-pointer ${
            activeSection === 'apps'
              ? 'bg-zinc-200/80 text-zinc-900 font-medium'
              : 'text-zinc-600 hover:bg-zinc-200/50 hover:text-zinc-900'
          }`}
        >
          <AppWindow className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
          <span className="truncate">{t('sidebar.apps')}</span>
        </button>

        {/* User Profile Row + Popover */}
        <div ref={menuRef} className="relative pt-1.5 mt-1 border-t border-zinc-200/60">
          {userMenuOpen && (
            <div className="absolute bottom-full left-0 right-0 mb-1.5 rounded-xl bg-white border border-zinc-200 shadow-lg py-1 z-30 text-xs">
              <button
                onClick={() => {
                  setUserMenuOpen(false);
                  onOpenSettings();
                }}
                className="w-full px-3 py-2 hover:bg-zinc-100 text-zinc-800 flex items-center justify-between cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <Settings className="w-3.5 h-3.5 text-zinc-500" />
                  <span>{t('common.settings')}</span>
                </span>
                <span className="text-[10px] font-mono text-zinc-400">Ctrl+,</span>
              </button>

              <button
                onClick={() => {
                  setUserMenuOpen(false);
                  onSelectSection('mcp');
                }}
                className="w-full px-3 py-2 hover:bg-zinc-100 text-zinc-800 flex items-center justify-between cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <Plug className="w-3.5 h-3.5 text-zinc-500" />
                  <span>{t('sidebar.mcpServers')}</span>
                </span>
              </button>

              <div className="my-1 border-t border-zinc-100" />

              <button
                onClick={() => {
                  setUserMenuOpen(false);
                  onLogout();
                }}
                className="w-full px-3 py-2 hover:bg-red-50 text-red-600 flex items-center gap-2 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{t('sidebar.logout')}</span>
              </button>
            </div>
          )}

          <div className="flex items-center gap-1">
            <button
              onClick={() => setUserMenuOpen((v) => !v)}
              className="flex-1 min-w-0 px-2 py-1.5 rounded-xl hover:bg-zinc-200/50 flex items-center gap-2.5 transition-colors cursor-pointer"
            >
              <div className="w-7 h-7 rounded-full bg-zinc-900 text-white text-[11px] font-semibold flex items-center justify-center shrink-0 overflow-hidden">
                {userAvatarUrl ? (
                  <img
                    src={userAvatarUrl}
                    alt={userName}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  (userName.trim()[0] ?? 'U').toUpperCase()
                )}
              </div>
              <div className="min-w-0 flex-1 text-left">
                <div className="text-xs font-medium text-zinc-900 truncate leading-tight">
                  {userName || t('sidebar.defaultUser')}
                </div>
                <div className="text-[10.5px] text-zinc-400 truncate leading-tight">
                  vpbot-host
                </div>
              </div>
              <ChevronsUpDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            </button>
            <button
              type="button"
              onClick={onToggleTheme}
              title={theme === 'dark' ? t('sidebar.lightTheme') : t('sidebar.darkTheme')}
              className="w-8 h-8 rounded-xl hover:bg-zinc-200/50 text-zinc-500 hover:text-zinc-900 flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              {theme === 'dark' ? (
                <Sun className="w-3.5 h-3.5" />
              ) : (
                <Moon className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
};
