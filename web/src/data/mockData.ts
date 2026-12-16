import type {
  BotEntity,
  DailyUsage,
  McpServer,
  ProviderConfig,
  PublishedApp,
  ServerNode,
  TriggerRule,
  VaultSecret,
} from '../types';

export const INITIAL_VAULT: VaultSecret[] = [
  {
    id: 'sec-hh',
    ref: 'jobs_account',
    kind: 'login',
    domains: ['hh.ru', 'id.hh.ru'],
    fields: ['login', 'password'],
    updatedAt: '3 days ago',
  },
  {
    id: 'sec-runpod',
    ref: 'runpod_api_key',
    kind: 'api_key',
    domains: ['api.runpod.io'],
    fields: ['RUNPOD_API_KEY'],
    updatedAt: 'Yesterday',
  },
  {
    id: 'sec-ssh-prod',
    ref: 'prod_eu_deploy_key',
    kind: 'ssh_key',
    domains: ['185.214.xx.42'],
    fields: ['ed25519_private_key'],
    updatedAt: '2 weeks ago',
  },
];

export const INITIAL_SERVERS: ServerNode[] = [
  {
    id: 'srv-local',
    name: 'vpbot-host (this VPS)',
    host: '127.0.0.1',
    user: 'root',
    isLocal: true,
    specs: '4 vCPU · 16 GB RAM · 200 GB NVMe',
    status: 'online',
    cpu: 24,
    ram: 41,
    disk: 28,
    tags: ['host', 'nginx', 'postgres', 'browser'],
  },
  {
    id: 'srv-prod-eu',
    name: 'prod-eu-1',
    host: '185.214.xx.42',
    user: 'deploy',
    specs: '8 vCPU · 32 GB RAM · 400 GB SSD',
    status: 'online',
    cpu: 37,
    ram: 62,
    disk: 54,
    tags: ['prod', 'nginx', 'api'],
  },
  {
    id: 'srv-files',
    name: 'files-box-2',
    host: '91.107.xx.18',
    user: 'root',
    specs: '2 vCPU · 4 GB RAM · 1 TB HDD',
    status: 'warning',
    cpu: 12,
    ram: 48,
    disk: 89,
    tags: ['storage', 'media', 's3-bridge'],
  },
  {
    id: 'srv-runpod',
    name: 'runpod-a100-ephemeral',
    host: 'ssh.runpod.io:22841',
    user: 'root',
    specs: '1x A100 80GB · 16 vCPU · 117 GB RAM',
    status: 'offline',
    cpu: 0,
    ram: 0,
    disk: 0,
    tags: ['gpu', 'training', 'on-demand'],
  },
];

export const INITIAL_MCPS: McpServer[] = [
  {
    id: 'mcp-gmail',
    name: 'gmail-mcp',
    description: 'Read inbox, drafts, filters, and email triggers',
    category: 'Google',
    transport: 'sse',
    endpoint: 'http://127.0.0.1:8101/sse',
    enabled: true,
    toolsCount: 12,
    status: 'connected',
  },
  {
    id: 'mcp-gdrive',
    name: 'google-drive-mcp',
    description: 'Upload files, share links, and search across Drive',
    category: 'Google',
    transport: 'stdio',
    endpoint: 'uvx mcp-google-drive --creds ~/.vpbot/gdrive.json',
    enabled: true,
    toolsCount: 9,
    status: 'connected',
  },
  {
    id: 'mcp-tiktok',
    name: 'tiktok-trends-mcp',
    description: 'Collect trends, hashtags, and analytics without browser scraping',
    category: 'Media',
    transport: 'http',
    endpoint: 'http://127.0.0.1:8104/mcp',
    enabled: true,
    toolsCount: 6,
    status: 'connected',
  },
  {
    id: 'mcp-runpod',
    name: 'runpod-gpu-mcp',
    description: 'Rent GPU pods, monitor billing, start/stop instances',
    category: 'GPU',
    transport: 'stdio',
    endpoint: 'npx -y @vpbot/runpod-mcp',
    enabled: true,
    toolsCount: 8,
    status: 'connected',
  },
  {
    id: 'mcp-telegram',
    name: 'telegram-notify-mcp',
    description: 'Send files, alerts, and short digests to Telegram DM',
    category: 'Messaging',
    transport: 'stdio',
    endpoint: 'python -m vpbot_mcp.telegram',
    enabled: true,
    toolsCount: 5,
    status: 'connected',
  },
  {
    id: 'mcp-gmaps',
    name: 'google-maps-mcp',
    description: 'Place search, routes, saved lists, and pins',
    category: 'Google',
    transport: 'http',
    endpoint: 'http://127.0.0.1:8109/mcp',
    enabled: false,
    toolsCount: 7,
    status: 'disconnected',
  },
  {
    id: 'mcp-nginx',
    name: 'nginx-certbot-mcp',
    description: 'Generate virtual hosts, SSL certificates, and reload Nginx',
    category: 'DevOps',
    transport: 'stdio',
    endpoint: 'python -m vpbot_mcp.nginx',
    enabled: true,
    toolsCount: 7,
    status: 'connected',
  },
];

