import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { Check, Copy } from 'lucide-react';
import type { FormulaCopyMode } from '../types';

interface MarkdownMessageProps {
  content: string;
  formulaCopyMode: FormulaCopyMode;
  isUser?: boolean;
}

/**
 * Safely preprocesses LaTeX delimiters while protecting currency like "$15 - $20",
 * "$118", "$6,500–8,000", "$0.44/hr" from being misparsed as inline math.
 */
function preprocessMathAndCurrency(raw: string): string {
  // Split out fenced code blocks and inline code so we never alter code
  const segments = raw.split(/(```[\s\S]*?```|`[^`\n]+`)/g);

  return segments
    .map((seg, idx) => {
      // Odd indices are code blocks/inline code
      if (idx % 2 === 1) return seg;

      // Normalize \[ ... \] -> $$\n...\n$$ and \( ... \) -> $ ... $
      let text = seg
        .replace(/\\\[([\s\S]*?)\\\]/g, (_, body) => `\n$$\n${body.trim()}\n$$\n`)
        .replace(/\\\(([\s\S]*?)\\\)/g, (_, body) => `$${body}$`);

      // Protect display math $$...$$ and force multiline format so remark-math always emits display mode
      const displayBlocks: string[] = [];
      text = text.replace(/\$\$([\s\S]*?)\$\$/g, (_, body) => {
        const token = `__VP_DISP_MATH_${displayBlocks.length}__`;
        displayBlocks.push(`\n$$\n${body.trim()}\n$$\n`);
        return token;
      });

      // Escape currency dollars:
      // 1) Already escaped \$ stays \$
      // 2) Any $ immediately followed by a digit (e.g. $15, $118, $0.44, $6,500)
      //    UNLESS it's a tight math expression like $2x+1$ or $10^6$ (contains math chars/letters before closing $ without prose)
      text = text.replace(
        /(^|[^\\])\$(?=\d)/g,
        (match, prefix, offset, full) => {
          const rest = full.slice(offset + match.length);
          const nextDollar = rest.indexOf('$');
          if (nextDollar !== -1) {
            const inner = rest.slice(0, nextDollar);
            // Only treat as inline math if short, single-line, contains a real math operator/latex/variable,
            // and does NOT look like currency range ("15 - ", "118**, прямой...")
            const looksLikeMath =
              inner.length > 0 &&
              inner.length <= 40 &&
              !/\n/.test(inner) &&
              !/[а-яА-ЯёЁ]/.test(inner) &&
              !/^\d[\d.,\s–—-]*$/.test(inner) &&
              /[a-zA-Z\\^_=<>]/.test(inner) &&
              !/\s$/.test(inner);
            if (looksLikeMath) {
              return match;
            }
          }
          return `${prefix}\\$`;
        }
      );

      // Restore display math blocks
      text = text.replace(
        /__VP_DISP_MATH_(\d+)__/g,
        (_, i) => displayBlocks[Number(i)]
      );

      return text;
    })
    .join('');
}

async function copyFormulaToClipboard(
  latex: string,
  mathml: string | null,
  isDisplay: boolean,
  mode: FormulaCopyMode
) {
  const delimited = isDisplay ? `$$\n${latex}\n$$` : `$${latex}$`;

  if (mode === 'dual' && mathml && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      const htmlBlob = new Blob([mathml], { type: 'text/html' });
      const textBlob = new Blob([delimited], { type: 'text/plain' });
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': htmlBlob,
          'text/plain': textBlob,
        }),
      ]);
      return;
    } catch {
      // Fall back to plain text below
    }
  }

  const textToCopy =
    mode === 'mathml' && mathml
      ? mathml
      : mode === 'latex-raw'
      ? latex
      : delimited;

  await navigator.clipboard.writeText(textToCopy);
}

const CodeBlock: React.FC<{ children: React.ReactNode; className?: string }> = ({
  children,
  className,
}) => {
  const [copied, setCopied] = useState(false);
  const codeText = String(children).replace(/\n$/, '');
  const lang = className?.replace('language-', '') ?? '';

  const handleCopy = () => {
    navigator.clipboard.writeText(codeText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="my-2.5 rounded-xl border border-zinc-200/90 bg-[#FAFAFA] overflow-hidden">
      <div className="px-3 py-1.5 border-b border-zinc-200/70 flex items-center justify-between text-[11px] font-mono text-zinc-400">
        <span>{lang || 'code'}</span>
        <button
          onClick={handleCopy}
          className="flex items-center gap-1 hover:text-zinc-800 transition-colors cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-emerald-600" />
              <span className="text-emerald-600">Скопировано</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" />
              <span>Копировать</span>
            </>
          )}
        </button>
      </div>
      <pre className="p-3 overflow-x-auto text-[12px] font-mono leading-relaxed text-zinc-800">
        <code>{codeText}</code>
      </pre>
    </div>
  );
};

export const MarkdownMessage: React.FC<MarkdownMessageProps> = React.memo(
  ({ content, formulaCopyMode, isUser = false }) => {
    const [copiedToast, setCopiedToast] = useState<{ x: number; y: number } | null>(
      null
    );

    const processed = useMemo(() => preprocessMathAndCurrency(content), [content]);

    const handleClick = async (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement;
      const katexEl = target.closest('.katex-display, .katex') as HTMLElement | null;
      if (!katexEl) return;

      const isDisplay = katexEl.classList.contains('katex-display');
      const annotation = katexEl.querySelector(
        'annotation[encoding="application/x-tex"]'
      );
      const mathEl = katexEl.querySelector('.katex-mathml math');

      const latex = annotation?.textContent?.trim();
      if (!latex) return;

      e.stopPropagation();
      await copyFormulaToClipboard(
        latex,
        mathEl ? mathEl.outerHTML : null,
        isDisplay,
        formulaCopyMode
      );

      setCopiedToast({ x: e.clientX, y: e.clientY });
      setTimeout(() => setCopiedToast(null), 1300);
    };

    return (
      <div
        onClick={handleClick}
        className={`vp-markdown text-[14px] leading-[1.65] break-words ${
          isUser ? 'text-zinc-900' : 'text-zinc-800'
        }`}
      >
        <ReactMarkdown
          remarkPlugins={[
            [remarkGfm, { singleTilde: false }],
            [remarkMath, { singleDollarTextMath: true }],
          ]}
          rehypePlugins={[rehypeKatex]}
          components={{
            p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
            strong: ({ children }) => (
              <strong className="font-semibold text-zinc-950">{children}</strong>
            ),
            ul: ({ children }) => (
              <ul className="list-disc pl-5 mb-2 space-y-1 last:mb-0">{children}</ul>
            ),
            ol: ({ children }) => (
              <ol className="list-decimal pl-5 mb-2 space-y-1 last:mb-0">{children}</ol>
            ),
            li: ({ children }) => <li className="leading-relaxed">{children}</li>,
            a: ({ href, children }) => (
              <a
                href={href}
                target="_blank"
                rel="noreferrer"
                className="text-blue-600 hover:underline underline-offset-2"
              >
                {children}
              </a>
            ),
            img: ({ src, alt }) => (
              <a href={src} target="_blank" rel="noreferrer" className="inline-block my-1.5">
                <img
                  src={src}
                  alt={alt || 'image'}
                  className="max-h-64 max-w-full rounded-xl border border-zinc-200/80 object-contain bg-white shadow-2xs hover:opacity-95 transition-opacity"
                />
              </a>
            ),
            blockquote: ({ children }) => (
              <blockquote className="border-l-2 border-zinc-300 pl-3 my-2 text-zinc-600">
                {children}
              </blockquote>
            ),
            table: ({ children }) => (
              <div className="my-2.5 overflow-x-auto rounded-lg border border-zinc-200">
                <table className="w-full text-xs text-left border-collapse">
                  {children}
                </table>
              </div>
            ),
            th: ({ children }) => (
              <th className="px-3 py-2 bg-zinc-50 font-semibold text-zinc-700 border-b border-zinc-200">
                {children}
              </th>
            ),
            td: ({ children }) => (
              <td className="px-3 py-2 border-b border-zinc-100 text-zinc-700">
                {children}
              </td>
            ),
            code: ({ className, children, ...props }) => {
              const isBlock = Boolean(className) || String(children).includes('\n');
              if (isBlock) {
                return <CodeBlock className={className}>{children}</CodeBlock>;
              }
              return (
                <code
                  {...props}
                  className="px-1.5 py-0.5 rounded-md bg-zinc-100 text-zinc-800 font-mono text-[12.5px]"
                >
                  {children}
                </code>
              );
            },
            pre: ({ children }) => <>{children}</>,
          }}
        >
          {processed}
        </ReactMarkdown>

        {copiedToast &&
          createPortal(
            <div
              className="fixed z-50 pointer-events-none whitespace-nowrap px-2.5 py-1 rounded-lg bg-zinc-900 text-white text-[11px] font-medium shadow-lg -translate-x-1/2 -translate-y-full"
              style={{ left: copiedToast.x, top: copiedToast.y - 10 }}
            >
              Формула скопирована ✓
            </div>,
            document.body
          )}
      </div>
    );
  }
);
