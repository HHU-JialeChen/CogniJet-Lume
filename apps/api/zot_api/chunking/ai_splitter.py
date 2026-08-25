"""AI 智能分块引擎。

将「自动分块」从死规则（按标题机械粗分）升级为 AI 智能分块：

流程：
1. 规则预清洗 clean_markdown：过滤页眉页脚 / DOI / URL / 邮箱 / 重复页眉等确定性噪音
2. 构建处理单元 build_units：按标题预分片，超长单元再切分，控制单次 LLM 上下文
3. LLM 语义分块 ai_chunk_unit：AI 阅读带行号的文本，按语义输出分块的行号区间
   （过滤噪音、避免句子/段落被错误切分、保证块内语义完整）
4. 组装校验 assemble：行号排序、防重叠、填充遗漏行、计算字符偏移
5. 规则兜底：未配置 LLM / AI 失败 / 覆盖不足 → 回退 split_by_headings

为保证内容 100% 忠于原文，AI 只输出行号区间（不复制文本），
分块内容由后端按行号从原文切片，杜绝 AI 改写/幻觉。
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
from collections import Counter
from dataclasses import dataclass
from difflib import SequenceMatcher

from ..core.llm import chat_completion, get_llm_config
from .splitter import (
    HEADING_RE,
    MAX_HEADING_LEVEL,
    estimate_tokens,
    split_by_headings,
    split_recursively,
)

logger = logging.getLogger(__name__)

# ---- 可调参数 ----
MAX_UNIT_CHARS = 6000      # 单个处理单元最大字符数（≈1500 token，保证 LLM 上下文安全）
MIN_UNIT_CHARS = 1000      # 小于此字符数的预分片并入下一单元，避免碎片
MAX_SINGLE_CHARS = 1500    # 单元小于此字符数时直接成块，不调用 LLM（短小节常见）
MAX_CONCURRENCY = 3        # LLM 并发上限，避免限流
MIN_COVERAGE = 0.55        # AI 块覆盖正文比例下限，低于则判定不可靠整体回退
_MAX_TOKENS_PER_UNIT = 2200  # 单次 LLM 输出上限（tokens）

# 默认标准标签集：知识库无已有所属标签（或数量 <3）时启用，统一多篇论文的所属标签
DEFAULT_SECTIONS = ["摘要", "引言", "相关工作", "方法", "数据集与设置", "对比分析", "参考文献"]

# 默认标签 → 论文原生标题关键词（英文常见表述，按默认标签顺序匹配，首个命中生效）
_DEFAULT_SECTION_KEYWORDS: dict[str, list[str]] = {
    "摘要": ["abstract", "summary", "概述"],
    "引言": ["introduction", "motivation", "overview", "背景", "引言"],
    "相关工作": [
        "related work", "related works", "prior work", "prior works",
        "literature review", "background", "相关工作",
    ],
    "方法": [
        "method", "methods", "methodology", "approach", "proposed",
        "framework", "system design", "algorithm", "方法", "算法",
    ],
    "数据集与设置": [
        "dataset", "datasets", "data description", "experimental setup",
        "experiment setup", "evaluation setup", "training setup",
        "implementation details", "数据集", "实验设置",
    ],
    "对比分析": [
        "comparison", "comparative", "compare", "result", "results",
        "discussion", "evaluation", "performance", "ablation", "analysis",
        "对比", "结果", "分析",
    ],
    "参考文献": ["reference", "references", "bibliography", "参考文献"],
}


@dataclass
class ChunkOptions:
    """AI 智能分块参数（由前端「设置」表单透传）。"""

    chunk_size: int = 0   # 目标块大小（tokens；0=不限制，AI 按语义把握/规则按默认）
    overlap: int = 0      # 相邻块重叠（tokens；0=不限制；规则分块生效，AI 语义分块自动衔接）
    mode: str = "auto"    # auto=优先 AI 失败回退规则；ai=强制 AI 语义；rule=按规则分块
    system_prompt: str = ""  # 自定义系统提示词（覆盖内置默认；空则用内置默认）


def _strip_heading_number(title: str) -> str:
    """去除标题数字前缀："3.1. Task Definition" → "Task Definition"。
    支持阿拉伯数字（1.2）与罗马数字（III.）小节前缀。
    """
    t = title.strip()
    t = re.sub(r"^\d+(?:\.\d+)*\.?\s+", "", t)
    t = re.sub(r"^(?:[ivxlcdm]+)\.\s+", "", t, flags=re.IGNORECASE)
    return t.strip()


def _norm_key(s: str) -> str:
    """归一化标题为匹配键：去数字前缀、去空白与分隔符、小写。"""
    return re.sub(r"[\s\-_·.，。、：:；;()（）/\\]+", "", _strip_heading_number(s)).lower()


def _normalize_section(
    section: str | None,
    existing_sections: list[str] | None = None,
) -> str | None:
    """把论文原生标题归一化为统一所属标签。

    策略（用户需求：统一多篇论文的所属标签）：
    1. 优先匹配当前知识库已有的所属标签（count>=3 的可信标签）：
       精确 / 包含 / 文本相似度（≥0.72）命中即采用
    2. 未命中则用默认标准标签集（摘要/引言/相关工作/方法/数据集与设置/对比分析/参考文献）
    3. 仍无法归类时保留归一化后的原标题
    """
    if not section or not section.strip():
        return None
    title = _strip_heading_number(section.strip())
    if not title:
        return None
    key = _norm_key(title)
    labels = [l for l in (existing_sections or []) if l and _norm_key(l)]

    # 1) 现有知识库标签：精确 / 包含（长度≥2 防误匹配）
    for label in labels:
        lkey = _norm_key(label)
        if key == lkey or (len(lkey) >= 2 and (lkey in key or key in lkey)):
            return label
    # 1b) 文本相似度（标题被截断/带副标题等近似情况）
    best, best_score = None, 0.0
    for label in labels:
        lkey = _norm_key(label)
        score = SequenceMatcher(None, key, lkey).ratio()
        if score > best_score:
            best, best_score = label, score
    if best and best_score >= 0.72:
        return best

    # 2) 默认标准标签集（关键词与 key 同样归一化，兼容 "related work" 等多词表述）
    for label, keywords in _DEFAULT_SECTION_KEYWORDS.items():
        if any(_norm_key(kw) in key for kw in keywords):
            return label

    # 3) 兜底：保留归一化标题
    return title


# ---- 参考文献章节识别（整节跳过，不产生分块） ----
# 参考文献条目对知识库价值极低，且多为长列表，从原文中整节剔除。
_REFERENCE_KEYS = {
    "references",
    "reference",
    "bibliography",
    "workscited",
    "literaturecited",
    "referencelist",
    "referencesandnotes",
    "bibliographyandnotes",
    "referencesandfurtherreading",
    "参考文献",
    "参考文献列表",
    "引用文献",
    "参考文献与注释",
    "参考资料",
}


def _is_reference_section(title: str | None) -> bool:
    """判定标题是否为参考文献章节（References / Bibliography / Works Cited / 参考文献 等）。

    精确匹配归一化后的标题键，避免把 "Reference Implementation" 之类正文小节误判为参考文献。
    命中则该章节整体跳过、不产生分块。
    """
    if not title or not title.strip():
        return False
    key = _norm_key(title)
    return bool(key) and key in _REFERENCE_KEYS


# ---- 规则清洗（确定性噪音） ----
_META_LINE_RE = re.compile(
    r"^\s*(?:"
    r"manuscript received[^\n]*|"
    r"digital object identifier[^\n]*|"
    r"date of publication[^\n]*|"
    r"this (?:article|paper|work) was recommended[^\n]*|"
    r"this (?:article|paper|work) has supplementary[^\n]*|"
    r"corresponding author[^\n]*|"
    r"author[s]? (?:is|are) with[^\n]*|"
    r"this paper has been accepted[^\n]*|"
    r"published in (?:the )?proceedings[^\n]*|"
    r"©\s*\d{4}[^\n]*"
    r")\s*$",
    re.IGNORECASE,
)
_URL_DOI_RE = re.compile(r"^\s*(?:https?://|doi\s*[:：]|arxiv\s*[:：])\S+\s*$", re.IGNORECASE)
_EMAIL_RE = re.compile(r"^\s*[^@\s]+@[^\s]+\.[^\s]+\s*$")
_MAIL_HEADER_RE = re.compile(r"^\s*\(?e?-?mail\s*[:：][^)]*\)?\s*$", re.IGNORECASE)
# 作者单位页脚行：如 "Ye Wang is with ... (e-mail: xjtu2wangye@stu.xjtu.edu.cn)"
_AUTHOR_AFFIL_RE = re.compile(r"\(e?-?mail\s*[:：][^)]*@[^)]*\)", re.IGNORECASE)
_PAGE_NO_RE = re.compile(r"^\s*\d{1,4}\s*$|^\s*Page\s+\d+\s*(?:of|/)\s*\d+\s*$", re.IGNORECASE)


def _norm(s: str) -> str:
    """标准化一行用于重复检测（去空白、小写、去行尾标点）。"""
    return re.sub(r"\s+", "", s).lower().strip(" .,;:：，。；")


def _is_noise_line(line: str, norm_counts: dict[str, int]) -> bool:
    """判定一行是否为可安全删除的确定性噪音（页眉页脚等）。"""
    s = line.strip()
    if not s:
        return False
    if _PAGE_NO_RE.match(s):
        return True
    if _META_LINE_RE.match(s):
        return True
    if _URL_DOI_RE.match(s):
        return True
    if _EMAIL_RE.match(s):
        return True
    if _MAIL_HEADER_RE.match(s):
        return True
    if _AUTHOR_AFFIL_RE.search(s):
        return True
    if "\ufffd" in s:  # 乱码字符
        return True
    # 重复出现的页眉/页脚（≥3 次，非标题，长度适中）
    if (
        not s.startswith("#")
        and norm_counts.get(_norm(s), 0) >= 3
        and 8 <= len(s) <= 100
    ):
        return True
    return False


def clean_markdown(md: str) -> tuple[str, dict]:
    """规则预清洗：过滤页眉页脚 / DOI / URL / 邮箱 / 重复页眉等确定性噪音。

    返回 (清洗后文本, 统计信息 {cleaned_chars, skipped_lines})。
    """
    text = md.replace("\r\n", "\n").replace("\r", "\n")
    lines = text.splitlines()
    norm_counts = Counter(
        _norm(l) for l in lines if l.strip() and not l.lstrip().startswith("#")
    )
    kept: list[str] = []
    removed = 0
    for line in lines:
        if _is_noise_line(line, norm_counts):
            removed += 1
            continue
        kept.append(line)
    # 折叠 3+ 连续空行为 1，避免大量空行撑大单元
    result: list[str] = []
    blank = 0
    for line in kept:
        if not line.strip():
            blank += 1
            if blank >= 3:
                continue
        else:
            blank = 0
        result.append(line)
    cleaned = "\n".join(result)
    return cleaned, {"cleaned_chars": len(cleaned), "skipped_lines": removed}


# ---- 处理单元 ----

@dataclass
class Unit:
    start: int    # 全局起始行号（0-based，含）
    end: int      # 全局结束行号（0-based，不含）
    section: str  # 所属章节标题（最近标题文本，去掉 # 前缀）


def _unit_chars(u: Unit, lines: list[str]) -> int:
    return sum(len(l) for l in lines[u.start : u.end])


def _split_large_unit(u: Unit, lines: list[str]) -> list[Unit]:
    """超大单元按空行处切分，拆成多个 ≤ MAX_UNIT_CHARS 的单元。"""
    if _unit_chars(u, lines) <= MAX_UNIT_CHARS:
        return [u]
    units: list[Unit] = []
    seg_start = u.start
    chars = 0
    for i in range(u.start, u.end):
        chars += len(lines[i]) + 1
        if chars > MAX_UNIT_CHARS and i > seg_start:
            cut = i
            for j in range(i, seg_start, -1):
                if not lines[j].strip():
                    cut = j
                    break
            if cut > seg_start:
                units.append(Unit(seg_start, cut + 1, u.section))
                seg_start = cut + 1
                chars = 0
    if seg_start < u.end:
        units.append(Unit(seg_start, u.end, u.section))
    return units


def build_units(text: str) -> list[Unit]:
    """把清洗后文本切成处理单元：按标题预分片 → 合并小单元 → 拆分超大单元。"""
    lines = text.splitlines()
    units: list[Unit] = []
    start = 0
    section = ""
    for i, line in enumerate(lines):
        m = HEADING_RE.match(line)
        if m and len(m.group(1)) <= MAX_HEADING_LEVEL:
            if i > start:
                units.append(Unit(start, i, section))
            start = i
            section = m.group(2).strip()
    if start < len(lines):
        units.append(Unit(start, len(lines), section))

    # 合并过小的单元到下一单元（避免碎片；section 保留靠前标题）
    merged: list[Unit] = []
    for u in units:
        if merged and _unit_chars(u, lines) < MIN_UNIT_CHARS:
            prev = merged[-1]
            merged[-1] = Unit(prev.start, u.end, prev.section)
        else:
            merged.append(u)

    result: list[Unit] = []
    for u in merged:
        result.extend(_split_large_unit(u, lines))
    return result


# ---- LLM 语义分块 ----

_SYSTEM_PROMPT = """你是论文分块专家。输入是论文解析后的 Markdown 文本，每行前标注 [行号]。你的任务是把文本切成语义完整、大小适中的知识库分块，并识别噪音行跳过。

