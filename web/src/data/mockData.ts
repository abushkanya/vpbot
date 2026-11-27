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
    ref: 'hh_account',
    kind: 'login',
    domains: ['hh.ru', 'id.hh.ru'],
    fields: ['login', 'password'],
    updatedAt: '3 дня назад',
  },
  {
    id: 'sec-runpod',
    ref: 'runpod_api_key',
    kind: 'api_key',
    domains: ['api.runpod.io'],
    fields: ['RUNPOD_API_KEY'],
    updatedAt: 'Вчера',
  },
  {
    id: 'sec-ssh-prod',
    ref: 'prod_eu_deploy_key',
    kind: 'ssh_key',
    domains: ['185.214.xx.42'],
    fields: ['ed25519_private_key'],
    updatedAt: '2 недели назад',
  },
];

export const INITIAL_SERVERS: ServerNode[] = [
  {
    id: 'srv-local',
    name: 'vpbot-host (этот VPS)',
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
    description: 'Чтение входящих, черновики, фильтры и триггеры по почте',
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
    description: 'Загрузка файлов, шаринг ссылок и поиск по дискам',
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
    description: 'Сбор трендов, хэштегов и аналитики без браузерного парсинга',
    category: 'Медиа',
    transport: 'http',
    endpoint: 'http://127.0.0.1:8104/mcp',
    enabled: true,
    toolsCount: 6,
    status: 'connected',
  },
  {
    id: 'mcp-runpod',
    name: 'runpod-gpu-mcp',
    description: 'Аренда GPU-подов, мониторинг биллинга, старт/стоп инстансов',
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
    description: 'Отправка файлов, алертов и кратких сводок в личку Telegram',
    category: 'Мессенджеры',
    transport: 'stdio',
    endpoint: 'python -m vpbot_mcp.telegram',
    enabled: true,
    toolsCount: 5,
    status: 'connected',
  },
  {
    id: 'mcp-gmaps',
    name: 'google-maps-mcp',
    description: 'Поиск мест, маршруты, сохранённые списки и метки',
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
    description: 'Генерация виртуальных хостов, SSL-сертификатов и reload Nginx',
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
    name: 'Файловая раздача',
    domain: 'files.vpbot.dev',
    port: 8081,
    serverName: 'vpbot-host',
    type: 'files',
    ssl: true,
    status: 'running',
    createdBy: 'Батя',
    updatedAt: 'Сегодня, 22:42',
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
    createdBy: 'разрабатываем говно',
    updatedAt: 'Вчера, 23:10',
  },
  {
    id: 'app-cv',
    name: 'Трекер вакансий HH',
    domain: 'jobs.vpbot.dev',
    port: 8090,
    serverName: 'prod-eu-1',
    type: 'web',
    ssl: true,
    status: 'stopped',
    createdBy: 'Ресерчер & HH',
    updatedAt: '3 дня назад',
  },
];

