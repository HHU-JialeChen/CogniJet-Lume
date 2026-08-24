# -*- mode: python ; coding: utf-8 -*-
"""Zot API 桌面 sidecar 的 PyInstaller 构建 spec。

构建产物：<api>/dist/zot-api/zot-api(.exe)（目录模式，console 隐藏），
由 Electron 壳以子进程方式启动，监听 ZOT_DESKTOP_HOST/ZOT_DESKTOP_PORT。
"""
from pathlib import Path

from PyInstaller.utils.hooks import (
    collect_all,
    collect_data_files,
    collect_submodules,
    copy_metadata,
)

project_root = Path(SPECPATH).parent

datas = []
binaries = []
hiddenimports = [
    "aiosqlite",
    "sqlalchemy.dialects.sqlite",
    "sqlalchemy.dialects.sqlite.aiosqlite",
]


def _is_runtime_submodule(name: str) -> bool:
    """过滤子模块：剔除测试，onnxruntime 只保留核心 capi（其余进 excludes）。"""
    if ".tests" in name:
        return False
    if name.startswith("onnxruntime."):
        return name.startswith("onnxruntime.capi")
    return True


# markitdown[pdf] 及其重型依赖（onnxruntime、pdfminer、tiktoken）逐个完整收集；
# 某些环境可能未安装其中一部分（如未启用 PDF 解析），逐个容错跳过。
for package in ("markitdown", "onnxruntime", "pdfminer", "pdfminer.six", "tiktoken"):
    try:
        package_datas, package_binaries, package_imports = collect_all(
            package, filter_submodules=_is_runtime_submodule
        )
    except Exception:  # noqa: BLE001  包未安装时跳过
        continue
    datas += package_datas
    binaries += package_binaries
    hiddenimports += package_imports

# openai 客户端动态选择 HTTPX/代理实现，补全子模块
hiddenimports += collect_submodules("openai")
hiddenimports += collect_submodules("httpx")
hiddenimports += collect_submodules("sse_starlette")

datas += copy_metadata("zot-api", recursive=True)

hiddenimports += collect_submodules("zot_api")

a = Analysis(
    [str(project_root / "zot_api" / "desktop.py")],
    pathex=[str(project_root)],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "onnxruntime.backend",
        "onnxruntime.quantization",
        "onnxruntime.tools",
        "onnxruntime.transformers",
        "pip",
        "pytest",
        "ruff",
        "setuptools",
        "wheel",
    ],
    noarchive=False,
    optimize=1,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="zot-api",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="zot-api",
)
