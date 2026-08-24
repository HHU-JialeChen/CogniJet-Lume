"use client";

import { useEffect, useState } from "react";
import { api, ApiError, AIStatus, SettingsStatus } from "@/lib/api";

const KEYS = [
  { key: "LLM_API_KEY", name: "LLM · DeepSeek", desc: "问答 / 元信息抽取", link: "https://platform.deepseek.com/usage" },
  { key: "EMBEDDING_API_KEY", name: "Embedding · 阿里云百炼", desc: "分片向量化", link: "https://bailian.console.aliyun.com/" },
  { key: "MINERU_API_KEY", name: "MinerU 解析", desc: "PDF → Markdown", link: "https://mineru.net/apiManage/token" },
] as const;

export default function SettingsPage() {
  const [status, setStatus] = useState<SettingsStatus | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  // 错误横幅 5s 后自动消失（成功提示保留）
  useEffect(() => {
    if (!msg || msg.type !== "err") return;
    const t = window.setTimeout(() => setMsg(null), 5000);
    return () => window.clearTimeout(t);
  }, [msg]);

  useEffect(() => {
    api
      .get<SettingsStatus>("/api/v1/settings/status")
      .then(setStatus)
      .catch(() => undefined);
  }, []);

  async function save(key: string) {
    setMsg(null);
    try {
      await api.put(`/api/v1/settings/keys/${key}`, { key, value: values[key] ?? "" });
      setMsg({ type: "ok", text: "已保存并生效" });
      const s = await api.get<SettingsStatus>("/api/v1/settings/status");
      setStatus(s);
    } catch (e) {
      setMsg({ type: "err", text: e instanceof ApiError ? e.message : "保存失败" });
    }
  }

  // 已配置 = .env 或数据库任一来源有值（configured_keys 由后端合并两者）
  const enabled: Record<string, boolean> = {
    LLM_API_KEY: status?.configured_keys.includes("LLM_API_KEY") ?? false,
    EMBEDDING_API_KEY: status?.configured_keys.includes("EMBEDDING_API_KEY") ?? false,
    MINERU_API_KEY: status?.configured_keys.includes("MINERU_API_KEY") ?? false,
  };

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="mb-1 text-lg font-semibold">AI 能力设置</h1>
      <p className="mb-6 text-sm text-slate-400">
        三家官方 API 独立配置；保存后立即生效（加密存储，不回显明文）
      </p>

      {msg && (
        <div
          className={`mb-4 rounded-lg px-4 py-2 text-sm ${
            msg.type === "ok" ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
          }`}
        >
          {msg.text}
        </div>
      )}

      <div className="space-y-4">
        {KEYS.map(({ key, name, desc, link }) => (
          <div key={key} className="rounded-xl bg-white p-5 shadow-sm">
            <div className="mb-2 flex items-center justify-between">
              <div>
                <span className="font-medium text-slate-800">{name}</span>
                <a
                  href={link}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ml-2 text-xs text-accent hover:underline"
                >
                  申请 API Key ↗
                </a>
                <span className="ml-2 text-xs text-slate-400">{desc}</span>
              </div>
              <span
                className={`rounded-full px-2 py-0.5 text-xs ${
                  enabled[key]
                    ? "bg-emerald-100 text-emerald-700"
                    : "bg-slate-100 text-slate-500"
                }`}
              >
                {enabled[key] ? "已启用" : "未配置"}
              </span>
            </div>
            {enabled[key] && (
              <div className="mb-2 text-xs">
                <span
                  className={`rounded px-1.5 py-0.5 ${
                    status?.key_sources?.[key] === "db"
                      ? "bg-sky-50 text-sky-600"
                      : "bg-slate-100 text-slate-500"
                  }`}
                >
                  {status?.key_sources?.[key] === "db"
                    ? "当前来自运行期设置"
                    : "当前来自 .env"}
                </span>
              </div>
            )}
            <div className="flex gap-2">
              <input
                type="password"
                placeholder="粘贴 API Key（留空保存 = 清除）"
                onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
                className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-accent focus:outline-none"
              />
              <button
                onClick={() => save(key)}
                className="shrink-0 rounded-lg bg-accent px-4 text-sm text-white hover:bg-accent-hover"
              >
                保存
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
