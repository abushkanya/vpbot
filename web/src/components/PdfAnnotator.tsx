import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import 'pdfjs-dist/web/pdf_viewer.css';
import {
  ChevronLeft,
  ChevronRight,
  MessageSquarePlus,
  Trash2,
  Upload,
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

export const PdfAnnotator: React.FC<PdfAnnotatorProps> = ({
  annotations,
  onAddAnnotation,
  onRemoveAnnotation,
}) => {
  const [pdfUrl, setPdfUrl] = useState<string>('/attention.pdf');
  const [docTitle, setDocTitle] = useState<string>('attention.pdf');
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pageNum, setPageNum] = useState(1);
  const [numPages, setNumPages] = useState(0);
  const [scale, setScale] = useState(1.0);
  const [containerWidth, setContainerWidth] = useState(400);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [pendingSelection, setPendingSelection] = useState<{
    quote: string;
    location: string;
  } | null>(null);
  const [showCommentBox, setShowCommentBox] = useState(false);
  const [commentInput, setCommentInput] = useState('');

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Watch panel resize so PDF crisply refits to new width
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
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
        setPageNum(1);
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

  // Render active page + selectable TextLayer
  useEffect(() => {
    if (!pdfDoc || !canvasRef.current || !textLayerRef.current) return;
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    const renderPage = async () => {
      const page = await pdfDoc.getPage(pageNum);
      if (cancelled) return;

      const availableW = Math.max(260, containerWidth - 32);
      const baseViewport = page.getViewport({ scale: 1 });
      const fitScale = (availableW / baseViewport.width) * scale;
      const viewport = page.getViewport({ scale: fitScale });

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

      // Render selectable PDF.js TextLayer aligned over canvas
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

    renderPage();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdfDoc, pageNum, scale, containerWidth]);

  const handleMouseUp = () => {
    const sel = window.getSelection();
    const text = sel?.toString().replace(/\s+/g, ' ').trim() ?? '';
    if (text.length >= 3 && textLayerRef.current?.contains(sel?.anchorNode ?? null)) {
      setPendingSelection({
        quote: text.slice(0, 260),
        location: `Стр. ${pageNum}`,
      });
      setShowCommentBox(false);
    }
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

  const handleUploadPdf = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const blobUrl = URL.createObjectURL(file);
    setDocTitle(file.name);
    setPdfUrl(blobUrl);
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Toolbar */}
      <div className="px-3 py-2 border-b border-zinc-200/70 bg-white flex items-center justify-between gap-2 text-xs shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono text-[11.5px] font-medium text-zinc-800 truncate">
            {docTitle}
          </span>
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,application/pdf"
            onChange={handleUploadPdf}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="Открыть свой PDF с диска"
            className="p-1 rounded-md hover:bg-zinc-100 text-zinc-400 hover:text-zinc-800 cursor-pointer shrink-0"
          >
            <Upload className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={pageNum <= 1}
            onClick={() => setPageNum((p) => Math.max(1, p - 1))}
            className="p-1 rounded-md hover:bg-zinc-100 disabled:opacity-30 text-zinc-600 cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <span className="font-mono text-[11px] text-zinc-600 tabular-nums px-1">
            {pageNum}/{numPages || '–'}
          </span>
          <button
            type="button"
            disabled={pageNum >= numPages}
            onClick={() => setPageNum((p) => Math.min(numPages, p + 1))}
            className="p-1 rounded-md hover:bg-zinc-100 disabled:opacity-30 text-zinc-600 cursor-pointer"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>

          <span className="w-px h-3.5 bg-zinc-200 mx-1" />

          <button
            type="button"
            onClick={() => setScale((s) => Math.max(0.6, Number((s - 0.15).toFixed(2))))}
            title="Уменьшить"
            className="p-1 rounded-md hover:bg-zinc-100 text-zinc-600 cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setScale((s) => Math.min(2.2, Number((s + 0.15).toFixed(2))))}
            title="Увеличить"
            className="p-1 rounded-md hover:bg-zinc-100 text-zinc-600 cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Real PDF Page Viewport + Selectable TextLayer */}
      <div
        ref={containerRef}
        onMouseUp={handleMouseUp}
        className="flex-1 overflow-auto p-4 bg-zinc-100/70 flex flex-col items-center gap-3"
      >
        {loading && (
          <div className="py-12 text-xs text-zinc-400">Загружаю PDF…</div>
        )}
        {error && (
          <div className="py-12 text-xs text-red-600">{error}</div>
        )}

        <div
          className={`relative bg-white shadow-sm border border-zinc-200/80 ${
            loading || error ? 'hidden' : 'block'
          }`}
        >
          <canvas ref={canvasRef} className="block" />
          <div
            ref={textLayerRef}
            className="textLayer absolute inset-0 overflow-hidden select-text"
          />
        </div>

        {/* Floating Selection Annotation Box */}
        {pendingSelection && (
          <div className="w-full max-w-md rounded-xl border border-zinc-300 bg-white p-3 shadow-lg space-y-2.5 text-xs sticky bottom-2 z-20">
            <div className="text-[11px] text-zinc-500 border-l-2 border-zinc-900 pl-2.5 line-clamp-2 italic">
              {pendingSelection.location}: «{pendingSelection.quote}»
            </div>

            {!showCommentBox ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowCommentBox(true)}
                  className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-medium flex items-center gap-1.5 cursor-pointer"
                >
                  <MessageSquarePlus className="w-3.5 h-3.5" /> Комментировать
                </button>
                <button
                  type="button"
                  onClick={() => setPendingSelection(null)}
                  className="px-2 py-1.5 text-zinc-400 hover:text-zinc-700 cursor-pointer"
                >
                  Отмена
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmitAnnotation} className="space-y-2">
                <input
                  autoFocus
                  value={commentInput}
                  onChange={(e) => setCommentInput(e.target.value)}
                  placeholder="Комментарий к выделенному…"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 focus:outline-none focus:border-zinc-400"
                />
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setPendingSelection(null);
                      setShowCommentBox(false);
                    }}
                    className="px-2.5 py-1 text-zinc-500 hover:bg-zinc-100 rounded-lg cursor-pointer"
                  >
                    Отмена
                  </button>
                  <button
                    type="submit"
                    className="px-3 py-1 rounded-lg bg-zinc-900 text-white font-medium cursor-pointer"
                  >
                    Добавить
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>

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
