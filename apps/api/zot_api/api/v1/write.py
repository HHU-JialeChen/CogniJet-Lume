"""AI 写作：稿件（draft）管理 + 基于人工框架的内容填充生成。

流程：左侧人工撰写论文框架/要点（content）→ 可选从挂载知识库检索相关资料 →
      LLM 基于框架与资料流式生成填充后的完整内容（result），供右侧视窗展示。
"""
from __future__ import annotations

import json
import logging
import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ...core.db import get_db
from ...core.llm import chat_completion, chat_completion_stream
from ...db.models import Draft, Library, User
from ...schemas import (
    DraftCreate,
    DraftGenerateRequest,
    DraftOutlineRequest,
    DraftOut,
    DraftSectionGenerateRequest,
    DraftSectionItem,
    DraftSectionsUpdate,
    DraftUpdate,
    LibrarySearchRequest,
)
from ..deps import get_current_user
from .chat import _plan_queries, _retrieve

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/write", tags=["write"])

_DEFAULT_TITLE = "未命名稿件"
_RETRIEVAL_MAX = 6

_GEN_SYSTEM = (
    "你是一位严谨的科研论文写作助手。用户会提供一份论文的写作框架或要点"
    "（可能只有标题、大纲或简短描述）。\n"
    "你的任务：依据该框架，扩写并填充为完整、具体、连贯的论文内容。\n"
    "要求：\n"
    "1. 严格保持用户框架的章节结构与顺序，不要删除或合并用户给定的章节；\n"
    "2. 优先基于「检索资料」（若有）补充具体信息（方法细节、数据、实验设置、结果描述等），"
    "引用检索资料时用 [1]、[2] 编号标注出处（编号对应资料顺序）；\n"
    "3. 检索资料未覆盖的内容，可结合你自己的专业知识合理补充，但不要编造具体文献引用与数据；\n"
    "4. 使用规范的 Markdown 格式输出（标题层级、列表、代码块等）；\n"
    "5. 输出语言与用户框架语言保持一致（用户用中文则输出中文）。\n"
    "6. 数学公式必须使用 remark-math 可识别的写法：行内公式用 $...$ 包裹（如 $E = mc^2$），"
    "独立公式用独占一行的 $$...$$ 包裹；严禁使用 \\(...\\)、\\[...\\] 包裹公式，"
    "严禁双重转义（不要在反斜杠前再加反斜杠，如 \\\\(...\\\\)）；\n"
    "7. 数学符号一律使用 LaTeX 命令（如 \\times、\\geq、\\leq、\\neq、\\pm、\\to、\\mathcal{D}、\\text{train}），"
    "不要把 ×、≥、≤、≠、→、±、† 等 Unicode 字符当作数学符号；\n"
    "8. 表格必须使用 GFM 管道表格（首行为表头，第二行为 |---|---| 分隔行，后续为数据行），"
    "严禁输出 HTML <table> 或缩进式表格。"
    )

_OUTLINE_SYSTEM = (
    "你是学术论文写作框架设计助手。根据用户对论文主题、主要内容与要求的描述，"
    "设计一份层级合理、可直接开始撰写论文的完整大纲。\n"
    "要求：\n"
    "1. 层级 level：1=章/一级标题，2=节，3=小节，最多 3 级；\n"
    "2. 每一条目必须给出 notes 字段，用 1~3 句话概述该部分应写的内容要点与写作思路（作为用户撰写引导）；\n"
    "3. 结构完整：引言/绪论、主体章节（方法、结果、讨论等视主题而定）、结论等；\n"
    "4. 章节数量适中（8~18 条），标题简洁专业；\n"
    "5. 只输出一个 JSON 对象，不要输出任何其他文字。\n"
    "JSON 格式：{\"title\": \"论文题目\", \"sections\": [{\"level\": 1, \"title\": \"章标题\", \"notes\": \"写作思路\"}, ...]}"
)


def _to_out(draft: Draft, lib_name: str | None) -> DraftOut:
    return DraftOut(
        id=draft.id,
        title=draft.title,
        doc_title=draft.doc_title or "",
        library_id=draft.library_id,
        library_name=lib_name,
        content=draft.content,
        result=draft.result,
        system_prompt=draft.system_prompt or "",
        sections=[s for s in (draft.sections or []) if isinstance(s, dict)],
        created_at=draft.created_at,
        updated_at=draft.updated_at,
    )


