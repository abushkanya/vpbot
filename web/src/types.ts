export type BotStatus = 'idle' | 'working' | 'waiting_approval' | 'error';

export type NavSection = 'chat' | 'automations' | 'apps' | 'mcp';

export type InspectorTab = 'console' | 'browser' | 'bot';

export interface OpenedDocument {
  kind: 'pdf' | 'file';
  title: string;
  url?: string;
  content?: string;
}

export interface HighlightRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DocumentAnnotation {
  id: string;
  docTitle: string;
  location: string;
  pageNumber?: number;
  rects?: HighlightRect[];
  quote: string;
  comment: string;
}

export type FormulaCopyMode = 'dual' | 'latex-delimited' | 'latex-raw' | 'mathml';

export interface ProviderModel {
  id: string;
  enabled: boolean;
}

export interface PublishedApp {
  id: string;
  name: string;
  domain: string;
  port: number;
  serverName: string;
  type: 'files' | 'web' | 'api' | 'dashboard';
  ssl: boolean;
  status: 'running' | 'stopped';
  createdBy: string;
  updatedAt: string;
}

export interface DailyUsage {
  date: string; // YYYY-MM-DD
  label: string; // e.g. "14 ноя"
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface ToolCall {
  id: string;
  tool: string;
  category: 'ssh' | 'browser' | 'mcp' | 'system' | 'runpod';
  input: string;
  output: string;
  durationMs: number;
  status: 'done' | 'running' | 'error';
}

export interface ApprovalRequest {
  id: string;
  title: string;
  target: string;
  command: string;
  risk: 'low' | 'medium' | 'high';
  verifierModel: string;
  verifierNote: string;
  costEstimate?: string;
  status: 'pending' | 'approved' | 'rejected';
}

export interface UserProfile {
  name: string;
  avatarUrl?: string;
  about: string;
  allowAgentsToEditAbout: boolean;
  globalRules: string;
}

export interface VaultSecret {
  id: string;
  ref: string;
  kind: 'login' | 'api_key' | 'ssh_key';
  domains: string[];
  fields: string[];
  updatedAt: string;
}

export interface SecretRequest {
  id: string;
  title: string;
  targetDomain: string;
  fields: { key: string; label: string; isPassword?: boolean }[];
  status: 'pending' | 'submitted' | 'cancelled';
}

export interface QuestionItem {
  id: string;
  question: string;
  multi?: boolean;
  options: string[];
  allowCustom?: boolean;
}

export interface FileTreeNode {
  name: string;
  type: 'dir' | 'file';
  size?: string;
  children?: FileTreeNode[];
  preview?: string;
}

export type InteractiveBlock =
  | {
      type: 'questions';
      id: string;
      title?: string;
      items: QuestionItem[];
    }
  | {
      type: 'chart';
      id: string;
      title: string;
      subtitle?: string;
      unit: string;
      points: { label: string; value: number }[];
    }
  | {
      type: 'folder';
      id: string;
      rootPath: string;
      nodes: FileTreeNode[];
    }
  | {
      type: 'action_card';
      id: string;
      icon: 'globe' | 'plane' | 'file' | 'sparkles' | 'server';
      title: string;
      subtitle: string;
      actionLabel: string;
      url?: string;
    }
  | {
      type: 'servers';
      id: string;
      nodes: {
        name: string;
        host: string;
        cpu: number;
        ramUsed: string;
        diskUsed: string;
        diskPct: number;
        status: 'ok' | 'warn';
      }[];
    }
  | {
      type: 'browser_card';
      id: string;
      url: string;
      title: string;
      engine: string;
      note: string;
      screenshotUrl?: string;
    }
  | {
      type: 'media';
      id: string;
      items: {
        kind: 'image' | 'video';
        url: string;
        title: string;
        meta?: string;
      }[];
    }
  | {
      type: 'form';
      id: string;
      title: string;
      submitLabel: string;
      fields: { key: string; label: string; placeholder?: string; type?: 'text' | 'number' | 'toggle'; defaultValue?: string }[];
    };

export type MessageSegment =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool'; toolCall: ToolCall };

export interface ChatMessage {
  id: string;
  senderRole: 'user' | 'bot' | 'system';
  senderName: string;
  senderBadge?: string;
  senderColor?: string;
  timestamp: string;
  content: string;
  reasoning?: string;
  tokensPerSec?: number;
  durationMs?: number;
  isStreaming?: boolean;
  isError?: boolean;
  toolCalls?: ToolCall[];
  segments?: MessageSegment[];
  approval?: ApprovalRequest;
  secretRequest?: SecretRequest;
  blocks?: InteractiveBlock[];
  completedPlan?: PlanStep[];
  isVoice?: boolean;
  /** Structured metadata (context boundaries: compaction / clear, delegation replies) */
  meta?: ChatMessageMeta | null;
  /** UI-only: messages folded into a "Диалог о …" block above a context boundary */
  collapsedMessages?: ChatMessage[];
}

export interface ChatMessageMeta {
  kind?: 'compaction' | 'clear' | 'delegation_reply' | string;
  title?: string;
  keepFromId?: string;
  instructions?: string;
  beforeTokens?: number;
  afterTokens?: number;
  fromBotId?: string;
  fromBotName?: string;
  wake?: boolean;
}

export interface PlanStep {
  id: string;
  title: string;
  status: 'done' | 'in_progress' | 'pending';
  assignee?: string;
}

export interface SubagentRun {
  id: string;
  name: string;
  model: string;
  task: string;
  status: 'done' | 'running' | 'waiting';
}

export interface MemoryFile {
  name: string;
  path: string;
  updatedAt: string;
  content: string;
}

export interface BrowserTabItem {
  id: string;
  title: string;
  url: string;
}

export interface BrowserSession {
  active: boolean;
  control?: 'agent' | 'user';
  engine:
    | 'chromium-stealth'
    | 'chromium-standard'
    | 'firefox'
    | 'patchright-chromium'
    | 'camoufox'
    | 'chromium-cdp';
  url: string;
  title: string;
  resolution: string;
  lastUpdated: string;
  screenshotUrl?: string;
  mockPageType: 'aviasales' | 'hh' | 'runpod' | 'idle';
  tabs?: BrowserTabItem[];
  activeTabId?: string | null;
}

export interface TerminalLine {
  id: string;
  text: string;
  type: 'cmd' | 'out' | 'ok' | 'err' | 'sys';
}

export interface ConsoleSession {
  id: string;
  serverId?: string;
  title: string;
  host: string;
  user: string;
  status: 'live' | 'exited';
  control: 'agent' | 'user';
  startedAt: string;
  lines: TerminalLine[];
}

export type AvatarShape =
  | 'ghost'
  | 'shield'
  | 'magnifier'
  | 'brain'
  | 'rocket'
  | 'cat'
  | 'star'
  | 'cloud'
  | 'witch-hat'
  | 'bunny'
  | 'lightbulb'
  | 'mug';

export interface BotGoal {
  title: string;
  description: string;
  criteria: { id: string; text: string; done: boolean }[];
  status: 'active' | 'paused' | 'achieved';
  startedAt: string;
}

export type RoomDefaultResponder =
  | { kind: 'member'; botId: string }
  | { kind: 'everyone' }
  | { kind: 'mentions' };

export interface RoomMember {
  id?: string;
  name: string;
  role: string;
  model: string;
  color: string;
  avatarShape?: AvatarShape;
  avatarColor?: string;
}

export interface BotEntity {
  id: string;
  name: string;
  kind: 'single' | 'group';
  pinned?: boolean;
  avatarText: string;
  avatarBg: string;
  avatarShape?: AvatarShape;
  avatarColor?: string;
  role: string;
  summaryStatus: string;
  model: string;
  provider: string;
  status: BotStatus;
  unread?: number;
  isOrchestrator?: boolean;
  workspaceDir?: string;
  memoryLimitKb?: number;
  goal?: BotGoal;
  members?: RoomMember[];
  roomBulletin?: string;
  defaultResponder?: RoomDefaultResponder;
  roomMaxHops?: number;
  /** Per-bot reasoning level persisted on the server (synced across devices) */
  reasoningEffort?: ReasoningLevel | null;
  /** Fire-and-forget delegations whose replies have not arrived yet */
  pendingDelegations?: number;
  mcpIds: string[];
  serverIds: string[];
  vaultIds?: string[];
  messages: ChatMessage[];
  hasMoreMessages?: boolean;
  plan: PlanStep[];
  subagents: SubagentRun[];
  memoryFiles: MemoryFile[];
  browser: BrowserSession;
  consoleSessions: ConsoleSession[];
}

export interface ServerNode {
  id: string;
  name: string;
  host: string;
  port?: number;
  user: string;
  isLocal?: boolean;
  connectionType?: 'local' | 'ssh' | 'reverse';
  shell?: 'bash' | 'pwsh';
  telemetryConfigured?: boolean;
  specs: string;
  status: 'online' | 'warning' | 'offline';
  cpu: number;
  ram: number;
  disk: number;
  tags: string[];
}

export interface McpServer {
  id: string;
  name: string;
  description: string;
  category: 'Google' | 'DevOps' | 'Медиа' | 'GPU' | 'Мессенджеры' | 'Продуктивность';
  transport: 'stdio' | 'sse' | 'http';
  authType?: 'oauth' | 'headers' | 'env' | 'none';
  endpoint: string;
  enabled: boolean;
  toolsCount: number;
  status: 'connected' | 'disconnected' | 'needs_auth';
}

export interface TriggerRule {
  id: string;
  name: string;
  type: 'cron' | 'webhook' | 'event';
  schedule: string;
  botId: string;
  botName: string;
  prompt: string;
  enabled: boolean;
  webhookSecret?: string | null;
  lastRun: string;
  lastStatus: 'ok' | 'alert' | 'running';
}

export type ReasoningLevel =
  | 'none'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max';

export interface ProviderReasoningConfig {
  mode: 'reasoning_effort' | 'thinking_and_effort' | 'reasoning_object' | 'disabled';
  levels: ReasoningLevel[];
}

export interface ProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  apiKeyMasked: string;
  models: ProviderModel[];
  reasoningConfig?: ProviderReasoningConfig;
  active: boolean;
  latencyMs: number;
}
