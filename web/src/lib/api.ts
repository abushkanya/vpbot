/**
 * Typed HTTP client for the vpbot FastAPI backend (/api/*).
 */

import type {
  BotEntity,
  McpServer,
  ProviderConfig,
  PublishedApp,
  ServerNode,
  TriggerRule,
  UserProfile,
  VaultSecret,
} from '../types';

export interface BootstrapPayload {
  userProfile: UserProfile;
  systemSettings: {
    guardModel: string;
    guardMode?: 'auto' | 'strict' | 'off';
    reviewerModel: string;
    summarizerModel: string;
    formulaCopyMode: 'dual' | 'latex-delimited' | 'latex-raw' | 'mathml';
    contextWindowTokens?: number;
    compactThresholdTokens?: number;
    searchProvider?: 'duckduckgo' | 'tavily' | 'brave' | 'serper' | 'searxng';
    searchApiKeyMasked?: string;
    searchBaseUrl?: string;
    asrProvider?: 'groq' | 'openai' | 'custom' | 'off';
    asrModel?: string;
    asrApiKeyMasked?: string;
    asrBaseUrl?: string;
    publicUrl?: string;
    timezone?: string;
  };
  providers: ProviderConfig[];
  bots: BotEntity[];
  servers: ServerNode[];
  mcps: McpServer[];
  vault: VaultSecret[];
  triggers: TriggerRule[];
  apps: PublishedApp[];
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`API ${res.status}: ${text || res.statusText}`);
  }
  return res.json() as Promise<T>;
}

async function _consumeSseBody(
  body: ReadableStream<Uint8Array>,
  opts: {
    onToken: (delta: string) => void;
    onReasoning?: (delta: string) => void;
    onToolCall: (tc: NonNullable<BotEntity['messages'][number]['toolCalls']>[number]) => void;
    onBlock?: (block: NonNullable<BotEntity['messages'][number]['blocks']>[number]) => void;
    onApproval?: (approval: NonNullable<BotEntity['messages'][number]['approval']>) => void;
    onSecretRequest?: (req: NonNullable<BotEntity['messages'][number]['secretRequest']>) => void;
    onPlan?: (plan: BotEntity['plan']) => void;
    onTurnStart?: (payload: {
      messageId: string;
      senderBotId: string;
      senderName: string;
      senderBadge: string;
      senderColor?: string;
      avatarShape?: string;
      timestamp?: string;
    }) => void;
    onTurnDone?: (payload: {
      assistantMessage: BotEntity['messages'][number];
      summaryStatus: string;
    }) => void;
    onTurnPass?: (messageId: string) => void;
    onDone: (payload: {
      assistantMessage: BotEntity['messages'][number] | null;
      summaryStatus: string;
      memoryFiles: BotEntity['memoryFiles'];
    }) => void;
    onAbort?: () => void;
    onDisconnect?: () => void;
    onIdle?: () => void;
    onError: (message: string) => void;
  }
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split('\n\n');
      buf = parts.pop() ?? '';
      for (const block of parts) {
        const line = block.trim();
        if (!line.startsWith('data:')) continue;
        try {
          const ev = JSON.parse(line.slice(5).trim());
          if (ev.type === 'idle') {
            opts.onIdle?.();
          } else if (ev.type === 'turn_start') {
            opts.onTurnStart?.(ev);
          } else if (ev.type === 'turn_done' && ev.assistantMessage) {
            opts.onTurnDone?.(ev);
          } else if (ev.type === 'turn_pass' && ev.messageId) {
            opts.onTurnPass?.(ev.messageId);
          } else if (ev.type === 'token' && typeof ev.delta === 'string') {
            opts.onToken(ev.delta);
          } else if (ev.type === 'reasoning' && typeof ev.delta === 'string') {
            opts.onReasoning?.(ev.delta);
          } else if (ev.type === 'tool_call' && ev.toolCall) {
            opts.onToolCall(ev.toolCall);
          } else if (ev.type === 'block' && ev.block) {
            opts.onBlock?.(ev.block);
          } else if (ev.type === 'approval' && ev.approval) {
            opts.onApproval?.(ev.approval);
          } else if (ev.type === 'secret_request' && ev.secretRequest) {
            opts.onSecretRequest?.(ev.secretRequest);
          } else if (ev.type === 'plan' && Array.isArray(ev.plan)) {
            opts.onPlan?.(ev.plan);
          } else if (ev.type === 'done') {
            opts.onDone(ev);
          } else if (ev.type === 'error') {
            opts.onError(ev.message || 'Unknown streaming error');
          }
        } catch {
          // ignore malformed SSE chunk
        }
      }
    }
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      opts.onAbort?.();
      return;
    }
    if (opts.onDisconnect) {
      opts.onDisconnect();
    } else {
      opts.onError(err instanceof Error ? err.message : String(err));
    }
  }
}