export const INITIAL_APPS: PublishedApp[] = [
  {
    id: 'app-files',
    name: 'File Share',
    domain: 'files.vpbot.dev',
    port: 8081,
    serverName: 'vpbot-host',
    type: 'files',
    ssl: true,
    status: 'running',
    createdBy: 'VPBot',
    updatedAt: 'Today, 22:42',
  },
  {
    id: 'app-guard',
    name: 'Shell Guard Eval UI',
    domain: 'guard.vpbot.dev',
    port: 8084,
    serverName: 'vpbot-host',
    type: 'dashboard',
    ssl: true,
    status: 'running',
    createdBy: 'R&D Lab',
    updatedAt: 'Yesterday, 23:10',
  },
  {
    id: 'app-cv',
    name: 'Job Tracker',
    domain: 'jobs.vpbot.dev',
    port: 8090,
    serverName: 'prod-eu-1',
    type: 'web',
    ssl: true,
    status: 'stopped',
    createdBy: 'Researcher',
    updatedAt: '3 days ago',
  },
];

export const INITIAL_TRIGGERS: TriggerRule[] = [
  {
    id: 'trg-1',
    name: 'Morning VPS audit',
    type: 'cron',
    schedule: '0 9 * * *',
    botId: 'bot-devops',
    botName: 'DevOps Guard',
    prompt: 'Check all active servers: disk usage, failed systemd units, and Nginx errors over the last 24h.',
    enabled: true,
    lastRun: 'Today, 09:00',
    lastStatus: 'alert',
  },
  {
    id: 'trg-2',
    name: 'Inbound Gmail → triage',
    type: 'webhook',
    schedule: 'POST /hooks/gmail-inbound',
    botId: 'main',
    botName: 'VPBot',
    prompt: 'Analyze the incoming email. If it is an invoice, alert, or important request — summarize and notify me.',
    enabled: true,
    lastRun: '18m ago',
    lastStatus: 'ok',
  },
  {
    id: 'trg-3',
    name: 'Weekly TikTok trends',
    type: 'cron',
    schedule: '0 12 * * 0',
    botId: 'bot-research',
    botName: 'Researcher',
    prompt: 'Collect top 15 AI/Tech trends via tiktok-trends-mcp, write a concise Markdown digest, and post it to chat.',
    enabled: true,
    lastRun: 'Sun, 12:00',
    lastStatus: 'ok',
  },
  {
    id: 'trg-4',
    name: 'RunPod training monitor',
    type: 'event',
    schedule: 'Every 5m while pod active',
    botId: 'grp-lab',
    botName: 'R&D Lab',
    prompt: 'Check loss and GPU utilization on the active pod. If training finished or failed — save the checkpoint and stop the pod.',
    enabled: false,
    lastRun: 'Yesterday, 23:14',
    lastStatus: 'ok',
  },
];

export const INITIAL_PROVIDERS: ProviderConfig[] = [
  {
    id: 'prov-mimo',
    name: 'MiMo OpenAI API',
    baseUrl: 'https://api.mimo.ai/v1',
    apiKeyMasked: 'mimo-••••••••••4c81',
    models: [
      { id: 'mimo-v2-pro', enabled: true },
      { id: 'mimo-v2-flash', enabled: true },
    ],
    active: true,
    latencyMs: 245,
  },
  {
    id: 'prov-openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKeyMasked: 'sk-or-v1-••••••••••9f2a',
    models: [
      { id: 'anthropic/claude-3.7-sonnet', enabled: true },
      { id: 'google/gemini-2.5-pro', enabled: true },
      { id: 'deepseek/deepseek-chat-v3', enabled: false },
      { id: 'openai/gpt-4o-mini', enabled: false },
    ],
    active: true,
    latencyMs: 310,
  },
  {
    id: 'prov-deepseek',
    name: 'DeepSeek Direct',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKeyMasked: 'sk-ds-••••••••••7e10',
    models: [
      { id: 'deepseek-chat', enabled: true },
      { id: 'deepseek-reasoner', enabled: true },
      { id: 'deepseek-coder', enabled: false },
      { id: 'deepseek-v2.5', enabled: false },
    ],
    active: true,
    latencyMs: 420,
  },
  {
    id: 'prov-glm',
    name: 'Zhipu GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    apiKeyMasked: 'glm-••••••••••11a9',
    models: [
      { id: 'glm-4-plus', enabled: true },
      { id: 'glm-4v-plus', enabled: false },
      { id: 'glm-4-flash', enabled: false },
    ],
    active: true,
    latencyMs: 510,
  },
];