def _build_outline(sections: list[dict], doc_title: str = "") -> str:
    """把大纲树渲染为带层级的纯文本（仅标题，不携带各节写作要点），
    用于给模型提供全文结构骨架。文档正式标题作为一级标题置于最前；
    各节写作要点由「上下文关联」按需注入，避免全量 notes 占用上下文。"""
    lines = []
    doc_title = (doc_title or "").strip()
    if doc_title:
        lines.append(f"# {doc_title}")
    for s in sections:
        if not isinstance(s, dict):
            continue
        level = max(1, min(3, int(s.get("level") or 1)))
        title = (s.get("title") or "").strip() or "（未命名小节）"
        lines.append(f"{'  ' * (level - 1)}#{'#' * level} {title}")
    return "\n".join(lines) or "（空大纲）"


def _build_relation_context(section: dict, sections: list[dict]) -> str:
    """根据小节「上下文关联」配置，把被关联章节的写作要点与其关系描述
    按需注入当前小节提示词（避免全量 notes 浪费上下文）。"""
    relations = section.get("relations") or []
    lines = []
    for rel in relations:
        if not isinstance(rel, dict):
            continue
        target_id = (rel.get("target_id") or "").strip()
        rel_note = (rel.get("note") or "").strip()
        if not target_id:
            continue
        target = next(
            (x for x in (sections or []) if isinstance(x, dict) and x.get("id") == target_id), None
        )
        if target is None:
            continue
        t_title = (target.get("title") or "").strip() or "（未命名章节）"
        t_notes = " ".join(((target.get("notes") or "").strip()).split())
        if len(t_notes) > 400:
            t_notes = t_notes[:400] + "……"
        lines.append(
            f"- 《{t_title}》：关系描述：{rel_note or '（未填写）'}；"
            f"其写作要点：{t_notes or '（未填写）'}"
        )
    if not lines:
        return ""
    return (
        "关联小节上下文（以下章节与本小节相关，请参考其写作要点与关系描述，"
        "做好前后衔接、统一术语、避免与这些章节内容重复）：\n"
        + "\n".join(lines)
        + "\n"
    )


def _build_section_prompt(
    *,
    title: str,
    notes: str,
    constraint: str,
    section: dict,
    sections: list[dict],
    sources: list[dict],
    doc_title: str = "",
) -> str:
    """组装「按节生成」时发送给 LLM 的完整 user 提示词（预览与真实生成共用，保证一致）。"""
    ctx_lines = []
    for i, s in enumerate(sources or [], 1):
        page = f"（第 {s.get('page_index', 0) + 1} 页）" if s.get("page_index") is not None else ""
        doc = s.get("document_title") or f"文档 {s.get('document_id', '?')}"
        # 优先取完整分块正文，缺失时才回退截断片段，避免提示词中只有切断文本
        body = (s.get("content") or s.get("snippet") or "").strip()
        ctx_lines.append(f"[{i}] 《{doc}》{page}：{body}")
    context = "\n".join(ctx_lines)

    outline = _build_outline(sections, doc_title)
    rel_block = _build_relation_context(section, sections)
    constraint_block = f"该小节的检索约束（请遵循）：\n{constraint}\n" if constraint else ""
    prompt = f"""论文全文大纲（整体结构与思路，务必保持）：
{outline}

当前需要生成的小节标题：{title or "（未命名小节）"}
该小节的写作思路与内容要点：
{notes}
{rel_block}
{constraint_block}
请仅生成上述「{title or '该小节'}」的正文内容：
- 严格按照该小节的写作思路展开，直接从小节正文第一句话开始输出，正文内部可用段落、列表、加粗等 Markdown；
- 严禁输出该小节标题本身，也不要输出任何以 # 开头的标题行（各级标题由系统统一渲染，正文中出现标题会导致全文重复）；
- 不要输出其他小节的正文；
- 若提供了「检索资料」，优先基于资料补充具体信息，并用 [1]、[2] 编号标注出处；
- 检索资料未覆盖时可结合专业知识合理补充，但不要编造具体文献引用与数据。
"""
    format_req = (
        "- 格式要求（必须遵守）：行内公式用 $...$，独立公式用独占一行的 $$...$$；"
        "严禁 \\(...\\)、\\[...\\] 或双重转义写法；数学符号用 LaTeX 命令"
        "（\\times、\\geq、\\mathcal{D} 等），不要用 ×、≥、→ 等 Unicode 字符；"
        "表格用 GFM 管道表格（表头行 + |---|---| 分隔行 + 数据行），不要用 HTML 表格。\n"
    )
    prompt += format_req
    if context.strip():
        prompt = f"检索资料：\n{context}\n\n{prompt}"
    return prompt


