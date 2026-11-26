import React, { useState } from 'react';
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
  Server,
} from 'lucide-react';
import type { FileTreeNode, InteractiveBlock } from '../types';

interface InteractiveBlocksProps {
  blocks: InteractiveBlock[];
  onOpenBrowser?: () => void;
}

/* 1. Multi-question selector (single / multi + custom input) */
const QuestionsBlock: React.FC<{
  block: Extract<InteractiveBlock, { type: 'questions' }>;
}> = ({ block }) => {
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [customText, setCustomText] = useState<Record<string, string>>({});
  const [submitted, setSubmitted] = useState(false);

  const toggleOption = (qId: string, opt: string, multi?: boolean) => {
    if (submitted) return;
    setSelected((prev) => {
      const curr = prev[qId] ?? [];
      if (multi) {
        return {
          ...prev,
          [qId]: curr.includes(opt) ? curr.filter((x) => x !== opt) : [...curr, opt],
        };
      }
      return { ...prev, [qId]: [opt] };
    });
  };

  return (
    <div className="rounded-xl border border-zinc-200 bg-[#FAFAFA] p-3.5 text-xs space-y-4">
      {block.title && (
        <div className="font-medium text-zinc-900">{block.title}</div>
      )}

      {block.items.map((item, idx) => {
        const picked = selected[item.id] ?? [];
        return (
          <div key={item.id} className="space-y-2">
            <div className="text-zinc-800 font-medium">
              {idx + 1}. {item.question}
              {item.multi && (
                <span className="text-zinc-400 font-normal ml-1.5">(можно несколько)</span>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {item.options.map((opt) => {
                const active = picked.includes(opt);
                return (
                  <button
                    key={opt}
                    type="button"
                    disabled={submitted}
                    onClick={() => toggleOption(item.id, opt, item.multi)}
                    className={`px-2.5 py-1.5 rounded-lg border text-xs transition-colors cursor-pointer ${
                      active
                        ? 'border-zinc-900 bg-zinc-900 text-white font-medium'
                        : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300'
                    }`}
                  >
                    {opt}
                  </button>
                );
              })}
            </div>
            {item.allowCustom && !submitted && (
              <input
                value={customText[item.id] ?? ''}
                onChange={(e) =>
                  setCustomText((prev) => ({ ...prev, [item.id]: e.target.value }))
                }
                placeholder="Свой вариант…"
                className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white text-xs focus:outline-none focus:border-zinc-400"
              />
            )}
          </div>
        );
      })}

      <div className="pt-1 flex items-center justify-between">
        {submitted ? (
          <span className="text-[11px] text-emerald-700 flex items-center gap-1 font-medium">
            <Check className="w-3.5 h-3.5" /> Ответы отправлены агенту
          </span>
        ) : (
          <button
            type="button"
            onClick={() => setSubmitted(true)}
            className="px-3.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium cursor-pointer"
          >
            Отправить ответы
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
          {block.subtitle && (
            <span className="text-zinc-400 ml-2">{block.subtitle}</span>
          )}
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

/* 3. Interactive Folder & File Tree */
const TreeNodeRow: React.FC<{
  node: FileTreeNode;
  depth: number;
  selectedFile: FileTreeNode | null;
  onSelectFile: (n: FileTreeNode) => void;
}> = ({ node, depth, selectedFile, onSelectFile }) => {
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
              selectedFile={selectedFile}
              onSelectFile={onSelectFile}
            />
          ))}
      </div>
    );
  }

  const isSelected = selectedFile?.name === node.name;
  return (
    <button
      type="button"
      onClick={() => onSelectFile(node)}
      className={`w-full flex items-center justify-between gap-2 py-1 px-1.5 rounded-md cursor-pointer text-left ${
        isSelected ? 'bg-zinc-200/70 text-zinc-900' : 'hover:bg-zinc-100 text-zinc-700'
      }`}
      style={{ paddingLeft: `${depth * 14 + 22}px` }}
    >
      <span className="flex items-center gap-1.5 min-w-0">
        <FileCode2 className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
        <span className="font-mono text-[11.5px] truncate">{node.name}</span>
      </span>
      {node.size && (
        <span className="font-mono text-[10px] text-zinc-400 shrink-0">{node.size}</span>
      )}
    </button>
  );
};

const FolderBlock: React.FC<{
  block: Extract<InteractiveBlock, { type: 'folder' }>;
}> = ({ block }) => {
  const [selectedFile, setSelectedFile] = useState<FileTreeNode | null>(null);

  return (
    <div className="rounded-xl border border-zinc-200 bg-white overflow-hidden text-xs">
      <div className="px-3 py-2 border-b border-zinc-100 bg-[#FAFAFA] font-mono text-[11px] text-zinc-500">
        {block.rootPath}
      </div>
      <div className="p-2">
        {block.nodes.map((n) => (
          <TreeNodeRow
            key={n.name}
            node={n}
            depth={0}
            selectedFile={selectedFile}
            onSelectFile={setSelectedFile}
          />
        ))}
      </div>
      {selectedFile?.preview && (
        <div className="border-t border-zinc-200/70 bg-[#FAFAFA] p-3">
          <div className="text-[10.5px] font-mono text-zinc-400 mb-1.5">
            {selectedFile.name}
          </div>
          <pre className="font-mono text-[11px] text-zinc-800 overflow-x-auto whitespace-pre-wrap">
            {selectedFile.preview}
          </pre>
        </div>
      )}
    </div>
  );
};

/* 4. Artifact / Diff Preview */
const ArtifactBlock: React.FC<{
  block: Extract<InteractiveBlock, { type: 'artifact' }>;
}> = ({ block }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(block.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="rounded-xl border border-zinc-200 bg-white overflow-hidden text-xs">
      <div className="px-3 py-2 border-b border-zinc-100 bg-[#FAFAFA] flex items-center justify-between gap-2">
        <span className="font-mono font-medium text-zinc-800 flex items-center gap-1.5">
          <FileCode2 className="w-3.5 h-3.5 text-zinc-500" />
          {block.filename}
        </span>
        <div className="flex items-center gap-2 text-[11px] text-zinc-500">
          <button
            type="button"
            onClick={handleCopy}
            className="hover:text-zinc-900 flex items-center gap-1 cursor-pointer"
          >
            {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
            <span>{copied ? 'Скопировано' : 'Копировать'}</span>
          </button>
          <button
            type="button"
            className="hover:text-zinc-900 flex items-center gap-1 cursor-pointer"
          >
            <Download className="w-3 h-3" />
          </button>
        </div>
      </div>
      <div className="p-3 font-mono text-[11.5px] leading-relaxed overflow-x-auto">
        {block.mode === 'diff' ? (
          block.content.split('\n').map((line, i) => (
            <div
              key={i}
              className={`px-1.5 -mx-1.5 rounded-xs whitespace-pre ${
                line.startsWith('+')
                  ? 'bg-emerald-50 text-emerald-800'
                  : line.startsWith('-')
                  ? 'bg-red-50 text-red-700'
                  : 'text-zinc-600'
              }`}
            >
              {line}
            </div>
          ))
        ) : (
          <pre className="text-zinc-800 whitespace-pre">{block.content}</pre>
        )}
      </div>
    </div>
  );
};

/* 5. Server Snapshot Block */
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
          <span>RAM {n.ram}%</span>
          <span className={n.disk > 80 ? 'text-amber-600 font-semibold' : ''}>
            Disk {n.disk}%
          </span>
        </div>
      </div>
    ))}
  </div>
);

