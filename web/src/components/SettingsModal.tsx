import React, { useEffect, useRef, useState } from 'react';
import { Camera, Lock, Pencil, Plus, RefreshCw, Sparkles, Trash2, X } from 'lucide-react';
import type {
  FormulaCopyMode,
  ProviderConfig,
  ProviderReasoningConfig,
  ReasoningLevel,
  ServerNode,
  UserProfile,
  VaultSecret,
} from '../types';
import { UsagePanel } from './UsagePanel';
import { AddServerModal } from './AddServerModal';
import { Select } from './Select';
import { api } from '../lib/api';
import { SUPPORTED_LOCALES, useI18n } from '../lib/i18n';

type SettingsTab = 'profile' | 'general' | 'providers' | 'vault' | 'servers' | 'usage';

interface SettingsModalProps {
  userProfile: UserProfile;
  servers: ServerNode[];
  providers: ProviderConfig[];
  vault: VaultSecret[];
  enabledModels: string[];
  formulaCopyMode: FormulaCopyMode;
  theme: 'light' | 'dark' | 'system';
  onChangeTheme: (t: 'light' | 'dark' | 'system') => void;
  guardModel: string;
  guardMode: 'auto' | 'strict' | 'off';
  reviewerModel: string;
  summarizerModel: string;
  contextWindowTokens: number;
  compactThresholdTokens: number;
  searchProvider: 'duckduckgo' | 'tavily' | 'brave' | 'serper' | 'searxng';
  searchApiKeyMasked: string;
  searchBaseUrl: string;
  onChangeSearchProvider: (p: 'duckduckgo' | 'tavily' | 'brave' | 'serper' | 'searxng') => void;
  onSaveSearchConfig: (apiKey: string | undefined, baseUrl: string) => void;
  asrProvider: 'groq' | 'openai' | 'custom' | 'off';
  asrModel: string;
  asrApiKeyMasked: string;
  asrBaseUrl: string;
  publicUrl: string;
  timezone: string;
  onSaveDomainAndTimezone: (publicUrl: string, timezone: string) => void;
  onChangeAsrProvider: (p: 'groq' | 'openai' | 'custom' | 'off') => void;
  onChangeAsrModel: (m: string) => void;
  onSaveAsrConfig: (apiKey: string | undefined, baseUrl: string, model: string) => void;
  onChangeUserProfile: (profile: UserProfile) => void;
  onChangeFormulaCopyMode: (mode: FormulaCopyMode) => void;
  onChangeGuardModel: (m: string) => void;
  onChangeGuardMode: (mode: 'auto' | 'strict' | 'off') => void;
  onChangeReviewerModel: (m: string) => void;
  onChangeSummarizerModel: (m: string) => void;
  onChangeContextWindowTokens: (n: number) => void;
  onChangeCompactThresholdTokens: (n: number) => void;
  onAddProvider: (name: string, baseUrl: string, apiKey: string) => void;
  onUpdateProvider: (
    providerId: string,
    patch: { name?: string; baseUrl?: string; apiKey?: string }
  ) => void;
  onRemoveProvider: (providerId: string) => void;
  onToggleProviderModel: (providerId: string, modelId: string) => void;
  onAddProviderModel: (providerId: string, modelId: string) => void;
  onRemoveProviderModel: (providerId: string, modelId: string) => void;
  onRefreshProviderModels: (providerId: string) => Promise<{
    models: { id: string; enabled: boolean }[];
    live: boolean;
    count: number;
    added?: number;
    removed?: number;
    latencyMs?: number;
    error?: string | null;
  }>;
  onUpdateProviderReasoning: (
    providerId: string,
    config: ProviderReasoningConfig
  ) => void;
  onAddVaultSecret: (
    secret: Omit<VaultSecret, 'id' | 'updatedAt'> & { payload: Record<string, string> }
  ) => void;
  onRemoveVaultSecret: (id: string) => void;
  onServerCreated: (srv: ServerNode) => void;
  onServerUpdated: (srv: ServerNode) => void;
  onRemoveServer: (id: string) => void;
  onConfigureServerWithBot: (hostName: string, hostAddr: string) => void;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  userProfile,
  servers,
  providers,
  vault,
  enabledModels,
  formulaCopyMode,
  theme,
  onChangeTheme,
  guardModel,
  guardMode,
  reviewerModel,
  summarizerModel,
  contextWindowTokens,
  compactThresholdTokens,
  searchProvider,
  searchApiKeyMasked,
  searchBaseUrl,
  onChangeSearchProvider,
  onSaveSearchConfig,
  asrProvider,
  asrModel,
  asrApiKeyMasked,
  asrBaseUrl,
  publicUrl,
  timezone,
  onSaveDomainAndTimezone,
  onChangeAsrProvider,
  onChangeAsrModel,
  onSaveAsrConfig,
  onChangeUserProfile,
  onChangeFormulaCopyMode,
  onChangeGuardModel,
  onChangeGuardMode,
  onChangeReviewerModel,
  onChangeSummarizerModel,
  onChangeContextWindowTokens,
  onChangeCompactThresholdTokens,
  onAddProvider,
  onUpdateProvider,
  onRemoveProvider,
  onToggleProviderModel,
  onAddProviderModel,
  onRemoveProviderModel,
  onRefreshProviderModels,
  onUpdateProviderReasoning,
  onAddVaultSecret,
  onRemoveVaultSecret,
  onServerCreated,
  onServerUpdated,
  onRemoveServer,
  onConfigureServerWithBot,
  onClose,
}) => {
  const { locale, setLocale, t } = useI18n();
  const [tab, setTab] = useState<SettingsTab>('profile');

  // Vault add form
  const [showAddSecret, setShowAddSecret] = useState(false);
  const [secRef, setSecRef] = useState('');
  const [secKind, setSecKind] = useState<VaultSecret['kind']>('login');
  const [secDomains, setSecDomains] = useState('');
  const [secLogin, setSecLogin] = useState('');
  const [secSecretValue, setSecSecretValue] = useState('');

  // Add OpenAI-compatible provider state
  const [showAddProv, setShowAddProv] = useState(false);
  const [searchKeyDraft, setSearchKeyDraft] = useState('');
  const [searchUrlDraft, setSearchUrlDraft] = useState(searchBaseUrl);
  const [searchSavedToast, setSearchSavedToast] = useState(false);
  const [asrKeyDraft, setAsrKeyDraft] = useState('');
  const [asrUrlDraft, setAsrUrlDraft] = useState(asrBaseUrl);
  const [asrModelDraft, setAsrModelDraft] = useState(asrModel);
  const [asrSavedToast, setAsrSavedToast] = useState(false);
  const [asrModels, setAsrModels] = useState<string[]>([]);
  const [asrModelsLive, setAsrModelsLive] = useState(false);
  const [asrLoading, setAsrLoading] = useState(false);
  const [publicUrlDraft, setPublicUrlDraft] = useState(publicUrl);
  const [timezoneDraft, setTimezoneDraft] = useState(timezone);
  const [domainSavedToast, setDomainSavedToast] = useState(false);
  const [editProvName, setEditProvName] = useState('');
  const [editProvUrl, setEditProvUrl] = useState('');
  const [editProvKey, setEditProvKey] = useState('');
  const [editProvSaved, setEditProvSaved] = useState(false);

  const loadLiveAsrModels = (prov = asrProvider, key?: string, url?: string) => {
    if (prov === 'off') return;
    setAsrLoading(true);
    api
      .fetchAsrModels({
        provider: prov,
        apiKey: key,
        baseUrl: url ?? asrUrlDraft,
      })
      .then((res) => {
        setAsrModels(res.models || []);
        setAsrModelsLive(Boolean(res.live));
      })
      .catch(() => {})
      .finally(() => setAsrLoading(false));
  };

  useEffect(() => {
    if (tab === 'general' && asrProvider !== 'off') {
      loadLiveAsrModels(asrProvider);
    }
  }, [tab, asrProvider]);
  const [provName, setProvName] = useState('');
  const [provUrl, setProvUrl] = useState('');
  const [provKey, setProvKey] = useState('');

  // Edit models per provider
  const [editingProvId, setEditingProvId] = useState<string | null>(null);
  const [newModelInput, setNewModelInput] = useState('');
  const [refreshingProvIds, setRefreshingProvIds] = useState<Record<string, boolean>>({});
  const [refreshStatusByProv, setRefreshStatusByProv] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});
  const refreshTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  useEffect(() => {
    const timers = refreshTimersRef.current;
    return () => {
      Object.values(timers).forEach((t) => clearTimeout(t));
    };
  }, []);

  const handleRefreshProvider = async (providerId: string) => {
    if (refreshingProvIds[providerId]) return;
    if (refreshTimersRef.current[providerId]) {
      clearTimeout(refreshTimersRef.current[providerId]);
      delete refreshTimersRef.current[providerId];
    }
    setRefreshingProvIds((prev) => ({ ...prev, [providerId]: true }));
    setRefreshStatusByProv((prev) => {
      const next = { ...prev };
      delete next[providerId];
      return next;
    });
    try {
      const res = await onRefreshProviderModels(providerId);
      if (res.live) {
        const added = res.added ?? 0;
        const removed = res.removed ?? 0;
        const diffParts: string[] = [];
        if (added > 0) diffParts.push(`+${added}`);
        if (removed > 0) diffParts.push(`-${removed}`);
        const text =
          diffParts.length > 0
            ? t('settings.refreshUpdated', { diff: diffParts.join(', '), count: res.count })
            : t('settings.refreshUnchanged', { count: res.count });
        setRefreshStatusByProv((prev) => ({ ...prev, [providerId]: { ok: true, text } }));
        refreshTimersRef.current[providerId] = setTimeout(() => {
          setRefreshStatusByProv((prev) => {
            const next = { ...prev };
            delete next[providerId];
            return next;
          });
          delete refreshTimersRef.current[providerId];
        }, 5000);
      } else {
        setRefreshStatusByProv((prev) => ({
          ...prev,
          [providerId]: {
            ok: false,
            text: res.error || t('settings.refreshErrorFallback'),
          },
        }));
      }
    } finally {
      setRefreshingProvIds((prev) => ({ ...prev, [providerId]: false }));
    }
  };

  // Servers & General
  const [showAddServerModal, setShowAddServerModal] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  const handleAvatarFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onChangeUserProfile({ ...userProfile, avatarUrl: reader.result });
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const nav: { id: SettingsTab; label: string }[] = [
    { id: 'profile', label: t('settings.tabProfile') },
    { id: 'general', label: t('settings.tabGeneral') },
    { id: 'providers', label: t('settings.tabProviders') },
    { id: 'vault', label: t('settings.tabVault') },
    { id: 'servers', label: t('settings.tabServers') },
    { id: 'usage', label: t('settings.tabUsage') },
  ];

  const handleCreateSecret = (e: React.FormEvent) => {
    e.preventDefault();
    if (!secRef.trim() || !secSecretValue.trim()) return;
    const domains = secDomains
      .split(',')
      .map((d) => d.trim())
      .filter(Boolean);
    const keyField = secRef.trim().toUpperCase();
    const fields =
      secKind === 'login'
        ? ['login', 'password']
        : secKind === 'ssh_key'
        ? ['private_key']
        : [keyField];
    const payload: Record<string, string> =
      secKind === 'login'
        ? { login: secLogin.trim(), password: secSecretValue }
        : secKind === 'ssh_key'
        ? { private_key: secSecretValue }
        : { [keyField]: secSecretValue };
    onAddVaultSecret({
      ref: secRef.trim(),
      kind: secKind,
      domains: domains.length > 0 ? domains : ['any'],
      fields,
      payload,
    });
    setSecRef('');
    setSecDomains('');
    setSecLogin('');
    setSecSecretValue('');
    setShowAddSecret(false);
  };

  const handleCreateProvider = (e: React.FormEvent) => {
    e.preventDefault();
    if (!provName.trim() || !provUrl.trim()) return;
    onAddProvider(provName.trim(), provUrl.trim(), provKey.trim());
    setProvName('');
    setProvUrl('');
    setProvKey('');
    setShowAddProv(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-zinc-900/25 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl h-[620px] max-h-[90vh] rounded-2xl bg-white border border-zinc-200 shadow-2xl flex overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left Vertical Nav */}
        <div className="w-44 bg-[#FBFBFB] border-r border-zinc-200/70 p-3 flex flex-col justify-between shrink-0">
          <div className="space-y-0.5">
            <div className="px-2.5 py-2 text-xs font-semibold text-zinc-900">
              {t('common.settings')}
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
            vpbot · self-hosted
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
            {/* PROFILE */}
            {tab === 'profile' && (
              <div className="space-y-5">
                <div className="flex items-center gap-4">
                  <div className="relative shrink-0">
                    <button
                      type="button"
                      onClick={() => avatarInputRef.current?.click()}
                      title={t('settings.uploadAvatar')}
                      className="group relative w-14 h-14 rounded-full bg-zinc-900 text-white text-lg font-semibold flex items-center justify-center overflow-hidden cursor-pointer"
                    >
                      {userProfile.avatarUrl ? (
                        <img
                          src={userProfile.avatarUrl}
                          alt={userProfile.name}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span>{(userProfile.name.trim()[0] ?? 'U').toUpperCase()}</span>
                      )}
                      <span className="absolute inset-0 bg-zinc-950/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                        <Camera className="w-4 h-4 text-white" />
                      </span>
                    </button>
                    <input
                      ref={avatarInputRef}
                      type="file"
                      accept="image/*"
                      onChange={handleAvatarFile}
                      className="hidden"
                    />
                  </div>

                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="font-medium text-zinc-900 block">{t('settings.name')}</label>
                      <div className="flex items-center gap-2 text-[11px]">
                        <button
                          type="button"
                          onClick={() => avatarInputRef.current?.click()}
                          className="text-zinc-500 hover:text-zinc-900 cursor-pointer"
                        >
                          {t('settings.changePhoto')}
                        </button>
                        {userProfile.avatarUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              onChangeUserProfile({ ...userProfile, avatarUrl: undefined })
                            }
                            className="text-zinc-400 hover:text-red-600 cursor-pointer"
                          >
                            {t('chat.remove')}
                          </button>
                        )}
                      </div>
                    </div>
                    <input
                      value={userProfile.name}
                      onChange={(e) =>
                        onChangeUserProfile({ ...userProfile, name: e.target.value })
                      }
                      placeholder={t('settings.namePlaceholder')}
                      className="w-full px-3 py-2 rounded-lg border border-zinc-200 bg-white focus:outline-none focus:border-zinc-400"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="font-medium text-zinc-900">
                      {t('settings.aboutMe')} <span className="font-mono text-[11px] text-zinc-400 font-normal">USER.md</span>
                    </label>
                    <label className="flex items-center gap-1.5 text-[11px] text-zinc-500 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={userProfile.allowAgentsToEditAbout}
                        onChange={(e) =>
                          onChangeUserProfile({
                            ...userProfile,
                            allowAgentsToEditAbout: e.target.checked,
                          })
                        }
                        className="accent-zinc-900 w-3.5 h-3.5 cursor-pointer"
                      />
                      <span>{t('settings.agentsCanEdit')}</span>
                    </label>
                  </div>
                  <textarea
                    value={userProfile.about}
                    onChange={(e) =>
                      onChangeUserProfile({ ...userProfile, about: e.target.value })
                    }
                    rows={5}
                    className="w-full px-3 py-2.5 rounded-xl border border-zinc-200 bg-[#FAFAFA] focus:bg-white font-mono text-[11.5px] leading-relaxed focus:outline-none focus:border-zinc-400 resize-y"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="font-medium text-zinc-900 block">
                    {t('settings.botRules')} <span className="font-mono text-[11px] text-zinc-400 font-normal">RULES.md</span>
                  </label>
                  <textarea
                    value={userProfile.globalRules}
                    onChange={(e) =>
                      onChangeUserProfile({
                        ...userProfile,
                        globalRules: e.target.value,
                      })
                    }
                    rows={6}
                    className="w-full px-3 py-2.5 rounded-xl border border-zinc-200 bg-[#FAFAFA] focus:bg-white font-mono text-[11.5px] leading-relaxed focus:outline-none focus:border-zinc-400 resize-y"
                  />
                </div>
              </div>
            )}

            {/* GENERAL */}
            {tab === 'general' && (
              <div className="space-y-5">
                <div className="space-y-3 pb-4 border-b border-zinc-200/70">
                  <div className="space-y-1.5">
                    <label className="font-medium text-zinc-900 block">{t('settings.appearance')}</label>
                    <div className="grid grid-cols-3 gap-1.5 bg-zinc-100 p-1 rounded-xl">
                      {(
                        [
                          ['light', t('common.themeLight')],
                          ['dark', t('common.themeDark')],
                          ['system', t('common.themeSystem')],
                        ] as const
                      ).map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => onChangeTheme(id)}
                          className={`py-1.5 rounded-lg text-xs transition-colors cursor-pointer ${
                            theme === id
                              ? 'bg-white text-zinc-900 font-medium shadow-2xs'
                              : 'text-zinc-500 hover:text-zinc-900'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="font-medium text-zinc-900 block">{t('common.language')}</label>
                    <div className="grid grid-cols-2 gap-1.5 bg-zinc-100 p-1 rounded-xl">
                      {SUPPORTED_LOCALES.map((loc) => (
                        <button
                          key={loc.id}
                          type="button"
                          onClick={() => setLocale(loc.id)}
                          className={`py-1.5 rounded-lg text-xs transition-colors cursor-pointer ${
                            locale === loc.id
                              ? 'bg-white text-zinc-900 font-medium shadow-2xs'
                              : 'text-zinc-500 hover:text-zinc-900'
                          }`}
                        >
                          {loc.nativeLabel}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="font-medium text-zinc-900 block">
                    {t('settings.formulaCopyTitle')}
                  </label>
                  <p className="text-[11px] text-zinc-500">
                    {t('settings.formulaCopyDesc')}
                  </p>
                  <Select
                    value={formulaCopyMode}
                    options={[
                      { value: 'dual', label: t('settings.formulaDual') },
                      { value: 'latex-delimited', label: t('settings.formulaLatexDelimited') },
                      { value: 'latex-raw', label: t('settings.formulaLatexRaw') },
                      { value: 'mathml', label: t('settings.formulaMathml') },
                    ]}
                    onChange={(v) => onChangeFormulaCopyMode(v as FormulaCopyMode)}
                    className="w-full py-2"
                  />
                </div>

                <div className="space-y-2.5 pt-3 border-t border-zinc-200/70">
                  <div>
                    <label className="font-medium text-zinc-900 block">
                      {t('settings.contextCompactionTitle')} (<span className="font-mono">/compact</span>)
                    </label>
                    <p className="text-[11px] text-zinc-500">
                      {t('settings.contextCompactionDesc')}
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-zinc-500 block">{t('settings.contextWindowTokens')}</label>
                      <input
                        type="number"
                        step={10000}
                        min={16000}
                        value={contextWindowTokens}
                        onChange={(e) =>
                          onChangeContextWindowTokens(Number(e.target.value) || 500000)
                        }
                        className="w-full px-3 py-2 rounded-lg border border-zinc-200 font-mono focus:outline-none focus:border-zinc-400"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-zinc-500 block">{t('settings.compactThresholdTokens')}</label>
                      <input
                        type="number"
                        step={10000}
                        min={8000}
                        value={compactThresholdTokens}
                        onChange={(e) =>
                          onChangeCompactThresholdTokens(Number(e.target.value) || 400000)
                        }
                        className="w-full px-3 py-2 rounded-lg border border-zinc-200 font-mono focus:outline-none focus:border-zinc-400"
                      />
                    </div>
                  </div>
                </div>

                {/* Public Domain & Cron Timezone */}
                <div className="pt-4 border-t border-zinc-200/70 space-y-3">
                  <div>
                    <label className="font-medium text-zinc-900 block">
                      {t('settings.domainAndSchedule')}
                    </label>
                    <p className="text-[11px] text-zinc-500">
                      {t('settings.domainAndScheduleDescPre')}<span className="font-mono">/hooks/&lt;slug&gt;</span>{t('settings.domainAndScheduleDescPost')}
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-zinc-500 block">{t('settings.publicUrl')}</label>
                      <input
                        value={publicUrlDraft}
                        onChange={(e) => setPublicUrlDraft(e.target.value)}
                        placeholder="https://bot.example.com"
                        className="w-full px-3 py-2 rounded-lg border border-zinc-200 font-mono text-xs focus:outline-none focus:border-zinc-400"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-zinc-500 block">{t('settings.cronTimezone')}</label>
                      <Select
                        value={timezoneDraft}
                        options={[
                          { value: 'Asia/Tokyo', label: 'Asia/Tokyo (UTC+9)' },
                          { value: 'Europe/Moscow', label: 'Europe/Moscow (UTC+3)' },
                          { value: 'UTC', label: 'UTC (UTC+0)' },
                          { value: 'Asia/Almaty', label: 'Asia/Almaty (UTC+5)' },
                          { value: 'Asia/Tashkent', label: 'Asia/Tashkent (UTC+5)' },
                          { value: 'Europe/Kyiv', label: 'Europe/Kyiv (UTC+2/+3)' },
                          { value: 'Europe/Berlin', label: 'Europe/Berlin (UTC+1/+2)' },
                          { value: 'Europe/London', label: 'Europe/London (UTC+0/+1)' },
                          { value: 'America/New_York', label: 'America/New_York (UTC-5/-4)' },
                          { value: 'America/Los_Angeles', label: 'America/Los_Angeles (UTC-8/-7)' },
                        ]}
                        onChange={setTimezoneDraft}
                        className="w-full py-2"
                      />
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-emerald-600">
                      {domainSavedToast ? t('common.saved') : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        onSaveDomainAndTimezone(publicUrlDraft.trim().replace(/\/+$/, ''), timezoneDraft);
                        setDomainSavedToast(true);
                        setTimeout(() => setDomainSavedToast(false), 1500);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium cursor-pointer"
                    >
                      {t('common.save')}
                    </button>
                  </div>
                </div>

                {/* Web Search Provider & Optional API Key */}
                <div className="pt-4 border-t border-zinc-200/70 space-y-3">
                  <div>
                    <label className="font-medium text-zinc-900 block">
                      {t('settings.webSearchTitle')} (<span className="font-mono">web_search</span>)
                    </label>
                    <p className="text-[11px] text-zinc-500">
                      {t('settings.webSearchDesc')}
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-zinc-500 block">{t('settings.searchProvider')}</label>
                      <Select
                        value={searchProvider}
                        options={[
                          { value: 'duckduckgo', label: t('settings.ddgFree') },
                          { value: 'tavily', label: 'Tavily Search API' },
                          { value: 'brave', label: 'Brave Search API' },
                          { value: 'serper', label: 'Serper (Google Search API)' },
                          { value: 'searxng', label: t('settings.searxngCustom') },
                        ]}
                        onChange={(v) =>
                          onChangeSearchProvider(
                            v as 'duckduckgo' | 'tavily' | 'brave' | 'serper' | 'searxng'
                          )
                        }
                        className="w-full"
                      />
                    </div>
                    {searchProvider !== 'duckduckgo' && (
                      <div className="space-y-1">
                        <label className="text-zinc-500 flex items-center justify-between">
                          <span>API Key</span>
                          {searchApiKeyMasked && (
                            <span className="font-mono text-[10px] text-emerald-700">
                              {t('settings.savedMasked', { masked: searchApiKeyMasked })}
                            </span>
                          )}
                        </label>
                        <input
                          type="password"
                          value={searchKeyDraft}
                          onChange={(e) => setSearchKeyDraft(e.target.value)}
                          placeholder={
                            searchApiKeyMasked
                              ? t('settings.keyKeepOrReplace')
                              : t('settings.pasteApiKey')
                          }
                          className="w-full px-3 py-2 rounded-lg border border-zinc-200 font-mono focus:outline-none focus:border-zinc-400"
                        />
                      </div>
                    )}
                  </div>
                  {searchProvider === 'searxng' && (
                    <div className="space-y-1">
                      <label className="text-zinc-500 block">SearXNG Base URL</label>
                      <input
                        value={searchUrlDraft}
                        onChange={(e) => setSearchUrlDraft(e.target.value)}
                        placeholder="https://searx.example.com"
                        className="w-full px-3 py-2 rounded-lg border border-zinc-200 font-mono focus:outline-none focus:border-zinc-400"
                      />
                    </div>
                  )}
                  {searchProvider !== 'duckduckgo' && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          onSaveSearchConfig(
                            searchKeyDraft.trim() ? searchKeyDraft.trim() : undefined,
                            searchUrlDraft.trim()
                          );
                          setSearchKeyDraft('');
                          setSearchSavedToast(true);
                          setTimeout(() => setSearchSavedToast(false), 1800);
                        }}
                        className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium cursor-pointer"
                      >
                        {t('settings.saveSearchKey')}
                      </button>
                      {searchSavedToast && (
                        <span className="text-[11px] text-emerald-700">{t('common.savedCheck')}</span>
                      )}
                    </div>
                  )}
                </div>

                {/* Voice Input (Whisper ASR) */}
                <div className="pt-4 border-t border-zinc-200/70 space-y-3">
                  <div>
                    <label className="font-medium text-zinc-900 block">
                      {t('settings.asrTitle')}
                    </label>
                    <p className="text-[11px] text-zinc-500">
                      {t('settings.asrDesc')}
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-zinc-500 block">{t('settings.asrProvider')}</label>
                      <Select
                        value={asrProvider}
                        options={[
                          { value: 'groq', label: 'Groq (Whisper Large v3 Turbo)' },
                          { value: 'openai', label: 'OpenAI (GPT-4o / Whisper-1)' },
                          { value: 'custom', label: t('settings.asrCustom') },
                          { value: 'off', label: t('common.off') },
                        ]}
                        onChange={(v) => {
                          const p = v as 'groq' | 'openai' | 'custom' | 'off';
                          onChangeAsrProvider(p);
                          if (p === 'groq') setAsrModelDraft('whisper-large-v3-turbo');
                          else if (p === 'openai') setAsrModelDraft('gpt-4o-mini-transcribe');
                        }}
                        className="w-full"
                      />
                    </div>
                    {asrProvider !== 'off' && (
                      <div className="space-y-1">
                        <label className="text-zinc-500 flex items-center justify-between gap-2">
                          <span>
                            {t('settings.asrModel')}{' '}
                            {asrModelsLive && (
                              <span className="text-[10px] text-emerald-700 font-mono">live</span>
                            )}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              loadLiveAsrModels(
                                asrProvider,
                                asrKeyDraft.trim() || undefined,
                                asrUrlDraft.trim()
                              )
                            }
                            disabled={asrLoading}
                            className="inline-flex items-center gap-1 text-[10.5px] text-zinc-500 hover:text-zinc-900 cursor-pointer"
                          >
                            <RefreshCw className={`w-3 h-3 ${asrLoading ? 'animate-spin' : ''}`} />
                            <span>{t('common.refresh')}</span>
                          </button>
                        </label>
                        {asrProvider === 'custom' && asrModels.length === 0 ? (
                          <input
                            value={asrModelDraft}
                            onChange={(e) => setAsrModelDraft(e.target.value)}
                            placeholder="whisper-1"
                            className="w-full px-3 py-2 rounded-lg border border-zinc-200 font-mono focus:outline-none focus:border-zinc-400"
                          />
                        ) : (
                          <Select
                            value={asrModel}
                            options={Array.from(
                              new Set([
                                ...(asrModels.length > 0
                                  ? asrModels
                                  : asrProvider === 'openai'
                                  ? ['gpt-4o-mini-transcribe', 'gpt-4o-transcribe', 'whisper-1']
                                  : ['whisper-large-v3-turbo', 'whisper-large-v3']),
                                asrModel,
                              ])
                            )
                              .filter(Boolean)
                              .map((m) => ({ value: m, label: m }))}
                            onChange={(m) => {
                              setAsrModelDraft(m);
                              onChangeAsrModel(m);
                            }}
                            mono
                            className="w-full"
                          />
                        )}
                      </div>
                    )}
                  </div>
                  {asrProvider !== 'off' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-zinc-500 flex items-center justify-between">
                          <span>API Key ({asrProvider})</span>
                          {asrApiKeyMasked && (
                            <span className="font-mono text-[10px] text-emerald-700">
                              {t('settings.savedMasked', { masked: asrApiKeyMasked })}
                            </span>
                          )}
                        </label>
                        <input
                          type="password"
                          value={asrKeyDraft}
                          onChange={(e) => setAsrKeyDraft(e.target.value)}
                          placeholder={
                            asrApiKeyMasked
                              ? t('settings.keyKeepOrReplace')
                              : asrProvider === 'groq'
                              ? 'gsk_...'
                              : 'sk-...'
                          }
                          className="w-full px-3 py-2 rounded-lg border border-zinc-200 font-mono focus:outline-none focus:border-zinc-400"
                        />
                      </div>
                      {asrProvider === 'custom' && (
                        <div className="space-y-1">
                          <label className="text-zinc-500 block">Base URL</label>
                          <input
                            value={asrUrlDraft}
                            onChange={(e) => setAsrUrlDraft(e.target.value)}
                            placeholder="http://localhost:8001/v1"
                            className="w-full px-3 py-2 rounded-lg border border-zinc-200 font-mono focus:outline-none focus:border-zinc-400"
                          />
                        </div>
                      )}
                    </div>
                  )}
                  {asrProvider !== 'off' && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const keyToSave = asrKeyDraft.trim() ? asrKeyDraft.trim() : undefined;
                          const urlToSave = asrUrlDraft.trim();
                          onSaveAsrConfig(
                            keyToSave,
                            urlToSave,
                            asrModelDraft.trim() || asrModel
                          );
                          loadLiveAsrModels(asrProvider, keyToSave, urlToSave);
                          setAsrKeyDraft('');
                          setAsrSavedToast(true);
                          setTimeout(() => setAsrSavedToast(false), 1800);
                        }}
                        className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium cursor-pointer"
                      >
                        {t('settings.saveAsr')}
                      </button>
                      {asrSavedToast && (
                        <span className="text-[11px] text-emerald-700">{t('common.savedCheck')}</span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* PROVIDERS & MODELS */}
            {tab === 'providers' && (
              <div className="space-y-5">
                {/* System Role Model Selectors */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-4 border-b border-zinc-200/70">
                  <div className="space-y-1">
                    <label className="text-zinc-500 block">{t('settings.guardModel')}</label>
                    <Select
                      value={guardModel}
                      options={enabledModels.map((m) => ({ value: m, label: m }))}
                      onChange={onChangeGuardModel}
                      mono
                      className="w-full"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-zinc-500 block">{t('settings.guardMode')}</label>
                    <Select
                      value={guardMode}
                      options={[
                        { value: 'auto', label: t('settings.guardAuto') },
                        { value: 'strict', label: t('settings.guardStrict') },
                        { value: 'off', label: t('settings.guardOff') },
                      ]}
                      onChange={(v) => onChangeGuardMode(v as 'auto' | 'strict' | 'off')}
                      className="w-full"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-zinc-500 block">{t('settings.reviewerModel')}</label>
                    <Select
                      value={reviewerModel}
                      options={enabledModels.map((m) => ({ value: m, label: m }))}
                      onChange={onChangeReviewerModel}
                      mono
                      className="w-full"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-zinc-500 block">{t('settings.summarizerModel')}</label>
                    <Select
                      value={summarizerModel}
                      options={enabledModels.map((m) => ({ value: m, label: m }))}
                      onChange={onChangeSummarizerModel}
                      mono
                      className="w-full"
                    />
                  </div>
                </div>

                {/* Add OpenAI-compatible Provider */}
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-medium text-zinc-900">
                      {t('settings.providersTitle')}
                    </div>
                    <div className="text-[11px] text-zinc-400">
                      {t('settings.providersDesc')}
                    </div>
                  </div>
                  <button
                    onClick={() => setShowAddProv((v) => !v)}
                    className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> {t('common.add')}
                  </button>
                </div>

                {showAddProv && (
                  <form
                    onSubmit={handleCreateProvider}
                    className="p-3.5 rounded-xl border border-zinc-200 bg-[#FAFAFA] space-y-2.5"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        value={provName}
                        onChange={(e) => setProvName(e.target.value)}
                        placeholder={t('settings.providerNamePlaceholder')}
                        className="px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white"
                      />
                      <input
                        value={provUrl}
                        onChange={(e) => setProvUrl(e.target.value)}
                        placeholder="https://api.example.com/v1"
                        className="px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white font-mono"
                      />
                      <input
                        type="password"
                        value={provKey}
                        onChange={(e) => setProvKey(e.target.value)}
                        placeholder="API Key (sk-...)"
                        className="px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white font-mono"
                      />
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowAddProv(false)}
                        className="px-2.5 py-1 rounded-lg text-zinc-500 hover:bg-zinc-200/60 cursor-pointer"
                      >
                        {t('common.cancel')}
                      </button>
                      <button
                        type="submit"
                        className="px-3 py-1 rounded-lg bg-zinc-900 text-white font-medium cursor-pointer"
                      >
                        {t('settings.addAndFetchModels')}
                      </button>
                    </div>
                  </form>
                )}

                {/* Provider List */}
                <div className="space-y-3">
                  {providers.map((p) => {
                    const isEditing = editingProvId === p.id;
                    const isRefreshing = Boolean(refreshingProvIds[p.id]);
                    const refreshStatus = refreshStatusByProv[p.id];
                    return (
                      <div
                        key={p.id}
                        className="p-3.5 rounded-xl border border-zinc-200/80 bg-white space-y-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-medium text-zinc-900 flex items-center gap-2">
                              <span>{p.name}</span>
                              <span className="font-mono text-[10.5px] text-zinc-400 font-normal">
                                {p.apiKeyMasked}
                              </span>
                            </div>
                            <div className="font-mono text-[11px] text-zinc-400 truncate">
                              {p.baseUrl}
                            </div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={isRefreshing}
                              onClick={() => handleRefreshProvider(p.id)}
                              title={t('settings.refreshModelsTooltip')}
                              className="px-2 py-1 rounded-lg text-[11px] text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 disabled:opacity-60 disabled:cursor-wait flex items-center gap-1 transition-colors cursor-pointer"
                            >
                              <RefreshCw
                                className={`w-3 h-3 ${isRefreshing ? 'animate-spin' : ''}`}
                              />
                              <span>{isRefreshing ? t('common.refreshing') : t('common.refresh')}</span>
                            </button>
                            <button
                              onClick={() => {
                                if (isEditing) {
                                  setEditingProvId(null);
                                } else {
                                  setEditingProvId(p.id);
                                  setEditProvName(p.name);
                                  setEditProvUrl(p.baseUrl);
                                  setEditProvKey('');
                                  setEditProvSaved(false);
                                }
                                setNewModelInput('');
                              }}
                              className={`px-2.5 py-1 rounded-lg text-[11px] flex items-center gap-1 transition-colors cursor-pointer ${
                                isEditing
                                  ? 'bg-zinc-900 text-white'
                                  : 'text-zinc-600 hover:bg-zinc-100'
                              }`}
                            >
                              <Pencil className="w-3 h-3" />
                              <span>{isEditing ? t('common.done') : t('common.edit')}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onRemoveProvider(p.id)}
                              title={t('settings.removeProvider')}
                              className="p-1.5 rounded-lg text-zinc-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {refreshStatus && (
                          <div
                            className={`px-2.5 py-1.5 rounded-lg text-[11px] flex items-center justify-between gap-2 ${
                              refreshStatus.ok
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/70'
                                : 'bg-red-50 text-red-700 border border-red-200/70'
                            }`}
                          >
                            <span className="break-words min-w-0">{refreshStatus.text}</span>
                            {!refreshStatus.ok && (
                              <button
                                type="button"
                                onClick={() =>
                                  setRefreshStatusByProv((prev) => {
                                    const next = { ...prev };
                                    delete next[p.id];
                                    return next;
                                  })
                                }
                                className="p-0.5 text-red-400 hover:text-red-700 cursor-pointer shrink-0"
                                title={t('common.hide')}
                              >
                                <X className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        )}

                        {/* Models checklist */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
                          {p.models.map((m) => (
                            <div
                              key={m.id}
                              className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-[#FAFAFA] border border-zinc-200/60"
                            >
                              <label className="flex items-center gap-2 min-w-0 cursor-pointer flex-1">
                                <input
                                  type="checkbox"
                                  checked={m.enabled}
                                  onChange={() => onToggleProviderModel(p.id, m.id)}
                                  className="accent-zinc-900 w-3.5 h-3.5 cursor-pointer shrink-0"
                                />
                                <span
                                  className={`font-mono text-[11.5px] truncate ${
                                    m.enabled
                                      ? 'text-zinc-900'
                                      : 'text-zinc-400 line-through'
                                  }`}
                                >
                                  {m.id}
                                </span>
                              </label>
                              {isEditing && (
                                <button
                                  onClick={() => onRemoveProviderModel(p.id, m.id)}
                                  title={t('settings.removeModel')}
                                  className="p-0.5 text-zinc-400 hover:text-red-600 cursor-pointer ml-1"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          ))}
                        </div>

                        {isEditing && (
                          <div className="space-y-3 pt-2 border-t border-zinc-100">
                            {/* Edit provider credentials */}
                            <div className="p-2.5 rounded-lg bg-[#FAFAFA] border border-zinc-200/70 space-y-2">
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <input
                                  value={editProvName}
                                  onChange={(e) => setEditProvName(e.target.value)}
                                  placeholder={t('settings.editProvNamePlaceholder')}
                                  className="px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white text-xs focus:outline-none focus:border-zinc-400"
                                />
                                <input
                                  value={editProvUrl}
                                  onChange={(e) => setEditProvUrl(e.target.value)}
                                  placeholder="https://api.example.com/v1"
                                  className="px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white font-mono text-xs focus:outline-none focus:border-zinc-400"
                                />
                              </div>
                              <div className="flex gap-2">
                                <input
                                  type="password"
                                  value={editProvKey}
                                  onChange={(e) => setEditProvKey(e.target.value)}
                                  placeholder={t('settings.editProvKeyPlaceholder')}
                                  className="flex-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white font-mono text-xs focus:outline-none focus:border-zinc-400"
                                />
                                <button
                                  type="button"
                                  onClick={() => {
                                    const patch: { name?: string; baseUrl?: string; apiKey?: string } = {
                                      name: editProvName.trim(),
                                      baseUrl: editProvUrl.trim(),
                                    };
                                    if (editProvKey.trim()) patch.apiKey = editProvKey.trim();
                                    onUpdateProvider(p.id, patch);
                                    setEditProvKey('');
                                    setEditProvSaved(true);
                                    setTimeout(() => setEditProvSaved(false), 1400);
                                  }}
                                  className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium cursor-pointer shrink-0"
                                >
                                  {editProvSaved ? t('common.savedCheck') : t('common.save')}
                                </button>
                              </div>
                            </div>

                            <div className="flex gap-2">
                              <input
                                value={newModelInput}
                                onChange={(e) => setNewModelInput(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' && newModelInput.trim()) {
                                    e.preventDefault();
                                    onAddProviderModel(p.id, newModelInput.trim());
                                    setNewModelInput('');
                                  }
                                }}
                                placeholder={t('settings.addModelPlaceholder')}
                                className="flex-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 font-mono text-[11.5px]"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  if (!newModelInput.trim()) return;
                                  onAddProviderModel(p.id, newModelInput.trim());
                                  setNewModelInput('');
                                }}
                                className="px-3 py-1.5 rounded-lg bg-zinc-900 text-white text-[11.5px] font-medium cursor-pointer"
                              >
                                {t('common.add')}
                              </button>
                            </div>

                            {/* Per-provider Reasoning Effort Mapper (7 standard tiers) */}
                            {(() => {
                              const rc: ProviderReasoningConfig = p.reasoningConfig ?? {
                                mode: 'reasoning_effort',
                                levels: ['none', 'low', 'medium', 'high'],
                              };
                              const ALL_TIERS: ReasoningLevel[] = [
                                'none',
                                'minimal',
                                'low',
                                'medium',
                                'high',
                                'xhigh',
                                'max',
                              ];
                              return (
                                <div className="p-2.5 rounded-xl bg-[#FAFAFA] border border-zinc-200/70 space-y-2">
                                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                    <div>
                                      <div className="text-[11px] font-medium text-zinc-800">
                                        {t('settings.reasoningMapperTitle')}
                                      </div>
                                      <div className="text-[10.5px] text-zinc-400">
                                        {t('settings.reasoningMapperDesc')}
                                      </div>
                                    </div>
                                    <Select
                                      value={rc.mode}
                                      options={[
                                        { value: 'reasoning_effort', label: 'reasoning_effort (OpenAI/Gemini)' },
                                        { value: 'thinking_and_effort', label: 'thinking + reasoning_effort (DeepSeek)' },
                                        { value: 'reasoning_object', label: 'reasoning.effort (OpenRouter)' },
                                        { value: 'disabled', label: t('settings.reasoningDisabled') },
                                      ]}
                                      onChange={(m) =>
                                        onUpdateProviderReasoning(p.id, {
                                          ...rc,
                                          mode: m as ProviderReasoningConfig['mode'],
                                        })
                                      }
                                      className="sm:w-64"
                                    />
                                  </div>
                                  {rc.mode !== 'disabled' && (
                                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                                      {ALL_TIERS.map((tier) => {
                                        const active = rc.levels.includes(tier);
                                        return (
                                          <button
                                            key={tier}
                                            type="button"
                                            onClick={() => {
                                              const next = active
                                                ? rc.levels.filter((x) => x !== tier)
                                                : ALL_TIERS.filter(
                                                    (x) => rc.levels.includes(x) || x === tier
                                                  );
                                              onUpdateProviderReasoning(p.id, {
                                                ...rc,
                                                levels: next,
                                              });
                                            }}
                                            className={`px-2.5 py-1 rounded-lg font-mono text-[11px] border transition-colors cursor-pointer ${
                                              active
                                                ? 'bg-zinc-900 text-white border-zinc-900 font-medium'
                                                : 'bg-white text-zinc-500 border-zinc-200 hover:text-zinc-900'
                                            }`}
                                          >
                                            {tier}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              );
                            })()}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* VAULT */}
            {tab === 'vault' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="font-medium text-zinc-900">
                      {t('settings.vaultTitle')}
                    </div>
                    <div className="text-[11px] text-zinc-400">
                      {t('settings.vaultDesc')}
                    </div>
                  </div>
                  <button
                    onClick={() => setShowAddSecret((v) => !v)}
                    className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium flex items-center gap-1.5 cursor-pointer shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" /> {t('common.add')}
                  </button>
                </div>

                {showAddSecret && (
                  <form
                    onSubmit={handleCreateSecret}
                    className="p-3.5 rounded-xl border border-zinc-200 bg-[#FAFAFA] space-y-2.5"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        value={secRef}
                        onChange={(e) => setSecRef(e.target.value)}
                        placeholder={t('settings.secretRefPlaceholder')}
                        className="px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white font-mono"
                        required
                      />
                      <Select
                        value={secKind}
                        options={[
                          { value: 'login', label: t('settings.secretKindLogin') },
                          { value: 'api_key', label: t('settings.secretKindApiKey') },
                          { value: 'ssh_key', label: t('settings.secretKindSshKey') },
                        ]}
                        onChange={(v) => setSecKind(v as VaultSecret['kind'])}
                        className="w-full"
                      />
                      <input
                        value={secDomains}
                        onChange={(e) => setSecDomains(e.target.value)}
                        placeholder={t('settings.secretDomainsPlaceholder')}
                        className="px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white font-mono"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {secKind === 'login' && (
                        <input
                          value={secLogin}
                          onChange={(e) => setSecLogin(e.target.value)}
                          placeholder={t('settings.secretLoginPlaceholder')}
                          className="px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white font-mono"
                        />
                      )}
                      <input
                        type="password"
                        value={secSecretValue}
                        onChange={(e) => setSecSecretValue(e.target.value)}
                        placeholder={
                          secKind === 'login'
                            ? t('settings.secretPasswordPlaceholder')
                            : t('settings.secretValuePlaceholder')
                        }
                        className={`px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white font-mono ${
                          secKind !== 'login' ? 'sm:col-span-2' : ''
                        }`}
                        required
                      />
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowAddSecret(false)}
                        className="px-2.5 py-1 rounded-lg text-zinc-500 hover:bg-zinc-200/60 cursor-pointer"
                      >
                        {t('common.cancel')}
                      </button>
                      <button
                        type="submit"
                        className="px-3 py-1 rounded-lg bg-zinc-900 text-white font-medium cursor-pointer"
                      >
                        {t('chat.saveToVault')}
                      </button>
                    </div>
                  </form>
                )}

                <div className="divide-y divide-zinc-200/70 border-y border-zinc-200/70">
                  {vault.map((sec) => (
                    <div
                      key={sec.id}
                      className="py-3 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <Lock className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span className="font-mono font-medium text-zinc-900">
                            {sec.ref}
                          </span>
                          <span className="font-mono text-[10.5px] text-zinc-400">
                            {sec.kind} · {sec.fields.join(', ')}
                          </span>
                        </div>
                        <div className="font-mono text-[11px] text-zinc-400">
                          {t('settings.vaultDomainsMeta', {
                            domains: sec.domains.join(', '),
                            updated: sec.updatedAt,
                          })}
                        </div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className="font-mono text-zinc-400">••••••••</span>
                        <button
                          onClick={() => onRemoveVaultSecret(sec.id)}
                          title={t('settings.deleteSecret')}
                          className="p-1 text-zinc-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* SERVERS */}
            {tab === 'servers' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="text-[11px] text-zinc-400">
                    {t('settings.serversDesc')}
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAddServerModal(true)}
                    className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium flex items-center gap-1.5 cursor-pointer shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" /> {t('addServer.title')}
                  </button>
                </div>

                <div className="divide-y divide-zinc-200/70 border-y border-zinc-200/70">
                  {servers.map((s) => (
                    <div key={s.id} className="py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-zinc-900 truncate">{s.name}</span>
                          {s.connectionType === 'reverse' && (
                            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-zinc-100 text-zinc-600">
                              reverse · {s.shell ?? 'sh'}
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[11px] text-zinc-400 truncate">
                          {s.user}@{s.host}
                          {s.port && s.port !== 22 ? `:${s.port}` : ''} · {s.specs}
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        {s.telemetryConfigured === false ? (
                          <button
                            type="button"
                            onClick={() => {
                              onConfigureServerWithBot(
                                s.name,
                                `${s.user}@${s.host}${s.port && s.port !== 22 ? `:${s.port}` : ''}`
                              );
                              onClose();
                            }}
                            className="px-2 py-1 rounded-md border border-zinc-200 hover:bg-zinc-50 text-[11px] text-zinc-700 flex items-center gap-1 cursor-pointer"
                          >
                            <Sparkles className="w-3 h-3 text-amber-500" />
                            {t('settings.configureHost')}
                          </button>
                        ) : (
                          <span className="font-mono text-[11px] text-zinc-500">
                            {s.status === 'offline'
                              ? 'offline'
                              : `CPU ${s.cpu}% · RAM ${s.ram}% · Disk ${s.disk}%`}
                          </span>
                        )}

                        {!s.isLocal && (
                          <button
                            type="button"
                            onClick={() => onRemoveServer(s.id)}
                            title={t('settings.deleteHostAndKey')}
                            className="p-1 text-zinc-400 hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* USAGE */}
            {tab === 'usage' && <UsagePanel />}
          </div>
        </div>
      </div>

      {showAddServerModal && (
        <AddServerModal
          publicUrl={publicUrl}
          onServerCreated={onServerCreated}
          onServerUpdated={onServerUpdated}
          onConfigureWithBot={(hostName, hostAddr) => {
            onConfigureServerWithBot(hostName, hostAddr);
            onClose();
          }}
          onClose={() => setShowAddServerModal(false)}
        />
      )}
    </div>
  );
};