async def _get_owned(draft_id: int, user: User, db: AsyncSession) -> Draft:
    draft = await db.get(Draft, draft_id)
    if draft is None or draft.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "稿件不存在")
    return draft


async def _ensure_library_owned(library_id: int, user: User, db: AsyncSession) -> None:
    lib = await db.get(Library, library_id)
    if lib is None or lib.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "知识库不存在")


async def _lib_name(db: AsyncSession, library_id: int | None) -> str | None:
    if library_id is None:
        return None
    lib = await db.get(Library, library_id)
    return lib.name if lib else None


def _normalize_saved_sources(section: dict) -> list[dict]:
    """取该节已保存的检索引用快照（容错清洗），无则返回空列表。"""
    out = []
    for src in section.get("sources") or []:
        if isinstance(src, dict) and src.get("chunk_id"):
            out.append(src)
    return out


async def _resolve_section_config(
    draft: Draft,
    section: dict,
    req_library_id: int | None,
    req_has_library_id: bool,
    db: AsyncSession,
    user: User,
) -> dict:
    """解析小节检索/生成所需配置：title/notes/constraint/belongings/library_id。

    检索库优先级：节级独立挂载（-1=显式不挂库）> 请求参数 > 稿件级挂载。
    """
    title = (section.get("title") or "").strip()
    notes = (section.get("notes") or "").strip()
    constraint = (section.get("constraint") or "").strip()
    belongings = [
        t for t in (section.get("belongings") or []) if isinstance(t, str) and t.strip()
    ]
    if not title and not notes:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "请先填写该小节的标题或写作思路")

    sec_lib = section.get("library_id")
    if sec_lib == -1:
        library_id = None
    elif sec_lib is not None:
        library_id = sec_lib
        await _ensure_library_owned(library_id, user, db)
    else:
        library_id = req_library_id if req_has_library_id else draft.library_id
        if library_id is not None:
            await _ensure_library_owned(library_id, user, db)
    return {
        "title": title,
        "notes": notes,
        "constraint": constraint,
        "belongings": belongings,
        "library_id": library_id,
    }


async def _run_section_search(
    library_id: int | None,
    title: str,
    notes: str,
    constraint: str,
    belongings: list[str],
    db: AsyncSession,
    user: User,
) -> tuple[list[dict], str]:
    """按小节的标题+思路+约束执行检索，返回 (sources, query_text)。"""
    query_text = f"{title}\n{notes}"[:1500]
    if belongings:
        query_text = f"{query_text}\n仅检索以下所属章节的段落：{'、'.join(belongings)}"
    if constraint:
        query_text = f"{query_text}\n检索约束：{constraint}"
    if library_id is None:
        return [], query_text
    queries = await _plan_queries([], query_text)
    if not queries:
        queries = [query_text[:200]]
    sources = await _retrieve(
        library_id, queries, db, user, query_text, belongings=belongings
    )
    return sources, query_text


async def _save_section_sources(
    draft: Draft, section_id: str, sources: list[dict], db: AsyncSession
) -> list[dict]:
    """把 sources 写回小节并落库（构造新列表触发 JSON 变更检测），返回更新后小节列表。"""
    new_sections = []
    for s in draft.sections or []:
        item = dict(s) if isinstance(s, dict) else {}
        if item.get("id") == section_id:
            item["sources"] = sources
        new_sections.append(item)
    draft.sections = new_sections
    await db.commit()
    return new_sections


# ---------------- 稿件 CRUD ----------------

