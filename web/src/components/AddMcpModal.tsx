import React, { useEffect, useState } from 'react';
import { ExternalLink, KeyRound, Plus, Terminal, Trash2, X } from 'lucide-react';
import type { McpServer } from '../types';
import { Select } from './Select';
import { useI18n } from '../lib/i18n';

export type AddMcpPayload = Omit<McpServer, 'id' | 'toolsCount' | 'status'> & {
  headers?: Record<string, string>;
  env?: Record<string, string>;
};

interface AddMcpModalProps {
  publicUrl?: string;
  onClose: () => void;
  onAdd: (mcp: AddMcpPayload) => void;
}

type ModalTab = 'remote' | 'stdio' | 'json';

export const AddMcpModal: React.FC<AddMcpModalProps> = ({ publicUrl = '', onClose, onAdd }) => {
  const { t } = useI18n();
  const [tab, setTab] = useState<ModalTab>('remote');

  // Remote (Streamable HTTP / SSE)
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [transport, setTransport] = useState<'http' | 'sse'>('http');
  const [authType, setAuthType] = useState<'oauth' | 'headers' | 'none'>('oauth');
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

  const handleSubmitRemote = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !url.trim()) return;
    const hdrMap: Record<string, string> = {};
    if (authType === 'headers') {
      for (const h of headers) {
        if (h.key.trim() && h.value.trim()) {
          hdrMap[h.key.trim()] = h.value.trim();
        }
      }
    }
    onAdd({
      name: name.trim(),
      description:
        authType === 'oauth'
          ? t('addMcp.descRemoteOAuth')
          : t('addMcp.descRemote'),
      category: 'Productivity',
      transport,
      authType,
      endpoint: url.trim(),
      headers: Object.keys(hdrMap).length > 0 ? hdrMap : undefined,
      enabled: true,
    });
    onClose();
  };

  const handleSubmitStdio = (e: React.FormEvent) => {
    e.preventDefault();
    if (!stdioName.trim() || !command.trim()) return;
    const envMap: Record<string, string> = {};
    for (const ev of envVars) {
      if (ev.key.trim()) {
        envMap[ev.key.trim()] = ev.value;
      }
    }
    onAdd({
      name: stdioName.trim(),
      description: t('addMcp.descStdio'),
      category: 'DevOps',
      transport: 'stdio',
      authType: 'env',
      endpoint: `${command.trim()} ${args.trim()}`.trim(),
      env: Object.keys(envMap).length > 0 ? envMap : undefined,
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
        setJsonError(t('addMcp.errNoServersJson'));
        return;
      }
      for (const [key, cfg] of entries) {
        const c = cfg as {
          url?: string;
          command?: string;
          args?: string[];
          headers?: Record<string, string>;
          env?: Record<string, string>;
        };
        if (c.url) {
          const hasHdrs = c.headers && Object.keys(c.headers).length > 0;
          onAdd({
            name: key,
            description: t('addMcp.descImportedHttp'),
            category: 'Productivity',
            transport: 'http',
            authType: hasHdrs ? 'headers' : 'oauth',
            endpoint: c.url,
            headers: hasHdrs ? c.headers : undefined,
            enabled: true,
          });
        } else if (c.command) {
          const hasEnv = c.env && Object.keys(c.env).length > 0;
          onAdd({
            name: key,
            description: t('addMcp.descImportedStdio'),
            category: 'DevOps',
            transport: 'stdio',
            authType: 'env',
            endpoint: [c.command, ...(c.args ?? [])].join(' '),
            env: hasEnv ? c.env : undefined,
            enabled: true,
          });
        }
      }
      onClose();
    } catch {
      setJsonError(t('addMcp.errInvalidJson'));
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
          <h2 className="text-sm font-semibold text-zinc-900">{t('addMcp.title')}</h2>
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
            { id: 'remote', label: t('addMcp.tabRemote') },
            { id: 'stdio', label: t('addMcp.tabStdio') },
            { id: 'json', label: t('addMcp.tabJson') },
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
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-zinc-600 font-medium">{t('addMcp.name')}</label>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="notion-mcp"
                    className="w-full px-3 py-2 rounded-lg border border-zinc-200 font-mono focus:outline-none focus:border-zinc-400"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-zinc-600 font-medium">{t('addMcp.transport')}</label>
                  <Select
                    value={transport}
                    options={[
                      { value: 'http', label: t('addMcp.transportHttp') },
                      { value: 'sse', label: 'SSE (legacy)' },
                    ]}
                    onChange={(v) => setTransport(v as 'http' | 'sse')}
                    mono
                    className="w-full py-2"
                  />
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
                <label className="text-zinc-600 font-medium block">{t('addMcp.auth')}</label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'oauth', label: t('addMcp.authOAuth') },
                    { id: 'headers', label: 'Bearer / Headers' },
                    { id: 'none', label: t('addMcp.authNone') },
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
                      {t('addMcp.oauthTitle')}
                    </div>
                    <p>
                      {t('addMcp.oauthDescPrefix')}<code className="font-mono">/.well-known/oauth-protected-resource</code>{t('addMcp.oauthDescSuffix')}
                    </p>
                    <div className="font-mono text-[10.5px] text-zinc-400 break-all">
                      Redirect URI:{' '}
                      {(
                        publicUrl ||
                        (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:8000')
                      ).replace(/\/+$/, '')}
                      /api/mcp/oauth/callback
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
                      <Plus className="w-3 h-3" /> {t('addMcp.addHeader')}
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
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium flex items-center gap-1.5 cursor-pointer"
                >
                  {authType === 'oauth' ? (
                    <>
                      {t('addMcp.authorizeAndConnect')} <ExternalLink className="w-3.5 h-3.5" />
                    </>
                  ) : (
                    t('addMcp.connect')
                  )}
                </button>
              </div>
            </form>
          )}

          {tab === 'stdio' && (
            <form onSubmit={handleSubmitStdio} className="space-y-4">
              <div className="space-y-1">
                <label className="text-zinc-600 font-medium">{t('addMcp.name')}</label>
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
                  <label className="text-zinc-600 font-medium">{t('addMcp.command')}</label>
                  <input
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    placeholder="npx / uvx / python"
                    className="w-full px-3 py-2 rounded-lg border border-zinc-200 font-mono"
                    required
                  />
                </div>
                <div className="col-span-2 space-y-1">
                  <label className="text-zinc-600 font-medium">{t('addMcp.args')}</label>
                  <input
                    value={args}
                    onChange={(e) => setArgs(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-zinc-200 font-mono"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-zinc-600 font-medium block">
                  {t('addMcp.envVars')}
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
                  <Plus className="w-3 h-3" /> {t('addMcp.addEnvVar')}
                </button>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-zinc-100">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 cursor-pointer"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium flex items-center gap-1.5 cursor-pointer"
                >
                  <Terminal className="w-3.5 h-3.5" /> {t('addMcp.launchOnVps')}
                </button>
              </div>
            </form>
          )}

          {tab === 'json' && (
            <form onSubmit={handleSubmitJson} className="space-y-3">
              <p className="text-[11px] text-zinc-500">
                {t('addMcp.jsonHintPrefix')}<code className="font-mono">mcpServers</code>{t('addMcp.jsonHintSuffix')}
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
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium cursor-pointer"
                >
                  {t('addMcp.import')}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
