import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import 'pdfjs-dist/web/pdf_viewer.css';
import {
  MessageSquarePlus,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { DocumentAnnotation, HighlightRect } from '../types';
import { useI18n } from '../lib/i18n';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfAnnotatorProps {
  title?: string;
  url?: string;
  annotations: DocumentAnnotation[];
  onAddAnnotation: (ann: Omit<DocumentAnnotation, 'id'>) => void;
  onRemoveAnnotation: (id: string) => void;
  onClose?: () => void;
}

interface PdfPageItemProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  containerWidth: number;
  scale: number;
  scrollRoot: HTMLDivElement | null;
  pageAnnotations: DocumentAnnotation[];
  activeAnnotationId: string | null;
  onSelectAnnotation: (ann: DocumentAnnotation, anchorRect: DOMRect) => void;
  onBecomeVisible: (pageNum: number) => void;
}

const PdfPageItem: React.FC<PdfPageItemProps> = React.memo(
  ({
    pdfDoc,
    pageNumber,
    containerWidth,
    scale,
    scrollRoot,
    pageAnnotations,
    activeAnnotationId,
    onSelectAnnotation,
    onBecomeVisible,
  }) => {
    const wrapperRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const textLayerRef = useRef<HTMLDivElement>(null);
    const [inView, setInView] = useState(pageNumber <= 2);
    const [dims, setDims] = useState<{ w: number; h: number }>({
      w: Math.max(260, containerWidth - 32),
      h: Math.round(Math.max(260, containerWidth - 32) * 1.294),
    });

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
        textLayerDiv.style.setProperty('--total-scale-factor', String(fitScale));
        textLayerDiv.style.setProperty('--scale-factor', String(fitScale));

        const textContent = await page.getTextContent();
        if (cancelled) return;

        const textLayer = new pdfjsLib.TextLayer({
          textContentSource: textContent,
          container: textLayerDiv,
          viewport,
        });
        await textLayer.render();

        const endOfContent = document.createElement('div');
        endOfContent.className = 'endOfContent';
        textLayerDiv.appendChild(endOfContent);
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

        {/* Persistent Highlight Overlay for saved annotations (scales cleanly with zoom & resize) */}
        {pageAnnotations.length > 0 && (
          <div className="absolute inset-0 pointer-events-none z-[1]">
            {pageAnnotations.map((ann) => {
              const isSelected = activeAnnotationId === ann.id;
              return (ann.rects ?? []).map((r, rIdx) => (
                <div
                  key={`${ann.id}-${rIdx}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectAnnotation(ann, e.currentTarget.getBoundingClientRect());
                  }}
                  title={ann.comment}
                  className={`absolute pointer-events-auto cursor-pointer rounded-[2px] transition-colors ${
                    isSelected
                      ? 'bg-amber-400/50 border-b-2 border-amber-600'
                      : 'bg-amber-300/35 hover:bg-amber-300/55 border-b border-amber-500/70'
                  }`}
                  style={{
                    left: `${r.x * 100}%`,
                    top: `${r.y * 100}%`,
                    width: `${r.w * 100}%`,
                    height: `${r.h * 100}%`,
                  }}
                />
              ));
            })}
          </div>
        )}

        <div
          ref={textLayerRef}
          onMouseDown={(e) => e.currentTarget.classList.add('selecting')}
          onMouseUp={(e) => e.currentTarget.classList.remove('selecting')}
          onMouseLeave={(e) => e.currentTarget.classList.remove('selecting')}
          className="textLayer absolute inset-0 overflow-hidden select-text z-[2]"
        />

        {/* Margin badges on the right edge of the page for quick click access */}
        {pageAnnotations.length > 0 && (
          <div className="absolute inset-0 pointer-events-none z-[3]">
            {pageAnnotations.map((ann, idx) => {
              const first = ann.rects?.[0];
              if (!first) return null;
              const isSelected = activeAnnotationId === ann.id;
              return (
                <button
                  key={ann.id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectAnnotation(ann, e.currentTarget.getBoundingClientRect());
                  }}
                  title={ann.comment}
                  className={`absolute right-1.5 -translate-y-1/2 pointer-events-auto w-5 h-5 rounded-full text-[10px] font-mono font-semibold flex items-center justify-center shadow-xs transition-transform cursor-pointer ${
                    isSelected
                      ? 'bg-zinc-900 text-white scale-110'
                      : 'bg-amber-400 hover:bg-amber-500 text-zinc-950'
                  }`}
                  style={{ top: `${(first.y + first.h / 2) * 100}%` }}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>
        )}

        <span className="absolute bottom-1.5 right-2 pointer-events-none font-mono text-[10px] text-zinc-300">
          {pageNumber}
        </span>
      </div>
    );
  }
);

export const PdfAnnotator: React.FC<PdfAnnotatorProps> = ({
  title = 'attention.pdf',
  url = '/attention.pdf',
  annotations,
  onAddAnnotation,
  onRemoveAnnotation,
  onClose,
}) => {
  const { t } = useI18n();
  const pdfUrl = url;
  const docTitle = title;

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
    pageNumber: number;
    rects: HighlightRect[];
    x: number;
    y: number;
  } | null>(null);
  const [showCommentBox, setShowCommentBox] = useState(false);
  const [commentInput, setCommentInput] = useState('');

  const [inspectingAnn, setInspectingAnn] = useState<{
    ann: DocumentAnnotation;
    x: number;
    y: number;
  } | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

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

  // Close popovers on Escape or outside click
  useEffect(() => {
    if (!pendingSelection && !inspectingAnn) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPendingSelection(null);
        setShowCommentBox(false);
        setInspectingAnn(null);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (popoverRef.current && popoverRef.current.contains(target)) return;
      if (!target?.closest('.textLayer')) {
        setPendingSelection(null);
        setShowCommentBox(false);
      }
      setInspectingAnn(null);
    };
    const onSelectionChange = () => {
      if (showCommentBox) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || (sel.toString().trim().length < 2)) {
        setPendingSelection(null);
      }
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, [pendingSelection, inspectingAnn, showCommentBox]);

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
        setError(String(err?.message ?? t('pdf.loadError')));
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
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed || text.length < 2) {
      if (!showCommentBox) setPendingSelection(null);
      return;
    }

    const anchorEl =
      sel.anchorNode instanceof HTMLElement
        ? sel.anchorNode
        : sel.anchorNode?.parentElement;
    const pageEl = anchorEl?.closest('.vp-pdf-page') as HTMLElement | null;
    if (!pageEl) {
      if (!showCommentBox) setPendingSelection(null);
      return;
    }

    const pageRect = pageEl.getBoundingClientRect();
    const range = sel.getRangeAt(0);
    const rawRects = Array.from(range.getClientRects()).filter(
      (r) => r.width > 1 && r.height > 1
    );

    const normalizedRects: HighlightRect[] = rawRects.map((r) => ({
      x: Math.max(0, (r.left - pageRect.left) / pageRect.width),
      y: Math.max(0, (r.top - pageRect.top) / pageRect.height),
      w: Math.min(1, r.width / pageRect.width),
      h: Math.min(1, r.height / pageRect.height),
    }));

    const detectedPage = Number(pageEl.dataset.pageNumber ?? currentPage);
    const bbox = range.getBoundingClientRect();
    const clampedX = Math.max(
      160,
      Math.min(window.innerWidth - 180, bbox.left + bbox.width / 2)
    );
    const preferAbove = bbox.top > 110;
    const y = preferAbove ? bbox.top - 10 : bbox.bottom + 10;

    setInspectingAnn(null);
    setPendingSelection({
      quote: text.slice(0, 260),
      location: t('pdf.pageShort', { page: detectedPage }),
      pageNumber: detectedPage,
      rects: normalizedRects,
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
      pageNumber: pendingSelection.pageNumber,
      rects: pendingSelection.rects,
      quote: pendingSelection.quote,
      comment: commentInput.trim(),
    });
    setPendingSelection(null);
    setCommentInput('');
    setShowCommentBox(false);
    window.getSelection()?.removeAllRanges();
  };

  const scrollToPage = (pageNum?: number) => {
    if (!pageNum || !containerRef.current) return;
    const el = containerRef.current.querySelector(
      `[data-page-number="${pageNum}"]`
    );
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const pageNumbers = Array.from({ length: numPages }, (_, i) => i + 1);

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Toolbar */}
      <div className="h-13 px-3.5 border-b border-zinc-200/70 bg-white flex items-center justify-between gap-2 text-xs shrink-0">
        <span className="font-mono text-[11.5px] font-medium text-zinc-800 truncate">
          {docTitle}
        </span>

        <div className="flex items-center gap-1 shrink-0">
          <span className="font-mono text-[11px] text-zinc-500 tabular-nums px-1">
            {t('pdf.pageOf', { current: currentPage, total: numPages || '–' })}
          </span>

          <span className="w-px h-3.5 bg-zinc-200 mx-1" />

          <button
            type="button"
            onClick={() => setScale((s) => Math.max(0.5, Number((s - 0.15).toFixed(2))))}
            title={t('pdf.zoomOut')}
            className="p-1 rounded-md hover:bg-zinc-100 text-zinc-600 cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setScale(1.0)}
            title={t('pdf.zoomReset')}
            className="font-mono text-[10.5px] text-zinc-500 hover:text-zinc-900 tabular-nums px-1 cursor-pointer"
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            onClick={() => setScale((s) => Math.min(3.0, Number((s + 0.15).toFixed(2))))}
            title={t('pdf.zoomIn')}
            className="p-1 rounded-md hover:bg-zinc-100 text-zinc-600 cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>

          {onClose && (
            <>
              <span className="w-px h-3.5 bg-zinc-200 mx-1" />
              <button
                type="button"
                onClick={onClose}
                title={t('pdf.closeViewer')}
                className="p-1 rounded-md hover:bg-zinc-100 text-zinc-400 hover:text-zinc-900 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </>
          )}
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
          if (inspectingAnn) {
            setInspectingAnn(null);
          }
        }}
        className="flex-1 overflow-auto p-4 bg-zinc-100/70 flex flex-col items-center gap-4"
      >
        {loading && (
          <div className="py-12 text-xs text-zinc-400">{t('pdf.loading')}</div>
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
              pageAnnotations={annotations.filter((a) => a.pageNumber === num)}
              activeAnnotationId={inspectingAnn?.ann.id ?? null}
              onSelectAnnotation={(ann, rect) => {
                setPendingSelection(null);
                setInspectingAnn({
                  ann,
                  x: Math.max(150, Math.min(window.innerWidth - 160, rect.left + rect.width / 2)),
                  y: rect.top - 8,
                });
              }}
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
                  <MessageSquarePlus className="w-3.5 h-3.5" /> {t('pdf.comment')}
                </button>
              </div>
            ) : (
              <form
                onSubmit={handleSubmitAnnotation}
                className="w-72 rounded-xl bg-white border border-zinc-200 shadow-2xl p-2.5 space-y-2 text-xs"
              >
                <div className="text-[10.5px] text-zinc-400 border-l-2 border-amber-500 pl-2 line-clamp-2 italic">
                  {pendingSelection.location}: «{pendingSelection.quote}»
                </div>
                <input
                  autoFocus
                  value={commentInput}
                  onChange={(e) => setCommentInput(e.target.value)}
                  placeholder={t('pdf.commentPlaceholder')}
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
                    {t('common.cancel')}
                  </button>
                  <button
                    type="submit"
                    className="px-2.5 py-1 rounded-md bg-zinc-900 text-white font-medium cursor-pointer"
                  >
                    {t('common.add')}
                  </button>
                </div>
              </form>
            )}
          </div>,
          document.body
        )}

      {/* Floating Inspector Popover when clicking an existing yellow highlight or margin badge */}
      {inspectingAnn &&
        createPortal(
          <div
            ref={popoverRef}
            className="fixed z-50 -translate-x-1/2 -translate-y-full w-64 rounded-xl bg-white border border-zinc-200 shadow-2xl p-2.5 space-y-1.5 text-xs"
            style={{ left: inspectingAnn.x, top: inspectingAnn.y }}
          >
            <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono text-zinc-400">
              <span>{inspectingAnn.ann.location}</span>
              <button
                type="button"
                onClick={() => {
                  onRemoveAnnotation(inspectingAnn.ann.id);
                  setInspectingAnn(null);
                }}
                className="text-zinc-400 hover:text-red-600 cursor-pointer"
                title={t('pdf.deleteComment')}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="text-[11px] text-zinc-500 border-l-2 border-amber-400 pl-2 line-clamp-2 italic">
              «{inspectingAnn.ann.quote}»
            </div>
            <div className="text-zinc-900 font-medium">{inspectingAnn.ann.comment}</div>
          </div>,
          document.body
        )}

      {/* Accumulated Comments Tray (click jumps straight to that PDF page) */}
      {annotations.length > 0 && (
        <div className="border-t border-zinc-200/80 bg-white p-3 space-y-2 max-h-40 overflow-y-auto shrink-0">
          <div className="text-[11px] font-medium text-zinc-400">
            {t('pdf.commentsHeader', { count: annotations.length })}
          </div>
          {annotations.map((a) => (
            <div
              key={a.id}
              onClick={() => scrollToPage(a.pageNumber)}
              className="p-2 rounded-lg bg-[#FAFAFA] hover:bg-amber-50/60 border border-zinc-200/70 flex items-start justify-between gap-2 text-[11.5px] cursor-pointer transition-colors"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="text-[10.5px] font-mono text-zinc-400 truncate">
                  {a.location} · «{a.quote}»
                </div>
                <div className="text-zinc-800">{a.comment}</div>
              </div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemoveAnnotation(a.id);
                }}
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
