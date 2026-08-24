"""AI 问答（RAG）：会话管理 + 检索增强问答。

流程：LLM 先针对问题生成检索目标（查询改写）→ 在挂载的知识库执行语义检索取前置信息 →
      LLM 基于检索结果回答，回答中用 [n] 引用来源，检索来源快照随消息返回供前端友好展示。
"""
from __future__ import annotations

import json
import logging

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ...core.db import get_db
from ...core.llm import chat_completion, chat_completion_stream
from ...core.rerank import get_rerank_config, rerank_documents
from ...db.models import Conversation, Library, Message, User
from ...schemas import (
    ChatMessageOut,
    ChatMessageRequest,
    ChatReplyOut,
    ConversationCreate,
    ConversationOut,
    ConversationUpdate,
    LibrarySearchRequest,
    SearchFilter,
)
from ..deps import get_current_user
from .explore import search_library

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/chat", tags=["chat"])

_DEFAULT_TITLE = "新对话"
_RETRIEVAL_MAX = 6                    # 最终纳入上下文与展示的来源数
_QUERY_PLAN_MAX = 3                   # 阶段1最多生成的检索查询数
_HISTORY_TURNS = 6                    # 携带的历史消息条数（最近 N 条）
_RERANK_CANDIDATES_PER_QUERY = 15     # 启用 rerank 时每查询的向量召回数（粗排扩大召回）
_RERANK_CANDIDATES_MAX = 30           # 送入 rerank 精排的候选上限


# ---------------- 会话 CRUD ----------------

def _to_out(conv: Conversation, lib_name: str | None, msg_count: int) -> ConversationOut:
    return ConversationOut(
        id=conv.id,
        title=conv.title,
        library_id=conv.library_id,
        library_name=lib_name,
        message_count=msg_count,
        created_at=conv.created_at,
        updated_at=conv.updated_at,
    )


async def _get_owned(conv_id: int, user: User, db: AsyncSession) -> Conversation:
    conv = await db.get(Conversation, conv_id)
    if conv is None or conv.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "会话不存在")
    return conv


async def _ensure_library_owned(library_id: int, user: User, db: AsyncSession) -> None:
    lib = await db.get(Library, library_id)
    if lib is None or lib.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "知识库不存在")