/* 6. Inline Browser Card */
const BrowserCardBlock: React.FC<{
  block: Extract<InteractiveBlock, { type: 'browser_card' }>;
  onOpenBrowser?: () => void;
}> = ({ block, onOpenBrowser }) => (
  <div className="rounded-xl border border-zinc-200 bg-white overflow-hidden text-xs">
    <div className="px-3 py-2 border-b border-zinc-100 bg-[#FAFAFA] flex items-center justify-between gap-2">
      <div className="flex items-center gap-1.5 min-w-0">
        <Globe className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
        <span className="font-mono text-[11px] text-zinc-500 truncate">{block.url}</span>
      </div>
      <span className="font-mono text-[10px] text-zinc-400 shrink-0">{block.engine}</span>
    </div>
    <div className="p-3.5 flex items-center justify-between gap-4">
      <div className="space-y-0.5 min-w-0">
        <div className="font-medium text-zinc-900 truncate">{block.title}</div>
        <div className="text-[11px] text-zinc-500">{block.note}</div>
      </div>
      {onOpenBrowser && (
        <button
          type="button"
          onClick={onOpenBrowser}
          className="px-2.5 py-1.5 rounded-lg border border-zinc-200 hover:bg-zinc-50 text-zinc-700 font-medium shrink-0 cursor-pointer"
        >
          Открыть экран
        </button>
      )}
    </div>
  </div>
);

