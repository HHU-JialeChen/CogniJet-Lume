"""Agent 工作流定义 Schema：画布 ↔ 编译器的统一契约。

节点类型（P0）：
- input     输入：config.fields = [{name, label, type}]，声明 State 初始字段
- output    输出：config.output_fields = [字段名...]，声明结果展示字段
- llm       LLM：config = {system_prompt, prompt_template, output_field, model, temperature}
- condition 条件：config = {field, operator, value}，出边 sourceHandle = true/false
"""
from __future__ import annotations

import datetime as dt
from typing import Any, Literal

from pydantic import BaseModel, Field

NodeType = Literal["input", "output", "llm", "condition"]


class FlowNode(BaseModel):
    """画布上的一个节点。config 为节点类型相关配置。"""

    id: str = Field(..., min_length=1, description="节点 id（画布持久化 id）")
    type: NodeType
    label: str = ""
    position: dict[str, float] = Field(default_factory=lambda: {"x": 0, "y": 0})
    config: dict[str, Any] = Field(default_factory=dict)


class FlowEdge(BaseModel):
    """画布上的一条连线。sourceHandle 用于 condition 节点的 true/false 分支。"""

    id: str = ""
    source: str
    target: str
    sourceHandle: str | None = None


class FlowDefinition(BaseModel):
    """工作流定义（完整图）。"""

    name: str = "未命名工作流"
    description: str = ""
    nodes: list[FlowNode] = Field(default_factory=list)
    edges: list[FlowEdge] = Field(default_factory=list)


class FlowRunRequest(BaseModel):
    """运行工作流的输入参数。"""

    inputs: dict[str, Any] = Field(default_factory=dict)


class FlowOut(BaseModel):
    id: int
    name: str
    description: str | None = None
    graph: dict[str, Any] = Field(default_factory=dict)
    created_at: dt.datetime
    updated_at: dt.datetime
