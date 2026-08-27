"""工作流编译器：JSON 定义 → LangGraph StateGraph。

职责：
1. 拓扑校验（节点/边引用、单输入单输出、条件分支、无环、字段一致性）
2. State 字段推导（input fields + 各节点 output_field → 动态 TypedDict）
3. 编译为 LangGraph 图（内存检查点，P2 再升级 SQLite 持久化）
"""
from __future__ import annotations

import typing
from typing import Any

from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph

from .nodes.condition import make_router
from .nodes.llm import make_llm_node
from .schemas import FlowDefinition

CONDITION_BRANCHES = ("true", "false")


class FlowValidationError(ValueError):
    """工作流定义不合法。errors 为可读错误列表。"""

    def __init__(self, errors: list[str]):
        super().__init__("; ".join(errors))
        self.errors = errors


def validate_definition(defn: FlowDefinition) -> list[str]:
    """返回错误列表（空列表表示合法）。"""
    errors: list[str] = []
    ids = [n.id for n in defn.nodes]
    if len(ids) != len(set(ids)):
        errors.append("节点 id 存在重复")

    inputs = [n for n in defn.nodes if n.type == "input"]
    outputs = [n for n in defn.nodes if n.type == "output"]
    if len(inputs) != 1:
        errors.append("必须有且仅有一个「输入」节点")
    if len(outputs) != 1:
        errors.append("必须有且仅有一个「输出」节点")

    input_fields: list[str] = []
    for n in inputs:
        for f in n.config.get("fields") or []:
            if isinstance(f, dict) and f.get("name"):
                input_fields.append(str(f["name"]))
    if len(inputs) == 1 and not input_fields:
        errors.append("「输入」节点必须至少定义一个输入字段")

    for e in defn.edges:
        if e.source not in ids:
            errors.append(f"连线 {e.id or f'{e.source}→{e.target}'} 的起点节点不存在")
        if e.target not in ids:
            errors.append(f"连线 {e.id or f'{e.source}→{e.target}'} 的终点节点不存在")

    # 条件节点必须挂 true/false 分支，且不能连向输入节点
    for n in defn.nodes:
        if n.type != "condition":
            continue
        outs = [e for e in defn.edges if e.source == n.id]
        handles = {e.sourceHandle for e in outs}
        if not handles & set(CONDITION_BRANCHES):
            errors.append(f"条件节点「{n.label or n.id}」必须连接 true/false 分支")
        if not str(n.config.get("field") or ""):
            errors.append(f"条件节点「{n.label or n.id}」未设置判断字段")
        for e in outs:
            if e.target == n.id:
                errors.append(f"条件节点「{n.label or n.id}」存在自环")

    # 字段一致性：LLM 输出字段 + 输入字段组成 State；其余节点引用的字段必须存在
    state_fields: set[str] = set(input_fields)
    for n in defn.nodes:
        if n.type == "llm":
            out = str(n.config.get("output_field") or "").strip()
            if out:
                state_fields.add(out)

    for n in defn.nodes:
        if n.type == "llm":
            if not str(n.config.get("prompt_template") or "").strip():
                errors.append(f"LLM 节点「{n.label or n.id}」未设置提示词模板")
        elif n.type == "condition":
            f = str(n.config.get("field") or "")
            if f and f not in state_fields:
                errors.append(f"条件节点「{n.label or n.id}」引用的字段「{f}」不存在")
        elif n.type == "output":
            raw = n.config.get("output_fields") or n.config.get("output_field") or []
            if isinstance(raw, str):
                raw = [x.strip() for x in raw.split(",") if x.strip()]
            for f in raw:
                if f and f not in state_fields:
                    errors.append(f"输出节点「{n.label or n.id}」引用的字段「{f}」不存在")

    # 环检测（有向图 DFS 三色标记）
    adj: dict[str, list[str]] = {nid: [] for nid in ids}
    for e in defn.edges:
        adj[e.source].append(e.target)
    WHITE, GRAY, BLACK = 0, 1, 2
    color = {nid: WHITE for nid in ids}
    stack: list[str] = []

    def dfs(u: str) -> bool:
        color[u] = GRAY
        stack.append(u)
        for v in adj[u]:
            if color[v] == GRAY:
                i = stack.index(v)
                errors.append("检测到循环：" + " → ".join(stack[i:] + [v]))
                return True
            if color[v] == WHITE and dfs(v):
                return True
        stack.pop()
        color[u] = BLACK
        return False

    for nid in ids:
        if color[nid] == WHITE and dfs(nid):
            break

    return errors


def infer_state_fields(defn: FlowDefinition) -> set[str]:
    """推导 State 字段集合（输入字段 + LLM 输出字段）。"""
    fields: set[str] = set()
    for n in defn.nodes:
        if n.type == "input":
            for f in n.config.get("fields") or []:
                if isinstance(f, dict) and f.get("name"):
                    fields.add(str(f["name"]))
        elif n.type == "llm":
            out = str(n.config.get("output_field") or "").strip()
            if out:
                fields.add(out)
    return fields


def build_state_class(fields: set[str]):
    """动态构建 LangGraph State（TypedDict，字段可选，默认覆盖式更新）。"""
    return typing.TypedDict("WorkflowState", {f: Any for f in fields}, total=False)


async def _noop(state: dict[str, Any]) -> None:
    """输入/输出/条件节点的占位实现（不写入 state）。"""
    return None


def compile_flow(defn: FlowDefinition):
    """校验并编译为 LangGraph 编译图。校验失败抛 FlowValidationError。"""
    errors = validate_definition(defn)
    if errors:
        raise FlowValidationError(errors)

    builder = StateGraph(build_state_class(infer_state_fields(defn)))
    input_node = next(n for n in defn.nodes if n.type == "input")
    output_node = next(n for n in defn.nodes if n.type == "output")

    for n in defn.nodes:
        if n.type == "llm":
            builder.add_node(n.id, make_llm_node(n.config))
        else:  # input / output / condition 占位（condition 走条件边路由）
            builder.add_node(n.id, _noop)

    builder.add_edge(START, input_node.id)

    for n in defn.nodes:
        outs = [e for e in defn.edges if e.source == n.id]
        if n.type == "condition":
            path_map: dict[str, Any] = {}
            for branch in CONDITION_BRANCHES:
                target = next(
                    (e.target for e in outs if e.sourceHandle == branch), END
                )
                path_map[branch] = target if target in builder.nodes else END
            builder.add_conditional_edges(n.id, make_router(n.config), path_map)
        else:
            for e in outs:
                if e.target in builder.nodes:
                    builder.add_edge(n.id, e.target)

    builder.add_edge(output_node.id, END)
    return builder.compile(checkpointer=InMemorySaver())
