import React, { useState } from 'react';
import { X } from 'lucide-react';
import type {
  FormulaCopyMode,
  McpServer,
  ProviderConfig,
  ServerNode,
  TriggerRule,
} from '../types';

type SettingsTab = 'providers' | 'servers' | 'mcp' | 'triggers';

interface SettingsModalProps {
  servers: ServerNode[];
  mcps: McpServer[];
  triggers: TriggerRule[];
  providers: ProviderConfig[];
  formulaCopyMode: FormulaCopyMode;
  onChangeFormulaCopyMode: (mode: FormulaCopyMode) => void;
  onClose: () => void;
  onToggleMcp: (id: string) => void;
  onToggleTrigger: (id: string) => void;
  onRunTriggerNow: (trigger: TriggerRule) => void;
  onAddServer: (srv: Omit<ServerNode, 'id' | 'status' | 'cpu' | 'ram' | 'disk'>) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  servers,
  mcps,
  triggers,
  providers,
  formulaCopyMode,
  onChangeFormulaCopyMode,
  onClose,
  onToggleMcp,
  onToggleTrigger,
  onRunTriggerNow,
  onAddServer,
}) => {
  const [tab, setTab] = useState<SettingsTab>('providers');
  const [srvName, setSrvName] = useState('');
  const [srvHost, setSrvHost] = useState('');
  const [srvUser, setSrvUser] = useState('root');
  const [verifierModel, setVerifierModel] = useState('mimo-v2-flash');
  const [reviewerModel, setReviewerModel] = useState('anthropic/claude-3.7-sonnet');
  const [whisperEndpoint, setWhisperEndpoint] = useState(
    'https://api.groq.com/openai/v1/audio/transcriptions'
  );

  const nav: { id: SettingsTab; label: string }[] = [
    { id: 'providers', label: 'Модели и API' },
    { id: 'servers', label: 'Серверы (SSH)' },
    { id: 'mcp', label: 'MCP' },
    { id: 'triggers', label: 'Триггеры' },
  ];

  const handleAddServer = (e: React.FormEvent) => {
    e.preventDefault();
    if (!srvName.trim() || !srvHost.trim()) return;
    onAddServer({
      name: srvName.trim(),
      host: srvHost.trim(),
      user: srvUser.trim() || 'root',
      specs: 'SSH Host',
      tags: ['ssh'],
    });
    setSrvName('');
    setSrvHost('');
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-zinc-900/25 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl h-[540px] rounded-2xl bg-white border border-zinc-200 shadow-2xl flex overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left Vertical Nav (Grok Bot / macOS style) */}
        <div className="w-44 bg-[#FBFBFB] border-r border-zinc-200/70 p-3 flex flex-col justify-between shrink-0">
          <div className="space-y-0.5">
            <div className="px-2.5 py-2 text-xs font-semibold text-zinc-900">
              Настройки
            </div>
            {nav.map((item) => (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer ${
                  tab === item.id
                    ? 'bg-zinc-200/70 text-zinc-900 font-medium'
                    : 'text-zinc-600 hover:bg-zinc-200/40'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="px-2.5 text-[11px] text-zinc-400 font-mono">
            VPS 4/16 · PG16
          </div>
        </div>

        {/* Right Content */}
        <div className="flex-1 flex flex-col min-w-0">
          <div className="h-12 px-5 border-b border-zinc-200/70 flex items-center justify-between shrink-0">
            <span className="text-sm font-medium text-zinc-900">
              {nav.find((n) => n.id === tab)?.label}
            </span>
            <button
              onClick={onClose}
              className="w-7 h-7 rounded-md hover:bg-zinc-100 text-zinc-400 hover:text-zinc-700 flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
            {tab === 'providers' && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-zinc-500">Guard-верификатор команд</label>
                    <input
                      value={verifierModel}
                      onChange={(e) => setVerifierModel(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-zinc-500">Ревьюер задач (Judge)</label>
                    <input
                      value={reviewerModel}
                      onChange={(e) => setReviewerModel(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 font-mono"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-zinc-500">Whisper ASR endpoint</label>
                    <input
                      value={whisperEndpoint}
                      onChange={(e) => setWhisperEndpoint(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-zinc-500">Копирование формул по клику</label>
                    <select
                      value={formulaCopyMode}
                      onChange={(e) =>
                        onChangeFormulaCopyMode(e.target.value as FormulaCopyMode)
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white text-zinc-800 cursor-pointer"
                    >
                      <option value="dual">Умное (LaTeX + Word MathML)</option>
                      <option value="latex-delimited">LaTeX с $ / $$</option>
                      <option value="latex-raw">Чистый LaTeX (без $)</option>
                      <option value="mathml">Только MathML (Word)</option>
                    </select>
                  </div>
                </div>

                <div className="divide-y divide-zinc-200/70 border-t border-zinc-200/70">
                  {providers.map((p) => (
                    <div key={p.id} className="py-3 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-zinc-900">{p.name}</span>
                        <span className="font-mono text-zinc-400">{p.apiKeyMasked}</span>
                      </div>
                      <div className="font-mono text-[11px] text-zinc-400">{p.baseUrl}</div>
                    </div>
                  ))}
                </div>
              </>
            )}

            {tab === 'servers' && (
              <>
                <form onSubmit={handleAddServer} className="flex gap-2">
                  <input
                    value={srvName}
                    onChange={(e) => setSrvName(e.target.value)}
                    placeholder="Имя хоста"
                    className="flex-1 px-2.5 py-1.5 rounded-lg border border-zinc-200"
                  />
                  <input
                    value={srvHost}
                    onChange={(e) => setSrvHost(e.target.value)}
                    placeholder="IP / Host"
                    className="flex-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 font-mono"
                  />
                  <input
                    value={srvUser}
                    onChange={(e) => setSrvUser(e.target.value)}
                    placeholder="user"
                    className="w-20 px-2.5 py-1.5 rounded-lg border border-zinc-200 font-mono"
                  />
                  <button
                    type="submit"
                    className="px-3 py-1.5 rounded-lg bg-zinc-900 text-white font-medium cursor-pointer"
                  >
                    Добавить
                  </button>
                </form>

                <div className="divide-y divide-zinc-200/70 border-t border-zinc-200/70">
                  {servers.map((s) => (
                    <div key={s.id} className="py-3 flex items-center justify-between gap-3">
                      <div>
                        <div className="font-medium text-zinc-900">{s.name}</div>
                        <div className="font-mono text-[11px] text-zinc-400">
                          {s.user}@{s.host} · {s.specs}
                        </div>
                      </div>
                      <span className="font-mono text-[11px] text-zinc-500">
                        {s.status === 'offline'
                          ? 'offline'
                          : `CPU ${s.cpu}% · RAM ${s.ram}% · Disk ${s.disk}%`}
                      </span>
                    </div>
                  ))}
                </div>
              </>
            )}

            {tab === 'mcp' && (
              <div className="divide-y divide-zinc-200/70">
                {mcps.map((mcp) => (
                  <div key={mcp.id} className="py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="font-mono font-medium text-zinc-900">
                        {mcp.name}{' '}
                        <span className="text-zinc-400 font-normal">({mcp.transport})</span>
                      </div>
                      <div className="text-zinc-500 mt-0.5">{mcp.description}</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={mcp.enabled}
                      onChange={() => onToggleMcp(mcp.id)}
                      className="accent-zinc-900 w-4 h-4 cursor-pointer shrink-0"
                    />
                  </div>
                ))}
              </div>
            )}

            {tab === 'triggers' && (
              <div className="divide-y divide-zinc-200/70">
                {triggers.map((trg) => (
                  <div key={trg.id} className="py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="font-medium text-zinc-900">
                        {trg.name}{' '}
                        <span className="font-mono text-[11px] text-zinc-400">
                          {trg.schedule}
                        </span>
                      </div>
                      <div className="text-zinc-500 mt-0.5 truncate">
                        → {trg.botName}: {trg.prompt}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <button
                        onClick={() => {
                          onRunTriggerNow(trg);
                          onClose();
                        }}
                        className="text-zinc-600 hover:text-zinc-900 underline underline-offset-2 cursor-pointer"
                      >
                        Запустить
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
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
