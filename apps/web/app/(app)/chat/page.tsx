"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { api, ApiError, ChatMessage, ChatSource, Conversation, Library, streamChat } from "@/lib/api";

function fmtTime(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  return d.toDateString() === now.toDateString()
    ? d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
    : `${d.getMonth() + 1}/${d.getDate()}`;
}

function SourceCard({ src, index }: { src: ChatSource; index: number }) {
  const [expanded, setExpanded] = useState(false);
  const readerHref = `/reader/${src.document_id}${src.page_index != null ? `?page=${src.page_index}` : ""}`;
  const body = (src.content ?? src.snippet).trim();
  return (
    <div className="rounded-lg border border-slate-100 bg-slate-50/70 text-xs">
      {/* 头部：点击展开/收起详情；标题链接可跳转阅读器 */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => setExpanded((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setExpanded((v) => !v);
          }
        }}
        title={expanded ? "收起详情" : "点击展开详情"}
        className="flex w-full cursor-pointer items-start gap-2 px-3 py-2 text-left"
      >
        <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded bg-indigo-100 text-[10px] font-semibold text-indigo-600">
          {index}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {src.document_title ? (
              <Link
                href={readerHref}
                onClick={(e) => e.stopPropagation()}
                title="在阅读器中打开并定位到该页"
                className="truncate font-medium text-indigo-600 hover:underline"
              >
                {src.document_title}
              </Link>
            ) : (
              <span className="truncate font-medium text-slate-700">文档 {src.document_id}</span>
            )}
            <span className="shrink-0 text-slate-400">
              {src.page_index != null ? `第 ${src.page_index + 1} 页 · ` : ""}
              {src.reranked ? `精排分 ${src.score.toFixed(2)}` : `向量相似度 ${src.score.toFixed(2)}`}
            </span>
          </div>
          <p className={`mt-1 text-slate-500 ${expanded ? "" : "line-clamp-2"}`}>{src.snippet}</p>
        </div>
        <span className={`mt-1 shrink-0 self-start text-slate-300 transition-transform ${expanded ? "rotate-180" : ""}`}>
          ▾
        </span>
      </div>
      {/* 详情：完整内容 + 元信息 + 跳转源头 */}
      {expanded && (
        <div className="border-t border-slate-100 px-3 py-2.5">
          <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-slate-600">{body}</p>
          <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
            {src.section ? <span>章节：{src.section}</span> : null}
            {src.page_index != null ? <span>页码：第 {src.page_index + 1} 页</span> : null}
            <span>分块 ID：{src.chunk_id}</span>
            <span>
              {src.reranked ? "精排分数" : "向量相似度"}：{src.score.toFixed(2)}
            </span>
          </div>
          <div className="mt-2.5 flex items-center gap-2">
            <Link
              href={readerHref}
              className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-2.5 py-1 font-medium text-indigo-600 hover:bg-indigo-100"
            >
              在阅读器中查看原文
              <span aria-hidden>→</span>
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

export default function ChatPage() {
  const [convs, setConvs] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [libraries, setLibraries] = useState<Library[]>([]);
  const [libId, setLibId] = useState<number | "">("");
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [streaming, setStreaming] = useState<{ text: string; sources: ChatSource[] } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<AbortController | null>(null);

  const active = convs.find((c) => c.id === activeId) ?? null;

  // 中止进行中的流式请求并清理流式 UI
  const abortStream = useCallback(() => {
    streamRef.current?.abort();
    streamRef.current = null;
    setStreaming(null);
    setSending(false);
  }, []);

  // 初次加载：库列表 + 会话列表
  useEffect(() => {
    Promise.all([
      api.get<Library[]>("/api/v1/libraries"),
      api.get<Conversation[]>("/api/v1/chat/conversations"),
    ])
      .then(([libs, cs]) => {
        setLibraries(libs);
        setConvs(cs);
        if (cs.length > 0) {
          setActiveId(cs[0].id);
          setLibId(cs[0].library_id ?? "");
        }
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "加载失败"));
  }, []);

  // 打开会话：加载消息并同步挂载库
  const openConversation = useCallback(
    async (id: number) => {
      if (id === activeId && messages.length > 0) return;
      abortStream();
      setActiveId(id);
      try {
        const [msgs, cs] = await Promise.all([
          api.get<ChatMessage[]>(`/api/v1/chat/conversations/${id}/messages`),
          api.get<Conversation[]>("/api/v1/chat/conversations"),
        ]);
        setConvs(cs);
        setMessages(msgs);
        const conv = cs.find((c) => c.id === id);
        setLibId(conv?.library_id ?? "");
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "加载消息失败");
      }
    },
    [activeId, messages.length, abortStream],
  );

  const refreshConvs = useCallback(async () => {
    try {
      setConvs(await api.get<Conversation[]>("/api/v1/chat/conversations"));
    } catch {
      /* ignore */
    }
  }, []);

  const newConversation = useCallback(async () => {
    abortStream();
    try {
      const conv = await api.post<Conversation>("/api/v1/chat/conversations", {
        library_id: libId === "" ? null : libId,
      });
      setConvs((prev) => [conv, ...prev]);
      setActiveId(conv.id);
      setMessages([]);
      setInput("");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "新建对话失败");
    }
  }, [libId, abortStream]);

  const removeConversation = useCallback(
    async (id: number, e: React.MouseEvent) => {
      e.stopPropagation();
      if (!window.confirm("删除该会话？")) return;
      try {
        await api.del(`/api/v1/chat/conversations/${id}`);
        const rest = convs.filter((c) => c.id !== id);
        setConvs(rest);
        if (activeId === id) {
          abortStream();
          setActiveId(rest[0]?.id ?? null);
          setMessages([]);
        }
      } catch (err) {
        setError(err instanceof ApiError ? err.message : "删除失败");
      }
    },
    [activeId, convs, abortStream],
  );

  // 切换挂载的知识库（可置空=不挂载）
  const changeLibrary = useCallback(
    async (v: number | "") => {
      setLibId(v);
      if (!active) return;
      try {
        await api.patch(`/api/v1/chat/conversations/${active.id}`, {
          library_id: v === "" ? null : v,
        });
        setConvs((prev) =>
          prev.map((c) =>
            c.id === active.id
              ? {
                  ...c,
                  library_id: v === "" ? null : v,
                  library_name:
                    v === "" ? null : (libraries.find((l) => l.id === v)?.name ?? c.library_name),
                }
              : c,
          ),
        );
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "切换知识库失败");
      }
    },
    [active, libraries],
  );

  // 发送消息：SSE 流式生成，边接收边渲染
  const send = useCallback(async () => {
    const text = input.trim();
    if (!text || sending) return;
    setInput("");

    // 确保有会话：没有则先新建
    let convId = active?.id ?? null;
    if (convId == null) {
      try {
        const conv = await api.post<Conversation>("/api/v1/chat/conversations", {
          library_id: libId === "" ? null : libId,
        });
        setConvs((prev) => [conv, ...prev]);
        setActiveId(conv.id);
        convId = conv.id;
      } catch (e) {
        setInput(text);
        setError(e instanceof ApiError ? e.message : "新建对话失败");
        return;
      }
    }

    setSending(true);
    const optimisticUser: ChatMessage = {
      id: Date.now(),
      conversation_id: convId,
      role: "user",
      content: text,
      sources: [],
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUser]);
    setStreaming({ text: "", sources: [] });

    const ctrl = new AbortController();
    streamRef.current = ctrl;
    try {
      await streamChat(
        `/api/v1/chat/conversations/${convId}/messages/stream`,
        { content: text },
        (ev) => {
          switch (ev.type) {
            case "user_message":
              // 用服务端落库的消息替换乐观消息
              setMessages((prev) => [...prev.filter((m) => m.id !== optimisticUser.id), ev.message]);
              break;
            case "sources":
              setStreaming((s) => ({ ...(s ?? { text: "" }), sources: ev.sources }));
              break;
            case "delta":
              setStreaming((s) => ({ ...(s ?? { sources: [] }), text: (s?.text ?? "") + ev.text }));
              break;
            case "done":
              setStreaming(null);
              setMessages((prev) => [
                ...prev.filter((m) => m.id !== optimisticUser.id),
                ev.assistant_message,
              ]);
              break;
            case "error":
              setStreaming(null);
              setMessages((prev) => prev.filter((m) => m.id !== optimisticUser.id));
              setInput(text);
              setError(ev.message);
              break;
          }
        },
        ctrl.signal,
      );
      void refreshConvs();
    } catch (e) {
      // 主动中止（切换/删除会话）时静默
      if (e instanceof DOMException && e.name === "AbortError") return;
      setStreaming(null);
      setMessages((prev) => prev.filter((m) => m.id !== optimisticUser.id));
      setInput(text);
      setError(e instanceof ApiError ? e.message : "发送失败");
    } finally {
      if (streamRef.current === ctrl) {
        streamRef.current = null;
        setSending(false);
      }
    }
  }, [active, input, sending, libId, refreshConvs]);

  // 消息/流式内容滚动到底部
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, sending, streaming]);

  // 错误横幅 5s 自动消失
  useEffect(() => {
    if (!error) return;
    const t = window.setTimeout(() => setError(""), 5000);
    return () => window.clearTimeout(t);
  }, [error]);

  return (
    <div className="flex h-[calc(100vh-7rem)] overflow-hidden rounded-xl border border-slate-100 bg-white shadow-sm">
      {/* 左侧：会话列表 */}
      <aside className="flex w-60 shrink-0 flex-col border-r border-slate-100 bg-slate-50/50">
        <div className="p-3">
          <button
            onClick={newConversation}
            className="w-full rounded-lg bg-indigo-600 py-2 text-sm font-medium text-white transition hover:bg-indigo-500"
          >
            ＋ 新建对话
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-2 pb-2">
          {convs.map((c) => (
            <div
              key={c.id}
              onClick={() => openConversation(c.id)}
              className={`group mb-1 flex cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-sm transition ${
                c.id === activeId ? "bg-indigo-50 text-indigo-700" : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <div className="min-w-0">
                <div className="truncate font-medium">{c.title}</div>
                <div className="truncate text-[11px] text-slate-400">
                  {c.library_name ?? "未挂载库"} · {c.message_count} 条 · {fmtTime(c.updated_at)}
                </div>
              </div>
              <button
                onClick={(e) => removeConversation(c.id, e)}
                title="删除会话"
                className="hidden shrink-0 px-1 text-slate-300 hover:text-red-500 group-hover:block"
              >
                ✕
              </button>
            </div>
          ))}
          {convs.length === 0 && (
            <p className="px-3 py-8 text-center text-xs text-slate-400">还没有对话，点击上方「新建对话」开始</p>
          )}
        </div>
      </aside>

      {/* 右侧：聊天区 */}
      <section className="flex min-w-0 flex-1 flex-col bg-white">
        {error && (
          <div className="mx-3 mt-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600">{error}</div>
        )}

        {/* 消息区 */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4">
          {messages.length === 0 && !sending ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-xl font-bold text-indigo-600">
                AI
              </div>
              <h2 className="text-base font-semibold text-slate-700">开始新的 AI 问答</h2>
              <p className="max-w-sm text-xs leading-relaxed text-slate-400">
                在下方挂载知识库后提问，AI 会先检索知识库再基于检索结果回答并附上参考来源；
                也可以选择「不挂载（仅闲聊）」，直接与 AI 对话。
              </p>
            </div>
          ) : (
            messages.map((m) => (
              <div key={m.id} className={`mb-4 flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                <div className={`max-w-[82%] ${m.role === "user" ? "items-end" : "items-start"}`}>
                  <div
                    className={`whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                      m.role === "user"
                        ? "bg-indigo-600 text-white"
                        : "border border-slate-100 bg-white text-slate-700 shadow-sm"
                    }`}
                  >
                    {m.content}
                  </div>
                  {m.role === "assistant" && m.sources.length > 0 && (
                    <details className="mt-1.5 pl-1">
                      <summary className="cursor-pointer select-none text-[11px] text-slate-400 hover:text-indigo-500">
                        参考来源（{m.sources.length}）
                      </summary>
                      <div className="mt-1.5 space-y-1.5">
                        {m.sources.map((s, i) => (
                          <SourceCard key={s.chunk_id} src={s} index={i + 1} />
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              </div>
            ))
          )}
          {/* 流式生成中的气泡（带光标），检索阶段则显示占位提示 */}
          {sending &&
            (streaming ? (
              <div className="mb-4 flex justify-start">
                <div className="max-w-[82%]">
                  <div className="whitespace-pre-wrap rounded-2xl border border-slate-100 bg-white px-4 py-2.5 text-sm leading-relaxed text-slate-700 shadow-sm">
                    {streaming.text}
                    <span className="ml-0.5 inline-block h-4 w-0.5 animate-pulse bg-indigo-500 align-middle" />
                  </div>
                  {streaming.sources.length > 0 && (
                    <details className="mt-1.5 pl-1" open>
                      <summary className="cursor-pointer select-none text-[11px] text-slate-400 hover:text-indigo-500">
                        参考来源（{streaming.sources.length}）
                      </summary>
                      <div className="mt-1.5 space-y-1.5">
                        {streaming.sources.map((s, i) => (
                          <SourceCard key={s.chunk_id} src={s} index={i + 1} />
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              </div>
            ) : (
              <div className="mb-4 flex justify-start">
                <div className="rounded-2xl border border-slate-100 bg-white px-4 py-2.5 text-sm text-slate-400 shadow-sm">
                  <span className="animate-pulse">正在检索知识库并思考…</span>
                </div>
              </div>
            ))}
        </div>

        {/* 输入区 */}
        <div className="border-t border-slate-100 p-3">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-400">挂载知识库</span>
            <select
              value={libId}
              onChange={(e) => changeLibrary(e.target.value === "" ? "" : Number(e.target.value))}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600 outline-none focus:border-indigo-400"
            >
              <option value="">不挂载（仅闲聊）</option>
              {libraries.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
            {active && active.library_name && (
              <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] text-indigo-600">
                当前会话：{active.library_name}
              </span>
            )}
            {libraries.length === 0 && (
              <span className="text-[11px] text-amber-600">
                暂无知识库，请先到「文献库」创建并嵌入向量
              </span>
            )}
          </div>
          <div className="flex items-end gap-2">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              rows={2}
              placeholder="输入问题，AI 会先检索挂载的知识库再回答（Enter 发送，Shift+Enter 换行）"
              className="flex-1 resize-none rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-indigo-400"
            />
            <button
              onClick={send}
              disabled={sending || !input.trim()}
              className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:opacity-40"
            >
              {sending ? "生成中…" : "发送"}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
