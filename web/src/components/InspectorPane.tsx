import React, { useRef, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  MessageSquarePlus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type {
  BotEntity,
  BrowserSession,
  DocumentAnnotation,
  InspectorTab,
  McpServer,
  ServerNode,
} from '../types';

interface InspectorPaneProps {
  bot: BotEntity;
  activeTab: InspectorTab;
  allMcps: McpServer[];
  allServers: ServerNode[];
  annotations: DocumentAnnotation[];
  onChangeTab: (tab: InspectorTab) => void;
  onChangeBrowserEngine: (botId: string, engine: BrowserSession['engine']) => void;
  onSaveMemoryFile: (botId: string, fileName: string, content: string) => void;
  onToggleBotMcp: (botId: string, mcpId: string) => void;
  onAddAnnotation: (ann: Omit<DocumentAnnotation, 'id'>) => void;
  onRemoveAnnotation: (id: string) => void;
  onRunConsoleCommand: (botId: string, host: string, cmd: string) => void;
}

const SAMPLE_PAGES = [
  {
    page: 'Стр. 1',
    title: 'Архитектура Shell Guard 3B (PDF)',
    paragraphs: [
      'Локальная модель Qwen2.5-3B с адаптером QLoRA (rank 16) классифицирует shell-команды на три класса: read-only, mutating и destructive.',
      'Обучение на синтетическом датасете из 3 200 примеров занимает 22 минуты на одной RTX 4090 ($0.44/hr) и даёт 96.4% точности на отложенной выборке.',
      'После квантизации в Q4_K_M веса занимают 2.1 GB и запускаются прямо на VPS без GPU с задержкой около 140 мс на запрос.',
    ],
  },
  {
    page: 'Стр. 2',
    title: 'Пайплайн верификации и HITL',
    paragraphs: [
      'Любая команда, изменяющая состояние файловой системы, Nginx или баланса RunPod, сначала проходит через быстрый Guard-классификатор.',
      'При среднем или высоком риске граф LangGraph вызывает interrupt() и сохраняет чекпоинт в PostgreSQL до подтверждения пользователем.',
    ],
  },
];

export const InspectorPane: React.FC<InspectorPaneProps> = ({
  bot,
  activeTab,
  allMcps,
  allServers,
  annotations,
  onChangeTab,
  onChangeBrowserEngine,
  onSaveMemoryFile,
  onToggleBotMcp,
  onAddAnnotation,
  onRemoveAnnotation,
  onRunConsoleCommand,
}) => {
  const [selectedMemIdx, setSelectedMemIdx] = useState(0);
  const [draftContent, setDraftContent] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // Document preview & selection annotation state
  const [docPageIdx, setDocPageIdx] = useState(0);
  const [pendingSelection, setPendingSelection] = useState<{
    quote: string;
    location: string;
  } | null>(null);
  const [commentInput, setCommentInput] = useState('');
  const [showCommentBox, setShowCommentBox] = useState(false);
  const docContainerRef = useRef<HTMLDivElement>(null);

  // Interactive console state
  const [consoleHost, setConsoleHost] = useState(allServers[0]?.name ?? 'vpbot-host');
  const [consoleInput, setConsoleInput] = useState('');
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);

  const currentMem = bot.memoryFiles[selectedMemIdx] ?? bot.memoryFiles[0];
  const displayMem = draftContent !== null ? draftContent : currentMem?.content ?? '';

  const tabs: { id: InspectorTab; label: string; badge?: number }[] = [
    { id: 'preview', label: 'Просмотр', badge: annotations.length || undefined },
    { id: 'console', label: 'Консоль' },
    { id: 'browser', label: 'Браузер' },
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

  const handleTextMouseUp = () => {
    const sel = window.getSelection();
    const text = sel?.toString().trim() ?? '';
    if (text.length >= 3 && docContainerRef.current?.contains(sel?.anchorNode ?? null)) {
      setPendingSelection({
        quote: text.slice(0, 240),
        location: SAMPLE_PAGES[docPageIdx].page,
      });
      setShowCommentBox(false);
    }
  };

  const handleSubmitAnnotation = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingSelection || !commentInput.trim()) return;
    onAddAnnotation({
      docTitle: 'shell_guard_3b.pdf',
      location: pendingSelection.location,
      quote: pendingSelection.quote,
      comment: commentInput.trim(),
    });
    setPendingSelection(null);
    setCommentInput('');
    setShowCommentBox(false);
    window.getSelection()?.removeAllRanges();
  };

  const handleRunCommand = (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = consoleInput.trim();
    if (!cmd) return;
    onRunConsoleCommand(bot.id, consoleHost, cmd);
    setCmdHistory((prev) => [cmd, ...prev]);
    setHistoryIdx(-1);
    setConsoleInput('');
  };

  const currentPage = SAMPLE_PAGES[docPageIdx];

  return (
    <aside className="flex flex-col h-full bg-[#FBFBFB] border-l border-zinc-200/70 min-w-0">
      {/* Flat Underline Tabs */}
      <div className="h-13 px-3.5 border-b border-zinc-200/70 flex items-center gap-4 overflow-x-auto shrink-0">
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
              {t.badge ? (
                <span className="px-1.5 py-0.2 rounded-full bg-zinc-900 text-white text-[10px] font-mono">
                  {t.badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Content */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {/* 1. DOCUMENT / PDF / HTML ANNOTATOR */}
        {activeTab === 'preview' && (
          <div className="flex-1 min-h-0 flex flex-col">
            {/* Doc Toolbar */}
            <div className="px-4 py-2 border-b border-zinc-200/70 bg-white flex items-center justify-between gap-2 text-xs shrink-0">
              <span className="font-mono text-[11.5px] font-medium text-zinc-800 truncate">
                shell_guard_3b.pdf
              </span>
              <div className="flex items-center gap-1 shrink-0">
                {SAMPLE_PAGES.map((p, idx) => (
                  <button
                    key={p.page}
                    type="button"
                    onClick={() => {
                      setDocPageIdx(idx);
                      setPendingSelection(null);
                      setShowCommentBox(false);
                    }}
                    className={`px-2 py-0.5 rounded-md text-[11px] cursor-pointer transition-colors ${
                      docPageIdx === idx
                        ? 'bg-zinc-900 text-white font-medium'
                        : 'text-zinc-500 hover:bg-zinc-100'
                    }`}
                  >
                    {p.page}
                  </button>
                ))}
              </div>
            </div>

            {/* Selectable Document Canvas */}
            <div
              ref={docContainerRef}
              onMouseUp={handleTextMouseUp}
              className="flex-1 overflow-y-auto p-4 space-y-4 select-text"
            >
              <div className="rounded-xl border border-zinc-200/80 bg-white p-5 shadow-2xs space-y-3">
                <div className="text-[11px] font-mono text-zinc-400">
                  {currentPage.page} · выдели любой фрагмент, чтобы оставить комментарий
                </div>
                <h3 className="text-sm font-semibold text-zinc-900">
                  {currentPage.title}
                </h3>
                {currentPage.paragraphs.map((p, i) => (
                  <p
                    key={i}
                    className="text-[13px] leading-relaxed text-zinc-700 selection:bg-amber-200/70 selection:text-zinc-950"
                  >
                    {p}
                  </p>
                ))}
              </div>

              {/* Floating Selection Action / Comment Input */}
              {pendingSelection && (
                <div className="rounded-xl border border-zinc-300 bg-white p-3 shadow-md space-y-2.5 text-xs">
                  <div className="text-[11px] text-zinc-500 border-l-2 border-zinc-900 pl-2.5 line-clamp-2 italic">
                    «{pendingSelection.quote}»
                  </div>

                  {!showCommentBox ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setShowCommentBox(true)}
                        className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium flex items-center gap-1.5 cursor-pointer"
                      >
                        <MessageSquarePlus className="w-3.5 h-3.5" /> Комментировать
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingSelection(null)}
                        className="px-2 py-1.5 text-zinc-400 hover:text-zinc-700 cursor-pointer"
                      >
                        Отмена
                      </button>
                    </div>
                  ) : (
                    <form onSubmit={handleSubmitAnnotation} className="space-y-2">
                      <input
                        autoFocus
                        value={commentInput}
                        onChange={(e) => setCommentInput(e.target.value)}
                        placeholder="Что поправить или убрать…"
                        className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 focus:outline-none focus:border-zinc-400"
                      />
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setPendingSelection(null);
                            setShowCommentBox(false);
                          }}
                          className="px-2.5 py-1 text-zinc-500 hover:bg-zinc-100 rounded-lg cursor-pointer"
                        >
                          Отмена
                        </button>
                        <button
                          type="submit"
                          className="px-3 py-1 rounded-lg bg-zinc-900 text-white font-medium cursor-pointer"
                        >
                          Добавить в батч
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </div>

            {/* Accumulated Comments Tray (Codex-style) */}
            {annotations.length > 0 && (
              <div className="border-t border-zinc-200/80 bg-white p-3 space-y-2 max-h-44 overflow-y-auto shrink-0">
                <div className="text-[11px] font-medium text-zinc-400">
                  Накопленные комментарии ({annotations.length}) — уйдут в чат при отправке
                </div>
                {annotations.map((a) => (
                  <div
                    key={a.id}
                    className="p-2 rounded-lg bg-[#FAFAFA] border border-zinc-200/70 flex items-start justify-between gap-2 text-[11.5px]"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-[10.5px] font-mono text-zinc-400 truncate">
                        {a.location} · «{a.quote}»
                      </div>
                      <div className="text-zinc-800">{a.comment}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onRemoveAnnotation(a.id)}
                      className="p-1 text-zinc-400 hover:text-red-600 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 2. INTERACTIVE CONSOLE */}
        {activeTab === 'console' && (
          <div className="flex-1 min-h-0 flex flex-col p-3 gap-2.5">
            <div className="flex items-center justify-between text-xs shrink-0">
              <span className="font-medium text-zinc-700">Интерактивная консоль</span>
              <select
                value={consoleHost}
                onChange={(e) => setConsoleHost(e.target.value)}
                className="text-[11px] font-mono text-zinc-500 hover:text-zinc-900 bg-transparent focus:outline-none cursor-pointer"
              >
                {allServers.map((s) => (
                  <option key={s.id} value={s.name}>
                    {s.user}@{s.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex-1 min-h-0 rounded-xl border border-zinc-200/90 bg-zinc-950 text-zinc-100 flex flex-col overflow-hidden">
              <div className="flex-1 overflow-y-auto p-3 font-mono text-[11.5px] leading-relaxed space-y-1">
                {bot.terminal.length === 0 ? (
                  <div className="text-zinc-500">
                    Подключено к {consoleHost}. Введи команду снизу (например: df -h, uptime, nginx -t).
                  </div>
                ) : (
                  bot.terminal.map((line) => (
                    <div
                      key={line.id}
                      className={
                        line.type === 'cmd'
                          ? 'text-sky-300 font-medium'
                          : line.type === 'ok'
                          ? 'text-emerald-400'
                          : line.type === 'err'
                          ? 'text-amber-400'
                          : 'text-zinc-300'
                      }
                    >
                      {line.text}
                    </div>
                  ))
                )}
              </div>

              <form
                onSubmit={handleRunCommand}
                className="px-3 py-2 border-t border-zinc-800 flex items-center gap-2 font-mono text-xs shrink-0"
              >
                <span className="text-emerald-400 select-none">$</span>
                <input
                  value={consoleInput}
                  onChange={(e) => setConsoleInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowUp' && cmdHistory.length > 0) {
                      e.preventDefault();
                      const next = Math.min(historyIdx + 1, cmdHistory.length - 1);
                      setHistoryIdx(next);
                      setConsoleInput(cmdHistory[next]);
                    } else if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      if (historyIdx <= 0) {
                        setHistoryIdx(-1);
                        setConsoleInput('');
                      } else {
                        const next = historyIdx - 1;
                        setHistoryIdx(next);
                        setConsoleInput(cmdHistory[next]);
                      }
                    }
                  }}
                  placeholder="ввести команду…"
                  className="flex-1 bg-transparent text-zinc-100 placeholder:text-zinc-600 focus:outline-none"
                />
              </form>
            </div>
          </div>
        )}

        {/* 3. BROWSER */}
        {activeTab === 'browser' && (
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-700">Движок</span>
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
                  <button title="Обновить" className="hover:text-zinc-700 cursor-pointer">
                    <RefreshCw className="w-3 h-3" />
                  </button>
                </div>
              </div>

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
        )}

        {/* 4. MEMORY / MD FILES */}
        {activeTab === 'memory' && (
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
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

        {/* 5. TOOLS / ACCESS */}
        {activeTab === 'tools' && (
          <div className="flex-1 overflow-y-auto p-4 space-y-5">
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
