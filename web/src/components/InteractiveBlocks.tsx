import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  Folder,
  Globe,
  Plane,
  Play,
  Server,
  Sparkles,
  X,
} from 'lucide-react';
import type { FileTreeNode, InteractiveBlock, OpenedDocument } from '../types';
import { useI18n } from '../lib/i18n';

interface InteractiveBlocksProps {
  blocks: InteractiveBlock[];
  isAnswered?: boolean;
  onOpenBrowser?: () => void;
  onOpenDocument?: (doc: OpenedDocument) => void;
  onSendReply?: (text: string) => void;
}

/* 1. Stepped Question Wizard: one question at a time, vertical option rows separated by lines, Back / Next / Submit */
const QuestionsBlock: React.FC<{
  block: Extract<InteractiveBlock, { type: 'questions' }>;
  isAnswered?: boolean;
  onSendReply?: (text: string) => void;
}> = ({ block, isAnswered, onSendReply }) => {
  const { t } = useI18n();
  const [step, setStep] = useState(0);
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [customText, setCustomText] = useState<Record<string, string>>({});
  const [submitted, setSubmitted] = useState(Boolean(isAnswered));

  const isDone = submitted || Boolean(isAnswered);

  const total = block.items.length;
  const current = block.items[step];
  const picked = selected[current.id] ?? [];
  const isLast = step === total - 1;

  const toggleOption = (opt: string) => {
    if (submitted) return;
    setSelected((prev) => {
      const curr = prev[current.id] ?? [];
      if (current.multi) {
        return {
          ...prev,
          [current.id]: curr.includes(opt)
            ? curr.filter((x) => x !== opt)
            : [...curr, opt],
        };
      }
      return { ...prev, [current.id]: [opt] };
    });
  };

  if (isDone) {
    return (
      <div className="rounded-xl border border-zinc-200/80 bg-[#FAFAFA] px-3.5 py-2 text-xs flex items-center justify-between">
        <span className="text-emerald-700 font-medium flex items-center gap-1.5">
          <Check className="w-3.5 h-3.5" /> {t('blocks.replySent')}
        </span>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-zinc-200 bg-white overflow-hidden text-xs">
      {/* Header with step counter top-right */}
      <div className="px-3.5 py-2.5 bg-[#FAFAFA] border-b border-zinc-200/70 flex items-center justify-between gap-3">
        <span className="font-medium text-zinc-900">
          {current.question}
          {current.multi && (
            <span className="text-zinc-400 font-normal ml-1.5">{t('blocks.multiSelectHint')}</span>
          )}
        </span>
        <span className="font-mono text-[11px] text-zinc-400 shrink-0 tabular-nums">
          {step + 1} / {total}
        </span>
      </div>

      {/* Vertical rows with hairline dividers */}
      <div className="divide-y divide-zinc-200/70">
        {current.options.map((opt) => {
          const active = picked.includes(opt);
          return (
            <button
              key={opt}
              type="button"
              onClick={() => toggleOption(opt)}
              className={`w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                active ? 'bg-zinc-100/90 text-zinc-950 font-medium' : 'hover:bg-zinc-50 text-zinc-700'
              }`}
            >
              <span>{opt}</span>
              <span
                className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                  active
                    ? 'border-zinc-900 bg-zinc-900 text-white'
                    : 'border-zinc-300 bg-white'
                }`}
              >
                {active && <Check className="w-2.5 h-2.5" />}
              </span>
            </button>
          );
        })}

        {current.allowCustom && (
          <div className="px-3.5 py-2">
            <input
              value={customText[current.id] ?? ''}
              onChange={(e) =>
                setCustomText((prev) => ({ ...prev, [current.id]: e.target.value }))
              }
              placeholder={t('blocks.customOptionPlaceholder')}
              className="w-full bg-transparent text-xs text-zinc-900 placeholder:text-zinc-400 focus:outline-none py-0.5"
            />
          </div>
        )}
      </div>

      {/* Footer navigation: Back / Next / Submit */}
      <div className="px-3.5 py-2.5 bg-[#FAFAFA] border-t border-zinc-200/70 flex items-center justify-between">
        <div>
          {step > 0 && (
            <button
              type="button"
              onClick={() => setStep((s) => s - 1)}
              className="px-3 py-1.5 rounded-lg text-zinc-600 hover:bg-zinc-200/60 font-medium cursor-pointer transition-colors"
            >
              {t('common.back')}
            </button>
          )}
        </div>

        {isLast ? (
          <button
            type="button"
            onClick={() => {
              setSubmitted(true);
              if (onSendReply) {
                const summary = block.items
                  .map((it) => {
                    const ans = [...(selected[it.id] ?? [])];
                    const custom = (customText[it.id] ?? '').trim();
                    if (custom) ans.push(custom);
                    return `• ${it.question}: ${ans.length ? ans.join(', ') : '—'}`;
                  })
                  .join('\n');
                onSendReply(summary);
              }
            }}
            className="px-3.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium cursor-pointer transition-colors"
          >
            {t('common.send')}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setStep((s) => s + 1)}
            className="px-3.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium cursor-pointer transition-colors"
          >
            {t('blocks.next')}
          </button>
        )}
      </div>
    </div>
  );
};

/* 2. Clean interactive SVG Chart */
const ChartBlock: React.FC<{
  block: Extract<InteractiveBlock, { type: 'chart' }>;
}> = ({ block }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const w = 480;
  const h = 130;
  const padX = 16;
  const padY = 16;
  const values = block.points.map((p) => p.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;

  const coords = block.points.map((p, i) => {
    const x = padX + (i / Math.max(block.points.length - 1, 1)) * (w - padX * 2);
    const y = h - padY - ((p.value - min) / span) * (h - padY * 2);
    return { x, y, ...p };
  });

  const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x},${c.y}`).join(' ');
  const areaPath = `${linePath} L${coords[coords.length - 1].x},${h - padY} L${coords[0].x},${h - padY} Z`;
  const active = hoverIdx !== null ? coords[hoverIdx] : coords[coords.length - 1];

  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-3.5 text-xs space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <div>
          <span className="font-medium text-zinc-900">{block.title}</span>
          {block.subtitle && <span className="text-zinc-400 ml-2">{block.subtitle}</span>}
        </div>
        <div className="font-mono text-zinc-900 font-semibold tabular-nums">
          {active.label}: {active.value}
          {block.unit}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="w-full h-32 overflow-visible"
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id={`grad-${block.id}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#18181B" stopOpacity="0.12" />
            <stop offset="100%" stopColor="#18181B" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={areaPath} fill={`url(#grad-${block.id})`} />
        <path d={linePath} fill="none" stroke="#18181B" strokeWidth="1.75" />
        {coords.map((c, i) => (
          <g key={c.label} onMouseEnter={() => setHoverIdx(i)} className="cursor-pointer">
            <circle cx={c.x} cy={c.y} r="10" fill="transparent" />
            <circle
              cx={c.x}
              cy={c.y}
              r={hoverIdx === i ? 4 : 2.5}
              fill={hoverIdx === i ? '#18181B' : '#FFFFFF'}
              stroke="#18181B"
              strokeWidth="1.5"
            />
          </g>
        ))}
      </svg>

      <div className="flex justify-between font-mono text-[10px] text-zinc-400">
        <span>{block.points[0]?.label}</span>
        <span>{block.points[Math.floor(block.points.length / 2)]?.label}</span>
        <span>{block.points[block.points.length - 1]?.label}</span>
      </div>
    </div>
  );
};

/* 3. Interactive Folder & File Tree (selects file cleanly without dumping 3M lines inline) */
const TreeNodeRow: React.FC<{
  node: FileTreeNode;
  depth: number;
  selectedName: string | null;
  onSelect: (name: string) => void;
}> = ({ node, depth, selectedName, onSelect }) => {
  const [open, setOpen] = useState(depth === 0);

  if (node.type === 'dir') {
    return (
      <div>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="w-full flex items-center gap-1.5 py-1 px-1.5 rounded-md hover:bg-zinc-100 text-zinc-800 cursor-pointer text-left"
          style={{ paddingLeft: `${depth * 14 + 6}px` }}
        >
          {open ? (
            <ChevronDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
          )}
          <Folder className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
          <span className="font-mono text-[11.5px] font-medium">{node.name}/</span>
        </button>
        {open &&
          node.children?.map((child) => (
            <TreeNodeRow
              key={child.name}
              node={child}
              depth={depth + 1}
              selectedName={selectedName}
              onSelect={onSelect}
            />
          ))}
      </div>
    );
  }

  const isSelected = selectedName === node.name;
  return (
    <button
      type="button"
      onClick={() => onSelect(isSelected ? '' : node.name)}
      className={`w-full flex items-center justify-between gap-2 py-1 px-1.5 rounded-md cursor-pointer text-left transition-colors ${
        isSelected
          ? 'bg-zinc-900 text-white'
          : 'hover:bg-zinc-100 text-zinc-700'
      }`}
      style={{ paddingLeft: `${depth * 14 + 22}px` }}
    >
      <span className="flex items-center gap-1.5 min-w-0">
        <FileCode2
          className={`w-3.5 h-3.5 shrink-0 ${
            isSelected ? 'text-zinc-300' : 'text-zinc-400'
          }`}
        />
        <span className="font-mono text-[11.5px] truncate">{node.name}</span>
      </span>
      {node.size && (
        <span
          className={`font-mono text-[10px] shrink-0 ${
            isSelected ? 'text-zinc-300' : 'text-zinc-400'
          }`}
        >
          {node.size}
        </span>
      )}
    </button>
  );
};

const FolderBlock: React.FC<{
  block: Extract<InteractiveBlock, { type: 'folder' }>;
}> = ({ block }) => {
  const { t } = useI18n();
  const [selectedName, setSelectedName] = useState<string>('');

  return (
    <div className="rounded-xl border border-zinc-200 bg-white overflow-hidden text-xs">
      <div className="px-3 py-2 border-b border-zinc-100 bg-[#FAFAFA] flex items-center justify-between gap-2">
        <span className="font-mono text-[11px] text-zinc-500">{block.rootPath}</span>
        {selectedName && (
          <span className="font-mono text-[10.5px] text-zinc-700">
            {t('blocks.selectedItem', { name: selectedName })}
          </span>
        )}
      </div>
      <div className="p-2">
        {block.nodes.map((n) => (
          <TreeNodeRow
            key={n.name}
            node={n}
            depth={0}
            selectedName={selectedName || null}
            onSelect={setSelectedName}
          />
        ))}
      </div>
    </div>
  );
};

/* 4. Universal Action Card (Icon + Title + Subtitle + Action Button) */
const ActionCardBlock: React.FC<{
  block: Extract<InteractiveBlock, { type: 'action_card' }>;
  onOpenDocument?: (doc: OpenedDocument) => void;
  onSendReply?: (text: string) => void;
}> = ({ block, onOpenDocument, onSendReply }) => {
  const { t } = useI18n();
  const iconEl = () => {
    switch (block.icon) {
      case 'plane':
        return <Plane className="w-4 h-4 text-zinc-700" />;
      case 'server':
        return <Server className="w-4 h-4 text-zinc-700" />;
      case 'file':
        return <FileCode2 className="w-4 h-4 text-zinc-700" />;
      case 'sparkles':
        return <Sparkles className="w-4 h-4 text-zinc-700" />;
      default:
        return <Globe className="w-4 h-4 text-zinc-700" />;
    }
  };

  const isLocalPdf = Boolean(
    block.url &&
      (block.url.toLowerCase().endsWith('.pdf') || block.url.includes('/uploads/')) &&
      block.url.toLowerCase().includes('.pdf')
  );

  return (
    <div className="rounded-xl border border-zinc-200 bg-white px-3.5 py-3 flex items-center justify-between gap-3 text-xs">
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-9 h-9 rounded-lg bg-[#FAFAFA] border border-zinc-200/80 flex items-center justify-center shrink-0">
          {iconEl()}
        </div>
        <div className="min-w-0">
          <div className="font-semibold text-[13px] text-zinc-900 truncate">
            {block.title}
          </div>
          <div className="text-[11.5px] text-zinc-500 truncate mt-0.5">
            {block.subtitle}
          </div>
        </div>
      </div>

      {isLocalPdf && block.url && onOpenDocument ? (
        <button
          type="button"
          onClick={() =>
            onOpenDocument({
              kind: 'pdf',
              title: block.title || block.url!.split('/').pop() || 'document.pdf',
              url: block.url!,
            })
          }
          className="px-3 py-1.5 rounded-lg border border-zinc-200 hover:bg-zinc-50 text-zinc-800 font-medium shrink-0 cursor-pointer transition-colors"
        >
          {t('common.open')}
        </button>
      ) : block.url ? (
        <a
          href={block.url}
          target="_blank"
          rel="noreferrer"
          className="px-3 py-1.5 rounded-lg border border-zinc-200 hover:bg-zinc-50 text-zinc-800 font-medium flex items-center gap-1.5 shrink-0 transition-colors"
        >
          <span>{block.actionLabel}</span>
          <ExternalLink className="w-3 h-3 text-zinc-400" />
        </a>
      ) : (
        <button
          type="button"
          onClick={() => onSendReply?.(block.actionLabel)}
          className="px-3 py-1.5 rounded-lg border border-zinc-200 hover:bg-zinc-50 text-zinc-800 font-medium shrink-0 cursor-pointer transition-colors"
        >
          {block.actionLabel}
        </button>
      )}
    </div>
  );
};

/* 5. Server Snapshot Block (real GB / TB sizes) */
const ServersBlock: React.FC<{
  block: Extract<InteractiveBlock, { type: 'servers' }>;
}> = ({ block }) => (
  <div className="rounded-xl border border-zinc-200 bg-white divide-y divide-zinc-100 text-xs overflow-hidden">
    {block.nodes.map((n) => (
      <div key={n.name} className="px-3.5 py-2.5 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              n.status === 'ok' ? 'bg-emerald-500' : 'bg-amber-500'
            }`}
          />
          <Server className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
          <span className="font-medium text-zinc-900 truncate">{n.name}</span>
          <span className="font-mono text-[11px] text-zinc-400 hidden sm:inline">
            {n.host}
          </span>
        </div>
        <div className="flex items-center gap-3 font-mono text-[11px] text-zinc-600 shrink-0">
          <span>CPU {n.cpu}%</span>
          <span>RAM {n.ramUsed}</span>
          <span className={n.diskPct > 80 ? 'text-amber-600 font-semibold' : ''}>
            {n.diskUsed}
          </span>
        </div>
      </div>
    ))}
  </div>
);

/* 6. Inline Browser Card with clickable URL, copy button, and actual 16:9 screenshot */
const BrowserCardBlock: React.FC<{
  block: Extract<InteractiveBlock, { type: 'browser_card' }>;
}> = ({ block }) => {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [zoomed, setZoomed] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(block.url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  return (
    <div className="rounded-xl border border-zinc-200 bg-white overflow-hidden text-xs">
      <div className="px-3 py-2 border-b border-zinc-100 bg-[#FAFAFA] flex items-center justify-between gap-2">
        <a
          href={block.url}
          target="_blank"
          rel="noreferrer"
          className="flex items-center gap-1.5 min-w-0 text-zinc-600 hover:text-zinc-900 hover:underline underline-offset-2"
        >
          <Globe className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
          <span className="font-mono text-[11px] truncate">{block.url}</span>
          <ExternalLink className="w-3 h-3 text-zinc-400 shrink-0" />
        </a>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleCopy}
            title={t('blocks.copyLink')}
            className="text-zinc-400 hover:text-zinc-800 cursor-pointer flex items-center gap-1"
          >
            {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
          </button>
          <span className="font-mono text-[10px] text-zinc-400">{block.engine}</span>
        </div>
      </div>

      {block.screenshotUrl && (
        <button
          type="button"
          onClick={() => setZoomed(true)}
          className="block w-full aspect-video bg-zinc-100 overflow-hidden cursor-zoom-in"
        >
          <img
            src={block.screenshotUrl}
            alt={block.title}
            className="w-full h-full object-cover"
          />
        </button>
      )}

      {zoomed &&
        block.screenshotUrl &&
        createPortal(
          <div
            className="fixed inset-0 z-50 bg-zinc-950/80 backdrop-blur-xs flex items-center justify-center p-6"
            onClick={() => setZoomed(false)}
          >
            <button
              type="button"
              onClick={() => setZoomed(false)}
              className="absolute top-4 right-4 w-9 h-9 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
            <img
              src={block.screenshotUrl}
              alt={block.title}
              className="max-w-full max-h-full rounded-xl shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            />
          </div>,
          document.body
        )}
    </div>
  );
};

/* 7. Media Block (Generated Photos with Lightbox + Video player) */
const MediaBlock: React.FC<{
  block: Extract<InteractiveBlock, { type: 'media' }>;
}> = ({ block }) => {
  const { t } = useI18n();
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
      {block.items.map((item, idx) => (
        <div
          key={idx}
          className="rounded-xl border border-zinc-200 bg-white overflow-hidden flex flex-col"
        >
          {item.kind === 'image' ? (
            <button
              type="button"
              onClick={() => setLightboxUrl(item.url)}
              className="relative aspect-video bg-zinc-100 overflow-hidden cursor-zoom-in group"
            >
              <img
                src={item.url}
                alt={item.title}
                className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform"
              />
            </button>
          ) : (
            <div className="relative aspect-video bg-zinc-950 flex items-center justify-center">
              <video
                src={item.url}
                controls
                playsInline
                className="w-full h-full object-cover"
              />
              {!item.url && (
                <div className="text-zinc-400 flex items-center gap-1.5">
                  <Play className="w-4 h-4" /> {t('blocks.video')}
                </div>
              )}
            </div>
          )}
          <div className="px-3 py-2 flex items-center justify-between gap-2 border-t border-zinc-100">
            <div className="min-w-0">
              <div className="font-medium text-zinc-900 truncate">{item.title}</div>
              {item.meta && (
                <div className="text-[10.5px] font-mono text-zinc-400 truncate">
                  {item.meta}
                </div>
              )}
            </div>
            <a
              href={item.url}
              download
              target="_blank"
              rel="noreferrer"
              title={t('common.download')}
              className="p-1 text-zinc-400 hover:text-zinc-900 shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
      ))}

      {lightboxUrl &&
        createPortal(
          <div
            className="fixed inset-0 z-50 bg-zinc-950/80 backdrop-blur-xs flex items-center justify-center p-6"
            onClick={() => setLightboxUrl(null)}
          >
            <button
              type="button"
              onClick={() => setLightboxUrl(null)}
              className="absolute top-4 right-4 w-9 h-9 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
            <img
              src={lightboxUrl}
              alt="preview"
              className="max-w-full max-h-full rounded-xl shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            />
          </div>,
          document.body
        )}
    </div>
  );
};

/* 8. Single-column Structured Input Form */
const FormBlock: React.FC<{
  block: Extract<InteractiveBlock, { type: 'form' }>;
  isAnswered?: boolean;
  onSendReply?: (text: string) => void;
}> = ({ block, isAnswered, onSendReply }) => {
  const { t } = useI18n();
  const [vals, setVals] = useState<Record<string, string>>(() =>
    Object.fromEntries(block.fields.map((f) => [f.key, f.defaultValue ?? '']))
  );
  const [done, setDone] = useState(Boolean(isAnswered));
  const isDone = done || Boolean(isAnswered);

  return (
    <div className="rounded-xl border border-zinc-200 bg-[#FAFAFA] p-3.5 text-xs space-y-3">
      <div className="font-medium text-zinc-900">{block.title}</div>
      {isDone ? (
        <div className="text-[11px] text-emerald-700 flex items-center gap-1 font-medium">
          <Check className="w-3.5 h-3.5" /> {t('blocks.replySent')}
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setDone(true);
            if (onSendReply) {
              const summary = block.fields
                .map((f) => `• ${f.label}: ${vals[f.key] ?? ''}`)
                .join('\n');
              onSendReply(`${block.title}\n${summary}`);
            }
          }}
          className="space-y-2.5"
        >
          <div className="space-y-2.5">
            {block.fields.map((f) =>
              f.type === 'toggle' ? (
                <label
                  key={f.key}
                  className="flex items-center gap-2 text-zinc-700 cursor-pointer pt-0.5"
                >
                  <input
                    type="checkbox"
                    checked={vals[f.key] === 'true'}
                    onChange={(e) =>
                      setVals((prev) => ({
                        ...prev,
                        [f.key]: e.target.checked ? 'true' : 'false',
                      }))
                    }
                    className="accent-zinc-900 w-3.5 h-3.5 cursor-pointer"
                  />
                  <span>{f.label}</span>
                </label>
              ) : (
                <div key={f.key} className="space-y-1">
                  <label className="text-[11px] text-zinc-500 block">{f.label}</label>
                  <input
                    type={f.type ?? 'text'}
                    value={vals[f.key] ?? ''}
                    onChange={(e) =>
                      setVals((prev) => ({ ...prev, [f.key]: e.target.value }))
                    }
                    placeholder={f.placeholder}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white font-mono text-xs focus:outline-none focus:border-zinc-400"
                  />
                </div>
              )
            )}
          </div>
          <button
            type="submit"
            className="px-3.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium cursor-pointer"
          >
            {block.submitLabel}
          </button>
        </form>
      )}
    </div>
  );
};

export const InteractiveBlocks: React.FC<InteractiveBlocksProps> = ({
  blocks,
  isAnswered,
  onOpenDocument,
  onSendReply,
}) => {
  return (
    <div className="mt-2.5 space-y-2.5">
      {blocks.map((block) => {
        switch (block.type) {
          case 'questions':
            return (
              <QuestionsBlock
                key={block.id}
                block={block}
                isAnswered={isAnswered}
                onSendReply={onSendReply}
              />
            );
          case 'chart':
            return <ChartBlock key={block.id} block={block} />;
          case 'folder':
            return <FolderBlock key={block.id} block={block} />;
          case 'action_card':
            return (
              <ActionCardBlock
                key={block.id}
                block={block}
                onOpenDocument={onOpenDocument}
                onSendReply={onSendReply}
              />
            );
          case 'servers':
            return <ServersBlock key={block.id} block={block} />;
          case 'browser_card':
            return <BrowserCardBlock key={block.id} block={block} />;
          case 'media':
            return <MediaBlock key={block.id} block={block} />;
          case 'form':
            return (
              <FormBlock
                key={block.id}
                block={block}
                isAnswered={isAnswered}
                onSendReply={onSendReply}
              />
            );
        }
      })}
    </div>
  );
};