@router.get("/drafts", response_model=list[DraftOut])
async def list_drafts(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """稿件列表（含挂载库名），按最近更新排序。"""
    rows = (
        await db.execute(
            select(Draft, Library.name)
            .outerjoin(Library, Library.id == Draft.library_id)
            .where(Draft.user_id == user.id)
            .order_by(Draft.updated_at.desc())
        )
    ).all()
    return [_to_out(d, lib_name) for d, lib_name in rows]


@router.post("/drafts", response_model=DraftOut)
async def create_draft(
    req: DraftCreate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """新建稿件，可指定挂载的知识库。"""
    if req.library_id is not None:
        await _ensure_library_owned(req.library_id, user, db)
    draft = Draft(
        user_id=user.id,
        library_id=req.library_id,
        title=(req.title or "").strip() or _DEFAULT_TITLE,
        doc_title=(req.doc_title or "").strip(),
        system_prompt=(req.system_prompt or "").strip(),
    )
    db.add(draft)
    await db.commit()
    await db.refresh(draft)
    return _to_out(draft, await _lib_name(db, draft.library_id))


@router.patch("/drafts/{draft_id}", response_model=DraftOut)
async def update_draft(
    draft_id: int,
    req: DraftUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """更新稿件：标题 / 挂载库 / 左侧内容 / 右侧结果。"""
    draft = await _get_owned(draft_id, user, db)
    if "library_id" in req.model_fields_set:
        if req.library_id is not None:
            await _ensure_library_owned(req.library_id, user, db)
        draft.library_id = req.library_id
    if "title" in req.model_fields_set and req.title is not None:
        draft.title = req.title.strip() or _DEFAULT_TITLE
    if "doc_title" in req.model_fields_set and req.doc_title is not None:
        draft.doc_title = req.doc_title.strip()
    if "content" in req.model_fields_set and req.content is not None:
        draft.content = req.content
    if "result" in req.model_fields_set and req.result is not None:
        draft.result = req.result
    if "system_prompt" in req.model_fields_set and req.system_prompt is not None:
        draft.system_prompt = req.system_prompt.strip()
    await db.commit()
    await db.refresh(draft)
    return _to_out(draft, await _lib_name(db, draft.library_id))


@router.delete("/drafts/{draft_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_draft(
    draft_id: int,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    draft = await _get_owned(draft_id, user, db)
    await db.delete(draft)
    await db.commit()


@router.put("/drafts/{draft_id}/sections", response_model=DraftOut)
async def save_draft_sections(
    draft_id: int,
    req: DraftSectionsUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """整体保存稿件的大纲树（标题层级 + 各节写作思路 + 各节生成结果）。"""
    draft = await _get_owned(draft_id, user, db)
    draft.sections = [s.model_dump() for s in req.sections]
    await db.commit()
    await db.refresh(draft)
    return _to_out(draft, await _lib_name(db, draft.library_id))


@router.post("/drafts/{draft_id}/outline")
async def generate_draft_outline(
    draft_id: int,
    body: DraftOutlineRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """AI 生成稿件框架：根据用户对论文主题/主要内容的描述，生成各级标题 + 各小节写作思路。

    生成结果直接替换稿件现有大纲（原大纲通常为空，若已有内容会被覆盖，前端会提示）。
    稿件标题为空时，一并回填 AI 给出的论文题目。
    """
    draft = await _get_owned(draft_id, user, db)
    text = await chat_completion(
        [{"role": "user", "content": body.prompt}],
        system=_OUTLINE_SYSTEM,
        temperature=0.6,
        max_tokens=4096,
        json_mode=True,
    )
    if not text:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "AI 生成框架失败：请检查 LLM 配置后重试")
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "AI 返回内容无法解析，请重试")
    raw = data.get("sections") if isinstance(data, dict) else None
    if not isinstance(raw, list) or not raw:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "AI 未返回有效的大纲结构，请调整描述后重试")
    items: list[DraftSectionItem] = []
    for sec in raw:
        if not isinstance(sec, dict):
            continue
        try:
            lvl = int(sec.get("level", 1))
        except (TypeError, ValueError):
            lvl = 1
        title = str(sec.get("title") or "").strip()
        if not title:
            continue
        items.append(
            DraftSectionItem(
                id=str(uuid.uuid4()),
                level=max(1, min(3, lvl)),
                title=title[:200],
                notes=str(sec.get("notes") or "").strip()[:2000],
            )
        )
    if not items:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "AI 未返回有效的大纲结构，请调整描述后重试")
    draft.sections = [i.model_dump() for i in items]
    ai_title = str(data.get("title") or "").strip() if isinstance(data, dict) else ""
    if ai_title:
        draft.doc_title = ai_title[:512]  # 论文题目写入文档正式标题（与稿件名分离）
    db.add(draft)
    await db.commit()
    await db.refresh(draft)
    return {"title": draft.doc_title or "", "sections": [DraftSectionItem(**s) for s in draft.sections]}


# ---------------- AI 填充生成 ----------------

def _sse(data: dict) -> str:
    return f"data: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.get("/system-prompt")
async def get_system_prompt(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """返回默认系统提示词，供前端展示/编辑作为起点。"""
    return {"system_prompt": _GEN_SYSTEM}


@router.post("/drafts/{draft_id}/generate")
async def generate_draft(
    draft_id: int,
    req: DraftGenerateRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """SSE 流式填充：读取左侧人工撰写内容 → 可选检索挂载知识库 → LLM 生成右侧结果。

    事件类型：
      sources  检索到的参考来源列表（未挂库/检索不到时省略）
      delta    结果文本增量
      done     生成完成并落库，携带最新稿件
      error    流程出错（携带可展示的错误信息）
    """
    draft = await _get_owned(draft_id, user, db)
    content = (draft.content or "").strip()
    if not content:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "请先在左侧撰写论文框架或内容")

    library_id = req.library_id if "library_id" in req.model_fields_set else draft.library_id
    if library_id is not None:
        await _ensure_library_owned(library_id, user, db)

    async def gen():
        sources: list[dict] = []
        # 挂载了知识库：检索与框架相关的资料作为填充依据
        if library_id is not None:
            queries = await _plan_queries([], content[:1500])
            if not queries:
                queries = [content[:200]]
            sources = await _retrieve(library_id, queries, db, user, content[:1500])
            if sources:
                yield _sse({"type": "sources", "sources": sources})

        ctx_lines = []
        for i, s in enumerate(sources, 1):
            page = f"（第 {s['page_index'] + 1} 页）" if s.get("page_index") is not None else ""
            title = s.get("document_title") or f"文档 {s['document_id']}"
            # 优先取完整分块正文，缺失时才回退截断片段
            body = (s.get("content") or s.get("snippet") or "").strip()
            ctx_lines.append(f"[{i}] 《{title}》{page}：{body}")
        context = "\n".join(ctx_lines)

        prompt = f"检索资料：\n{context}\n\n论文框架/内容：\n{content}\n"
        prompt += (
            "\n请根据上述框架填充对应具体信息，生成完整内容。"
            "\n格式要求：行内公式用 $...$，独立公式用独占一行的 $$...$$，"
            "严禁 \\(...\\)、\\[...\\] 或双重转义；数学符号用 LaTeX 命令（\\times、\\geq 等），"
            "不要用 ×、≥、→ 等 Unicode 符号；表格用 GFM 管道表格，不要用 HTML 表格。"
        )

        system = (
            (req.system or "").strip()
            or (draft.system_prompt or "").strip()
            or _GEN_SYSTEM
        )
        parts: list[str] = []
        failed = False
        async for part in chat_completion_stream(
            [{"role": "user", "content": prompt}],
            system=system,
            temperature=0.3,
            max_tokens=4096,
        ):
            if part is None:
                failed = True
                break
            parts.append(part)
            yield _sse({"type": "delta", "text": part})

        result = "".join(parts)
        if failed or not result.strip():
            yield _sse({"type": "error", "message": "模型生成失败，请稍后重试或检查 LLM 配置。"})
            return

        draft.result = result
        await db.commit()
        await db.refresh(draft)
        yield _sse({"type": "done", "draft": _to_out(draft, await _lib_name(db, draft.library_id)).model_dump(mode="json")})

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/drafts/{draft_id}/sections/{section_id}/search")
async def search_draft_section(
    draft_id: int,
    section_id: str,
    req: DraftSectionGenerateRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """独立检索该小节（不生成文本）：依据节配置检索，并把结果列表保存到该节。

    返回 JSON：{"sources": [...]}。前端据此展示/调整检索列表，生成时直接采用保存的列表。
    """
    draft = await _get_owned(draft_id, user, db)
    sections = [s for s in (draft.sections or []) if isinstance(s, dict)]
    section = next((s for s in sections if s.get("id") == section_id), None)
    if section is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "小节不存在")

    cfg = await _resolve_section_config(
        draft, section, req.library_id, "library_id" in req.model_fields_set, db, user
    )
    if cfg["library_id"] is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "该小节未挂载知识库，无法检索")

    sources, _ = await _run_section_search(
        cfg["library_id"],
        cfg["title"],
        cfg["notes"],
        cfg["constraint"],
        cfg["belongings"],
        db,
        user,
    )
    await _save_section_sources(draft, section_id, sources, db)
    return {"sources": sources}


@router.post("/drafts/{draft_id}/sections/{section_id}/prompt-preview")
async def preview_draft_section_prompt(
    draft_id: int,
    section_id: str,
    req: DraftSectionGenerateRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """预览：返回「按节生成」时将发送给 LLM 的完整 user 提示词与 system 提示词（不调用 LLM）。

    与真实生成共用 _build_section_prompt，保证所见即所得；
    检索资料使用该节已保存的列表；为空时真实生成会先执行检索再拼入。
    """
    draft = await _get_owned(draft_id, user, db)
    sections = [s for s in (draft.sections or []) if isinstance(s, dict)]
    section = next((s for s in sections if s.get("id") == section_id), None)
    if section is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "小节不存在")

    cfg = await _resolve_section_config(
        draft, section, req.library_id, "library_id" in req.model_fields_set, db, user
    )
    saved_sources = _normalize_saved_sources(section)
    prompt = _build_section_prompt(
        title=cfg["title"],
        notes=cfg["notes"],
        constraint=cfg["constraint"],
        section=section,
        sections=sections,
        sources=saved_sources,
        doc_title=draft.doc_title or "",
    )
    system = (req.system or "").strip() or (draft.system_prompt or "").strip() or _GEN_SYSTEM
    return {
        "prompt": prompt,
        "system": system,
        "sources_count": len(saved_sources),
        "with_sources": bool(saved_sources),
        "note": "预览使用该节已保存的检索列表；若为空，真实生成时会先执行检索再将资料拼入提示词。",
    }


@router.post("/drafts/{draft_id}/sections/{section_id}/generate")
async def generate_draft_section(
    draft_id: int,
    section_id: str,
    req: DraftSectionGenerateRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """SSE 流式按节生成：读取全文大纲（结构上下文）+ 当前小节写作思路 → LLM 仅生成该小节正文。

    事件类型：
      sources  检索到的参考来源列表（未挂库/检索不到时省略）
      delta    该节正文增量
      done     生成完成并落库，携带最新大纲树
      error    流程出错（携带可展示的错误信息）
    """
    draft = await _get_owned(draft_id, user, db)
    sections = [s for s in (draft.sections or []) if isinstance(s, dict)]
    section = next((s for s in sections if s.get("id") == section_id), None)
    if section is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "小节不存在")

    cfg = await _resolve_section_config(
        draft, section, req.library_id, "library_id" in req.model_fields_set, db, user
    )
    title, notes, constraint = cfg["title"], cfg["notes"], cfg["constraint"]
    section_belongings = cfg["belongings"]
    library_id = cfg["library_id"]

    async def gen():
        # 优先采用该节已保存的检索列表（独立检索/图谱调整后的结果）；为空时才重新检索
        saved_sources = _normalize_saved_sources(section)
        if saved_sources:
            sources: list[dict] = saved_sources
        else:
            sources, _ = await _run_section_search(
                library_id, title, notes, constraint, section_belongings, db, user
            )
            if sources:
                yield _sse({"type": "sources", "sources": sources})
                # 立即把检索结果保存到该节（之后生成失败也不丢）
                await _save_section_sources(draft, section_id, sources, db)

        prompt = _build_section_prompt(
            title=title,
            notes=notes,
            constraint=constraint,
            section=section,
            sections=sections,
            sources=sources,
            doc_title=draft.doc_title or "",
        )

        system = (
            (req.system or "").strip()
            or (draft.system_prompt or "").strip()
            or _GEN_SYSTEM
        )
        parts: list[str] = []
        failed = False
        async for part in chat_completion_stream(
            [{"role": "user", "content": prompt}],
            system=system,
            temperature=0.3,
            max_tokens=4096,
        ):
            if part is None:
                failed = True
                break
            parts.append(part)
            yield _sse({"type": "delta", "text": part})

        result = "".join(parts)
        if failed or not result.strip():
            yield _sse({"type": "error", "message": "模型生成失败，请稍后重试或检查 LLM 配置。"})
            return

        # 写回该节正文并落库（基于最新 draft.sections，保留刚保存的 sources；构造新列表触发 JSON 变更检测）
        new_sections = []
        for s in draft.sections or []:
            item = dict(s) if isinstance(s, dict) else {}
            if item.get("id") == section_id:
                item["result"] = result.strip()
            new_sections.append(item)
        draft.sections = new_sections
        await db.commit()
        await db.refresh(draft)
        yield _sse({"type": "done", "sections": [s for s in (draft.sections or []) if isinstance(s, dict)]})

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
