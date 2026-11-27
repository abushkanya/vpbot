import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import 'pdfjs-dist/web/pdf_viewer.css';
import {
  MessageSquarePlus,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { DocumentAnnotation } from '../types';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfAnnotatorProps {
  annotations: DocumentAnnotation[];
  onAddAnnotation: (ann: Omit<DocumentAnnotation, 'id'>) => void;
  onRemoveAnnotation: (id: string) => void;
}

interface PdfPageItemProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  containerWidth: number;
  scale: number;
  scrollRoot: HTMLDivElement | null;
  onBecomeVisible: (pageNum: number) => void;
}

const PdfPageItem: React.FC<PdfPageItemProps> = React.memo(
  ({ pdfDoc, pageNumber, containerWidth, scale, scrollRoot, onBecomeVisible }) => {
    const wrapperRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const textLayerRef = useRef<HTMLDivElement>(null);
    const [inView, setInView] = useState(pageNumber <= 2);
    const [dims, setDims] = useState<{ w: number; h: number }>({
      w: Math.max(260, containerWidth - 32),
      h: Math.round(Math.max(260, containerWidth - 32) * 1.294),
    });

    // Lazy-trigger rendering when page nears viewport + track current page
    useEffect(() => {
      const el = wrapperRef.current;
      if (!el) return;
      const io = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry) return;
          if (entry.isIntersecting) {
            setInView(true);
            if (entry.intersectionRatio >= 0.35) {
              onBecomeVisible(pageNumber);
            }
          }
        },
        {
          root: scrollRoot,
          rootMargin: '450px 0px',
          threshold: [0, 0.35, 0.6],
        }
      );
      io.observe(el);
      return () => io.disconnect();
    }, [scrollRoot, pageNumber, onBecomeVisible]);

    useEffect(() => {
      if (!inView || !canvasRef.current || !textLayerRef.current) return;
      let cancelled = false;
      let renderTask: pdfjsLib.RenderTask | null = null;

      const render = async () => {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const availableW = Math.max(260, containerWidth - 32);
        const baseViewport = page.getViewport({ scale: 1 });
        const fitScale = (availableW / baseViewport.width) * scale;
        const viewport = page.getViewport({ scale: fitScale });

        setDims({ w: Math.floor(viewport.width), h: Math.floor(viewport.height) });

        const canvas = canvasRef.current!;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        renderTask = page.render({ canvasContext: ctx, viewport, canvas });
        try {
          await renderTask.promise;
        } catch {
          return;
        }
        if (cancelled) return;

        const textLayerDiv = textLayerRef.current!;
        textLayerDiv.innerHTML = '';
        textLayerDiv.style.width = `${viewport.width}px`;
        textLayerDiv.style.height = `${viewport.height}px`;
        textLayerDiv.style.setProperty('--scale-factor', String(fitScale));

        const textContent = await page.getTextContent();
        if (cancelled) return;

        const textLayer = new pdfjsLib.TextLayer({
          textContentSource: textContent,
          container: textLayerDiv,
          viewport,
        });
        await textLayer.render();
      };

      render();

      return () => {
        cancelled = true;
        renderTask?.cancel();
      };
    }, [inView, pdfDoc, pageNumber, containerWidth, scale]);

    return (
      <div
        ref={wrapperRef}
        data-page-number={pageNumber}
        className="vp-pdf-page relative bg-white shadow-sm border border-zinc-200/80 shrink-0"
        style={{ width: dims.w, minHeight: dims.h }}
      >
        <canvas ref={canvasRef} className="block" />
        <div
          ref={textLayerRef}
          className="textLayer absolute inset-0 overflow-hidden select-text"
        />
        <span className="absolute bottom-1.5 right-2 pointer-events-none font-mono text-[10px] text-zinc-300">
          {pageNumber}
        </span>
      </div>
    );
  }
);

