import React, { useEffect, useState } from 'react';
import { ExternalLink, KeyRound, Plus, Terminal, Trash2, X } from 'lucide-react';
import type { McpServer } from '../types';

interface AddMcpModalProps {
  onClose: () => void;
  onAdd: (mcp: Omit<McpServer, 'id' | 'toolsCount' | 'status'>) => void;
}

type ModalTab = 'remote' | 'stdio' | 'json';

const QUICK_REMOTE_PRESETS = [
  {
    name: 'notion-mcp',
    label: 'Notion',
    url: 'https://mcp.notion.com/mcp',
    category: 'Продуктивность' as const,
    description: 'Страницы, базы данных и поиск в Notion через официальный OAuth 2.1',
  },
  {
    name: 'linear-mcp',
    label: 'Linear',
    url: 'https://mcp.linear.app/mcp',
    category: 'Продуктивность' as const,
    description: 'Задачи, циклы и проекты Linear',
  },
  {
    name: 'github-mcp',
    label: 'GitHub',
    url: 'https://api.githubcopilot.com/mcp/',
    category: 'DevOps' as const,
    description: 'Репозитории, PR, Issues и GitHub Actions',
  },
  {
    name: 'google-workspace-mcp',
    label: 'Google Workspace',
    url: 'https://mcp.vpbot.dev/google/mcp',
    category: 'Google' as const,
    description: 'Gmail, Drive, Calendar и Docs по OAuth 2.1',
  },
];

