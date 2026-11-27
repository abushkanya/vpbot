import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface SelectOption {
  value: string;
  label: string;
}

interface SelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  className?: string;
  mono?: boolean;
}

export const Select: React.FC<SelectProps> = ({
  value,
  options,
  onChange,
  className = '',
  mono = false,
}) => {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{
    top: number;
    left?: number;
    right?: number;
    minWidth: number;
  } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  const selected = options.find((o) => o.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const updatePos = () => {
      const rect = btnRef.current?.getBoundingClientRect();
      if (!rect) return;
      const minWidth = Math.max(rect.width, 160);
      const spaceBelow = window.innerHeight - rect.bottom;
      const estHeight = Math.min(options.length * 32 + 12, 240);
      const top =
        spaceBelow < estHeight && rect.top > estHeight
          ? rect.top - estHeight - 4
          : rect.bottom + 4;

      const alignRight = rect.left + rect.width / 2 > window.innerWidth / 2;
      if (alignRight) {
        setPos({
          top: Math.max(8, top),
          right: Math.max(8, window.innerWidth - rect.right),
          minWidth,
        });
      } else {
        setPos({
          top: Math.max(8, top),
          left: Math.max(8, rect.left),
          minWidth,
        });
      }
    };
    updatePos();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('resize', updatePos);
    window.addEventListener('scroll', updatePos, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('resize', updatePos);
      window.removeEventListener('scroll', updatePos, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, options.length]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white hover:border-zinc-300 text-zinc-800 text-xs transition-colors focus:outline-none focus:border-zinc-400 cursor-pointer ${
          mono ? 'font-mono text-[11px]' : ''
        } ${className}`}
      >
        <span className="truncate">{selected?.label ?? value}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-zinc-400 shrink-0 transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open &&
        pos &&
        createPortal(
          <>
            <div
              className="fixed inset-0 z-[90]"
              onClick={() => setOpen(false)}
            />
            <div
              style={{
                top: pos.top,
                left: pos.left,
                right: pos.right,
                minWidth: pos.minWidth,
                maxWidth: 'calc(100vw - 16px)',
              }}
              className="fixed z-[91] max-h-60 overflow-y-auto rounded-xl border border-zinc-200 bg-white shadow-xl p-1 space-y-0.5"
            >
              {options.map((opt) => {
                const active = opt.value === value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                    }}
                    className={`w-full px-2.5 py-1.5 rounded-lg text-left text-xs flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                      mono ? 'font-mono text-[11px]' : ''
                    } ${
                      active
                        ? 'bg-zinc-900 text-white font-medium'
                        : 'text-zinc-800 hover:bg-zinc-100'
                    }`}
                  >
                    <span className="truncate">{opt.label}</span>
                    {active && <Check className="w-3 h-3 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </>,
          document.body
        )}
    </>
  );
};