// Deterministic 140-day (20 weeks) realistic token usage history for heatmap
export function generateUsageHistory(): DailyUsage[] {
  const days = 140;
  const end = new Date(2026, 10, 26); // 26 Nov 2026
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const result: DailyUsage[] = [];

  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(end);
    d.setDate(end.getDate() - i);
    const seed = (i * 2654435761) >>> 0;
    const wave = (seed % 100) / 100;
    const isQuiet = wave < 0.14;
    const isHeavy = wave > 0.84;

    const inputTokens = isQuiet
      ? 18_000 + (seed % 30_000)
      : isHeavy
      ? 420_000 + (seed % 380_000)
      : 95_000 + (seed % 210_000);
    const cacheRatio = 0.45 + ((seed >> 4) % 35) / 100;
    const cachedTokens = Math.round(inputTokens * cacheRatio);
    const outputTokens = Math.round(inputTokens * (0.12 + ((seed >> 8) % 10) / 100));
    const costUsd = Number(
      (((inputTokens - cachedTokens) * 0.55 + cachedTokens * 0.08 + outputTokens * 1.8) / 1_000_000).toFixed(2)
    );

    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');

    result.push({
      date: `${yyyy}-${mm}-${dd}`,
      label: `${months[d.getMonth()]} ${d.getDate()}`,
      inputTokens,
      cachedTokens,
      outputTokens,
      costUsd,
    });
  }
  return result;
}

export const TOP_MODELS_USAGE = [
  { model: 'mimo-v2-pro', share: 48, tokens: 16_420_000, cost: 8.9 },
  { model: 'deepseek-chat', share: 24, tokens: 8_210_000, cost: 2.4 },
  { model: 'anthropic/claude-3.7-sonnet', share: 13, tokens: 4_450_000, cost: 14.2 },
  { model: 'mimo-v2-flash', share: 9, tokens: 3_080_000, cost: 0.45 },
  { model: 'glm-4-plus', share: 6, tokens: 2_050_000, cost: 1.15 },
];

export const AGENT_USAGE_BREAKDOWN = [
  { name: 'VPBot', kind: 'bot', share: 42, tokens: 14_360_000, cost: 11.4 },
  { name: 'R&D Lab', kind: 'group', share: 26, tokens: 8_890_000, cost: 9.8 },
  { name: 'DevOps Guard', kind: 'bot', share: 14, tokens: 4_790_000, cost: 2.1 },
  { name: 'Researcher', kind: 'bot', share: 10, tokens: 3_420_000, cost: 2.6 },
  { name: 'Background tasks (cron · guard · summary)', kind: 'bg', share: 8, tokens: 2_750_000, cost: 1.2 },
];

