import React, { useMemo, useState } from 'react';
import { Check, CheckCircle2, Copy, Loader2, Sparkles, Terminal, X } from 'lucide-react';
import type { ServerNode } from '../types';

interface AddServerModalProps {
  onAdd: (srv: Omit<ServerNode, 'id' | 'status' | 'cpu' | 'ram' | 'disk'>) => void;
  onConfigureWithBot: (hostName: string, hostAddr: string) => void;
  onClose: () => void;
}

type Mode = 'ssh' | 'reverse';

function randomToken(len: number) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < len; i++) {
    out += chars[(i * 17 + Date.now() + Math.floor(Math.random() * 1000)) % chars.length];
  }
  return out;
}

export const AddServerModal: React.FC<AddServerModalProps> = ({
  onAdd,
  onConfigureWithBot,
  onClose,
}) => {
  const [mode, setMode] = useState<Mode>('ssh');

  // SSH 3-step wizard state
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [alias, setAlias] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('22');
  const [user, setUser] = useState('root');
  const [checking, setChecking] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);

  // Reverse connect (Windows / NAT) state
  const [revStep, setRevStep] = useState<1 | 2>(1);
  const [revAlias, setRevAlias] = useState('');
  const [revOs, setRevOs] = useState<'win' | 'unix'>('win');
  const [revConnected, setRevConnected] = useState(false);

  const generatedPubKey = useMemo(
    () => `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${randomToken(38)} vpbot@${alias.trim() || 'host'}`,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [step === 2]
  );

  const revToken = useMemo(
    () => `vpb_${randomToken(24)}`,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [revStep === 2]
  );

  const sshInstallCmd = `mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo "${generatedPubKey}" >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`;

  const reverseCmd =
    revOs === 'win'
      ? `irm "https://vpbot.dev/connect/win?token=${revToken}" | iex`
      : `curl -sSL "https://vpbot.dev/connect/sh?token=${revToken}" | sh`;

  const copyText = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 1400);
  };

  const handleSshStep1 = (e: React.FormEvent) => {
    e.preventDefault();
    if (!alias.trim() || !host.trim()) return;
    setStep(2);
  };

  const handleVerifySsh = () => {
    setChecking(true);
    setTimeout(() => {
      setChecking(false);
      onAdd({
        name: alias.trim(),
        host: host.trim(),
        port: Number(port) || 22,
        user: user.trim() || 'root',
        connectionType: 'ssh',
        shell: 'bash',
        telemetryConfigured: false,
        specs: 'SSH ed25519 · ключ в базе',
        tags: ['ssh'],
      });
      setStep(3);
    }, 700);
  };

  const handleRevStep1 = (e: React.FormEvent) => {
    e.preventDefault();
    if (!revAlias.trim()) return;
    setRevStep(2);
  };

  const handleSimulateRevConnect = () => {
    setRevConnected(true);
    onAdd({
      name: revAlias.trim(),
      host: 'reverse-wss (NAT)',
      user: revOs === 'win' ? 'desktop' : 'user',
      connectionType: 'reverse',
      shell: revOs === 'win' ? 'pwsh' : 'bash',
      telemetryConfigured: false,
      specs: revOs === 'win' ? 'Windows · PowerShell (временный)' : 'Linux/macOS · reverse (временный)',
      tags: ['reverse', revOs === 'win' ? 'pwsh' : 'sh'],
    });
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
          <span className="text-sm font-semibold text-zinc-900">Добавить хост</span>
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
                SSH (сервер)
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
                Обратный коннект (ПК / NAT)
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
                1. Параметры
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
                2. Ключ и проверка
              </span>
              <span>/</span>
              <span className={step === 3 ? 'text-zinc-900 font-medium' : ''}>
                3. Готово
              </span>
            </div>

            {step === 1 && (
              <form onSubmit={handleSshStep1} className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-zinc-500 mb-1">Имя (alias)</label>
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
                    <label className="block text-[11px] text-zinc-500 mb-1">Порт</label>
                    <input
                      value={port}
                      onChange={(e) => setPort(e.target.value)}
                      placeholder="22"
                      className="w-full px-2.5 py-2 rounded-lg border border-zinc-200 font-mono focus:outline-none focus:border-zinc-400"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-500 mb-1">Логин</label>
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
                    Отмена
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium cursor-pointer"
                  >
                    Сгенерировать ключ →
                  </button>
                </div>
              </form>
            )}

            {step === 2 && (
              <div className="space-y-3.5">
                <div className="text-zinc-600 leading-relaxed">
                  Приватный ключ <span className="font-mono text-zinc-900">ed25519</span> создан и
                  сохранён в базе. Выполни эту команду на{' '}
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
                    title="Копировать команду"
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
                    onClick={() => setStep(1)}
                    className="px-3 py-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 cursor-pointer"
                  >
                    ← Назад
                  </button>
                  <button
                    type="button"
                    disabled={checking}
                    onClick={handleVerifySsh}
                    className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 disabled:opacity-60 text-white font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    {checking && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {checking ? 'Проверяю SSH…' : 'Проверить подключение'}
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
                      Успех! Хост «{alias}» подключён
                    </div>
                    <div className="font-mono text-[11px] text-zinc-500">
                      {user}@{host}:{port} · ed25519 handshake OK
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
                    Донастроить для ботов
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium cursor-pointer"
                  >
                    Готово
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* REVERSE CONNECT WIZARD (Windows / NAT) */}
        {mode === 'reverse' && (
          <div className="p-5 space-y-4">
            {revStep === 1 ? (
              <form onSubmit={handleRevStep1} className="space-y-3.5">
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">
                    Имя машины (alias)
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
                  <label className="block text-[11px] text-zinc-500 mb-1.5">Платформа</label>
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
                    Отмена
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium cursor-pointer"
                  >
                    Получить команду →
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-3.5">
                <div className="text-zinc-600 leading-relaxed">
                  Выполни на <span className="font-mono text-zinc-900">{revAlias}</span> — машина
                  подключится к VPS по обратному каналу. Закроешь терминал — доступ исчезнет.
                </div>

                <div className="rounded-xl border border-zinc-200 bg-zinc-950 text-zinc-100 p-3 font-mono text-[11px] leading-relaxed break-all relative">
                  <div className="pr-8">{reverseCmd}</div>
                  <button
                    type="button"
                    onClick={() => copyText(reverseCmd)}
                    title="Копировать команду"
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
                  {revConnected ? (
                    <span className="flex items-center gap-1.5 text-emerald-600 font-medium">
                      <CheckCircle2 className="w-4 h-4" />
                      Подключено ({revOs === 'win' ? 'pwsh' : 'sh'})
                    </span>
                  ) : (
                    <span className="flex items-center gap-1.5 text-zinc-400">
                      <Terminal className="w-3.5 h-3.5" />
                      Ожидание обратного коннекта…
                    </span>
                  )}

                  <div className="flex items-center gap-2">
                    {!revConnected ? (
                      <button
                        type="button"
                        onClick={handleSimulateRevConnect}
                        className="px-3.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium cursor-pointer"
                      >
                        Симулировать коннект
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={onClose}
                        className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium cursor-pointer"
                      >
                        Готово
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
