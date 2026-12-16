import React, { useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import type { ServerNode } from '../types';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';

interface AddServerModalProps {
  publicUrl?: string;
  onServerCreated: (srv: ServerNode) => void;
  onServerUpdated: (srv: ServerNode) => void;
  onConfigureWithBot: (hostName: string, hostAddr: string) => void;
  onClose: () => void;
}

type Mode = 'ssh' | 'reverse';

export const AddServerModal: React.FC<AddServerModalProps> = ({
  publicUrl = '',
  onServerCreated,
  onServerUpdated,
  onConfigureWithBot,
  onClose,
}) => {
  const { t } = useI18n();
  const [mode, setMode] = useState<Mode>('ssh');

  // SSH 3-step wizard state (backed by real /api/servers/ssh/prepare + /verify)
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [alias, setAlias] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('22');
  const [user, setUser] = useState('root');
  const [preparing, setPreparing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [sshError, setSshError] = useState<string | null>(null);
  const [preparedServer, setPreparedServer] = useState<ServerNode | null>(null);
  const [sshInstallCmd, setSshInstallCmd] = useState('');
  const [verifyDetail, setVerifyDetail] = useState('');
  const [copiedCmd, setCopiedCmd] = useState(false);

  // Reverse connect (Windows / NAT) state (backed by /api/servers/reverse)
  const [revStep, setRevStep] = useState<1 | 2>(1);
  const [revAlias, setRevAlias] = useState('');
  const [revOs, setRevOs] = useState<'win' | 'unix'>('win');
  const [revCreating, setRevCreating] = useState(false);
  const [revToken, setRevToken] = useState('');
  const [revError, setRevError] = useState<string | null>(null);

  const originBase = (
    publicUrl || (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:8000')
  ).replace(/\/+$/, '');

  const reverseCmd =
    revOs === 'win'
      ? `irm "${originBase}/connect/win?token=${revToken}" | iex`
      : `curl -sSL "${originBase}/connect/sh?token=${revToken}" | sh`;

  const copyText = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 1400);
  };

  const handleSshStep1 = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!alias.trim() || !host.trim() || preparing) return;
    setSshError(null);
    setPreparing(true);
    try {
      const res = await api.prepareSshServer({
        name: alias.trim(),
        host: host.trim(),
        port: Number(port) || 22,
        user: user.trim() || 'root',
      });
      setPreparedServer(res.server);
      setSshInstallCmd(res.installCommand);
      onServerCreated(res.server);
      setStep(2);
    } catch (err) {
      setSshError(err instanceof Error ? err.message : t('addServer.errKeygen'));
    } finally {
      setPreparing(false);
    }
  };

  const handleVerifySsh = async () => {
    if (!preparedServer || checking) return;
    setSshError(null);
    setChecking(true);
    try {
      const res = await api.verifySshServer(preparedServer.id);
      onServerUpdated(res.server);
      if (res.ok) {
        setVerifyDetail(res.detail || 'ed25519 handshake OK');
        setStep(3);
      } else {
        setSshError(res.detail || t('addServer.errSshConnect'));
      }
    } catch (err) {
      setSshError(err instanceof Error ? err.message : t('addServer.errSshVerify'));
    } finally {
      setChecking(false);
    }
  };

  const handleRevStep1 = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!revAlias.trim() || revCreating) return;
    setRevError(null);
    setRevCreating(true);
    try {
      const res = await api.createReverseServer({
        name: revAlias.trim(),
        os: revOs,
      });
      setRevToken(res.token);
      onServerCreated(res.server);
      setRevStep(2);
    } catch (err) {
      setRevError(err instanceof Error ? err.message : t('addServer.errReverse'));
    } finally {
      setRevCreating(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-zinc-900/25 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl bg-white border border-zinc-200 shadow-2xl overflow-hidden text-xs"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-zinc-200/70 flex items-center justify-between">
          <span className="text-sm font-semibold text-zinc-900">{t('addServer.title')}</span>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-zinc-100 text-zinc-400 hover:text-zinc-900 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Switcher (only before completion) */}
        {step === 1 && revStep === 1 && (
          <div className="px-5 pt-4">
            <div className="grid grid-cols-2 p-1 rounded-xl bg-zinc-100 text-xs">
              <button
                type="button"
                onClick={() => setMode('ssh')}
                className={`py-1.5 rounded-lg font-medium transition-colors cursor-pointer ${
                  mode === 'ssh'
                    ? 'bg-white text-zinc-900 shadow-xs'
                    : 'text-zinc-500 hover:text-zinc-800'
                }`}
              >
                {t('addServer.tabSsh')}
              </button>
              <button
                type="button"
                onClick={() => setMode('reverse')}
                className={`py-1.5 rounded-lg font-medium transition-colors cursor-pointer ${
                  mode === 'reverse'
                    ? 'bg-white text-zinc-900 shadow-xs'
                    : 'text-zinc-500 hover:text-zinc-800'
                }`}
              >
                {t('addServer.tabReverse')}
              </button>
            </div>
          </div>
        )}

        {/* SSH WIZARD */}
        {mode === 'ssh' && (
          <div className="p-5 space-y-4">
            {/* Step indicator */}
            <div className="flex items-center gap-2 text-[11px] text-zinc-400">
              <span className={step === 1 ? 'text-zinc-900 font-medium' : 'text-emerald-600'}>
                {t('addServer.step1')}
              </span>
              <span>/</span>
              <span
                className={
                  step === 2
                    ? 'text-zinc-900 font-medium'
                    : step > 2
                    ? 'text-emerald-600'
                    : ''
                }
              >
                {t('addServer.step2')}
              </span>
              <span>/</span>
              <span className={step === 3 ? 'text-zinc-900 font-medium' : ''}>
                {t('addServer.step3')}
              </span>
            </div>

            {sshError && (
              <div className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-[11.5px] text-red-700 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="break-words">{sshError}</span>
              </div>
            )}

            {step === 1 && (
              <form onSubmit={handleSshStep1} className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-zinc-500 mb-1">{t('addServer.alias')}</label>
                    <input
                      value={alias}
                      onChange={(e) => setAlias(e.target.value)}
                      placeholder="prod-eu-2"
                      className="w-full px-2.5 py-2 rounded-lg border border-zinc-200 focus:outline-none focus:border-zinc-400"
                      required
                      autoFocus
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-500 mb-1">IP / Host</label>
                    <input
                      value={host}
                      onChange={(e) => setHost(e.target.value)}
                      placeholder="185.214.xx.50"
                      className="w-full px-2.5 py-2 rounded-lg border border-zinc-200 font-mono focus:outline-none focus:border-zinc-400"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-500 mb-1">{t('addServer.port')}</label>
                    <input
                      value={port}
                      onChange={(e) => setPort(e.target.value)}
                      placeholder="22"
                      className="w-full px-2.5 py-2 rounded-lg border border-zinc-200 font-mono focus:outline-none focus:border-zinc-400"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-500 mb-1">{t('addServer.login')}</label>
                    <input
                      value={user}
                      onChange={(e) => setUser(e.target.value)}
                      placeholder="root"
                      className="w-full px-2.5 py-2 rounded-lg border border-zinc-200 font-mono focus:outline-none focus:border-zinc-400"
                      required
                    />
                  </div>
                </div>

                <div className="pt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-3 py-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 cursor-pointer"
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={preparing}
                    className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 disabled:opacity-60 text-white font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    {preparing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {preparing ? t('addServer.generating') : t('addServer.generateKey')}
                  </button>
                </div>
              </form>
            )}

            {step === 2 && (
              <div className="space-y-3.5">
                <div className="text-zinc-600 leading-relaxed">
                  {t('addServer.keyCreatedPrefix')}
                  <span className="font-mono text-zinc-900">ed25519</span>
                  {t('addServer.keyCreatedMid')}
                  <span className="font-mono text-zinc-900">
                    {user}@{host}:{port}
                  </span>
                  :
                </div>

                <div className="rounded-xl border border-zinc-200 bg-zinc-950 text-zinc-100 p-3 font-mono text-[11px] leading-relaxed break-all relative">
                  <div className="pr-8">{sshInstallCmd}</div>
                  <button
                    type="button"
                    onClick={() => copyText(sshInstallCmd)}
                    title={t('addServer.copyCommand')}
                    className="absolute top-2.5 right-2.5 p-1.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                  >
                    {copiedCmd ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>

                <div className="pt-1 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-3 py-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 cursor-pointer"
                  >
                    {t('addServer.closeCheckLater')}
                  </button>
                  <button
                    type="button"
                    disabled={checking}
                    onClick={handleVerifySsh}
                    className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 disabled:opacity-60 text-white font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    {checking && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {checking ? t('addServer.checkingSsh') : t('addServer.verifyConnection')}
                  </button>
                </div>
              </div>
            )}

            {step === 3 && (
              <div className="space-y-4 py-1">
                <div className="flex items-start gap-3">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <div className="text-sm font-semibold text-zinc-900">
                      {t('addServer.connectedTitle', { alias })}
                    </div>
                    <div className="font-mono text-[11px] text-zinc-500">
                      {t('addServer.connectedSub', { user, host, port, detail: verifyDetail })}
                    </div>
                  </div>
                </div>

                <div className="pt-2 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onConfigureWithBot(alias.trim(), `${user}@${host}:${port}`);
                      onClose();
                    }}
                    className="px-3.5 py-1.5 rounded-lg border border-zinc-200 hover:bg-zinc-50 text-zinc-800 font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                    {t('addServer.configureWithBot')}
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium cursor-pointer"
                  >
                    {t('common.done')}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* REVERSE CONNECT WIZARD (Windows / NAT) */}
        {mode === 'reverse' && (
          <div className="p-5 space-y-4">
            {revError && (
              <div className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-[11.5px] text-red-700 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="break-words">{revError}</span>
              </div>
            )}

            {revStep === 1 ? (
              <form onSubmit={handleRevStep1} className="space-y-3.5">
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">
                    {t('addServer.machineAlias')}
                  </label>
                  <input
                    value={revAlias}
                    onChange={(e) => setRevAlias(e.target.value)}
                    placeholder="home-pc-win"
                    className="w-full px-2.5 py-2 rounded-lg border border-zinc-200 focus:outline-none focus:border-zinc-400"
                    required
                    autoFocus
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1.5">{t('addServer.platform')}</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setRevOs('win')}
                      className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                        revOs === 'win'
                          ? 'border-zinc-900 bg-zinc-900 text-white'
                          : 'border-zinc-200 hover:bg-zinc-50 text-zinc-700'
                      }`}
                    >
                      <div className="font-medium">Windows</div>
                      <div
                        className={`text-[10.5px] font-mono mt-0.5 ${
                          revOs === 'win' ? 'text-zinc-300' : 'text-zinc-400'
                        }`}
                      >
                        PowerShell (pwsh)
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRevOs('unix')}
                      className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                        revOs === 'unix'
                          ? 'border-zinc-900 bg-zinc-900 text-white'
                          : 'border-zinc-200 hover:bg-zinc-50 text-zinc-700'
                      }`}
                    >
                      <div className="font-medium">Linux / macOS</div>
                      <div
                        className={`text-[10.5px] font-mono mt-0.5 ${
                          revOs === 'unix' ? 'text-zinc-300' : 'text-zinc-400'
                        }`}
                      >
                        bash / zsh
                      </div>
                    </button>
                  </div>
                </div>

                <div className="pt-1 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-3 py-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 cursor-pointer"
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={revCreating}
                    className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 disabled:opacity-60 text-white font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    {revCreating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {revCreating ? t('addServer.creating') : t('addServer.getToken')}
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-3.5">
                <div className="text-zinc-600 leading-relaxed">
                  {t('addServer.reverseSavedPrefix')}
                  <span className="font-mono text-zinc-900">{revAlias}</span>
                  {t('addServer.reverseSavedMid')}
                </div>

                <div className="rounded-xl border border-zinc-200 bg-zinc-950 text-zinc-100 p-3 font-mono text-[11px] leading-relaxed break-all relative">
                  <div className="pr-8">{reverseCmd}</div>
                  <button
                    type="button"
                    onClick={() => copyText(reverseCmd)}
                    title={t('addServer.copyCommand')}
                    className="absolute top-2.5 right-2.5 p-1.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                  >
                    {copiedCmd ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>

                <div className="flex items-center justify-between pt-1">
                  <span className="flex items-center gap-1.5 text-zinc-400">
                    <Terminal className="w-3.5 h-3.5" />
                    {t('addServer.tokenSavedOffline')}
                  </span>

                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium cursor-pointer"
                  >
                    {t('common.done')}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