export const AddMcpModal: React.FC<AddMcpModalProps> = ({ onClose, onAdd }) => {
  const [tab, setTab] = useState<ModalTab>('remote');

  // Remote (Streamable HTTP / SSE)
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [url, setUrl] = useState('');
  const [transport, setTransport] = useState<'http' | 'sse'>('http');
  const [authType, setAuthType] = useState<'oauth' | 'headers' | 'none'>('oauth');
  const [category, setCategory] = useState<McpServer['category']>('Продуктивность');
  const [headers, setHeaders] = useState<{ key: string; value: string }[]>([
    { key: 'Authorization', value: 'Bearer ' },
  ]);

  // Stdio (Local VPS process)
  const [stdioName, setStdioName] = useState('');
  const [command, setCommand] = useState('npx');
  const [args, setArgs] = useState('-y @modelcontextprotocol/server-filesystem /var/www');
  const [envVars, setEnvVars] = useState<{ key: string; value: string }[]>([
    { key: '', value: '' },
  ]);

  // JSON Import
  const [jsonText, setJsonText] = useState(
    `{\n  "mcpServers": {\n    "notion": {\n      "url": "https://mcp.notion.com/mcp"\n    }\n  }\n}`
  );
  const [jsonError, setJsonError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const applyPreset = (p: (typeof QUICK_REMOTE_PRESETS)[number]) => {
    setName(p.name);
    setUrl(p.url);
    setDescription(p.description);
    setCategory(p.category);
    setTransport('http');
    setAuthType('oauth');
  };

  const handleSubmitRemote = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !url.trim()) return;
    onAdd({
      name: name.trim(),
      description:
        description.trim() ||
        (authType === 'oauth'
          ? 'Удалённый MCP (Streamable HTTP · OAuth 2.1 PKCE)'
          : 'Удалённый MCP сервер'),
      category,
      transport,
      authType,
      endpoint: url.trim(),
      enabled: true,
    });
    onClose();
  };

  const handleSubmitStdio = (e: React.FormEvent) => {
    e.preventDefault();
    if (!stdioName.trim() || !command.trim()) return;
    onAdd({
      name: stdioName.trim(),
      description: 'Локальный stdio-процесс на VPS',
      category: 'DevOps',
      transport: 'stdio',
      authType: 'env',
      endpoint: `${command.trim()} ${args.trim()}`.trim(),
      enabled: true,
    });
    onClose();
  };

  const handleSubmitJson = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const parsed = JSON.parse(jsonText);
      const serversObj = parsed.mcpServers ?? parsed;
      const entries = Object.entries(serversObj);
      if (entries.length === 0) {
        setJsonError('Не найдено серверов в JSON');
        return;
      }
      for (const [key, cfg] of entries) {
        const c = cfg as { url?: string; command?: string; args?: string[] };
        if (c.url) {
          onAdd({
            name: key,
            description: 'Импортировано из JSON (Streamable HTTP)',
            category: 'Продуктивность',
            transport: 'http',
            authType: 'oauth',
            endpoint: c.url,
            enabled: true,
          });
        } else if (c.command) {
          onAdd({
            name: key,
            description: 'Импортировано из JSON (stdio)',
            category: 'DevOps',
            transport: 'stdio',
            authType: 'env',
            endpoint: [c.command, ...(c.args ?? [])].join(' '),
            enabled: true,
          });
        }
      }
      onClose();
    } catch {
      setJsonError('Невалидный JSON — проверь синтаксис');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-zinc-900/25 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-2xl bg-white border border-zinc-200 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-zinc-200/70 flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900">Подключить MCP сервер</h2>
            <p className="text-[11px] text-zinc-400">
              Streamable HTTP + OAuth 2.1 (RFC 9728 / PKCE), локальный stdio или JSON
            </p>
          </div>
          <button
            onClick={onClose}
            className="w-7 h-7 rounded-md hover:bg-zinc-100 text-zinc-400 hover:text-zinc-700 flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="px-5 pt-3 border-b border-zinc-200/70 flex items-center gap-5 shrink-0">
          {[
            { id: 'remote', label: 'Удалённый (HTTP / OAuth)' },
            { id: 'stdio', label: 'Локальный (stdio)' },
            { id: 'json', label: 'Импорт JSON' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as ModalTab)}
              className={`pb-2.5 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
                tab === t.id
                  ? 'border-zinc-900 text-zinc-900'
                  : 'border-transparent text-zinc-400 hover:text-zinc-700'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 text-xs">
          {tab === 'remote' && (
            <form onSubmit={handleSubmitRemote} className="space-y-4">
              {/* Quick OAuth presets */}
              <div className="space-y-1.5">
                <div className="text-[11px] text-zinc-400">Быстрые пресеты (OAuth 2.1):</div>
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_REMOTE_PRESETS.map((p) => (
                    <button
                      key={p.name}
                      type="button"
                      onClick={() => applyPreset(p)}
                      className="px-2.5 py-1 rounded-lg border border-zinc-200 bg-[#FAFAFA] hover:bg-zinc-100 text-zinc-700 font-medium cursor-pointer transition-colors"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-zinc-600 font-medium">Название</label>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="notion-mcp"
                    className="w-full px-3 py-2 rounded-lg border border-zinc-200 font-mono focus:outline-none focus:border-zinc-400"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-zinc-600 font-medium">Транспорт</label>
                  <select
                    value={transport}
                    onChange={(e) => setTransport(e.target.value as 'http' | 'sse')}
                    className="w-full px-3 py-2 rounded-lg border border-zinc-200 bg-white font-mono cursor-pointer"
                  >
                    <option value="http">Streamable HTTP (рекомендуется)</option>
                    <option value="sse">SSE (legacy)</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-zinc-600 font-medium">MCP Endpoint URL</label>
                <input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://mcp.notion.com/mcp"
                  className="w-full px-3 py-2 rounded-lg border border-zinc-200 font-mono focus:outline-none focus:border-zinc-400"
                  required
                />
              </div>

              {/* Auth Mode */}
              <div className="space-y-2">
                <label className="text-zinc-600 font-medium block">Авторизация</label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'oauth', label: 'OAuth 2.1 (авто)' },
                    { id: 'headers', label: 'Bearer / Headers' },
                    { id: 'none', label: 'Без авторизации' },
                  ].map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setAuthType(m.id as 'oauth' | 'headers' | 'none')}
                      className={`py-2 px-2 rounded-lg border text-center transition-colors cursor-pointer ${
                        authType === m.id
                          ? 'border-zinc-900 bg-zinc-900 text-white font-medium'
                          : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {authType === 'oauth' && (
                  <div className="p-3 rounded-xl bg-[#FAFAFA] border border-zinc-200/80 space-y-1.5 text-[11px] text-zinc-600">
                    <div className="flex items-center gap-1.5 font-medium text-zinc-800">
                      <KeyRound className="w-3.5 h-3.5 text-emerald-600" />
                      Автоматический MCP OAuth 2.1 + PKCE
                    </div>
                    <p>
                      Бэкенд сам запросит <code className="font-mono">/.well-known/oauth-protected-resource</code>, зарегистрирует клиент (DCR) и откроет окно входа на сервисе.
                    </p>
                    <div className="font-mono text-[10.5px] text-zinc-400">
                      Redirect URI: https://vpbot.dev/api/mcp/oauth/callback
                    </div>
                  </div>
                )}

                {authType === 'headers' && (
                  <div className="space-y-2 pt-1">
                    {headers.map((h, idx) => (
                      <div key={idx} className="flex gap-2">
                        <input
                          value={h.key}
                          onChange={(e) =>
                            setHeaders((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, key: e.target.value } : item
                              )
                            )
                          }
                          placeholder="Header"
                          className="w-1/3 px-2.5 py-1.5 rounded-lg border border-zinc-200 font-mono"
                        />
                        <input
                          value={h.value}
                          onChange={(e) =>
                            setHeaders((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, value: e.target.value } : item
                              )
                            )
                          }
                          placeholder="Value"
                          className="flex-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 font-mono"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setHeaders((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="p-1.5 text-zinc-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() => setHeaders((prev) => [...prev, { key: '', value: '' }])}
                      className="text-[11px] text-zinc-500 hover:text-zinc-900 flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" /> Добавить заголовок
                    </button>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-zinc-100">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 cursor-pointer"
                >
                  Отмена
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium flex items-center gap-1.5 cursor-pointer"
                >
                  {authType === 'oauth' ? (
                    <>
                      Авторизоваться и подключить <ExternalLink className="w-3.5 h-3.5" />
                    </>
                  ) : (
                    'Подключить'
                  )}
                </button>
              </div>
            </form>
          )}

          {tab === 'stdio' && (
            <form onSubmit={handleSubmitStdio} className="space-y-4">
              <div className="space-y-1">
                <label className="text-zinc-600 font-medium">Название</label>
                <input
                  value={stdioName}
                  onChange={(e) => setStdioName(e.target.value)}
                  placeholder="filesystem-mcp"
                  className="w-full px-3 py-2 rounded-lg border border-zinc-200 font-mono focus:outline-none focus:border-zinc-400"
                  required
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="space-y-1">
                  <label className="text-zinc-600 font-medium">Команда</label>
                  <input
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    placeholder="npx / uvx / python"
                    className="w-full px-3 py-2 rounded-lg border border-zinc-200 font-mono"
                    required
                  />
                </div>
                <div className="col-span-2 space-y-1">
                  <label className="text-zinc-600 font-medium">Аргументы</label>
                  <input
                    value={args}
                    onChange={(e) => setArgs(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-zinc-200 font-mono"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-zinc-600 font-medium block">
                  Переменные окружения (ENV)
                </label>
                {envVars.map((ev, idx) => (
                  <div key={idx} className="flex gap-2">
                    <input
                      value={ev.key}
                      onChange={(e) =>
                        setEnvVars((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, key: e.target.value } : item
                          )
                        )
                      }
                      placeholder="API_KEY"
                      className="w-1/3 px-2.5 py-1.5 rounded-lg border border-zinc-200 font-mono"
                    />
                    <input
                      type="password"
                      value={ev.value}
                      onChange={(e) =>
                        setEnvVars((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, value: e.target.value } : item
                          )
                        )
                      }
                      placeholder="secret..."
                      className="flex-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 font-mono"
                    />
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => setEnvVars((prev) => [...prev, { key: '', value: '' }])}
                  className="text-[11px] text-zinc-500 hover:text-zinc-900 flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> Добавить переменную
                </button>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-zinc-100">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 cursor-pointer"
                >
                  Отмена
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium flex items-center gap-1.5 cursor-pointer"
                >
                  <Terminal className="w-3.5 h-3.5" /> Запустить на VPS
                </button>
              </div>
            </form>
          )}

          {tab === 'json' && (
            <form onSubmit={handleSubmitJson} className="space-y-3">
              <p className="text-[11px] text-zinc-500">
                Вставь стандартный блок <code className="font-mono">mcpServers</code> из любого README (Claude Desktop / Cursor / GitHub).
              </p>
              <textarea
                value={jsonText}
                onChange={(e) => {
                  setJsonText(e.target.value);
                  setJsonError(null);
                }}
                rows={10}
                className="w-full p-3 rounded-xl border border-zinc-200 bg-[#FAFAFA] font-mono text-[11.5px] focus:outline-none focus:border-zinc-400"
              />
              {jsonError && <div className="text-red-600 text-[11px]">{jsonError}</div>}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 cursor-pointer"
                >
                  Отмена
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium cursor-pointer"
                >
                  Импортировать
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
