import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist";
import type { PDFDocumentProxy, PageViewport } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { api } from "../api";
import type { DocumentItem } from "../api/types";
import {
  IconArrowLeft,
  IconArrowRight,
  IconCheck,
  IconClose,
  IconEdit,
  IconPlus,
  IconTrash,
} from "./icons";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

type FontFamily = "helvetica" | "times" | "courier";

interface TextRun {
  id: string;
  page: number; // 1-indexed
  originalText: string;
  text: string;
  /** PDF user-space coordinates (bottom-left origin) */
  pdfX: number;
  pdfY: number;
  pdfWidth: number;
  pdfHeight: number;
  fontSize: number;
  fontFamily: FontFamily;
  bold: boolean;
  color: string;
  bgColor: string;
  isNew: boolean;
}

interface ViewportBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return [0, 0, 0];
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return [
    Number.isFinite(r) ? r : 0,
    Number.isFinite(g) ? g : 0,
    Number.isFinite(b) ? b : 0,
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function sampleColors(
  ctx: CanvasRenderingContext2D,
  box: ViewportBox,
  dpr: number,
  canvasWidth: number,
  canvasHeight: number,
): { bgColor: string; textColor: string } {
  try {
    const pad = 2;
    const x0 = clamp(Math.floor((box.left - pad) * dpr), 0, canvasWidth - 1);
    const y0 = clamp(Math.floor((box.top - pad) * dpr), 0, canvasHeight - 1);
    const x1 = clamp(Math.ceil((box.left + box.width + pad) * dpr), x0 + 1, canvasWidth);
    const y1 = clamp(Math.ceil((box.top + box.height + pad) * dpr), y0 + 1, canvasHeight);
    const w = x1 - x0;
    const h = y1 - y0;
    if (w <= 0 || h <= 0 || w * h > 400000) {
      return { bgColor: "#ffffff", textColor: "#111111" };
    }
    const data = ctx.getImageData(x0, y0, w, h).data;

    // Sample perimeter pixels for background color (median per channel).
    const rs: number[] = [];
    const gs: number[] = [];
    const bs: number[] = [];
    const pushPixel = (px: number, py: number) => {
      const idx = (py * w + px) * 4;
      rs.push(data[idx]);
      gs.push(data[idx + 1]);
      bs.push(data[idx + 2]);
    };
    const stepX = Math.max(1, Math.floor(w / 14));
    for (let x = 0; x < w; x += stepX) {
      pushPixel(x, 0);
      pushPixel(x, h - 1);
    }
    const stepY = Math.max(1, Math.floor(h / 6));
    for (let y = 0; y < h; y += stepY) {
      pushPixel(0, y);
      pushPixel(w - 1, y);
    }
    const median = (arr: number[]) => {
      const sorted = [...arr].sort((a, b) => a - b);
      return sorted[Math.floor(sorted.length / 2)] ?? 255;
    };
    const bgR = median(rs);
    const bgG = median(gs);
    const bgB = median(bs);
    const bgLum = luminance(bgR, bgG, bgB);

    // Pick the most contrasting interior pixel cluster as approximate ink color.
    let bestDiff = 0;
    let inkR = bgLum > 128 ? 20 : 245;
    let inkG = inkR;
    let inkB = inkR;
    const sampleStep = Math.max(1, Math.floor((w * h) / 600));
    for (let i = 0; i < w * h; i += sampleStep) {
      const idx = i * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const diff = Math.abs(luminance(r, g, b) - bgLum);
      if (diff > bestDiff && diff > 45) {
        bestDiff = diff;
        inkR = r;
        inkG = g;
        inkB = b;
      }
    }

    return {
      bgColor: rgbToHex(bgR, bgG, bgB),
      textColor: rgbToHex(inkR, inkG, inkB),
    };
  } catch {
    return { bgColor: "#ffffff", textColor: "#111111" };
  }
}

function guessFontFamily(fontName: string): { family: FontFamily; bold: boolean } {
  const lower = fontName.toLowerCase();
  const bold = /bold|black|heavy|semibold|demi/.test(lower);
  if (/courier|mono|consolas|menlo/.test(lower)) return { family: "courier", bold };
  if (/times|serif|garamond|georgia|palatino|cambria/.test(lower)) return { family: "times", bold };
  return { family: "helvetica", bold };
}

function runToViewportBox(run: TextRun, viewport: PageViewport): ViewportBox {
  const descender = run.fontSize * 0.24;
  const rect = viewport.convertToViewportRectangle([
    run.pdfX,
    run.pdfY - descender,
    run.pdfX + Math.max(run.pdfWidth, run.fontSize * 0.6),
    run.pdfY + Math.max(run.pdfHeight, run.fontSize * 0.92),
  ]);
  const left = Math.min(rect[0], rect[2]);
  const top = Math.min(rect[1], rect[3]);
  const width = Math.max(18, Math.abs(rect[2] - rect[0]));
  const height = Math.max(16, Math.abs(rect[3] - rect[1]));
  return { left, top, width, height };
}

export function PdfTextEditor({
  document: doc,
  onCancel,
  onSaved,
}: {
  document: DocumentItem;
  onCancel: () => void;
  onSaved: (updated: DocumentItem) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const originalBytesRef = useRef<Uint8Array | null>(null);
  const pdfDocRef = useRef<PDFDocumentProxy | null>(null);
  const pageExtractedRef = useRef<Set<number>>(new Set());
  const addSeqRef = useRef(0);

  const [loading, setLoading] = useState(true);
  const [rendering, setRendering] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [numPages, setNumPages] = useState(1);
  const [pageNumber, setPageNumber] = useState(1);
  const [zoom, setZoom] = useState(1.25);
  const [tool, setTool] = useState<"edit" | "add">("edit");
  const [viewport, setViewport] = useState<PageViewport | null>(null);
  const [runsByPage, setRunsByPage] = useState<Record<number, TextRun[]>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    void (async () => {
      try {
        const response = await fetch(api.previewUrl(doc.id, doc.updatedAt), {
          credentials: "same-origin",
        });
        if (!response.ok) throw new Error("Could not load this PDF for editing.");
        const buffer = await response.arrayBuffer();
        if (cancelled) return;
        const untouched = new Uint8Array(buffer.slice(0));
        originalBytesRef.current = untouched;

        const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
        const pdf = await loadingTask.promise;
        if (cancelled) {
          void pdf.destroy();
          return;
        }
        pdfDocRef.current = pdf;
        setNumPages(pdf.numPages);
        setPageNumber(1);
      } catch (reason) {
        if (!cancelled) {
          setError(reason instanceof Error ? reason.message : "Could not open this PDF.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      if (pdfDocRef.current) {
        void pdfDocRef.current.destroy();
        pdfDocRef.current = null;
      }
    };
  }, [doc.id, doc.updatedAt]);

  useEffect(() => {
    const pdf = pdfDocRef.current;
    const canvas = canvasRef.current;
    if (!pdf || !canvas || loading) return;

    let cancelled = false;
    setRendering(true);
    void (async () => {
      try {
        const page = await pdf.getPage(pageNumber);
        if (cancelled) return;
        const vp = page.getViewport({ scale: zoom });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.floor(vp.width * dpr);
        canvas.height = Math.floor(vp.height * dpr);
        canvas.style.width = `${Math.floor(vp.width)}px`;
        canvas.style.height = `${Math.floor(vp.height)}px`;

        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, vp.width, vp.height);

        const renderTask = page.render({ canvas, canvasContext: ctx, viewport: vp });
        await renderTask.promise;
        if (cancelled) return;
        setViewport(vp);

        if (!pageExtractedRef.current.has(pageNumber)) {
          pageExtractedRef.current.add(pageNumber);
          const textContent = await page.getTextContent();
          if (cancelled) return;
          const styleMap = textContent.styles as Record<string, { fontFamily?: string }>;
          const extracted: TextRun[] = [];
          textContent.items.forEach((rawItem, idx) => {
            if (!("str" in rawItem) || !rawItem.str || !rawItem.str.trim()) return;
            const tx = rawItem.transform as number[];
            const fontSize = Math.max(4, Math.hypot(tx[0], tx[1]) || rawItem.height || 12);
            const width = Math.max(rawItem.width || fontSize * rawItem.str.length * 0.45, fontSize * 0.6);
            const height = Math.max(rawItem.height || fontSize, fontSize);
            const style = styleMap[rawItem.fontName] || {};
            const guessed = guessFontFamily(`${rawItem.fontName} ${style.fontFamily || ""}`);
            const draft: TextRun = {
              id: `p${pageNumber}-i${idx}`,
              page: pageNumber,
              originalText: rawItem.str,
              text: rawItem.str,
              pdfX: tx[4],
              pdfY: tx[5],
              pdfWidth: width,
              pdfHeight: height,
              fontSize: Math.round(fontSize * 10) / 10,
              fontFamily: guessed.family,
              bold: guessed.bold,
              color: "#111111",
              bgColor: "#ffffff",
              isNew: false,
            };
            const box = runToViewportBox(draft, vp);
            const sampled = sampleColors(ctx, box, dpr, canvas.width, canvas.height);
            draft.bgColor = sampled.bgColor;
            draft.color = sampled.textColor;
            extracted.push(draft);
          });
          setRunsByPage((prev) => ({
            ...prev,
            [pageNumber]: prev[pageNumber] ? prev[pageNumber] : extracted,
          }));
        }
      } catch (reason) {
        if (!cancelled) {
          setError(reason instanceof Error ? reason.message : "Could not render this PDF page.");
        }
      } finally {
        if (!cancelled) setRendering(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [pageNumber, zoom, loading]);

  const currentRuns = runsByPage[pageNumber] || [];
  const selectedRun = useMemo(
    () => currentRuns.find((item) => item.id === selectedId) || null,
    [currentRuns, selectedId],
  );

  const modifiedRuns = useMemo(() => {
    const all: TextRun[] = [];
    for (const runs of Object.values(runsByPage)) {
      for (const run of runs) {
        if (run.isNew ? run.text.length > 0 : run.text !== run.originalText) {
          all.push(run);
        }
      }
    }
    return all;
  }, [runsByPage]);

  const updateRun = useCallback((id: string, patch: Partial<TextRun>) => {
    setRunsByPage((prev) => ({
      ...prev,
      [pageNumber]: (prev[pageNumber] || []).map((run) =>
        run.id === id ? { ...run, ...patch } : run,
      ),
    }));
  }, [pageNumber]);

  const removeOrRevertRun = useCallback((run: TextRun) => {
    if (run.isNew) {
      setRunsByPage((prev) => ({
        ...prev,
        [run.page]: (prev[run.page] || []).filter((item) => item.id !== run.id),
      }));
      setSelectedId(null);
    } else {
      updateRun(run.id, { text: run.originalText });
    }
  }, [updateRun]);

  function handleCanvasClick(event: React.MouseEvent<HTMLDivElement>) {
    if (tool !== "add" || !viewport) {
      setSelectedId(null);
      return;
    }
    if (event.target !== event.currentTarget) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const vx = event.clientX - rect.left;
    const vy = event.clientY - rect.top;
    const [pdfX, pdfY] = viewport.convertToPdfPoint(vx, vy);
    const id = `new-${++addSeqRef.current}`;
    const newRun: TextRun = {
      id,
      page: pageNumber,
      originalText: "",
      text: "New text",
      pdfX,
      pdfY: pdfY - 4,
      pdfWidth: 96,
      pdfHeight: 14,
      fontSize: 12,
      fontFamily: "helvetica",
      bold: false,
      color: "#1c1917",
      bgColor: "#ffffff",
      isNew: true,
    };
    setRunsByPage((prev) => ({
      ...prev,
      [pageNumber]: [...(prev[pageNumber] || []), newRun],
    }));
    setSelectedId(id);
    setTool("edit");
  }

  async function savePdf() {
    if (!originalBytesRef.current) return;
    if (!modifiedRuns.length) {
      onCancel();
      return;
    }
    setSaving(true);
    setError("");
    try {
      const pdfDoc = await PDFDocument.load(originalBytesRef.current.slice(), {
        ignoreEncryption: false,
      });
      const fontCache = {
        helvetica: await pdfDoc.embedFont(StandardFonts.Helvetica),
        helveticaBold: await pdfDoc.embedFont(StandardFonts.HelveticaBold),
        times: await pdfDoc.embedFont(StandardFonts.TimesRoman),
        timesBold: await pdfDoc.embedFont(StandardFonts.TimesRomanBold),
        courier: await pdfDoc.embedFont(StandardFonts.Courier),
        courierBold: await pdfDoc.embedFont(StandardFonts.CourierBold),
      };

      const pickFont = (family: FontFamily, bold: boolean) => {
        if (family === "times") return bold ? fontCache.timesBold : fontCache.times;
        if (family === "courier") return bold ? fontCache.courierBold : fontCache.courier;
        return bold ? fontCache.helveticaBold : fontCache.helvetica;
      };

      const pages = pdfDoc.getPages();
      for (const run of modifiedRuns) {
        const page = pages[run.page - 1];
        if (!page) continue;

        if (!run.isNew) {
          const [br, bg, bb] = hexToRgbTuple(run.bgColor);
          const padX = Math.max(1.2, run.fontSize * 0.12);
          const padBottom = Math.max(1.8, run.fontSize * 0.28);
          const padTop = Math.max(1.6, run.fontSize * 0.2);
          page.drawRectangle({
            x: run.pdfX - padX,
            y: run.pdfY - padBottom,
            width: Math.max(run.pdfWidth, run.fontSize * 0.6) + padX * 2,
            height: Math.max(run.pdfHeight, run.fontSize * 0.92) + padBottom + padTop,
            color: rgb(br, bg, bb),
          });
        }

        if (run.text.length > 0) {
          const [tr, tg, tb] = hexToRgbTuple(run.color);
          const font = pickFont(run.fontFamily, run.bold);
          try {
            page.drawText(run.text, {
              x: run.pdfX,
              y: run.pdfY,
              size: clamp(run.fontSize, 4, 96),
              font,
              color: rgb(tr, tg, tb),
            });
          } catch {
            throw new Error(
              `“${run.text}” contains characters not supported by standard PDF fonts. Use standard Latin characters.`,
            );
          }
        }
      }

      const savedBytes = await pdfDoc.save();
      const updated = await api.savePdfContent(doc.id, savedBytes);
      onSaved(updated);
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : "Could not save the edited PDF.";
      if (/encrypt/i.test(msg)) {
        setError("This PDF is password-protected or encrypted and cannot be edited here.");
      } else {
        setError(msg);
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="pdf-editor">
      <div className="pdf-toolbar" role="toolbar" aria-label="PDF text editor tools">
        <div className="pdf-tool-group">
          <button
            type="button"
            className={`btn btn-sm ${tool === "edit" ? "btn-primary" : "btn-secondary"}`}
            onClick={() => setTool("edit")}
            title="Click existing text on the page to edit it"
          >
            <IconEdit />
            <span>Edit text</span>
          </button>
          <button
            type="button"
            className={`btn btn-sm ${tool === "add" ? "btn-primary" : "btn-secondary"}`}
            onClick={() => {
              setTool("add");
              setSelectedId(null);
            }}
            title="Click anywhere on the page to add new text"
          >
            <IconPlus />
            <span>Add text</span>
          </button>
        </div>

        <div className="pdf-tool-group">
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            disabled={pageNumber <= 1 || rendering}
            onClick={() => {
              setSelectedId(null);
              setPageNumber((p) => Math.max(1, p - 1));
            }}
            aria-label="Previous page"
          >
            <IconArrowLeft />
          </button>
          <span className="pdf-page-indicator tabular">
            {pageNumber} / {numPages}
          </span>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            disabled={pageNumber >= numPages || rendering}
            onClick={() => {
              setSelectedId(null);
              setPageNumber((p) => Math.min(numPages, p + 1));
            }}
            aria-label="Next page"
          >
            <IconArrowRight />
          </button>
        </div>

        <div className="pdf-tool-group">
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            disabled={zoom <= 0.6}
            onClick={() => setZoom((z) => Math.max(0.6, Math.round((z - 0.15) * 100) / 100))}
            aria-label="Zoom out"
          >
            −
          </button>
          <span className="pdf-zoom-indicator tabular">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            disabled={zoom >= 2}
            onClick={() => setZoom((z) => Math.min(2, Math.round((z + 0.15) * 100) / 100))}
            aria-label="Zoom in"
          >
            +
          </button>
        </div>

        <div className="pdf-tool-group pdf-save-group">
          <span className="pdf-edit-count tabular">
            {modifiedRuns.length === 0
              ? tool === "add"
                ? "Click page to place text"
                : "Click any text to edit"
              : `${modifiedRuns.length} ${modifiedRuns.length === 1 ? "change" : "changes"}`}
          </span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel} disabled={saving}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => void savePdf()}
            disabled={saving || loading || modifiedRuns.length === 0}
          >
            <IconCheck />
            <span>{saving ? "Saving…" : "Save PDF"}</span>
          </button>
        </div>
      </div>

      {selectedRun && (
        <div className="pdf-inspector">
          <label className="pdf-insp-text">
            <span>Text</span>
            <input
              value={selectedRun.text}
              placeholder="Leave blank to erase original text"
              onChange={(event) => updateRun(selectedRun.id, { text: event.target.value })}
            />
          </label>
          <label className="pdf-insp-compact">
            <span>Size</span>
            <input
              type="number"
              min={4}
              max={96}
              step={0.5}
              value={selectedRun.fontSize}
              onChange={(event) =>
                updateRun(selectedRun.id, { fontSize: clamp(Number(event.target.value) || 12, 4, 96) })
              }
            />
          </label>
          <label className="pdf-insp-compact">
            <span>Font</span>
            <select
              value={selectedRun.fontFamily}
              onChange={(event) =>
                updateRun(selectedRun.id, { fontFamily: event.target.value as FontFamily })
              }
            >
              <option value="helvetica">Sans</option>
              <option value="times">Serif</option>
              <option value="courier">Mono</option>
            </select>
          </label>
          <button
            type="button"
            className={`pdf-bold-btn ${selectedRun.bold ? "active" : ""}`}
            onClick={() => updateRun(selectedRun.id, { bold: !selectedRun.bold })}
            title="Toggle bold"
            aria-label="Toggle bold"
          >
            B
          </button>
          <label className="pdf-insp-color" title="Text color">
            <span>Ink</span>
            <input
              type="color"
              value={selectedRun.color}
              onChange={(event) => updateRun(selectedRun.id, { color: event.target.value })}
            />
          </label>
          {!selectedRun.isNew && (
            <label className="pdf-insp-color" title="Background cover color">
              <span>Cover</span>
              <input
                type="color"
                value={selectedRun.bgColor}
                onChange={(event) => updateRun(selectedRun.id, { bgColor: event.target.value })}
              />
            </label>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm danger-text"
            onClick={() => removeOrRevertRun(selectedRun)}
            title={selectedRun.isNew ? "Delete added text" : "Revert to original text"}
          >
            <IconTrash />
            <span>{selectedRun.isNew ? "Delete" : "Revert"}</span>
          </button>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            onClick={() => setSelectedId(null)}
            aria-label="Close inspector"
          >
            <IconClose />
          </button>
        </div>
      )}

      {error && (
        <div className="pdf-error-bar" role="alert">
          <span>{error}</span>
          <button type="button" className="icon-btn icon-btn-sm" onClick={() => setError("")} aria-label="Dismiss">
            <IconClose />
          </button>
        </div>
      )}

      <div className="pdf-canvas-scroll" ref={stageRef}>
        {loading ? (
          <div className="pdf-loading">
            <span className="spinner" />
            <span>Loading PDF pages…</span>
          </div>
        ) : (
          <div className={`pdf-page-frame ${tool === "add" ? "adding" : ""}`}>
            <canvas ref={canvasRef} />
            {viewport && (
              <div
                className="pdf-overlay"
                style={{
                  width: `${Math.floor(viewport.width)}px`,
                  height: `${Math.floor(viewport.height)}px`,
                }}
                onClick={handleCanvasClick}
              >
                {currentRuns.map((run) => {
                  const box = runToViewportBox(run, viewport);
                  const isSelected = run.id === selectedId;
                  const isModified = run.isNew || run.text !== run.originalText;
                  const fontCss =
                    run.fontFamily === "times"
                      ? "Georgia, 'Times New Roman', serif"
                      : run.fontFamily === "courier"
                        ? "'Cascadia Code', ui-monospace, monospace"
                        : "Helvetica, Arial, sans-serif";
                  return (
                    <button
                      type="button"
                      key={run.id}
                      className={`pdf-text-box ${isSelected ? "selected" : ""} ${isModified ? "modified" : ""} ${run.isNew ? "added" : ""}`}
                      style={{
                        left: `${box.left}px`,
                        top: `${box.top}px`,
                        minWidth: `${box.width}px`,
                        height: `${box.height}px`,
                        backgroundColor: isModified && !run.isNew ? run.bgColor : undefined,
                        color: isModified ? run.color : undefined,
                        fontFamily: isModified ? fontCss : undefined,
                        fontSize: isModified ? `${run.fontSize * zoom}px` : undefined,
                        fontWeight: isModified && run.bold ? 700 : 400,
                      }}
                      onClick={(event) => {
                        event.stopPropagation();
                        setSelectedId(run.id);
                      }}
                      title={isModified ? `Edited: ${run.text || "(erased)"}` : "Click to edit text"}
                    >
                      {isModified ? (run.text || "\u00A0") : ""}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
