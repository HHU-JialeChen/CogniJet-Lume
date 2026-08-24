"""按 Markdown 标题结构自动分块。

策略（用户需求）：按章节这样的大标签分块——
- 每个标题行（# ~ ####）开启新块，其后内容归属该块
- 嵌套标题（## 在 # 下）不单独成块，归入外层大块
- 正文前的前导内容（无标题）归入第一块
- 连续标题各自成块（如封面/目录）
"""
from __future__ import annotations

import re

# 标题级别上限：h1-h4 视为「大标签」章节；h5/h6 归入其外层
MAX_HEADING_LEVEL = 4
HEADING_RE = re.compile(r"^(#{1,6})\s+(.+)$")


def estimate_tokens(text: str) -> int:
    """中英文混合粗略估算：4 字符 ≈ 1 token。"""
    return max(1, (len(text) + 3) // 4)


def split_by_headings(markdown: str) -> list[dict]:
    """按标题切分 Markdown。

    返回: [{content, seq, char_start, char_end, token_count}]
    char_start/char_end 为相对原文的字符偏移（溯源用）。
    """
    if not markdown.strip():
        return []

    chunks: list[dict] = []
    current: list[tuple[str, int, int]] = []  # (line, start, end)
    offset = 0

    def flush() -> None:
        if not current:
            return
        start = current[0][1]
        end = current[-1][2]
        content = "\n".join(t[0] for t in current)
        chunks.append(
            {
                "content": content,
                "char_start": start,
                "char_end": end,
                "token_count": estimate_tokens(content),
            }
        )
        current.clear()

    for line in markdown.splitlines():
        line_start = offset
        line_end = offset + len(line)
        offset = line_end + 1  # +1 换行符
        m = HEADING_RE.match(line)
        if m and len(m.group(1)) <= MAX_HEADING_LEVEL:
            flush()
            current.append((line, line_start, line_end))
        else:
            current.append((line, line_start, line_end))
    flush()

    for i, c in enumerate(chunks, start=1):
        c["seq"] = i
    return chunks


# ==================== 二次细粒度分块（递归字符切分） ====================
# 分隔优先级：段落(空行) → 行 → 句子 → 从句（逗号/顿号/冒号）→ 安全断点硬切兜底。
# 所有断点都落在标点/空白之后，避免从句中或词中间切分。
#
# 句子断点：中文「。！？；」及分号无条件切；半角「.!?」要求其后紧跟空白 + 大写字母/数字，
# 避免把 e.g. / Mr. / U.S. / 3.14 / v1.2 等缩写与小数误判为句子边界。
_SENTENCE_BREAK = re.compile(r"(?:(?<=[。！？；;])|(?<=[.!?])(?=\s+[A-Z0-9\"'(]))")
# 从句断点：中英文逗号、顿号、冒号。排除数字千位分隔（1,000）与 URL（http://）误切。
_CLAUSE_BREAK = re.compile(r"(?<=[,，、:：])(?<!\d)(?!/)")
# 安全断点：空白或中英文标点之后（用于硬切回溯与重叠对齐）。
# 半角 . , ; : ! ? 后跟数字时不算断点（排除小数 3.14 / 千位分隔 1,000 / 时间 10:30 误切）。
_SAFE_BREAK = re.compile(r"(?:(?<=[.,;:!?])(?!\d)|(?<=[\s\u3000，。！？；、：]))")

_RECURSIVE_SEPARATORS = [
    re.compile(r"\n{2,}"),   # 0: 段落（空行）
    re.compile(r"\n"),       # 1: 行
    _SENTENCE_BREAK,         # 2: 句子
    _CLAUSE_BREAK,           # 3: 从句
]


def _hard_split(text: str, chunk_size: int) -> list[tuple[int, int]]:
    """字符级兜底切分：按 chunk_size 目标长度切，切点尽量回溯到最近的安全断点
    （空白/标点之后），避免把词或句子拦腰切断。仅在整段没有任何可切标点时才会硬切。
    """
    n = len(text)
    target = max(64, chunk_size * 4)
    ranges: list[tuple[int, int]] = []
    start = 0
    while start < n:
        end = min(n, start + target)
        if end < n:
            cut = -1
            for m in _SAFE_BREAK.finditer(text, start + target // 2, end + 1):
                if start < m.start() < end:
                    cut = m.start()
            if cut != -1:
                end = cut
        ranges.append((start, end))
        start = end
    return ranges


def _split_text_ranges(text: str, chunk_size: int, level: int = 0) -> list[tuple[int, int]]:
    """递归字符切分：按层级分隔符把 text 切成不超过 chunk_size 的片段。

    返回相对 text 起点的 [(start, end)] 区间。当前层级无分隔符时降级下一层；
    单段仍超限时递归细分；全部分隔符用尽后按安全断点硬切兜底。
    """
    if estimate_tokens(text) <= chunk_size:
        return [(0, len(text))]
    if level >= len(_RECURSIVE_SEPARATORS):
        return _hard_split(text, chunk_size)

    sep = _RECURSIVE_SEPARATORS[level]
    segments: list[tuple[int, int]] = []
    pos = 0
    for m in sep.finditer(text):
        end = m.end()  # 分隔符保留在前一片段末尾（标点/换行不丢失）
        if end > pos:
            segments.append((pos, end))
        pos = end
    if pos < len(text):
        segments.append((pos, len(text)))

    # 当前层级没有任何分隔符（无法细分），降级
    if len(segments) <= 1:
        return _split_text_ranges(text, chunk_size, level + 1)

    result: list[tuple[int, int]] = []
    buf_start: int | None = None
    buf_end = 0
    for s, e in segments:
        if buf_start is not None and estimate_tokens(text[buf_start:e]) > chunk_size:
            result.append((buf_start, buf_end))
            buf_start, buf_end = None, 0
        if buf_start is None:
            buf_start, buf_end = s, e
        else:
            buf_end = e
        if estimate_tokens(text[buf_start:buf_end]) > chunk_size:
            # 单段仍超限：递归细分（更细层级，最终安全断点硬切兜底）
            for ss, ee in _split_text_ranges(text[buf_start:buf_end], chunk_size, level + 1):
                result.append((buf_start + ss, buf_start + ee))
            buf_start, buf_end = None, 0
    if buf_start is not None:
        result.append((buf_start, buf_end))
    return result


def _overlap_tail(prev_text: str, n: int) -> tuple[str, int]:
    """取上一块末尾 n 字符作为重叠，但把起点对齐到最近的安全断点之后，
    避免当前块以半个句子/半个词开头。允许起点最多前移 n（重叠略增）。

    返回 (tail, tail 在 prev_text 中的偏移)。
    """
    if not prev_text:
        return "", 0
    start = max(0, len(prev_text) - n)
    if start > 0:
        prev = list(_SAFE_BREAK.finditer(prev_text, 0, start + 1))
        if prev:
            p = prev[-1].start()
            if start - n <= p <= start:  # 前移不超过 n，防止重叠过度
                start = p
    return prev_text[start:], start


def split_recursively(text: str, chunk_size: int = 700, overlap: int = 90) -> list[dict]:
    """二次细粒度分块：在文本内部按段落/行/句子/从句递归切分，相邻块带重叠。

    chunk_size: 目标块大小（tokens，512-800）；overlap: 相邻块重叠（tokens，32-120）。
    断点均落在标点/空白之后，重叠起点对齐安全断点，避免从句中或词中间切分。
    返回: [{content, char_start, char_end, token_count}]（偏移相对传入文本）。
    文本本身未超过阈值时返回单块（调用方判断无需拆分）。
    """
    if not text or not text.strip():
        return []
    ranges = _split_text_ranges(text, chunk_size)
    ranges = [(s, e) for s, e in ranges if text[s:e].strip()]
    if not ranges:
        return []
    if len(ranges) == 1:
        s, e = ranges[0]
        content = text[s:e]
        return [
            {
                "content": content,
                "char_start": s,
                "char_end": e,
                "token_count": estimate_tokens(content),
            }
        ]

    overlap_chars = max(4, overlap * 4)  # token → 字符（4 字符 ≈ 1 token）
    result: list[dict] = []
    prev_s = 0
    prev_text = ""
    for s, e in ranges:
        tail = ""
        if prev_text:
            tail, tail_off = _overlap_tail(prev_text, overlap_chars)
            char_start = max(0, prev_s + tail_off)
        else:
            char_start = s
        content = tail + text[s:e]
        result.append(
            {
                "content": content,
                "char_start": char_start,
                "char_end": e,
                "token_count": estimate_tokens(content),
            }
        )
        prev_s, prev_text = s, text[s:e]
    return result