export const INITIAL_BOTS: BotEntity[] = [
  {
    id: 'main',
    name: 'VPBot',
    kind: 'single',
    pinned: true,
    avatarText: 'V',
    avatarBg: 'bg-zinc-900 text-white',
    avatarShape: 'ghost',
    avatarColor: '#60A5FA',
    role: 'Main Orchestrator · Browser · DevOps · MCP',
    summaryStatus: 'Found flights · awaiting Nginx approval',
    model: 'mimo-v2-pro',
    provider: 'MiMo OpenAI API',
    status: 'waiting_approval',
    unread: 1,
    mcpIds: ['mcp-gmail', 'mcp-gdrive', 'mcp-telegram', 'mcp-runpod'],
    serverIds: ['srv-local', 'srv-prod-eu', 'srv-files'],
    messages: [
      {
        id: 'm1',
        senderRole: 'user',
        senderName: 'You',
        timestamp: '22:41',
        content: 'Check flights Tokyo → Seoul for Dec 15, and in parallel set up files.vpbot.dev via Nginx on this server so I can share archives quickly.',
        isVoice: true,
      },
      {
        id: 'm2',
        senderRole: 'bot',
        senderName: 'VPBot',
        senderBadge: 'mimo-v2-pro',
        timestamp: '22:42',
        content:
          'On it. Ran both tracks in parallel:\n\n1. **Flights (Tokyo NRT/HND → Seoul ICN, Dec 15):**\n- **Zipair** (NRT → ICN) — **$118**, direct, dep 08:55 (baggage separate, usually $15 - $20 for carry-on)\n- **Jeju Air** (NRT → ICN) — **$134**, direct, dep 11:40\n- **Korean Air** (HND → GMP) — **$219**, direct + 23 kg checked bag\n\nScreenshot is attached in the right panel (**Browser**).\n\n2. **Nginx for `files.vpbot.dev`:**\nConfig is prepared at `/etc/nginx/sites-available/files.vpbot.dev` with `autoindex on`, basic auth, and SSL via Certbot. Confirm the command below to apply and reload Nginx.',
        toolCalls: [
          {
            id: 'tc1',
            tool: 'browser.open_and_extract',
            category: 'browser',
            input: '{"engine":"patchright-chromium","url":"https://aviasales.com/search/TYO1512SEL1","resize":"1920x1080"}',
            output: 'Captured 1920x1080 screenshot, extracted 14 flights. Best direct: Zipair $118.',
            durationMs: 4820,
            status: 'done',
          },
          {
            id: 'tc2',
            tool: 'host.write_file',
            category: 'ssh',
            input: '/etc/nginx/sites-available/files.vpbot.dev (42 lines)',
            output: 'File written successfully. Symlink prepared.',
            durationMs: 140,
            status: 'done',
          },
        ],
        approval: {
          id: 'apr-nginx-1',
          title: 'Apply Nginx config and issue SSL',
          target: 'vpbot-host (127.0.0.1 · root)',
          command: 'ln -sf /etc/nginx/sites-available/files.vpbot.dev /etc/nginx/sites-enabled/ && nginx -t && systemctl reload nginx',
          risk: 'low',
          verifierModel: 'mimo-v2-flash (guard)',
          verifierNote: 'Command is safe: runs nginx -t first, existing virtual hosts are untouched.',
          status: 'pending',
        },
      },
    ],
    plan: [
      { id: 'p1', title: 'Open Patchright Chromium and collect TYO → SEL prices', status: 'done', assignee: 'VPBot' },
      { id: 'p2', title: 'Generate Nginx config for files.vpbot.dev', status: 'done', assignee: 'VPBot' },
      { id: 'p3', title: 'Get approval and run nginx -t && reload', status: 'in_progress', assignee: 'HITL' },
      { id: 'p4', title: 'Send access link to Telegram via MCP', status: 'pending', assignee: 'mcp-telegram' },
    ],
    subagents: [
      { id: 'sa1', name: 'flight-scout', model: 'mimo-v2-flash', task: 'Flight scraping & 1080p screenshot', status: 'done' },
      { id: 'sa2', name: 'guard-verifier', model: 'mimo-v2-flash', task: 'Verify Nginx shell command', status: 'done' },
    ],
    memoryFiles: [
      {
        name: 'SOUL.md',
        path: '~/.vpbot/bots/main/SOUL.md',
        updatedAt: 'Today, 21:10',
        content: '# VPBot\n\nYou are the main personal orchestrator on the owner\'s VPS.\n- Answer concisely and practically without fluff.\n- Always request HITL approval before mutating server commands or spending money.\n- Use MCP for TikTok, Gmail, and Google Drive instead of the browser.\n',
      },
      {
        name: 'MEMORY.md',
        path: '~/.vpbot/bots/main/MEMORY.md',
        updatedAt: 'Today, 22:42',
        content: '# Long-Term Memory\n\n- Primary VPS: 4 vCPU / 16 GB / 200 GB NVMe, Nginx + PostgreSQL 16.\n- Flight preferences: direct flights, departure no earlier than 08:00.\n- Primary file share domain: `files.vpbot.dev`.\n',
      },
      {
        name: 'SERVERS.md',
        path: '~/.vpbot/shared/SERVERS.md',
        updatedAt: 'Yesterday, 19:05',
        content: '# Server Inventory\n\n- `prod-eu-1`: primary API, deploy only after approval.\n- `files-box-2`: archives, currently 89% disk — needs old backup cleanup.\n',
      },
    ],
    browser: {
      active: true,
      engine: 'patchright-chromium',
      url: 'https://www.aviasales.com/search/TYO1512SEL1',
      title: 'Tokyo → Seoul · Dec 15 · 14 flights',
      resolution: '1920×1080 (scaled 1280×720)',
      lastUpdated: '22:42:08',
      screenshotUrl:
        'https://images.unsplash.com/photo-1436491865332-7a61a109cc05?auto=format&fit=crop&w=1280&q=80',
      mockPageType: 'aviasales',
    },
    consoleSessions: [],
  },
  {
    id: 'bot-devops',
    name: 'DevOps Guard',
    kind: 'single',
    avatarText: 'DG',
    avatarBg: 'bg-emerald-600 text-white',
    avatarShape: 'shield',
    avatarColor: '#34D399',
    role: 'SSH fleet · Alerts · Auto-diagnostics',
    summaryStatus: 'Disk files-box-2 at 89%',
    model: 'deepseek-chat',
    provider: 'DeepSeek Direct',
    status: 'idle',
    goal: {
      title: 'Free ≥100 GB on files-box-2 and archive backups to Drive',
      description:
        'Agent inspects old archives in /var/backups/old, uploads important dumps to Google Drive via MCP, verifies checksums, and cleans disk down to <65%.',
      criteria: [
        { id: 'c1', text: 'Indexed all files older than 60 days in /var/backups/old', done: true },
        { id: 'c2', text: 'Archives uploaded to Google Drive and SHA256 hashes verified', done: false },
        { id: 'c3', text: 'Freed ≥100 GB on files-box-2 (<65% used)', done: false },
      ],
      status: 'active',
      startedAt: 'Iteration #4 · checks every 15m until done',
    },
    mcpIds: ['mcp-telegram'],
    serverIds: ['srv-local', 'srv-prod-eu', 'srv-files'],
    messages: [
      {
        id: 'dm1',
        senderRole: 'system',
        senderName: 'Cron Trigger',
        timestamp: '09:00',
        content: 'Auto-run: «Morning VPS audit» (0 9 * * *)',
      },
      {
        id: 'dm2',
        senderRole: 'bot',
        senderName: 'DevOps Guard',
        senderBadge: 'deepseek-chat',
        timestamp: '09:01',
        content:
          'Checked 3 hosts:\n- `vpbot-host`: healthy (CPU 24%, RAM 41%, Disk 28%)\n- `prod-eu-1`: healthy, 0 5xx errors in 24h\n- `files-box-2`: **Warning — disk at 89%**. `/var/backups/old` holds 142 GB of archives older than 60 days.\n\nReply "clean" and I will prepare a deletion command for approval.',
        toolCalls: [
          {
            id: 'dtc1',
            tool: 'ssh.batch_exec',
            category: 'ssh',
            input: 'hosts=[vpbot-host, prod-eu-1, files-box-2] cmd="df -h / && uptime"',
            output: '3/3 hosts responded. Warning threshold (>85%) hit on files-box-2 (89%).',
            durationMs: 1290,
            status: 'done',
          },
        ],
      },
    ],
    plan: [
      { id: 'dp1', title: 'Collect df -h, free -m, and failed systemd units across hosts', status: 'done' },
      { id: 'dp2', title: 'Find largest directories on files-box-2', status: 'done' },
    ],
    subagents: [],
    memoryFiles: [
      {
        name: 'SOUL.md',
        path: '~/.vpbot/bots/devops/SOUL.md',
        updatedAt: 'Yesterday, 14:20',
        content: '# DevOps Guard\n\nMonitor servers over SSH. Always run read-only diagnostics first, then propose a fix.\n',
      },
    ],
    browser: {
      active: false,
      engine: 'chromium-cdp',
      url: 'about:blank',
      title: 'Browser inactive',
      resolution: '—',
      lastUpdated: '—',
      mockPageType: 'idle',
    },
    consoleSessions: [
      {
        id: 'cs-devops-1',
        title: 'backup-sync',
        host: 'files-box-2',
        user: 'root',
        status: 'live',
        control: 'agent',
        startedAt: '09:04',
        lines: [
          { id: 'dt0', text: '[connect] PTY session opened on root@files-box-2', type: 'sys' },
          { id: 'dt1', text: '$ rclone copy /var/backups/old gdrive:Backups/files-box-2 --progress --transfers 4', type: 'cmd' },
          { id: 'dt2', text: 'Transferred:   48.210 GiB / 142.000 GiB, 34%, 62.4 MiB/s, ETA 25m12s', type: 'out' },
          { id: 'dt3', text: 'Checks:        118 / 118, 100%', type: 'out' },
          { id: 'dt4', text: 'Transferred:   19 / 47, 40%  (db_dump_2026-08.tar.zst)', type: 'ok' },
        ],
      },
    ],
  },
  {
    id: 'bot-research',
    name: 'Researcher',
    kind: 'single',
    avatarText: 'RS',
    avatarBg: 'bg-blue-600 text-white',
    avatarShape: 'magnifier',
    avatarColor: '#A78BFA',
    role: 'Web · TikTok MCP · Jobs & Trends',
    summaryStatus: 'Selected 4 roles → Drive',
    model: 'glm-4-plus',
    provider: 'Zhipu GLM',
    status: 'idle',
    mcpIds: ['mcp-tiktok', 'mcp-gdrive'],
    serverIds: ['srv-local'],
    messages: [
      {
        id: 'rm1',
        senderRole: 'user',
        senderName: 'You',
        timestamp: 'Yesterday, 19:20',
        content: 'Match my CV from MEMORY.md against remote Senior DevOps / AI Infra openings and filter out low-signal listings.',
      },
      {
        id: 'rm2',
        senderRole: 'bot',
        senderName: 'Researcher',
        senderBadge: 'glm-4-plus',
        timestamp: '19:22',
        content:
          'Scanned 38 listings via `camoufox` and filtered out agencies and under-range offers. **4 strong matches** remain:\n\n1. **Lead MLOps / Infra** — remote, $6,500–8,000, stack: K8s + GPU clusters + Python\n2. **Staff DevOps (AI Platform)** — remote, $7,000, bare-metal + Terraform\n3. **Principal Backend / Agents** — hybrid/remote, comp TBD\n\nSaved the full table to `job_matches.md` and uploaded it to Google Drive.',
        toolCalls: [
          {
            id: 'rtc1',
            tool: 'browser.scrape_vacancies',
            category: 'browser',
            input: '{"engine":"camoufox","query":"Senior DevOps OR MLOps remote"}',
            output: 'Parsed 38 items, scored against CV.md -> 4 matches >= 85%.',
            durationMs: 7340,
            status: 'done',
          },
          {
            id: 'rtc2',
            tool: 'mcp.gdrive.upload',
            category: 'mcp',
            input: 'file="job_matches.md" folder="Career/2026"',
            output: 'Uploaded: https://drive.google.com/file/d/1x9a...mock',
            durationMs: 620,
            status: 'done',
          },
        ],
      },
      {
        id: 'rm3',
        senderRole: 'bot',
        senderName: 'Researcher',
        senderBadge: 'glm-4-plus',
        timestamp: '19:24',
        content:
          'To apply for the first role, the portal requested a one-time 2FA code from SMS/email. Enter it below — it goes straight to the browser without exposing it to the model.',
        secretRequest: {
          id: 'sr-hh-2fa',
          title: 'Verification code (2FA)',
          targetDomain: 'id.hh.ru',
          fields: [{ key: 'otp', label: 'One-time code', isPassword: true }],
          status: 'pending',
        },
      },
    ],
    plan: [
      { id: 'rp1', title: 'Read CV.md from memory', status: 'done' },
      { id: 'rp2', title: 'Collect latest openings via Camoufox', status: 'done' },
      { id: 'rp3', title: 'Upload report to Google Drive', status: 'done' },
    ],
    subagents: [],
    memoryFiles: [
      {
        name: 'CV.md',
        path: '~/.vpbot/bots/research/CV.md',
        updatedAt: '3 days ago',
        content: '# Profile\n\n- Experience: 15 years in software engineering and DevOps.\n- Focus: AI Infra, LLM Agents, Highload Backend, bare-metal Linux.\n- Exclude: legacy banks, 5-day on-site.\n',
      },
    ],
    browser: {
      active: true,
      engine: 'camoufox',
      url: 'https://hh.ru/search/vacancy?text=MLOps+OR+AI+Infra&schedule=remote',
      title: 'Jobs — 38 listings (4 matched)',
      resolution: '1920×1080',
      lastUpdated: 'Yesterday, 19:21',
      mockPageType: 'hh',
    },
    consoleSessions: [],
  },
  {
    id: 'bot-widgets',
    name: 'Interactive Blocks',
    kind: 'single',
    avatarText: 'UI',
    avatarBg: 'bg-zinc-900 text-white',
    avatarShape: 'star',
    avatarColor: '#FBBF24',
    role: 'Showcase of interactive chat artifacts & widgets',
    summaryStatus: '8 widget examples · explore',
    model: 'mimo-v2-pro',
    provider: 'MiMo OpenAI API',
    status: 'idle',
    mcpIds: [],
    serverIds: ['srv-local', 'srv-prod-eu'],
    messages: [
      {
        id: 'w1',
        senderRole: 'bot',
        senderName: 'Interactive Blocks',
        timestamp: '00:40',
        content: '**1. Stepped questions** (`1 / 3`, vertical list, `Back` / `Next` / `Send`):',
        blocks: [
          {
            type: 'questions',
            id: 'blk-q1',
            items: [
              {
                id: 'q-srv',
                question: 'Which server should we deploy to?',
                options: ['vpbot-host (this VPS)', 'prod-eu-1', 'files-box-2'],
                allowCustom: true,
              },
              {
                id: 'q-feat',
                question: 'What should we wire up right away?',
                multi: true,
                options: ['Nginx + SSL', 'Systemd autostart', 'Telegram alerts', 'Drive backups'],
                allowCustom: true,
              },
              {
                id: 'q-mode',
                question: 'How should we verify before launch?',
                options: ['Deploy immediately', 'Run Guard + ask me first'],
                allowCustom: false,
              },
            ],
          },
        ],
      },
      {
        id: 'w2',
        senderRole: 'bot',
        senderName: 'Interactive Blocks',
        timestamp: '00:41',
        content: '**2. Universal action card (icon + title + subtitle + button)** — for flights, links, and actions:',
        blocks: [
          {
            type: 'action_card',
            id: 'blk-act1',
            icon: 'plane',
            title: 'Tokyo → Seoul · Dec 15',
            subtitle: 'Zipair · direct · dep 08:55 · $118',
            actionLabel: 'Open',
            url: 'https://www.aviasales.com/search/TYO1512SEL1',
          },
          {
            type: 'action_card',
            id: 'blk-act2',
            icon: 'sparkles',
            title: 'Attention Is All You Need (arXiv)',
            subtitle: 'arxiv.org · PDF · 15 pages · notes in MEMORY.md',
            actionLabel: 'Read',
            url: 'https://arxiv.org/abs/1706.03762',
          },
        ],
      },
      {
        id: 'w3',
        senderRole: 'bot',
        senderName: 'Interactive Blocks',
        timestamp: '00:41',
        content: '**3. Server folder tree** (clicking selects a file without dumping huge output into chat):',
        blocks: [
          {
            type: 'folder',
            id: 'blk-dir1',
            rootPath: '/etc/nginx',
            nodes: [
              {
                name: 'sites-available',
                type: 'dir',
                children: [
                  { name: 'files.vpbot.dev', type: 'file', size: '1.1 KB' },
                  { name: 'vpbot.conf', type: 'file', size: '2.4 KB' },
                ],
              },
              { name: 'nginx.conf', type: 'file', size: '1.8 KB' },
            ],
          },
        ],
      },
      {
        id: 'w4',
        senderRole: 'bot',
        senderName: 'Interactive Blocks',
        timestamp: '00:42',
        content: '**4. Photos and video** (click image for lightbox, video plays inline):',
        blocks: [
          {
            type: 'media',
            id: 'blk-media1',
            items: [
              {
                kind: 'image',
                url: 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?auto=format&fit=crop&w=900&q=80',
                title: 'render_concept_01.png',
                meta: '1920×1080 · PNG · 1.4 MB',
              },
              {
                kind: 'video',
                url: 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4',
                title: 'demo_preview.mp4',
                meta: 'MP4 · 0:05 · 720p',
              },
            ],
          },
        ],
      },
      {
        id: 'w5',
        senderRole: 'bot',
        senderName: 'Interactive Blocks',
        timestamp: '00:42',
        content: '**5. Servers (real GB/TB)**, **6. Browser card (clickable URL + copy)**, and **7. Input form**:',
        blocks: [
          {
            type: 'servers',
            id: 'blk-srv1',
            nodes: [
              { name: 'vpbot-host', host: '127.0.0.1', cpu: 24, ramUsed: '6.5 / 16 GB', diskUsed: '56 / 200 GB', diskPct: 28, status: 'ok' },
              { name: 'prod-eu-1', host: '185.214.xx.42', cpu: 37, ramUsed: '19.8 / 32 GB', diskUsed: '216 / 400 GB', diskPct: 54, status: 'ok' },
              { name: 'files-box-2', host: '91.107.xx.18', cpu: 12, ramUsed: '1.9 / 4 GB', diskUsed: '1.78 / 2.0 TB', diskPct: 89, status: 'warn' },
            ],
          },
          {
            type: 'browser_card',
            id: 'blk-br1',
            url: 'https://www.aviasales.com/search/TYO1512SEL1',
            title: 'Tokyo → Seoul · Dec 15',
            engine: 'patchright-chromium',
            note: '1920×1080 · best direct flight Zipair $118',
            screenshotUrl:
              'https://images.unsplash.com/photo-1436491865332-7a61a109cc05?auto=format&fit=crop&w=1280&q=80',
          },
          {
            type: 'form',
            id: 'blk-form1',
            title: 'New domain setup',
            submitLabel: 'Submit',
            fields: [
              { key: 'domain', label: 'Domain', placeholder: 'app.vpbot.dev', defaultValue: 'app.vpbot.dev' },
              { key: 'port', label: 'Local port', type: 'number', placeholder: '8080', defaultValue: '8080' },
              { key: 'ssl', label: 'Issue SSL via Certbot', type: 'toggle', defaultValue: 'true' },
            ],
          },
        ],
      },
    ],
    plan: [],
    subagents: [],
    memoryFiles: [
      {
        name: 'WIDGETS.md',
        path: '~/.vpbot/bots/widgets/WIDGETS.md',
        updatedAt: 'Now',
        content: '# Interactive Blocks Showcase\n\nAll 8 artifact types any agent can render inline in chat.\n',
      },
    ],
    browser: {
      active: true,
      engine: 'patchright-chromium',
      url: 'https://www.aviasales.com/search/TYO1512SEL1',
      title: 'Tokyo → Seoul · Dec 15',
      resolution: '1920×1080',
      lastUpdated: '00:42',
      mockPageType: 'aviasales',
    },
    consoleSessions: [],
  },
  {
    id: 'grp-lab',
    name: 'R&D Lab',
    kind: 'group',
    pinned: true,
    avatarText: 'R&D',
    avatarBg: 'bg-violet-600 text-white',
    role: 'Group room · 3 bots · Papers → Code → RunPod',
    summaryStatus: 'Script ready · awaiting RTX 4090',
    model: 'multi-model',
    provider: 'OpenRouter + DeepSeek',
    status: 'waiting_approval',
    unread: 2,
    members: [
      {
        name: 'Paper Reader',
        role: 'ArXiv & SOTA analysis',
        model: 'gemini-2.5-pro',
        color: 'text-blue-600',
        avatarShape: 'brain',
        avatarColor: '#F472B6',
      },
      {
        name: 'Critic',
        role: 'Feasibility & risks',
        model: 'claude-3.7-sonnet',
        color: 'text-amber-600',
        avatarShape: 'cat',
        avatarColor: '#FBBF24',
      },
      {
        name: 'Coder + RunPod',
        role: 'Code, training, GPU',
        model: 'deepseek-reasoner',
        color: 'text-emerald-600',
        avatarShape: 'rocket',
        avatarColor: '#34D399',
      },
    ],
    mcpIds: ['mcp-runpod', 'mcp-gdrive', 'mcp-telegram'],
    serverIds: ['srv-runpod', 'srv-local'],
    messages: [
      {
        id: 'gm1',
        senderRole: 'user',
        senderName: 'You',
        timestamp: '22:15',
        content: 'Idea: fine-tune a small 3B LoRA specifically for parsing my logs and alerts so it runs in ~50ms as a command guard. Check if it makes sense.',
      },
      {
        id: 'gm2',
        senderRole: 'bot',
        senderName: 'Paper Reader',
        senderBadge: 'gemini-2.5-pro',
        senderColor: 'text-blue-600',
        timestamp: '22:16',
        content:
          'Recent benchmarks show **Qwen2.5-3B / Llama-3.2-3B + QLoRA (r=16)** on synthetic + 2k real samples achieve 96.4% accuracy on binary shell-command classification using <2.4 GB VRAM in Q4_K_M.\n\nIn short for attention scaling — each head scales $S = \\frac{QK^T}{\\sqrt{d_k}}$, and the output is:\n\n$$\\text{Attention}(Q, K, V) = \\text{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V$$\n\nCPU VPS latency is ~140ms; on a budget GPU ($0.44/hr, around $15 - $20/mo if idle) it is ~25ms.',
      },
      {
        id: 'gm3',
        senderRole: 'bot',
        senderName: 'Critic',
        senderBadge: 'claude-3.7-sonnet',
        senderColor: 'text-amber-600',
        timestamp: '22:17',
        content:
          'Makes sense, **but** do not label by hand: synthesize 3,000 pairs (safe / dangerous / edge-case bash) with a frontier model, run a validator, and train in 15 minutes. Option 1: QLoRA on 1.5B (faster). Option 2: QLoRA on 3B (stronger on complex `|` and `xargs` pipes). I vote **Option 2**.',
      },
      {
        id: 'gm4',
        senderRole: 'user',
        senderName: 'You',
        timestamp: '22:20',
        content: 'Sounds great, let us train Option 2. Spin up RunPod and start.',
      },
      {
        id: 'gm5',
        senderRole: 'bot',
        senderName: 'Coder + RunPod',
        senderBadge: 'deepseek-reasoner',
        senderColor: 'text-emerald-600',
        timestamp: '22:21',
        content:
          '`train_guard_3b.py` and the 3,200-sample dataset are ready in the workspace. Found an available **RTX 4090 (24 GB)** on RunPod at **$0.44/hr** — training will take ~22 minutes (~$0.20 total), then the trigger will pull weights and terminate the pod.\n\nApprove GPU rental:',
        toolCalls: [
          {
            id: 'gtc1',
            tool: 'mcp.runpod.search_gpus',
            category: 'runpod',
            input: '{"min_vram_gb":24,"max_price_hr":0.60}',
            output: 'Found RTX 4090 Secure Cloud @ $0.44/hr (EU-RO-1).',
            durationMs: 890,
            status: 'done',
          },
        ],
        approval: {
          id: 'apr-runpod-1',
          title: 'Rent RunPod RTX 4090 and start training',
          target: 'RunPod API (mcp-runpod)',
          command: 'runpod.create_pod(gpu="RTX 4090", image="unsloth/pytorch:latest", auto_stop_min=45)',
          risk: 'medium',
          verifierModel: 'claude-3.7-sonnet (reviewer)',
          verifierNote: 'Hard auto_stop=45 min cap is set. Maximum spend will not exceed $0.35.',
          costEstimate: '~$0.20 (cap $0.35)',
          status: 'pending',
        },
      },
    ],
    plan: [
      { id: 'gp1', title: 'Review SOTA for 3B guard models', status: 'done', assignee: 'Paper Reader' },
      { id: 'gp2', title: 'Evaluate feasibility and choose architecture', status: 'done', assignee: 'Critic' },
      { id: 'gp3', title: 'Prepare dataset (3,200 examples) & train_guard_3b.py', status: 'done', assignee: 'Coder + RunPod' },
      { id: 'gp4', title: 'Rent RunPod RTX 4090 and train LoRA', status: 'in_progress', assignee: 'HITL' },
      { id: 'gp5', title: 'Upload GGUF to VPS and stop pod', status: 'pending', assignee: 'Trigger' },
    ],
    subagents: [
      { id: 'gsa1', name: 'Paper Reader', model: 'gemini-2.5-pro', task: 'ArXiv / benchmark analysis', status: 'done' },
      { id: 'gsa2', name: 'Critic', model: 'claude-3.7-sonnet', task: 'Plan & risk review', status: 'done' },
      { id: 'gsa3', name: 'Coder + RunPod', model: 'deepseek-reasoner', task: 'Awaiting GPU approval', status: 'waiting' },
    ],
    memoryFiles: [
      {
        name: 'IDEA_GUARD_3B.md',
        path: '~/.vpbot/rooms/rd-lab/IDEA_GUARD_3B.md',
        updatedAt: 'Today, 22:21',
        content: '# Experiment: Shell Guard 3B\n\n- Base: Qwen2.5-3B-Instruct + Unsloth QLoRA (r=16)\n- Dataset: 3,200 samples (safe/mutating/destructive)\n- Target: <150ms CPU inference on VPS.\n',
      },
    ],
    browser: {
      active: true,
      engine: 'chromium-cdp',
      url: 'https://www.runpod.io/console/gpu-cloud',
      title: 'RunPod Console — RTX 4090 ($0.44/hr)',
      resolution: '1920×1080',
      lastUpdated: '22:21:14',
      mockPageType: 'runpod',
    },
    consoleSessions: [
      {
        id: 'cs-lab-1',
        title: 'train-guard-3b',
        host: 'runpod-a100-ephemeral',
        user: 'root',
        status: 'live',
        control: 'agent',
        startedAt: '22:24',
        lines: [
          { id: 'gt0', text: '[connect] PTY session opened on root@runpod-a100-ephemeral', type: 'sys' },
          { id: 'gt1', text: '$ python3 train_guard_3b.py --r 16 --epochs 3 --bf16', type: 'cmd' },
          { id: 'gt2', text: 'Unsloth: Fast Qwen2 patching · VRAM 14.2 / 24.0 GB (RTX 4090)', type: 'out' },
          { id: 'gt3', text: 'step 120/600 | loss 0.4182 | lr 1.84e-4 | 3.12 it/s | ETA 02:34', type: 'out' },
          { id: 'gt4', text: 'step 160/600 | loss 0.3419 | lr 1.69e-4 | 3.15 it/s | ETA 02:19', type: 'ok' },
        ],
      },
    ],
  },
];