切分规则：
1. 以语义为单位：一块包含完整段落或紧密相关的段落组（如一个小节正文）；绝不从句子中间或段落中间切开；公式块（$$...$$）整体归入相邻块，不拆分。
2. 块大小适中：每块约 300~1500 tokens（约 1200~6000 字符）。过长章节按语义自然切分（小节/要点/公式组）；过短内容（图注、短段落）与相邻内容合并。
3. 图表与其图注、说明文字尽量放入同一块或相邻块。
4. 噪音行跳过（skip=true，不归入任何块）：页眉页脚（Manuscript received / Digital Object Identifier / Corresponding author / 作者单位邮箱 / 版权行 / 页码 / 重复出现的期刊会议名等）、纯 URL/DOI 行、乱码、孤立符号、目录、参考文献条目列表；参考文献章节（References / Bibliography / Works Cited / 参考文献 等标题起的整个章节，含其下所有条目）整体跳过，不产生任何分块。
5. section 为该块之前最近的标题文本（不含 # 前缀）；正文前导内容用 "Front Matter"；若提示词提供了「可用所属标签」列表，优先从其中选择（把论文原标题映射为统一标签），仅在无对应标签时才给出原标题。
6. 行号必须来自输入、真实存在；块与块区间不重叠、不遗漏正文行。

