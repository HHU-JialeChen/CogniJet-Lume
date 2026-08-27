"use client";

import { useEffect, useRef, useState } from "react";

export interface LogEntry {
  kind: "info" | "node" | "text" | "error" | "done";
  node?: string;
  text: string;
}

interface Props {
  inputFields: { name: string; label: string }[];
  running: boolean;
  logs: LogEntry[];
  output: Record<string, unknown> | null;
  tokens: number;
  onRun: (inputs: Record<string, unknown>) => void;
  onStop: () => void;
}

const KIND_COLOR: Record<LogEntry["kind"], string> = {
  info: "text-slate-400",
  node: "text-indigo-500",
  text: "text-slate-600",
  error: "text-red-500",
  done: "text-emerald-600",
};

export default function RunPanel({
  inputFields,
  running,
  logs,
  output,
  tokens,
  onRun,
  onStop,
}: Props) {
  const [values, setValues] = useState<Record<string, string>>({});
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [logs]);

  return (
    <div className="flex h-52 shrink-0 border-t border-slate-200 bg-white">
      {/* 输入区 */}
      <div className="w-64 shrink-0 overflow-y-auto border-r border-slate-200 p-4">
        <p className="mb-2 text-xs font-semibold text-slate-500">运行输入</p>
        {inputFields.length === 0 ? (
          <p className="text-[10px] text-slate-400">输入节点未定义字段</p>
        ) : (
          <div className="space-y-2">
            {inputFields.map((f) => (
              <div key={f.name}>
                <label className="mb-1 block text-[10px] font-semibold text-slate-500">
                  {f.label || f.name}
                </label>
                <input
                  className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-xs outline-none focus:border-indigo-400 focus:ring-1 focus:ring-indigo-200"
                  value={values[f.name] ?? ""}
                  onChange={(e) =>
                    setValues((v) => ({ ...v, [f.name]: e.target.value }))
                  }
                />
              </div>
            ))}
          </div>
        )}
        <div className="mt-3">
          {running ? (
            <button
              onClick={onStop}
              className="w-full rounded-md bg-red-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-600"
            >
              停止运行
            </button>
          ) : (
            <button
              onClick={() =>
                onRun(
                  Object.fromEntries(
                    inputFields.map((f) => [f.name, values[f.name] ?? ""]),
                  ),
                )
              }
              disabled={inputFields.length === 0}
              className="w-full rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              运行工作流
            </button>
          )}
        </div>
      </div>

      {/* 日志区 */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-1.5">
          <p className="text-xs font-semibold text-slate-500">运行日志</p>
          <p className="text-[10px] text-slate-400">
            {running ? "运行中…" : tokens > 0 ? `本次消耗 ${tokens} tokens` : ""}
          </p>
        </div>
        <div
          ref={logRef}
          className="h-[calc(100%-30px)] overflow-y-auto px-4 py-2 font-mono text-[11px] leading-relaxed"
        >
          {logs.length === 0 ? (
            <p className="text-slate-300">点击「运行工作流」开始执行</p>
          ) : (
            logs.map((l, i) => (
              <div key={i} className={KIND_COLOR[l.kind]}>
                {l.kind === "node" && (
                  <span className="mr-1 rounded bg-indigo-50 px-1 text-[9px] text-indigo-500">
                    {l.node}
                  </span>
                )}
                {l.text}
              </div>
            ))
          )}
        </div>
      </div>

      {/* 输出区 */}
      <div className="w-80 shrink-0 overflow-y-auto border-l border-slate-200 p-4">
        <p className="mb-2 text-xs font-semibold text-slate-500">运行结果</p>
        {output === null ? (
          <p className="text-[10px] text-slate-300">暂无输出</p>
        ) : (
          <pre className="whitespace-pre-wrap break-all text-[11px] leading-relaxed text-slate-700">
            {JSON.stringify(output, null, 2)}
          </pre>
        )}
      </div>
    </div>
  );
}
