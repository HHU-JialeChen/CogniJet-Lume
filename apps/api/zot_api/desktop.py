"""桌面打包 sidecar 入口：以 uvicorn 启动 FastAPI 应用。

Electron 壳通过 ZOT_DESKTOP_HOST / ZOT_DESKTOP_PORT 指定监听地址，
数据目录、密钥、CORS 等由 ZOT_* 环境变量（runtime.ts 注入）决定，
便于把用户数据落在 Electron userData 目录而非打包解压目录。
"""
from __future__ import annotations

import os

import uvicorn

from zot_api.main import app


def main() -> None:
    host = os.environ.get("ZOT_DESKTOP_HOST", "127.0.0.1")
    port = int(os.environ.get("ZOT_DESKTOP_PORT", "8000"))
    # 直接传 app 对象而非 "zot_api.main:app" 字符串，
    # 避免 uvicorn 在 PyInstaller 冻结环境里 spawn 子进程导致解析失败。
    uvicorn.run(app, host=host, port=port, log_level="info")


if __name__ == "__main__":
    main()
