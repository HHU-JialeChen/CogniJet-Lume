"use client";

import { useEffect, useRef, useSyncExternalStore, useState } from "react";
import type { Rect } from "@/lib/api";

export interface ToolbarState {
  x: number;
  y: number;
  pageIndex: number;
  rects: Rect[];
  text: string;
}

export interface ParsedSelState {
  x: number;
  y: number;
  text: string;
}

interface ToolbarStoreState {
  toolbar: ToolbarState | null;
  parsedSel: ParsedSelState | null;
}

/**
 * 模块级外部 store：浮动按钮状态（划词后弹出）与 PdfViewer 解耦。
 * 划词/选区变化只重渲染本组件（几个小按钮），
 * 不再触发 PdfViewer 整棵树（PDF 页面 + 全文 markdown）重渲染，
 * 消除按钮出现时的明显卡顿/滞后感。
 */
let state: ToolbarStoreState = { toolbar: null, parsedSel: null };
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

export function getToolbarStore(): ToolbarStoreState {
  return state;
}

export function setToolbarStore(partial: Partial<ToolbarStoreState>) {
  state = { ...state, ...partial };
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function useToolbarStore(): ToolbarStoreState {
  return useSyncExternalStore(subscribe, getToolbarStore);
}

interface SelectionToolbarProps {
  onHighlight: () => void;
  onUnderline: () => void;
  onNote: (note: string) => void;
  onPdfChunk: () => void;
  onParsedChunk: () => void;
}

export default function SelectionToolbar({
  onHighlight,
  onUnderline,
  onNote,
  onPdfChunk,
  onParsedChunk,
}: SelectionToolbarProps) {
  const { toolbar, parsedSel } = useToolbarStore();
  const [mode, setMode] = useState<"pick" | "note-input">("pick");
  const [noteDraft, setNoteDraft] = useState("");
  const prevToolbar = useRef(toolbar);

  // 每次工具栏重新出现时回到主操作界面（避免残留上次的批注输入态）
  useEffect(() => {
    if (!prevToolbar.current && toolbar) {
      setMode("pick");
      setNoteDraft("");
    }
    prevToolbar.current = toolbar;
  }, [toolbar]);

  // 点击外部 / 页面滚动 → 收起浮动按钮
  useEffect(() => {
    function onPointerDown(e: PointerEvent) {
      if ((e.target as HTMLElement)?.closest("[data-no-select]")) return;
      if (state.toolbar || state.parsedSel) {
        setToolbarStore({ toolbar: null, parsedSel: null });
      }
    }
    function onScroll() {
      if (state.toolbar || state.parsedSel) {
        setToolbarStore({ toolbar: null, parsedSel: null });
      }
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, []);

  return (
    <>
      {toolbar && mode === "pick" && (
        <div
          className="fixed z-50 rounded-xl border bg-white p-2 shadow-xl"
          style={{ left: toolbar.x, top: toolbar.y }}
          data-no-select
        >
          <div className="flex items-center gap-1.5">
            <button
              onClick={onHighlight}
              className="flex items-center gap-1 rounded-lg bg-yellow-100 px-2.5 py-1.5 text-xs font-medium text-yellow-800 hover:bg-yellow-200"
              title="高亮"
            >
              <span className="h-2.5 w-4 rounded-sm bg-yellow-400" /> 高亮
            </button>
            <button
              onClick={onUnderline}
              className="flex items-center gap-1 rounded-lg bg-sky-100 px-2.5 py-1.5 text-xs font-medium text-sky-800 hover:bg-sky-200"
              title="下划线"
            >
              <span className="h-0.5 w-4 rounded bg-sky-500" /> 下划线
            </button>
            <button
              onClick={() => {
                setNoteDraft("");
                setMode("note-input");
              }}
              className="flex items-center gap-1 rounded-lg bg-indigo-100 px-2.5 py-1.5 text-xs font-medium text-indigo-800 hover:bg-indigo-200"
              title="批注"
            >
              <span className="h-2.5 w-4 rounded-sm bg-indigo-400" /> 批注
            </button>
            <button
              onClick={onPdfChunk}
              className="flex items-center gap-1 rounded-lg bg-violet-100 px-2.5 py-1.5 text-xs font-medium text-violet-800 hover:bg-violet-200"
              title="将选中文本创建为分块"
            >
              <span className="flex h-2.5 w-4 items-center justify-center rounded-sm bg-violet-400 text-[7px] font-bold text-white">
                #
              </span>
              分块
            </button>
            <button
              onClick={() => setToolbarStore({ toolbar: null })}
              className="rounded-lg px-2 py-1.5 text-xs text-slate-400 hover:bg-slate-100"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {toolbar && mode === "note-input" && (
        <div
          className="fixed z-50 rounded-xl border bg-white p-2 shadow-xl"
          style={{ left: toolbar.x, top: toolbar.y }}
          data-no-select
        >
          <div className="w-64">
            <textarea
              autoFocus
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              placeholder="写下批注…"
              className="h-20 w-full resize-none rounded-lg border p-2 text-xs focus:border-accent focus:outline-none"
            />
            <div className="mt-1.5 flex justify-end gap-1.5">
              <button
                onClick={() => setMode("pick")}
                className="rounded-lg px-2.5 py-1 text-xs text-slate-400 hover:bg-slate-100"
              >
                取消
              </button>
              <button
                onClick={() => onNote(noteDraft.trim())}
                disabled={!noteDraft.trim()}
                className="rounded-lg bg-accent px-3 py-1 text-xs font-medium text-white hover:opacity-90 disabled:opacity-40"
              >
                保存批注
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 解析结果圈选 → 创建分块浮动按钮 */}
      {parsedSel && (
        <div
          data-no-select
          className="fixed z-50 rounded-lg border bg-white px-2.5 py-1.5 text-xs font-medium text-accent shadow-xl hover:bg-indigo-50"
          style={{ left: parsedSel.x, top: parsedSel.y }}
          onClick={onParsedChunk}
        >
          + 创建分块
        </div>
      )}
    </>
  );
}