只输出 JSON，不要其它文字：
{"chunks":[{"start":1,"end":15,"section":"Introduction","skip":false}]}"""


@dataclass
class Piece:
    start: int        # 全局起始行号（0-based，含）
    end: int          # 全局结束行号（0-based，含）
    section: str
    skip: bool = False


def _extract_json(raw: str) -> dict | None:
    """从 LLM 输出中提取 JSON 对象（容忍 ```json 代码块包裹或前后缀文字）。"""
    text = raw.strip()
    m = re.search(r"```(?:json)?\s*(\{.*\})\s*```", text, re.DOTALL)
    if m:
        text = m.group(1)
    else:
        i, j = text.find("{"), text.rfind("}")
        if i != -1 and j > i:
            text = text[i : j + 1]
    data = json.loads(text)
    return data if isinstance(data, dict) else None


def _parse_pieces(raw: str, unit: Unit) -> list[Piece] | None:
    """解析 LLM 输出为 Piece 列表（校验行号合法性）。"""
    try:
        data = _extract_json(raw)
        raw_list = data.get("chunks") if isinstance(data, dict) else None
        if not isinstance(raw_list, list) or not raw_list:
            return None
        n = unit.end - unit.start
        pieces: list[Piece] = []
        for it in raw_list:
            if not isinstance(it, dict):
                continue
            try:
                s, e = int(it.get("start")), int(it.get("end"))
            except (TypeError, ValueError):
                continue
            if s < 1 or e < s or e > n:
                continue
            section = str(it.get("section") or "").strip() or unit.section
            skip = bool(it.get("skip"))
            pieces.append(Piece(unit.start + s - 1, unit.start + e - 1, section, skip))
        return pieces or None
    except Exception:  # noqa: BLE001
        logger.warning("failed to parse LLM chunk json: %s", raw[:200])
        return None


async def _process_unit(
    text: str,
    unit: Unit,
    options: ChunkOptions | None = None,
    section_candidates: list[str] | None = None,
) -> list[Piece] | None:
    """对单个单元做 AI 分块。短单元直接成块（不调用 LLM）；LLM 失败返回 None。"""
    lines = text.splitlines()
    unit_lines = lines[unit.start : unit.end]
    if not unit_lines:
        return None
    if _is_reference_section(unit.section):
        # 参考文献章节整体跳过，不产生分块
        return []
    if sum(len(l) for l in unit_lines) <= MAX_SINGLE_CHARS:
        # 小单元直接成块：若 References 标题行混入单元中部/尾部（合并小单元场景），
        # 在标题处截断，参考文献部分剔除
        for i, line in enumerate(unit_lines):
            m = HEADING_RE.match(line)
            if (
                m
                and len(m.group(1)) <= MAX_HEADING_LEVEL
                and _is_reference_section(m.group(2).strip())
            ):
                return (
                    [Piece(unit.start, unit.start + i - 1, unit.section, skip=False)]
                    if i > 0
                    else []
                )
        return [Piece(unit.start, unit.end - 1, unit.section, skip=False)]
    numbered = "\n".join(
        f"[{i}] {line}" for i, line in enumerate(unit_lines, start=1)
    )
    hints: list[str] = []
    if options and options.chunk_size > 0:
        hints.append(
            f"目标块大小：每块约 {options.chunk_size} tokens（允许上下浮动 30%；"
            "以语义完整为最高优先级，不要为凑大小切断完整段落）"
        )
    if section_candidates:
        hints.append(
            "可用所属标签（若该块小节能对应其中标签请直接使用，否则给出更贴切的标题）："
            + "、".join(section_candidates)
        )
    prompt = f"论文文本（共 {len(unit_lines)} 行）：\n\n{numbered}\n\n请输出分块 JSON。"
    if hints:
        prompt = "分块约束：\n- " + "\n- ".join(hints) + "\n\n" + prompt
    # 自定义提示词优先：用户在「设置」面板中修改的分块逻辑
    system = (
        options.system_prompt.strip()
        if options and options.system_prompt and options.system_prompt.strip()
        else _SYSTEM_PROMPT
    )
    raw = await chat_completion(
        messages=[{"role": "user", "content": prompt}],
        system=system,
        temperature=0.1,
        max_tokens=_MAX_TOKENS_PER_UNIT,
        json_mode=True,
    )
    if not raw:
        return None
    return _parse_pieces(raw, unit)


def _fallback_unit(unit: Unit, text: str) -> list[Piece]:
    """单元级规则回退：按单元内标题切分。"""
    if _is_reference_section(unit.section):
        # 参考文献章节整体跳过，不产生分块
        return []
    lines = text.splitlines()
    pieces: list[Piece] = []
    start = unit.start
    section = unit.section
    for i in range(unit.start, unit.end):
        m = HEADING_RE.match(lines[i])
        if m and len(m.group(1)) <= MAX_HEADING_LEVEL:
            if i > start:
                pieces.append(Piece(start, i - 1, section))
            start = i
            section = m.group(2).strip()
    if start < unit.end:
        pieces.append(Piece(start, unit.end - 1, section))
    pieces = pieces or [Piece(unit.start, unit.end - 1, unit.section)]
    # 过滤单元内混入的参考文献子段（合并小单元场景）
    return [p for p in pieces if not _is_reference_section(p.section)] or []


# ---- 组装与校验 ----

def _line_offsets(text: str) -> list[int]:
    offsets: list[int] = []
    pos = 0
    for line in text.splitlines(keepends=True):
        offsets.append(pos)
        pos += len(line)
    return offsets


def assemble(text: str, pieces: list[Piece]) -> list[dict]:
    """汇总全部 Piece：排序、防重叠、填充遗漏行，输出 [{content, seq, char_start, char_end, token_count, section}]。"""
    lines = text.splitlines()
    total = len(lines)
    if total == 0:
        return []

    # 参考文献标题行：整节跳过，填充遗漏行时也止步于参考文献之前（不把条目并回正文块）
    ref_floor = total
    for i, line in enumerate(lines):
        m = HEADING_RE.match(line)
        if (
            m
            and len(m.group(1)) <= MAX_HEADING_LEVEL
            and _is_reference_section(m.group(2).strip())
        ):
            ref_floor = i
            break

    kept = [p for p in pieces if not p.skip and p.start <= p.end < total]
    kept.sort(key=lambda p: (p.start, p.end))

    # 防重叠：后块 start 前移到前块 end+1 之后
    merged: list[Piece] = []
    for p in kept:
        if merged and p.start <= merged[-1].end:
            p = Piece(merged[-1].end + 1, p.end, p.section)
            if p.start > p.end:
                continue
        merged.append(p)

    # 填充遗漏行：AI 未覆盖的行（非 skip 漏网）并入前一块，保持全文连续覆盖；
    # 参考文献标题行（含其后条目）不参与填充，整节跳过
    filled: list[Piece] = []
    last_end = -1
    for p in merged:
        if p.start > last_end + 1:
            fill_end = min(p.start - 1, ref_floor - 1)
            if filled:
                if fill_end >= filled[-1].end + 1:
                    filled[-1] = Piece(filled[-1].start, fill_end, filled[-1].section)
            else:
                if fill_end >= last_end + 1:
                    filled.append(Piece(last_end + 1, fill_end, p.section))
        filled.append(p)
        last_end = p.end
    if last_end < total - 1:
        fill_end = min(total - 1, ref_floor - 1)
        if filled:
            if fill_end >= filled[-1].end + 1:
                filled[-1] = Piece(filled[-1].start, fill_end, filled[-1].section)
        else:
            if fill_end >= 0:
                filled.append(Piece(0, fill_end, ""))

    offsets = _line_offsets(text)
    chunks: list[dict] = []
    for idx, p in enumerate(filled, start=1):
        content_lines = [lines[k] for k in range(p.start, min(p.end + 1, total))]
        content = "\n".join(content_lines).strip()
        if not content:
            continue
        chunks.append(
            {
                "content": content,
                "char_start": offsets[p.start],
                "char_end": offsets[p.end] + len(lines[p.end]),
                "token_count": estimate_tokens(content),
                "section": p.section or None,
                "seq": idx,
            }
        )
    return chunks


def _coverage(chunks: list[dict], text: str) -> float:
    if not text.strip():
        return 0.0
    covered = sum(c["char_end"] - c["char_start"] for c in chunks)
    # 参考文献章节整节跳过、不要求被覆盖：从分母中剔除，避免误触发覆盖不足回退
    offsets = _line_offsets(text)
    total_chars = len(text)
    for i, line in enumerate(text.splitlines()):
        m = HEADING_RE.match(line)
        if (
            m
            and len(m.group(1)) <= MAX_HEADING_LEVEL
            and _is_reference_section(m.group(2).strip())
        ):
            total_chars = offsets[i]
            break
    return covered / total_chars if total_chars > 0 else 0.0


def _first_heading(content: str) -> str | None:
    """从块内容首行解析章节标题（规则回退时补充 section）。"""
    for line in content.splitlines():
        if line.strip():
            m = HEADING_RE.match(line)
            if m:
                return m.group(2).strip()
            return None
    return None


def _last_heading(content: str) -> str | None:
    """扫描块内容全部标题，返回最后一个（字符切分时标题可能落在块中间）。

    一个块通常只跨一个章节：最后一个标题即该块最贴近正文的所属小节。
    """
    hits = [
        m.group(2).strip()
        for m in re.finditer(r"^(#{1,6})\s+(.+)$", content, flags=re.MULTILINE)
        if len(m.group(1)) <= MAX_HEADING_LEVEL
    ]
    return hits[-1] if hits else None


def _rule_split(
    markdown: str,
    options: ChunkOptions | None = None,
    existing_sections: list[str] | None = None,
) -> list[dict]:
    """规则分块：按标题切段（参考文献段整体剔除），段内按用户块大小/重叠递归切分，并补充/归一化 section。"""
    cleaned, _ = clean_markdown(markdown)
    options = options or ChunkOptions()
    existing_sections = existing_sections or []
    # 先按标题切段，剔除参考文献章节（不产生分块）
    segments = split_by_headings(cleaned)
    segments = [
        s for s in segments if not _is_reference_section(_last_heading(s["content"]))
    ]
    chunks: list[dict] = []
    last_section: str | None = None
    for it in segments:
        items = (
            split_recursively(
                it["content"],
                chunk_size=options.chunk_size,
                overlap=options.overlap or 0,
            )
            if options.chunk_size > 0
            else [it]
        )
        for sub in items:
            # 字符切分产生的中间块可能不含标题（标题落在前一块尾部）：继承上一块的所属标签
            sec = _last_heading(sub["content"]) or last_section
            if sec:
                last_section = sec
            chunks.append(
                {
                    "content": sub["content"],
                    "char_start": it["char_start"] + sub["char_start"],
                    "char_end": it["char_start"] + sub["char_end"],
                    "token_count": sub["token_count"],
                    "section": _normalize_section(sec, existing_sections),
                    "seq": len(chunks) + 1,
                }
            )
    return chunks


def _rule_result(
    markdown: str,
    note: str,
    options: ChunkOptions | None = None,
    existing_sections: list[str] | None = None,
) -> dict:
    cleaned, stats = clean_markdown(markdown)
    return {
        "mode": "rule",
        "chunks": _rule_split(markdown, options, existing_sections),
        "cleaned_chars": stats["cleaned_chars"],
        "skipped_lines": stats["skipped_lines"],
        "note": note,
    }


async def split_markdown_ai(
    markdown: str,
    options: ChunkOptions | None = None,
    existing_sections: list[str] | None = None,
) -> dict:
    """AI 智能分块主入口。

    参数:
        markdown: 论文解析后的原始 Markdown
        options: 分块参数（块大小 / 重叠 / 模式），None 表示使用默认
        existing_sections: 当前知识库已有所属标签（count>=3 的可信标签），用于统一 section

    返回:
        {mode: "ai" | "rule", chunks: [{content, seq, char_start, char_end, token_count, section}],
         cleaned_chars, skipped_lines, note}
    - mode="ai"：AI 语义分块成功
    - mode="rule"：用户指定规则模式 / 未配置 LLM / AI 失败 / 覆盖不足时的规则回退
    """
    options = options or ChunkOptions()
    existing_sections = existing_sections or []

    # 用户显式选择规则分块（块大小/重叠在规则模式下完全生效）
    if options.mode == "rule":
        return _rule_result(markdown, "已按规则分块（用户设置：块大小/重叠）", options, existing_sections)

    if get_llm_config() is None:
        return _rule_result(markdown, "未配置 LLM，已回退为按章节规则分块", options, existing_sections)

    cleaned, stats = clean_markdown(markdown)
    if not cleaned.strip():
        return _rule_result(markdown, "解析结果为空，无法分块", options, existing_sections)

    units = build_units(cleaned)
    # 参考文献章节整体跳过，不产生分块
    units = [u for u in units if not _is_reference_section(u.section)]
    if not units:
        return _rule_result(markdown, "正文无可分块内容（参考文献等章节已整体跳过）", options, existing_sections)

    # section 候选 = 现有知识库标签 ∪ 默认标准标签集（引导 AI 输出统一标签）
    section_candidates = list(dict.fromkeys(existing_sections + DEFAULT_SECTIONS))

    sem = asyncio.Semaphore(MAX_CONCURRENCY)

    async def run(unit: Unit) -> tuple[Unit, list[Piece] | None]:
        async with sem:
            return unit, await _process_unit(cleaned, unit, options, section_candidates)

    results = await asyncio.gather(*[run(u) for u in units])

    pieces: list[Piece] = []
    ai_units = 0
    for unit, res in results:
        if res is None:
            res = _fallback_unit(unit, cleaned)
        else:
            ai_units += 1
        pieces.extend(res)

    if ai_units == 0:
        logger.warning("all AI chunk units failed, fallback to rule")
        return _rule_result(markdown, "AI 分块失败，已回退为按章节规则分块", options, existing_sections)

    chunks = assemble(cleaned, pieces)
    if not chunks:
        return _rule_result(markdown, "AI 分块结果为空，已回退为按章节规则分块", options, existing_sections)

    coverage = _coverage(chunks, cleaned)
    if coverage < MIN_COVERAGE:
        logger.warning("AI chunk coverage %.2f < %.2f, fallback to rule", coverage, MIN_COVERAGE)
        return _rule_result(markdown, "AI 分块覆盖不足，已回退为按章节规则分块", options, existing_sections)

    # 统一所属标签：现有知识库标签优先，其次默认标准标签集，最后保留原标题
    for c in chunks:
        c["section"] = _normalize_section(c.get("section"), existing_sections)

    logger.info("AI chunking done: %d chunks, coverage %.2f, %d units (ai=%d)",
                len(chunks), coverage, len(units), ai_units)
    return {
        "mode": "ai",
        "chunks": chunks,
        "cleaned_chars": stats["cleaned_chars"],
        "skipped_lines": stats["skipped_lines"],
        "note": None,
    }