/* 7. Rich Links Block */
const LinksBlock: React.FC<{
  block: Extract<InteractiveBlock, { type: 'links' }>;
}> = ({ block }) => (
  <div className="rounded-xl border border-zinc-200 bg-white divide-y divide-zinc-100 text-xs overflow-hidden">
    {block.items.map((item) => (
      <a
        key={item.url}
        href={item.url}
        target="_blank"
        rel="noreferrer"
        className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-[#FAFAFA] transition-colors"
      >
        <div className="min-w-0">
          <div className="font-medium text-zinc-900 truncate">{item.title}</div>
          <div className="text-[11px] text-zinc-400 truncate">
            {item.domain}
            {item.note ? ` · ${item.note}` : ''}
          </div>
        </div>
        <ExternalLink className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
      </a>
    ))}
  </div>
);

/* 8. Structured Form Block */
const FormBlock: React.FC<{
  block: Extract<InteractiveBlock, { type: 'form' }>;
}> = ({ block }) => {
  const [vals, setVals] = useState<Record<string, string>>(() =>
    Object.fromEntries(block.fields.map((f) => [f.key, f.defaultValue ?? '']))
  );
  const [done, setDone] = useState(false);

  return (
    <div className="rounded-xl border border-zinc-200 bg-[#FAFAFA] p-3.5 text-xs space-y-3">
      <div className="font-medium text-zinc-900">{block.title}</div>
      {done ? (
        <div className="text-[11px] text-emerald-700 flex items-center gap-1 font-medium">
          <Check className="w-3.5 h-3.5" /> Параметры переданы агенту
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setDone(true);
          }}
          className="space-y-2.5"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {block.fields.map((f) =>
              f.type === 'toggle' ? (
                <label
                  key={f.key}
                  className="sm:col-span-2 flex items-center gap-2 text-zinc-700 cursor-pointer pt-1"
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
  onOpenBrowser,
}) => {
  return (
    <div className="mt-2.5 space-y-2.5">
      {blocks.map((block) => {
        switch (block.type) {
          case 'questions':
            return <QuestionsBlock key={block.id} block={block} />;
          case 'chart':
            return <ChartBlock key={block.id} block={block} />;
          case 'folder':
            return <FolderBlock key={block.id} block={block} />;
          case 'artifact':
            return <ArtifactBlock key={block.id} block={block} />;
          case 'servers':
            return <ServersBlock key={block.id} block={block} />;
          case 'browser_card':
            return (
              <BrowserCardBlock
                key={block.id}
                block={block}
                onOpenBrowser={onOpenBrowser}
              />
            );
          case 'links':
            return <LinksBlock key={block.id} block={block} />;
          case 'form':
            return <FormBlock key={block.id} block={block} />;
        }
      })}
    </div>
  );
};
