"""条件节点：基于 state 字段的 if/else 路由。

节点函数返回 None（不写 state），通过 add_conditional_edges 的路由函数
返回 "true"/"false" 决定走哪条出边（sourceHandle 对应）。
"""
from __future__ import annotations

from typing import Any

OPERATORS: tuple[str, ...] = (
    "==", "!=", ">", ">=", "<", "<=",
    "contains", "not_contains",
    "is_empty", "is_not_empty",
)


def evaluate(field_value: Any, operator: str, expected: Any) -> bool:
    """对字段值应用运算符；比较失败时视为 False。"""
    if operator == "is_empty":
        return field_value is None or str(field_value).strip() == ""
    if operator == "is_not_empty":
        return field_value is not None and str(field_value).strip() != ""
    if field_value is None:
        return False
    if operator == "==":
        return str(field_value) == str(expected)
    if operator == "!=":
        return str(field_value) != str(expected)
    if operator == "contains":
        return str(expected) in str(field_value)
    if operator == "not_contains":
        return str(expected) not in str(field_value)
    try:
        fv, ev = float(field_value), float(expected)
    except (TypeError, ValueError):
        return False
    if operator == ">":
        return fv > ev
    if operator == ">=":
        return fv >= ev
    if operator == "<":
        return fv < ev
    if operator == "<=":
        return fv <= ev
    return False


def make_router(config: dict[str, Any]):
    """构造条件路由函数：返回 "true" / "false" 分支名。"""

    field = str(config.get("field") or "")
    operator = str(config.get("operator") or "is_not_empty")
    expected = config.get("value", "")

    async def router(state: dict[str, Any]) -> str:
        return "true" if evaluate(state.get(field), operator, expected) else "false"

    return router