export const PdfAnnotator: React.FC<PdfAnnotatorProps> = ({
  annotations,
  onAddAnnotation,
  onRemoveAnnotation,
}) => {
  const pdfUrl = '/attention.pdf';
  const docTitle = 'attention.pdf';

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [numPages, setNumPages] = useState(0);
  const [scale, setScale] = useState(1.0);
  const [containerWidth, setContainerWidth] = useState(400);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [pendingSelection, setPendingSelection] = useState<{
    quote: string;
    location: string;
    x: number;
    y: number;
  } | null>(null);
  const [showCommentBox, setShowCommentBox] = useState(false);
  const [commentInput, setCommentInput] = useState('');

  const containerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  // Watch panel resize so all PDF pages crisply refit
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    setContainerWidth(Math.floor(el.clientWidth || 400));
    let timer: number | undefined;
    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0]?.contentRect.width ?? 400);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        setContainerWidth((prev) => (Math.abs(prev - w) > 8 ? w : prev));
      }, 90);
    });
    ro.observe(el);
    return () => {
      window.clearTimeout(timer);
      ro.disconnect();
    };
  }, []);

  // Ctrl + Wheel zoom directly inside the PDF viewport
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const delta = e.deltaY < 0 ? 0.12 : -0.12;
        setScale((prev) =>
          Math.max(0.5, Math.min(3.0, Number((prev + delta).toFixed(2))))
        );
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Close floating selection popover on Escape or outside click
  useEffect(() => {
    if (!pendingSelection) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPendingSelection(null);
        setShowCommentBox(false);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        popoverRef.current &&
        !popoverRef.current.contains(target) &&
        !target?.closest('.textLayer')
      ) {
        setPendingSelection(null);
        setShowCommentBox(false);
      }
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [pendingSelection]);

  // Load PDF document
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    const task = pdfjsLib.getDocument({ url: pdfUrl });
    task.promise
      .then((doc) => {
        if (cancelled) return;
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setCurrentPage(1);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(String(err?.message ?? 'Не удалось загрузить PDF'));
        setLoading(false);
      });

    return () => {
      cancelled = true;
      task.destroy();
    };
  }, [pdfUrl]);

  const handleMouseUp = () => {
    const sel = window.getSelection();
    const text = sel?.toString().replace(/\s+/g, ' ').trim() ?? '';
    if (!sel || sel.rangeCount === 0 || text.length < 2) return;

    const anchorEl =
      sel.anchorNode instanceof HTMLElement
        ? sel.anchorNode
        : sel.anchorNode?.parentElement;
    const pageEl = anchorEl?.closest('.vp-pdf-page') as HTMLElement | null;
    if (!pageEl) return;

    const detectedPage = pageEl.dataset.pageNumber ?? String(currentPage);
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    const clampedX = Math.max(
      160,
      Math.min(window.innerWidth - 180, rect.left + rect.width / 2)
    );
    const preferAbove = rect.top > 110;
    const y = preferAbove ? rect.top - 10 : rect.bottom + 10;

    setPendingSelection({
      quote: text.slice(0, 260),
      location: `Стр. ${detectedPage}`,
      x: clampedX,
      y,
    });
    setShowCommentBox(false);
  };

  const handleSubmitAnnotation = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingSelection || !commentInput.trim()) return;
    onAddAnnotation({
      docTitle,
      location: pendingSelection.location,
      quote: pendingSelection.quote,
      comment: commentInput.trim(),
    });
    setPendingSelection(null);
    setCommentInput('');
    setShowCommentBox(false);
    window.getSelection()?.removeAllRanges();
  };

  const pageNumbers = Array.from({ length: numPages }, (_, i) => i + 1);

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Toolbar */}
      <div className="px-3 py-2 border-b border-zinc-200/70 bg-white flex items-center justify-between gap-2 text-xs shrink-0">
        <span className="font-mono text-[11.5px] font-medium text-zinc-800 truncate">
          {docTitle}
        </span>

        <div className="flex items-center gap-1 shrink-0">
          <span className="font-mono text-[11px] text-zinc-500 tabular-nums px-1">
            Стр. {currentPage} / {numPages || '–'}
          </span>

          <span className="w-px h-3.5 bg-zinc-200 mx-1" />

          <button
            type="button"
            onClick={() => setScale((s) => Math.max(0.5, Number((s - 0.15).toFixed(2))))}
            title="Уменьшить (Ctrl + колесо)"
            className="p-1 rounded-md hover:bg-zinc-100 text-zinc-600 cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setScale(1.0)}
            title="Сбросить масштаб"
            className="font-mono text-[10.5px] text-zinc-500 hover:text-zinc-900 tabular-nums px-1 cursor-pointer"
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            onClick={() => setScale((s) => Math.min(3.0, Number((s + 0.15).toFixed(2))))}
            title="Увеличить (Ctrl + колесо)"
            className="p-1 rounded-md hover:bg-zinc-100 text-zinc-600 cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Continuous Scroll All-Pages PDF Viewport */}
      <div
        ref={containerRef}
        onMouseUp={handleMouseUp}
        onScroll={() => {
          if (pendingSelection && !showCommentBox) {
            setPendingSelection(null);
          }
        }}
        className="flex-1 overflow-auto p-4 bg-zinc-100/70 flex flex-col items-center gap-4"
      >
        {loading && (
          <div className="py-12 text-xs text-zinc-400">Загружаю PDF…</div>
        )}
        {error && <div className="py-12 text-xs text-red-600">{error}</div>}

        {!loading &&
          !error &&
          pdfDoc &&
          pageNumbers.map((num) => (
            <PdfPageItem
              key={num}
              pdfDoc={pdfDoc}
              pageNumber={num}
              containerWidth={containerWidth}
              scale={scale}
              scrollRoot={containerRef.current}
              onBecomeVisible={setCurrentPage}
            />
          ))}
      </div>

      {/* Floating Selection Popover anchored right at highlighted text */}
      {pendingSelection &&
        createPortal(
          <div
            ref={popoverRef}
            className="fixed z-50 -translate-x-1/2 -translate-y-full"
            style={{ left: pendingSelection.x, top: pendingSelection.y }}
          >
            {!showCommentBox ? (
              <div className="rounded-xl bg-zinc-900 text-white shadow-xl p-1 flex items-center gap-1 text-xs">
                <button
                  type="button"
                  onClick={() => setShowCommentBox(true)}
                  className="px-2.5 py-1 rounded-lg hover:bg-zinc-800 font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <MessageSquarePlus className="w-3.5 h-3.5" /> Комментировать
                </button>
              </div>
            ) : (
              <form
                onSubmit={handleSubmitAnnotation}
                className="w-72 rounded-xl bg-white border border-zinc-200 shadow-2xl p-2.5 space-y-2 text-xs"
              >
                <div className="text-[10.5px] text-zinc-400 border-l-2 border-zinc-900 pl-2 line-clamp-2 italic">
                  {pendingSelection.location}: «{pendingSelection.quote}»
                </div>
                <input
                  autoFocus
                  value={commentInput}
                  onChange={(e) => setCommentInput(e.target.value)}
                  placeholder="Что поправить… (Enter)"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 focus:outline-none focus:border-zinc-400"
                />
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setPendingSelection(null);
                      setShowCommentBox(false);
                    }}
                    className="px-2 py-1 text-zinc-500 hover:bg-zinc-100 rounded-md cursor-pointer"
                  >
                    Отмена
                  </button>
                  <button
                    type="submit"
                    className="px-2.5 py-1 rounded-md bg-zinc-900 text-white font-medium cursor-pointer"
                  >
                    Добавить
                  </button>
                </div>
              </form>
            )}
          </div>,
          document.body
        )}

      {/* Accumulated Comments Tray */}
      {annotations.length > 0 && (
        <div className="border-t border-zinc-200/80 bg-white p-3 space-y-2 max-h-40 overflow-y-auto shrink-0">
          <div className="text-[11px] font-medium text-zinc-400">
            Комментарии ({annotations.length}) — уйдут в чат при отправке
          </div>
          {annotations.map((a) => (
            <div
              key={a.id}
              className="p-2 rounded-lg bg-[#FAFAFA] border border-zinc-200/70 flex items-start justify-between gap-2 text-[11.5px]"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="text-[10.5px] font-mono text-zinc-400 truncate">
                  {a.location} · «{a.quote}»
                </div>
                <div className="text-zinc-800">{a.comment}</div>
              </div>
              <button
                type="button"
                onClick={() => onRemoveAnnotation(a.id)}
                className="p-1 text-zinc-400 hover:text-red-600 cursor-pointer shrink-0"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