export const INITIAL_TRIGGERS: TriggerRule[] = [
  {
    id: 'trg-1',
    name: 'Утренний аудит всех VPS',
    type: 'cron',
    schedule: '0 9 * * *',
    botId: 'bot-devops',
    botName: 'DevOps Страж',
    prompt: 'Пройдись по всем активным серверам: проверь место на диске, systemd юниты и ошибки в nginx за 24ч.',
    enabled: true,
    lastRun: 'Сегодня, 09:00',
    lastStatus: 'alert',
  },
  {
    id: 'trg-2',
    name: 'Входящее письмо Gmail → разбор',
    type: 'webhook',
    schedule: 'POST /hooks/gmail-inbound',
    botId: 'bot-batya',
    botName: 'Батя',
    prompt: 'Проанализируй новое письмо. Если это инвойс, алерт или важный запрос — вытащи суть и уведоми меня.',
    enabled: true,
    lastRun: '18 мин назад',
    lastStatus: 'ok',
  },
  {
    id: 'trg-3',
    name: 'Еженедельные тренды TikTok',
    type: 'cron',
    schedule: '0 12 * * 0',
    botId: 'bot-research',
    botName: 'Ресерчер & HH',
    prompt: 'Собери топ-15 трендов через tiktok-trends-mcp по AI/Tech, сделай выжимку в MD и закинь в чат.',
    enabled: true,
    lastRun: 'Вс, 12:00',
    lastStatus: 'ok',
  },
  {
    id: 'trg-4',
    name: 'Мониторинг обучения RunPod',
    type: 'event',
    schedule: 'Every 5m while pod active',
    botId: 'grp-lab',
    botName: 'разрабатываем говно',
    prompt: 'Проверь loss и GPU util на активном поде. Если обучение завершено или упало — сохрани чекпоинт и загаси под.',
    enabled: false,
    lastRun: 'Вчера, 23:14',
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
  const months = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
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
      label: `${d.getDate()} ${months[d.getMonth()]}`,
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
  { name: 'Батя', kind: 'bot', share: 42, tokens: 14_360_000, cost: 11.4 },
  { name: 'разрабатываем говно', kind: 'group', share: 26, tokens: 8_890_000, cost: 9.8 },
  { name: 'DevOps Страж', kind: 'bot', share: 14, tokens: 4_790_000, cost: 2.1 },
  { name: 'Ресерчер & HH', kind: 'bot', share: 10, tokens: 3_420_000, cost: 2.6 },
  { name: 'Фоновые задачи (крон · guard · саммари)', kind: 'bg', share: 8, tokens: 2_750_000, cost: 1.2 },
];

export const INITIAL_BOTS: BotEntity[] = [
  {
    id: 'bot-batya',
    name: 'Батя',
    kind: 'single',
    pinned: true,
    avatarText: 'Б',
    avatarBg: 'bg-zinc-900 text-white',
    avatarShape: 'ghost',
    avatarColor: '#60A5FA',
    role: 'Главный оркестратор · Браузер · DevOps · MCP',
    summaryStatus: 'Нашёл билеты · ждёт аппрув Nginx',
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
        senderName: 'Ты',
        timestamp: '22:41',
        content: 'Чел, чекни билеты Токио → Сеул на 15 декабря, и параллельно прокинь домен files.vpbot.dev через Nginx на этом серваке, чтобы я мог быстро раздавать архивы.',
        isVoice: true,
      },
      {
        id: 'm2',
        senderRole: 'bot',
        senderName: 'Батя',
        senderBadge: 'mimo-v2-pro',
        timestamp: '22:42',
        content:
          'Принято. Запустил два трека параллельно:\n\n1. **Билеты (Токио NRT/HND → Сеул ICN, 15 дек):**\n- **Zipair** (NRT → ICN) — **$118**, прямой, вылет 08:55 (багаж отдельно, обычно $15 - $20 за ручную кладь)\n- **Jeju Air** (NRT → ICN) — **$134**, прямой, вылет 11:40\n- **Korean Air** (HND → GMP) — **$219**, прямой + багаж 23 кг\n\nСкрин выдачи положил в правую панель (**Компьютер → Браузер**).\n\n2. **Nginx для `files.vpbot.dev`:**\nКонфиг подготовил в `/etc/nginx/sites-available/files.vpbot.dev` с `autoindex on`, базовой авторизацией и SSL через Certbot. Осталось применить и релоаднуть Nginx — подтверди команду ниже.',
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
          title: 'Применить конфиг Nginx и выпустить SSL',
          target: 'vpbot-host (127.0.0.1 · root)',
          command: 'ln -sf /etc/nginx/sites-available/files.vpbot.dev /etc/nginx/sites-enabled/ && nginx -t && systemctl reload nginx',
          risk: 'low',
          verifierModel: 'mimo-v2-flash (guard)',
          verifierNote: 'Команда безопасна: сначала выполняется nginx -t, существующие виртуальные хосты не затронуты.',
          status: 'pending',
        },
      },
    ],
    plan: [
      { id: 'p1', title: 'Открыть Patchright Chromium и собрать цены TYO → SEL', status: 'done', assignee: 'Батя' },
      { id: 'p2', title: 'Сгенерировать Nginx конфиг для files.vpbot.dev', status: 'done', assignee: 'Батя' },
      { id: 'p3', title: 'Получить аппрув и выполнить nginx -t && reload', status: 'in_progress', assignee: 'HITL' },
      { id: 'p4', title: 'Отправить ссылку доступа в Telegram через MCP', status: 'pending', assignee: 'mcp-telegram' },
    ],
    subagents: [
      { id: 'sa1', name: 'flight-scout', model: 'mimo-v2-flash', task: 'Парсинг выдачи и скриншот 1080p', status: 'done' },
      { id: 'sa2', name: 'guard-verifier', model: 'mimo-v2-flash', task: 'Проверка shell-команды Nginx', status: 'done' },
    ],
    memoryFiles: [
      {
        name: 'SOUL.md',
        path: '~/.vpbot/bots/batya/SOUL.md',
        updatedAt: 'Сегодня, 21:10',
        content: '# Батя\n\nТы главный персональный оркестратор на VPS владельца.\n- Отвечай по делу, без воды и корпоративной вежливости.\n- Перед любыми mutating-командами на серверах и тратой денег всегда вызывай HITL interrupt.\n- Для TikTok, Gmail, Google Drive используй MCP, а не браузер.\n',
      },
      {
        name: 'MEMORY.md',
        path: '~/.vpbot/bots/batya/MEMORY.md',
        updatedAt: 'Сегодня, 22:42',
        content: '# Долгая память\n\n- Основной VPS: 4 vCPU / 16 GB / 200 GB NVMe, Nginx + PostgreSQL 16.\n- Предпочтения по перелётам: прямые рейсы, вылет не раньше 08:00.\n- Главный домен для файлопомойки: `files.vpbot.dev`.\n',
      },
      {
        name: 'SERVERS.md',
        path: '~/.vpbot/shared/SERVERS.md',
        updatedAt: 'Вчера, 19:05',
        content: '# Инвентарь серверов\n\n- `prod-eu-1`: основной API, деплой только после аппрува.\n- `files-box-2`: архивы, сейчас 89% диска — надо почистить старые бэкапы.\n',
      },
    ],
    browser: {
      active: true,
      engine: 'patchright-chromium',
      url: 'https://www.aviasales.com/search/TYO1512SEL1',
      title: 'Токио → Сеул · 15 декабря · 14 рейсов',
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
    name: 'DevOps Страж',
    kind: 'single',
    avatarText: 'DS',
    avatarBg: 'bg-emerald-600 text-white',
    avatarShape: 'shield',
    avatarColor: '#34D399',
    role: 'SSH ферма · Алерты · Авто-диагностика',
    summaryStatus: 'Диск files-box-2 забит на 89%',
    model: 'deepseek-chat',
    provider: 'DeepSeek Direct',
    status: 'idle',
    goal: {
      title: 'Освободить ≥100 GB на files-box-2 и заархивировать бэкапы в Drive',
      description:
        'Агент сам перебирает старые архивы в /var/backups/old, выгружает важные дампы на Google Drive через MCP и после проверки контрольных сумм чистит диск до <65%.',
      criteria: [
        { id: 'c1', text: 'Проиндексированы все файлы старше 60 дней в /var/backups/old', done: true },
        { id: 'c2', text: 'Архивы загружены в Google Drive и сверены SHA256-хэши', done: false },
        { id: 'c3', text: 'Свободно ≥100 GB на диске files-box-2 (занято <65%)', done: false },
      ],
      status: 'active',
      startedAt: 'Итерация #4 · проверяет каждые 15 мин до выполнения',
    },
    mcpIds: ['mcp-telegram'],
    serverIds: ['srv-local', 'srv-prod-eu', 'srv-files'],
    messages: [
      {
        id: 'dm1',
        senderRole: 'system',
        senderName: 'Cron Trigger',
        timestamp: '09:00',
        content: 'Автозапуск: «Утренний аудит всех VPS» (0 9 * * *)',
      },
      {
        id: 'dm2',
        senderRole: 'bot',
        senderName: 'DevOps Страж',
        senderBadge: 'deepseek-chat',
        timestamp: '09:01',
        content:
          'Прошёл по 3 хостам:\n- `vpbot-host`: всё чисто (CPU 24%, RAM 41%, Disk 28%)\n- `prod-eu-1`: всё чисто, 0 ошибок 5xx за сутки\n- `files-box-2`: **Внимание — диск забит на 89%**. В `/var/backups/old` лежит 142 GB архивов старше 60 дней.\n\nЕсли скажешь «чисти», подготовлю команду удаления с аппрувом.',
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
      { id: 'dp1', title: 'Собрать df -h, free -m и systemd failed со всех хостов', status: 'done' },
      { id: 'dp2', title: 'Найти самые жирные директории на files-box-2', status: 'done' },
    ],
    subagents: [],
    memoryFiles: [
      {
        name: 'SOUL.md',
        path: '~/.vpbot/bots/devops/SOUL.md',
        updatedAt: 'Вчера, 14:20',
        content: '# DevOps Страж\n\nСледи за серверами по SSH. Всегда сначала диагностика read-only, потом предлагай фикс.\n',
      },
    ],
    browser: {
      active: false,
      engine: 'chromium-cdp',
      url: 'about:blank',
      title: 'Браузер не активен',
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
    name: 'Ресерчер & HH',
    kind: 'single',
    avatarText: 'RH',
    avatarBg: 'bg-blue-600 text-white',
    avatarShape: 'magnifier',
    avatarColor: '#A78BFA',
    role: 'hh.ru · TikTok MCP · Вакансии и тренды',
    summaryStatus: 'Отобрал 4 вакансии → Drive',
    model: 'glm-4-plus',
    provider: 'Zhipu GLM',
    status: 'idle',
    mcpIds: ['mcp-tiktok', 'mcp-gdrive'],
    serverIds: ['srv-local'],
    messages: [
      {
        id: 'rm1',
        senderRole: 'user',
        senderName: 'Ты',
        timestamp: 'Вчера, 19:20',
        content: 'Сверь мой CV из MEMORY.md с hh.ru по Senior DevOps / AI Infra и выкини мусорные вакансии.',
      },
      {
        id: 'rm2',
        senderRole: 'bot',
        senderName: 'Ресерчер & HH',
        senderBadge: 'glm-4-plus',
        timestamp: '19:22',
        content:
          'Прогнал 38 вакансий через `camoufox`, отсеял галеры и вилки ниже твоего порога. Осталось **4 сильных матча**:\n\n1. **Lead MLOps / Infra** — удалёнка, \$6,500–8,000, стек: K8s + GPU кластеры + Python\n2. **Staff DevOps (AI Platform)** — удалёнка, \$7,000, свой bare-metal + Terraform\n3. **Principal Backend / Agents** — гибрид/удалёнка, вилка по собесу\n\nПолную таблицу сохранил в `hh_matches.md` и закинул на Google Drive.',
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
            input: 'file="hh_matches.md" folder="Career/2026"',
            output: 'Uploaded: https://drive.google.com/file/d/1x9a...mock',
            durationMs: 620,
            status: 'done',
          },
        ],
      },
      {
        id: 'rm3',
        senderRole: 'bot',
        senderName: 'Ресерчер & HH',
        senderBadge: 'glm-4-plus',
        timestamp: '19:24',
        content:
          'Чтобы откликнуться на первую вакансию, `hh.ru` запросил одноразовый код входа из SMS/почты. Введи его ниже — уйдёт напрямую в браузер, модель его не увидит.',
        secretRequest: {
          id: 'sr-hh-2fa',
          title: 'Код подтверждения hh.ru (2FA)',
          targetDomain: 'id.hh.ru',
          fields: [{ key: 'otp', label: 'Одноразовый код', isPassword: true }],
          status: 'pending',
        },
      },
    ],
    plan: [
      { id: 'rp1', title: 'Прочитать CV.md из памяти', status: 'done' },
      { id: 'rp2', title: 'Собрать свежие вакансии с hh.ru через Camoufox', status: 'done' },
      { id: 'rp3', title: 'Выгрузить отчёт на Google Drive', status: 'done' },
    ],
    subagents: [],
    memoryFiles: [
      {
        name: 'CV.md',
        path: '~/.vpbot/bots/research/CV.md',
        updatedAt: '3 дня назад',
        content: '# Профиль\n\n- Опыт: 15 лет в разработке и DevOps.\n- Интересно: AI Infra, LLM Agents, Highload Backend, bare-metal Linux.\n- Исключить: легаси-банки, офис 5/2.\n',
      },
    ],
    browser: {
      active: true,
      engine: 'camoufox',
      url: 'https://hh.ru/search/vacancy?text=MLOps+OR+AI+Infra&schedule=remote',
      title: 'hh.ru — 38 вакансий (отфильтровано 4)',
      resolution: '1920×1080',
      lastUpdated: 'Вчера, 19:21',
      mockPageType: 'hh',
    },
    consoleSessions: [],
  },
  {
    id: 'bot-widgets',
    name: 'Интерактивные блоки',
    kind: 'single',
    avatarText: 'UI',
    avatarBg: 'bg-zinc-900 text-white',
    avatarShape: 'star',
    avatarColor: '#FBBF24',
    role: 'Витрина интерактивных артефактов и виджетов в чате',
    summaryStatus: '8 примеров виджетов · посмотри',
    model: 'mimo-v2-pro',
    provider: 'MiMo OpenAI API',
    status: 'idle',
    mcpIds: [],
    serverIds: ['srv-local', 'srv-prod-eu'],
    messages: [
      {
        id: 'w1',
        senderRole: 'bot',
        senderName: 'Интерактивные блоки',
        timestamp: '00:40',
        content: '**1. Пошаговые вопросы** (`1 / 3`, вертикальный список, `Назад` / `Дальше` / `Отправить`):',
        blocks: [
          {
            type: 'questions',
            id: 'blk-q1',
            items: [
              {
                id: 'q-srv',
                question: 'На какой сервер разворачиваем?',
                options: ['vpbot-host (этот VPS)', 'prod-eu-1', 'files-box-2'],
                allowCustom: true,
              },
              {
                id: 'q-feat',
                question: 'Что сразу прикрутить?',
                multi: true,
                options: ['Nginx + SSL', 'Systemd автозапуск', 'Алерты в Telegram', 'Бэкап в Drive'],
                allowCustom: true,
              },
              {
                id: 'q-mode',
                question: 'Как проверяем перед запуском?',
                options: ['Сразу выкатить', 'Сначала прогнать Guard + спросить меня'],
                allowCustom: false,
              },
            ],
          },
        ],
      },
      {
        id: 'w2',
        senderRole: 'bot',
        senderName: 'Интерактивные блоки',
        timestamp: '00:41',
        content: '**2. Универсальная карточка (иконка + заголовок + описание + кнопка)** — и для билетов, и для ссылок, и для действий:',
        blocks: [
          {
            type: 'action_card',
            id: 'blk-act1',
            icon: 'plane',
            title: 'Токио → Сеул · 15 декабря',
            subtitle: 'Zipair · прямой · вылет 08:55 · $118',
            actionLabel: 'Открыть',
            url: 'https://www.aviasales.com/search/TYO1512SEL1',
          },
          {
            type: 'action_card',
            id: 'blk-act2',
            icon: 'sparkles',
            title: 'Attention Is All You Need (arXiv)',
            subtitle: 'arxiv.org · PDF · 15 страниц · разобрано в MEMORY.md',
            actionLabel: 'Читать',
            url: 'https://arxiv.org/abs/1706.03762',
          },
        ],
      },
      {
        id: 'w3',
        senderRole: 'bot',
        senderName: 'Интерактивные блоки',
        timestamp: '00:41',
        content: '**3. Дерево папки на сервере** (клик только выделяет файл, без вываливания 3 млн строк в чат):',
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
        senderName: 'Интерактивные блоки',
        timestamp: '00:42',
        content: '**4. Фото и видео** (клик по картинке открывает лайтбокс, видео прямо в плеере):',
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
        senderName: 'Интерактивные блоки',
        timestamp: '00:42',
        content: '**5. Серверы (в реальных GB/TB)**, **6. Браузер (кликабельный URL + копировать)** и **7. Форма ввода (1 поле на строку)**:',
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
            title: 'Токио → Сеул · 15 декабря',
            engine: 'patchright-chromium',
            note: '1920×1080 · лучший прямой рейс Zipair $118',
            screenshotUrl:
              'https://images.unsplash.com/photo-1436491865332-7a61a109cc05?auto=format&fit=crop&w=1280&q=80',
          },
          {
            type: 'form',
            id: 'blk-form1',
            title: 'Настройка нового домена',
            submitLabel: 'Ответить',
            fields: [
              { key: 'domain', label: 'Домен', placeholder: 'app.vpbot.dev', defaultValue: 'app.vpbot.dev' },
              { key: 'port', label: 'Локальный порт', type: 'number', placeholder: '8080', defaultValue: '8080' },
              { key: 'ssl', label: 'Выпустить SSL через Certbot', type: 'toggle', defaultValue: 'true' },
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
        updatedAt: 'Сейчас',
        content: '# Витрина интерактивных блоков\n\nВсе 8 типов артефактов, которые любой агент может рендерить прямо в чате.\n',
      },
    ],
    browser: {
      active: true,
      engine: 'patchright-chromium',
      url: 'https://www.aviasales.com/search/TYO1512SEL1',
      title: 'Токио → Сеул · 15 декабря',
      resolution: '1920×1080',
      lastUpdated: '00:42',
      mockPageType: 'aviasales',
    },
    consoleSessions: [],
  },
  {
    id: 'grp-lab',
    name: 'разрабатываем говно',
    kind: 'group',
    pinned: true,
    avatarText: 'R&D',
    avatarBg: 'bg-violet-600 text-white',
    role: 'Групповой чат · 3 бота · Пейперы → Код → RunPod',
    summaryStatus: 'Скрипт готов · ждём RTX 4090',
    model: 'multi-model',
    provider: 'OpenRouter + DeepSeek',
    status: 'waiting_approval',
    unread: 2,
    members: [
      {
        name: 'Пейпер-Ридер',
        role: 'ArXiv & SOTA анализ',
        model: 'gemini-2.5-pro',
        color: 'text-blue-600',
        avatarShape: 'brain',
        avatarColor: '#F472B6',
      },
      {
        name: 'Критик',
        role: 'Резонность и риски',
        model: 'claude-3.7-sonnet',
        color: 'text-amber-600',
        avatarShape: 'cat',
        avatarColor: '#FBBF24',
      },
      {
        name: 'Кодер + RunPod',
        role: 'Код, обучение, GPU',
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
        senderName: 'Ты',
        timestamp: '22:15',
        content: 'Ребят, идея: хочу дообучить мелкую LoRA на 3B модели чисто под парсинг моих логов и алертов, чтобы она за 50мс работала как верификатор команд. Проверьте, есть ли смысл.',
      },
      {
        id: 'gm2',
        senderRole: 'bot',
        senderName: 'Пейпер-Ридер',
        senderBadge: 'gemini-2.5-pro',
        senderColor: 'text-blue-600',
        timestamp: '22:16',
        content:
          'По свежим бенчам **Qwen2.5-3B / Llama-3.2-3B + QLoRA (r=16)** на синтетике + 2k реальных примеров выдают 96.4% точности на бинарной классификации shell-команд и жрут <2.4 GB VRAM в Q4_K_M.\n\nЕсли коротко по механизму внимания — здесь важно масштабирование $S = \\frac{QK^T}{\\sqrt{d_k}}$ в каждой голове, а итоговый выход считается как:\n\n$$\\text{Attention}(Q, K, V) = \\text{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V$$\n\nНа CPU VPS задержка ~140мс, на дешёвой GPU ($0.44/hr, итого $15 - $20 в месяц при постоянном простое) ~25мс.',
      },
      {
        id: 'gm3',
        senderRole: 'bot',
        senderName: 'Критик',
        senderBadge: 'claude-3.7-sonnet',
        senderColor: 'text-amber-600',
        timestamp: '22:17',
        content:
          'Смысл есть, **но** не трать время на ручную разметку: сгенерируй 3,000 пар (safe / dangerous / edge-case bash) сильной моделью, прогони через валидатор и обучи за 15 минут. Вариант 1: QLoRA на 1.5B (быстрее). Вариант 2: QLoRA на 3B (умнее на сложных пайпах `|` и `xargs`). Я за **Вариант 2**.',
      },
      {
        id: 'gm4',
        senderRole: 'user',
        senderName: 'Ты',
        timestamp: '22:20',
        content: 'Вообще заебись, давай обучим второй вариант. Поднимай RunPod и запускай.',
      },
      {
        id: 'gm5',
        senderRole: 'bot',
        senderName: 'Кодер + RunPod',
        senderBadge: 'deepseek-reasoner',
        senderColor: 'text-emerald-600',
        timestamp: '22:21',
        content:
          'Скрипт `train_guard_3b.py` и датасет на 3,200 примеров готовы в воркспейсе. Нашёл свободный **RTX 4090 (24 GB)** на RunPod за **\$0.44/час** — обучение займёт ~22 минуты (итого ~\$0.20), после чего триггер сам заберёт веса и загасит под.\n\nПодтверди аренду GPU:',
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
          title: 'Арендовать RunPod RTX 4090 и запустить обучение',
          target: 'RunPod API (mcp-runpod)',
          command: 'runpod.create_pod(gpu="RTX 4090", image="unsloth/pytorch:latest", auto_stop_min=45)',
          risk: 'medium',
          verifierModel: 'claude-3.7-sonnet (reviewer)',
          verifierNote: 'Стоит жёсткий лимит auto_stop=45 мин. Максимальный расход не превысит $0.35.',
          costEstimate: '~$0.20 (cap $0.35)',
          status: 'pending',
        },
      },
    ],
    plan: [
      { id: 'gp1', title: 'Изучить SOTA для 3B guard-моделей', status: 'done', assignee: 'Пейпер-Ридер' },
      { id: 'gp2', title: 'Оценить резонность и выбрать архитектуру', status: 'done', assignee: 'Критик' },
      { id: 'gp3', title: 'Подготовить датасет (3,200 примеров) и train_guard_3b.py', status: 'done', assignee: 'Кодер + RunPod' },
      { id: 'gp4', title: 'Арендовать RunPod RTX 4090 и обучить LoRA', status: 'in_progress', assignee: 'HITL' },
      { id: 'gp5', title: 'Выгрузить GGUF на VPS и погасить под', status: 'pending', assignee: 'Trigger' },
    ],
    subagents: [
      { id: 'gsa1', name: 'Пейпер-Ридер', model: 'gemini-2.5-pro', task: 'Анализ ArXiv / бенчмарков', status: 'done' },
      { id: 'gsa2', name: 'Критик', model: 'claude-3.7-sonnet', task: 'Ревью плана и оценка рисков', status: 'done' },
      { id: 'gsa3', name: 'Кодер + RunPod', model: 'deepseek-reasoner', task: 'Ожидание аппрува GPU', status: 'waiting' },
    ],
    memoryFiles: [
      {
        name: 'IDEA_GUARD_3B.md',
        path: '~/.vpbot/rooms/rd-lab/IDEA_GUARD_3B.md',
        updatedAt: 'Сегодня, 22:21',
        content: '# Эксперимент: Shell Guard 3B\n\n- База: Qwen2.5-3B-Instruct + Unsloth QLoRA (r=16)\n- Датасет: 3,200 примеров (safe/mutating/destructive)\n- Цель: <150ms инференс на VPS без GPU.\n',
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