export const api = {
  authStatus: () =>
    req<{ authEnabled: boolean; authenticated: boolean; username: string | null }>(
      '/api/auth/status'
    ),

  login: (username: string, password: string) =>
    req<{ ok: boolean; username: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),

  logout: () => req<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  bootstrap: () => req<BootstrapPayload>('/api/bootstrap'),

  updateProfile: (profile: UserProfile) =>
    req('/api/profile', { method: 'PUT', body: JSON.stringify(profile) }),

  patchSystemSettings: (patch: Record<string, string | number>) =>
    req<{ ok: boolean; searchApiKeyMasked?: string; asrApiKeyMasked?: string }>(
      '/api/settings/system',
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    ),

  transcribeAudio: async (blob: Blob, filename = 'recording.webm') => {
    const dataBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('Failed to read audio'));
      reader.readAsDataURL(blob);
    });
    return req<{ text: string; provider: string; model: string }>('/api/audio/transcribe', {
      method: 'POST',
      body: JSON.stringify({
        dataBase64,
        mimeType: blob.type || 'audio/webm',
        filename,
      }),
    });
  },

  addProvider: (name: string, baseUrl: string, apiKey: string) =>
    req<ProviderConfig>('/api/providers', {
      method: 'POST',
      body: JSON.stringify({ name, baseUrl, apiKey }),
    }),

  updateProvider: (
    providerId: string,
    patch: { name?: string; baseUrl?: string; apiKey?: string }
  ) =>
    req<ProviderConfig>(`/api/providers/${providerId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  removeProvider: (providerId: string) =>
    req<{ ok: boolean }>(`/api/providers/${providerId}`, { method: 'DELETE' }),

  addProviderModel: (providerId: string, modelId: string) =>
    req(`/api/providers/${providerId}/models`, {
      method: 'POST',
      body: JSON.stringify({ modelId }),
    }),

  toggleProviderModel: (providerId: string, modelId: string) =>
    req(`/api/providers/${providerId}/models/${encodeURIComponent(modelId)}/toggle`, {
      method: 'PATCH',
    }),

  removeProviderModel: (providerId: string, modelId: string) =>
    req(`/api/providers/${providerId}/models/${encodeURIComponent(modelId)}`, {
      method: 'DELETE',
    }),

  refreshProviderModels: (providerId: string) =>
    req<{
      models: { id: string; enabled: boolean }[];
      live: boolean;
      count: number;
      added?: number;
      removed?: number;
      latencyMs?: number;
      error?: string | null;
    }>(`/api/providers/${providerId}/models/refresh`, { method: 'POST' }),

  updateProviderReasoning: (
    providerId: string,
    reasoningConfig: NonNullable<ProviderConfig['reasoningConfig']>
  ) =>
    req<{ reasoningConfig: NonNullable<ProviderConfig['reasoningConfig']> }>(
      `/api/providers/${providerId}/reasoning`,
      { method: 'PATCH', body: JSON.stringify(reasoningConfig) }
    ),

  fetchAsrModels: (body?: { provider?: string; apiKey?: string; baseUrl?: string }) =>
    req<{ models: string[]; live: boolean; error: string | null }>('/api/audio/models', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),

  createBot: (body: {
    name: string;
    kind: 'single' | 'group';
    role: string;
    model: string;
    avatarShape?: string;
    avatarColor?: string;
    memberIds?: string[];
    roomBulletin?: string;
    defaultResponder?: BotEntity['defaultResponder'];
  }) => req<BotEntity>('/api/bots', { method: 'POST', body: JSON.stringify(body) }),

  patchBot: (botId: string, patch: Record<string, unknown>) =>
    req(`/api/bots/${botId}`, { method: 'PATCH', body: JSON.stringify(patch) }),

  deleteBot: (botId: string) => req(`/api/bots/${botId}`, { method: 'DELETE' }),

  stopBot: (botId: string) => req<{ ok: boolean; cancelled: boolean }>(`/api/bots/${botId}/stop`, { method: 'POST' }),

  saveMemoryFile: (botId: string, filename: string, content: string) =>
    req(`/api/bots/${botId}/files/${encodeURIComponent(filename)}`, {
      method: 'PUT',
      body: JSON.stringify({ content }),
    }),

  deleteMemoryFile: (botId: string, filename: string) =>
    req(`/api/bots/${botId}/files/${encodeURIComponent(filename)}`, {
      method: 'DELETE',
    }),

  toggleBotAccess: (botId: string, kind: 'server' | 'mcp' | 'vault', targetId: string) =>
    req(`/api/bots/${botId}/access/${kind}/${encodeURIComponent(targetId)}/toggle`, {
      method: 'POST',
    }),

  sendMessage: (
    botId: string,
    content: string,
    isVoice = false,
    model?: string
  ) =>
    req<{
      userMessage: BotEntity['messages'][number];
      assistantMessage: BotEntity['messages'][number];
      summaryStatus: string;
      memoryFiles: BotEntity['memoryFiles'];
    }>(`/api/bots/${botId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content, isVoice, model }),
    }),

  addMcp: (
    body: Omit<McpServer, 'id' | 'toolsCount' | 'status'> & {
      headers?: Record<string, string>;
      env?: Record<string, string>;
    }
  ) =>
    req<McpServer & { tools?: unknown[]; error?: string | null }>('/api/mcp', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  toggleMcp: (mcpId: string) =>
    req<McpServer>(`/api/mcp/${mcpId}/toggle`, { method: 'PATCH' }),

  deleteMcp: (mcpId: string) =>
    req(`/api/mcp/${mcpId}`, { method: 'DELETE' }),

  updateMcp: (
    mcpId: string,
    patch: { name?: string; description?: string; endpoint?: string; category?: string }
  ) =>
    req<McpServer>(`/api/mcp/${mcpId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  testMcp: (mcpId: string) =>
    req<{ status: McpServer['status']; toolsCount: number; tools?: unknown[]; error?: string | null }>(
      `/api/mcp/${mcpId}/test`,
      { method: 'POST' }
    ),

  startMcpOAuth: (mcpId: string, clientId?: string) =>
    req<{ authorizationUrl: string; state: string }>(`/api/mcp/${mcpId}/oauth/start`, {
      method: 'POST',
      body: JSON.stringify({ clientId }),
    }),

  streamMessage: async (
    botId: string,
    content: string,
    opts: {
      isVoice?: boolean;
      model?: string;
      reasoningEffort?: string;
      signal?: AbortSignal;
      onToken: (delta: string) => void;
      onReasoning?: (delta: string) => void;
      onToolCall: (tc: NonNullable<BotEntity['messages'][number]['toolCalls']>[number]) => void;
      onBlock?: (block: NonNullable<BotEntity['messages'][number]['blocks']>[number]) => void;
      onApproval?: (approval: NonNullable<BotEntity['messages'][number]['approval']>) => void;
      onSecretRequest?: (req: NonNullable<BotEntity['messages'][number]['secretRequest']>) => void;
      onPlan?: (plan: BotEntity['plan']) => void;
      onTurnStart?: (payload: {
        messageId: string;
        senderBotId: string;
        senderName: string;
        senderBadge: string;
        senderColor?: string;
        avatarShape?: string;
        timestamp?: string;
      }) => void;
      onTurnDone?: (payload: {
        assistantMessage: BotEntity['messages'][number];
        summaryStatus: string;
      }) => void;
      onTurnPass?: (messageId: string) => void;
      onDone: (payload: {
        assistantMessage: BotEntity['messages'][number] | null;
        summaryStatus: string;
        memoryFiles: BotEntity['memoryFiles'];
      }) => void;
      onAbort?: () => void;
      onDisconnect?: () => void;
      onIdle?: () => void;
      onError: (message: string) => void;
    }
  ) => {
    let res: Response;
    try {
      res = await fetch(`/api/bots/${botId}/messages/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: opts.signal,
        body: JSON.stringify({
          content,
          isVoice: Boolean(opts.isVoice),
          model: opts.model,
          reasoningEffort: opts.reasoningEffort,
        }),
      });
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        opts.onAbort?.();
        return;
      }
      if (opts.onDisconnect && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        opts.onDisconnect();
        return;
      }
      opts.onError(err instanceof Error ? err.message : String(err));
      return;
    }
    if (!res.ok || !res.body) {
      opts.onError(`API ${res.status}: ${res.statusText}`);
      return;
    }
    await _consumeSseBody(res.body, opts);
  },

  attachBotStream: async (
    botId: string,
    opts: {
      signal?: AbortSignal;
      onToken: (delta: string) => void;
      onReasoning?: (delta: string) => void;
      onToolCall: (tc: NonNullable<BotEntity['messages'][number]['toolCalls']>[number]) => void;
      onBlock?: (block: NonNullable<BotEntity['messages'][number]['blocks']>[number]) => void;
      onApproval?: (approval: NonNullable<BotEntity['messages'][number]['approval']>) => void;
      onSecretRequest?: (req: NonNullable<BotEntity['messages'][number]['secretRequest']>) => void;
      onPlan?: (plan: BotEntity['plan']) => void;
      onTurnStart?: (payload: {
        messageId: string;
        senderBotId: string;
        senderName: string;
        senderBadge: string;
        senderColor?: string;
        avatarShape?: string;
        timestamp?: string;
      }) => void;
      onTurnDone?: (payload: {
        assistantMessage: BotEntity['messages'][number];
        summaryStatus: string;
      }) => void;
      onTurnPass?: (messageId: string) => void;
      onDone: (payload: {
        assistantMessage: BotEntity['messages'][number] | null;
        summaryStatus: string;
        memoryFiles: BotEntity['memoryFiles'];
      }) => void;
      onAbort?: () => void;
      onDisconnect?: () => void;
      onIdle?: () => void;
      onError: (message: string) => void;
    }
  ) => {
    let res: Response;
    try {
      res = await fetch(`/api/bots/${botId}/stream`, {
        method: 'GET',
        signal: opts.signal,
      });
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        opts.onAbort?.();
        return;
      }
      opts.onDisconnect?.();
      return;
    }
    if (!res.ok || !res.body) {
      opts.onDisconnect?.();
      return;
    }
    await _consumeSseBody(res.body, opts);
  },

  addVaultSecret: (body: {
    ref: string;
    kind: VaultSecret['kind'];
    domains: string[];
    fields: string[];
    payload: Record<string, string>;
  }) => req<VaultSecret>('/api/vault', { method: 'POST', body: JSON.stringify(body) }),

  removeVaultSecret: (id: string) =>
    req(`/api/vault/${id}`, { method: 'DELETE' }),

  prepareSshServer: (body: { name: string; host: string; port: number; user: string }) =>
    req<{ server: ServerNode; publicKey: string; installCommand: string }>(
      '/api/servers/ssh/prepare',
      { method: 'POST', body: JSON.stringify(body) }
    ),

  verifySshServer: (serverId: string) =>
    req<{ ok: boolean; detail: string; server: ServerNode }>(
      `/api/servers/${serverId}/verify`,
      { method: 'POST' }
    ),

  createReverseServer: (body: { name: string; os: 'win' | 'unix' }) =>
    req<{ server: ServerNode; token: string }>('/api/servers/reverse', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  deleteServer: (id: string) => req(`/api/servers/${id}`, { method: 'DELETE' }),

  createTrigger: (body: Omit<TriggerRule, 'id' | 'lastRun' | 'lastStatus'>) =>
    req<TriggerRule>('/api/triggers', { method: 'POST', body: JSON.stringify(body) }),

  updateTrigger: (
    id: string,
    body: Partial<Omit<TriggerRule, 'id' | 'lastRun' | 'lastStatus'>>
  ) => req<TriggerRule>(`/api/triggers/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),

  toggleTrigger: (id: string) =>
    req(`/api/triggers/${id}/toggle`, { method: 'PATCH' }),

  deleteTrigger: (id: string) =>
    req(`/api/triggers/${id}`, { method: 'DELETE' }),

  runTriggerNow: (id: string) =>
    req<{
      ok: boolean;
      lastRun: string;
      lastStatus: 'ok' | 'alert' | 'running';
      assistantMessage: BotEntity['messages'][number];
    }>(`/api/triggers/${id}/run`, { method: 'POST' }),

  getUsage: (opts?: { botId?: string; days?: number }) => {
    const params = new URLSearchParams();
    if (opts?.botId) params.set('bot_id', opts.botId);
    if (opts?.days) params.set('days', String(opts.days));
    const qs = params.toString();
    return req<{
      days: {
        date: string;
        label: string;
        inputTokens: number;
        cachedTokens: number;
        outputTokens: number;
        costUsd: number;
      }[];
      agents: {
        botId: string;
        botName: string;
        model: string;
        tokens: number;
        cacheHitPct: number;
        costUsd: number;
      }[];
      models: { model: string; tokens: number; costUsd: number }[];
    }>(`/api/usage${qs ? `?${qs}` : ''}`);
  },

  deleteApp: (id: string) => req(`/api/apps/${id}`, { method: 'DELETE' }),

  // Live shared PTY Console sessions
  getConsoleSessions: (botId: string) =>
    req<BotEntity['consoleSessions']>(`/api/bots/${botId}/console/sessions`),

  setConsoleControl: (botId: string, serverId: string, control: 'agent' | 'user') =>
    req<{ ok: boolean; control: 'agent' | 'user' }>(
      `/api/bots/${encodeURIComponent(botId)}/console/sessions/${encodeURIComponent(serverId)}/control`,
      { method: 'POST', body: JSON.stringify({ control }) }
    ),

  closeConsoleSession: (botId: string, serverId: string) =>
    req<{ ok: boolean; closed: boolean }>(
      `/api/bots/${encodeURIComponent(botId)}/console/sessions/${encodeURIComponent(serverId)}`,
      { method: 'DELETE' }
    ),

  getBotMessages: (botId: string, beforeId?: string, limit = 80) => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (beforeId) params.set('before_id', beforeId);
    return req<{ messages: BotEntity['messages']; hasMore: boolean }>(
      `/api/bots/${encodeURIComponent(botId)}/messages?${params.toString()}`
    );
  },

  // Live Playwright Browser endpoints
  getBrowser: (botId: string) => req<BotEntity['browser']>(`/api/bots/${botId}/browser`),

  openBrowser: (botId: string, engine: string, url = 'https://example.com') =>
    req<BotEntity['browser']>(`/api/bots/${botId}/browser/open`, {
      method: 'POST',
      body: JSON.stringify({ engine, url, control: 'user' }),
    }),

  closeBrowser: (botId: string) =>
    req<BotEntity['browser']>(`/api/bots/${botId}/browser/close`, { method: 'POST' }),

  setBrowserControl: (botId: string, control: 'agent' | 'user') =>
    req<BotEntity['browser']>(`/api/bots/${botId}/browser/control`, {
      method: 'POST',
      body: JSON.stringify({ control }),
    }),

  navigateBrowser: (botId: string, url: string) =>
    req<BotEntity['browser']>(`/api/bots/${botId}/browser/navigate`, {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),

  historyBrowser: (botId: string, action: 'back' | 'forward' | 'reload') =>
    req<BotEntity['browser']>(`/api/bots/${botId}/browser/history`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),

  newBrowserTab: (botId: string, url = 'https://www.google.com') =>
    req<BotEntity['browser']>(`/api/bots/${botId}/browser/tabs`, {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),

  selectBrowserTab: (botId: string, tabId: string) =>
    req<BotEntity['browser']>(`/api/bots/${botId}/browser/tabs/${encodeURIComponent(tabId)}/select`, {
      method: 'POST',
    }),

  closeBrowserTab: (botId: string, tabId: string) =>
    req<BotEntity['browser']>(`/api/bots/${botId}/browser/tabs/${encodeURIComponent(tabId)}`, {
      method: 'DELETE',
    }),

  clickBrowser: (botId: string, xPct: number, yPct: number) =>
    req<BotEntity['browser']>(`/api/bots/${botId}/browser/click`, {
      method: 'POST',
      body: JSON.stringify({ xPct, yPct }),
    }),

  typeBrowser: (botId: string, text: string, pressEnter = false) =>
    req<BotEntity['browser']>(`/api/bots/${botId}/browser/type`, {
      method: 'POST',
      body: JSON.stringify({ text, pressEnter }),
    }),

  uploadBotFile: async (botId: string, file: File) => {
    const dataBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
      reader.readAsDataURL(file);
    });
    return req<{
      url: string;
      path: string;
      filename: string;
      mimeType: string;
      isImage: boolean;
    }>(`/api/bots/${botId}/uploads`, {
      method: 'POST',
      body: JSON.stringify({
        filename: file.name || 'pasted-image.png',
        mimeType: file.type || 'image/png',
        dataBase64,
      }),
    });
  },

  resolveApproval: (
    botId: string,
    messageId: string,
    decision: 'approved' | 'rejected',
    editedCommand?: string
  ) =>
    req<{
      approval: NonNullable<BotEntity['messages'][number]['approval']>;
      resultMessage?: BotEntity['messages'][number] | null;
      continued?: boolean;
    }>(`/api/bots/${botId}/messages/${encodeURIComponent(messageId)}/approval`, {
      method: 'POST',
      body: JSON.stringify({ decision, editedCommand }),
    }),

  submitSecret: (
    botId: string,
    messageId: string,
    values: Record<string, string>,
    saveToVault = true,
    cancelled = false
  ) =>
    req<{
      secretRequest: NonNullable<BotEntity['messages'][number]['secretRequest']>;
      saved: boolean;
      ephemeral?: boolean;
      ref?: string;
    }>(`/api/bots/${botId}/messages/${encodeURIComponent(messageId)}/secret`, {
      method: 'POST',
      body: JSON.stringify({ values, saveToVault, cancelled }),
    }),
};