@router.get("/conversations", response_model=list[ConversationOut])
async def list_conversations(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """会话列表（含挂载库名与消息数），按最近更新排序。"""
    rows = (
        await db.execute(
            select(Conversation, Library.name, func.count(Message.id).label("msg_count"))
            .outerjoin(Library, Library.id == Conversation.library_id)
            .outerjoin(Message, Message.conversation_id == Conversation.id)
            .where(Conversation.user_id == user.id)
            .group_by(Conversation.id, Library.name)
            .order_by(Conversation.updated_at.desc())
        )
    ).all()
    return [
        _to_out(conv, lib_name, msg_count or 0)
        for conv, lib_name, msg_count in rows
    ]


@router.post("/conversations", response_model=ConversationOut)
async def create_conversation(
    req: ConversationCreate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """新建会话，可指定挂载的知识库。"""
    if req.library_id is not None:
        await _ensure_library_owned(req.library_id, user, db)
    conv = Conversation(
        user_id=user.id,
        library_id=req.library_id,
        title=(req.title or "").strip() or _DEFAULT_TITLE,
    )
    db.add(conv)
    await db.commit()
    await db.refresh(conv)
    lib_name = None
    if conv.library_id is not None:
        lib = await db.get(Library, conv.library_id)
        lib_name = lib.name if lib else None
    return _to_out(conv, lib_name, 0)


@router.patch("/conversations/{conv_id}", response_model=ConversationOut)
async def update_conversation(
    conv_id: int,
    req: ConversationUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """更新会话：切换挂载的知识库 / 重命名。"""
    conv = await _get_owned(conv_id, user, db)
    if "library_id" in req.model_fields_set:
        if req.library_id is not None:
            await _ensure_library_owned(req.library_id, user, db)
        conv.library_id = req.library_id
    if "title" in req.model_fields_set and req.title is not None:
        conv.title = req.title.strip() or _DEFAULT_TITLE
    await db.commit()
    await db.refresh(conv)
    lib_name = None
    if conv.library_id is not None:
        lib = await db.get(Library, conv.library_id)
        lib_name = lib.name if lib else None
    return _to_out(conv, lib_name, 0)


@router.delete("/conversations/{conv_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_conversation(
    conv_id: int,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    conv = await _get_owned(conv_id, user, db)
    await db.delete(conv)
    await db.commit()


@router.get("/conversations/{conv_id}/messages", response_model=list[ChatMessageOut])
async def list_messages(
    conv_id: int,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """会话消息列表（按时间正序）。"""
    await _get_owned(conv_id, user, db)
    rows = (
        await db.execute(
            select(Message)
            .where(Message.conversation_id == conv_id)
            .order_by(Message.id)
        )
    ).scalars().all()
    return rows


# ---------------- 检索增强问答 ----------------

async def _history_messages(db: AsyncSession, conv_id: int) -> list[dict]:
    """最近的对话历史（user/assistant 交替），截断到最近 N 条。"""
    rows = (
        await db.execute(
            select(Message)
            .where(Message.conversation_id == conv_id)
            .order_by(Message.id.desc())
            .limit(_HISTORY_TURNS)
        )
    ).scalars().all()
    rows.reverse()
    return [{"role": m.role, "content": m.content[:1500]} for m in rows]


_QUERY_SYSTEM = (
    "你是一个检索规划器。知识库中的文献全部为英文，请根据用户提问（可结合最近对话历史），"
    "提炼 1 到 3 个最适合去英文学术知识库检索的英文查询，覆盖问题的不同侧面。\n"
    "要求：\n"
    "1. 查询语句必须全部使用英文，并保持学术术语准确、信息完整，不要遗漏核心概念；\n"
    "2. 如果用户用中文提问，请先理解其检索意图，再翻译并改写为对应的英文检索表达；\n"
    "3. 查询应写成相对具体、语义完整的陈述句或描述性表达（如 \"federated learning enables "
    "privacy-preserving collaborative training across distributed clients\"），"
    "避免使用过于简短的孤立关键词（如 \"federated learning privacy\"），"
    "以便向量检索获得更充分的语义匹配；\n"
    '只输出 JSON，不要任何其他内容：{"queries": ["query1", "query2"]}'
)


async def _plan_queries(history: list[dict], question: str) -> list[str]:
    """阶段1：LLM 针对问题确定检索目标。失败时返回空列表（调用方降级为原问题）。"""
    text = await chat_completion(
        [*history, {"role": "user", "content": question}],
        system=_QUERY_SYSTEM,
        temperature=0.2,
        max_tokens=256,
        json_mode=True,
    )
    if not text:
        return []
    try:
        data = json.loads(text)
        queries = [str(q).strip() for q in (data.get("queries") or []) if str(q).strip()]
        return queries[:_QUERY_PLAN_MAX]
    except Exception:  # noqa: BLE001
        logger.warning("query planning parse failed: %s", text[:200])
        return []


async def _apply_rerank(
    question: str, queries: list[str], candidates: list[dict]
) -> list[dict] | None:
    """用重排序模型对候选来源精排（二阶段精排）。

    精排 query 优先用原始问题（语义最完整，qwen3-rerank 支持多语言），
    为空时回退首个检索词。失败返回 None，由调用方回退向量排序。
    """
    candidates = candidates[:_RERANK_CANDIDATES_MAX]
    if len(candidates) <= 1:
        return None
    query = (question or "").strip() or (queries[0] if queries else "")
    scores = await rerank_documents(query, [c["snippet"] for c in candidates])
    if scores is None:
        return None
    ranked = sorted(zip(candidates, scores), key=lambda p: p[1], reverse=True)
    return [dict(c, score=round(float(s), 4), reranked=True) for c, s in ranked[:_RETRIEVAL_MAX]]


async def _retrieve(
    library_id: int,
    queries: list[str],
    db: AsyncSession,
    user: User,
    question: str = "",
    belongings: list[str] | None = None,
) -> list[dict]:
    """阶段2：向量召回（粗排）→ 可选 rerank 精排 → 返回最终来源。

    未配置 rerank Key 时退化为纯向量检索（与历史行为一致）。
    belongings: 按分块 section（所属）过滤（空/None=不限制）。
    """
    rerank_cfg = get_rerank_config()
    # 启用 rerank 时扩大向量召回（每查询 15 条），交给精排挑更准的
    top_k = _RERANK_CANDIDATES_PER_QUERY if rerank_cfg else _RETRIEVAL_MAX
    merged: dict[int, dict] = {}
    for q in queries[:_QUERY_PLAN_MAX]:
        try:
            resp = await search_library(
                library_id,
                LibrarySearchRequest(
                    query=q, top_k=top_k, filters=SearchFilter(belongings=belongings or [])
                ),
                db,
                user,
            )
        except HTTPException as exc:
            logger.warning("retrieve failed for %r: %s", q, exc.detail)
            continue
        for hit in resp.results:
            existing = merged.get(hit.chunk_id)
            if existing:
                existing["score"] = max(existing["score"], hit.score)
                continue
            merged[hit.chunk_id] = {
                "chunk_id": hit.chunk_id,
                "document_id": hit.document_id,
                "document_title": hit.document_title,
                "page_index": hit.page_index,
                "section": hit.section,
                "score": round(float(hit.score), 4),
                "snippet": hit.content.strip()[:180].replace("\n", " "),
                "content": hit.content.strip(),
            }
    candidates = list(merged.values())
    if rerank_cfg:
        reranked = await _apply_rerank(question, queries, candidates)
        if reranked:
            return reranked
    results = sorted(candidates, key=lambda s: s["score"], reverse=True)[:_RETRIEVAL_MAX]
    return [dict(r, reranked=False) for r in results]


_CHAT_SYSTEM = (
    "你是一个严谨、乐于助人的 AI 助手。请直接回答用户的问题；"
    "若问题涉及专业领域而你无法确认细节，请如实说明，不要编造。\n"
    "回答要求：\n"
    "1. 用中文回答，条理清晰，适当分点；\n"
    "2. 结合当前对话上下文，避免重复提问者已给出的信息。"
)


_ANSWER_SYSTEM = (
    "你是一个严谨的科研问答助手。请优先基于下方「检索资料」回答用户问题；"
    "若检索资料不足以回答，请明确说明，并可在注明的前提下结合你自己的知识补充。\n"
    "回答要求：\n"
    "1. 用中文回答，条理清晰，适当分点；\n"
    "2. 引用检索资料时用 [1]、[2] 编号标注出处（编号对应资料顺序）；\n"
    "3. 不要编造检索资料中不存在的事实。"
)


async def _answer(history: list[dict], question: str, sources: list[dict]) -> str | None:
    """阶段3：基于检索结果组装上下文并回答。"""
    ctx_lines = []
    for i, s in enumerate(sources, 1):
        # page_index 为 0-based，展示时 +1 与阅读器页码一致
        page = f"（第 {s['page_index'] + 1} 页）" if s.get("page_index") is not None else ""
        title = s.get("document_title") or f"文档 {s['document_id']}"
        ctx_lines.append(f"[{i}] 《{title}》{page}：{s['snippet']}")
    context = "\n".join(ctx_lines)

    # 历史中去掉刚追加的当前问题，避免与下方 question 重复
    prior = history[:-1] if history and history[-1]["role"] == "user" else history
    prompt = (
        f"检索资料：\n{context}\n\n"
        f"用户问题：{question}\n\n"
        "请基于上述检索资料回答。"
    )
    return await chat_completion(
        [*prior, {"role": "user", "content": prompt}],
        system=_ANSWER_SYSTEM,
        temperature=0.3,
        max_tokens=2048,
    )


def _msg_out(m: Message) -> dict:
    """将 Message 序列化为 JSON dict（SSE 事件携带）。"""
    return ChatMessageOut.model_validate(m).model_dump(mode="json")


def _sse(data: dict) -> str:
    return f"data: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.post("/conversations/{conv_id}/messages/stream")
async def stream_message(
    conv_id: int,
    req: ChatMessageRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """SSE 流式问答：先落库用户消息 → 检索来源 → 逐 token 生成回答。

    事件类型：
      user_message  用户消息落库结果（前端用于替换乐观消息）
      sources       检索到的参考来源列表
      delta         回答文本增量（逐个 token）
      done          回答完成并落库，携带完整 assistant 消息
      error         流程出错（携带可展示的错误信息）
    """
    conv = await _get_owned(conv_id, user, db)
    question = req.content.strip()
    if not question:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "消息不能为空")

    async def _save_assistant(content: str, sources_: list[dict] | None = None) -> Message:
        msg = Message(
            conversation_id=conv.id,
            role="assistant",
            content=content,
            sources=sources_ or [],
        )
        db.add(msg)
        await db.commit()
        await db.refresh(msg)
        return msg

    async def gen():
        # 落库用户消息并通知前端
        user_msg = Message(conversation_id=conv.id, role="user", content=question)
        db.add(user_msg)
        await db.commit()
        await db.refresh(user_msg)
        yield _sse({"type": "user_message", "message": _msg_out(user_msg)})

        # 未挂载知识库：普通闲聊模式（不检索，直接携带历史对话）
        history = await _history_messages(db, conv.id)
        if conv.library_id is None:
            parts: list[str] = []
            failed = False
            async for part in chat_completion_stream(
                [*history, {"role": "user", "content": question}],
                system=_CHAT_SYSTEM,
                temperature=0.5,
                max_tokens=2048,
            ):
                if part is None:
                    failed = True
                    break
                parts.append(part)
                yield _sse({"type": "delta", "text": part})

            answer = "".join(parts)
            if failed or not answer.strip():
                yield _sse({"type": "error", "message": "模型生成回答失败，请稍后重试或检查 LLM 配置。"})
                return
            assistant = await _save_assistant(answer)
            if conv.title == _DEFAULT_TITLE:
                conv.title = question[:20] or _DEFAULT_TITLE
                await db.commit()
            yield _sse({"type": "done", "assistant_message": _msg_out(assistant)})
            return

        # 阶段1：确定检索目标（查询改写，中文提问会由 LLM 转为英文检索词）
        queries = await _plan_queries(history, question)
        if not queries:
            # LLM 不可用等降级：直接使用原问题检索（若为中文提问，检索效果会下降）
            queries = [question[:200]]

        # 阶段2：知识库检索前置信息（启用 rerank 时先扩大召回再精排）
        sources = await _retrieve(conv.library_id, queries, db, user, question)
        if not sources:
            tip = (
                "在挂载的知识库中没有检索到与问题相关的内容。可以换个问法，"
                "或确认知识库已完成向量嵌入。"
            )
            yield _sse({"type": "done", "assistant_message": _msg_out(await _save_assistant(tip))})
            return

        yield _sse({"type": "sources", "sources": sources})

        # 阶段3：流式生成回答
        ctx_lines = []
        for i, s in enumerate(sources, 1):
            page = f"（第 {s['page_index'] + 1} 页）" if s.get("page_index") is not None else ""
            title = s.get("document_title") or f"文档 {s['document_id']}"
            ctx_lines.append(f"[{i}] 《{title}》{page}：{s['snippet']}")
        context = "\n".join(ctx_lines)

        # 历史中去掉刚追加的当前问题，避免与下方 question 重复
        prior = history[:-1] if history and history[-1]["role"] == "user" else history
        prompt = (
            f"检索资料：\n{context}\n\n"
            f"用户问题：{question}\n\n"
            "请基于上述检索资料回答。"
        )

        parts: list[str] = []
        failed = False
        async for part in chat_completion_stream(
            [*prior, {"role": "user", "content": prompt}],
            system=_ANSWER_SYSTEM,
            temperature=0.3,
            max_tokens=2048,
        ):
            if part is None:
                failed = True
                break
            parts.append(part)
            yield _sse({"type": "delta", "text": part})

        answer = "".join(parts)
        if failed or not answer.strip():
            yield _sse({"type": "error", "message": "模型生成回答失败，请稍后重试或检查 LLM 配置。"})
            return

        assistant = await _save_assistant(answer, sources)
        if conv.title == _DEFAULT_TITLE:
            conv.title = question[:20] or _DEFAULT_TITLE
            await db.commit()

        yield _sse({"type": "done", "assistant_message": _msg_out(assistant)})

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/conversations/{conv_id}/messages", response_model=ChatReplyOut)
async def send_message(
    conv_id: int,
    req: ChatMessageRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """发送消息：先规划检索目标 → 知识库检索 → 基于检索结果回答。"""
    conv = await _get_owned(conv_id, user, db)
    question = req.content.strip()

    user_msg = Message(conversation_id=conv.id, role="user", content=question)
    db.add(user_msg)
    await db.commit()
    await db.refresh(user_msg)

    async def _save_assistant(content: str, sources: list[dict] | None = None) -> Message:
        msg = Message(
            conversation_id=conv.id,
            role="assistant",
            content=content,
            sources=sources or [],
        )
        db.add(msg)
        await db.commit()
        await db.refresh(msg)
        return msg

    def _reply(assistant: Message) -> ChatReplyOut:
        return ChatReplyOut(user_message=user_msg, assistant_message=assistant)

    # 未挂载知识库：普通闲聊模式（不检索，直接携带历史对话）
    history = await _history_messages(db, conv.id)
    if conv.library_id is None:
        answer = await chat_completion(
            [*history, {"role": "user", "content": question}],
            system=_CHAT_SYSTEM,
            temperature=0.5,
            max_tokens=2048,
        )
        if not answer:
            answer = "抱歉，生成回答时出错（模型调用失败），请稍后重试。"
        assistant = await _save_assistant(answer)
        # 首次问答自动命名（取问题前 20 字）
        if conv.title == _DEFAULT_TITLE:
            conv.title = question[:20] or _DEFAULT_TITLE
            await db.commit()
        return _reply(assistant)

    # 阶段1：确定检索目标（查询改写，中文提问会由 LLM 转为英文检索词）
    queries = await _plan_queries(history, question)
    if not queries:
        # LLM 不可用等降级：直接使用原问题检索（若为中文提问，检索效果会下降）
        queries = [question[:200]]

    # 阶段2：知识库检索前置信息（启用 rerank 时先扩大召回再精排）
    sources = await _retrieve(conv.library_id, queries, db, user, question)
    if not sources:
        tip = (
            "在挂载的知识库中没有检索到与问题相关的内容。可以换个问法，"
            "或确认知识库已完成向量嵌入。"
        )
        return _reply(await _save_assistant(tip))

    # 阶段3：基于检索结果回答
    answer = await _answer(history, question, sources)
    if not answer:
        answer = "抱歉，生成回答时出错（模型调用失败），请稍后重试。"
    assistant = await _save_assistant(answer, sources)

    # 首次问答自动命名（取问题前 20 字）
    if conv.title == _DEFAULT_TITLE:
        conv.title = question[:20] or _DEFAULT_TITLE
        await db.commit()

    return _reply(assistant)
