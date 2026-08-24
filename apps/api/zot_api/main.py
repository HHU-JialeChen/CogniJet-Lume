"""FastAPI 入口：lifespan 装配（建表 → 加载设置 → 启动任务队列）。

运行: uvicorn zot_api.main:app --port 8000
"""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .api.v1 import api_router
from .core.config import get_settings
from .core.db import SessionLocal, init_db
from .core.settings_store import reload
from .jobs import start_queue, stop_queue

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    settings.ensure_dirs()
    await init_db()
    # 运行期设置（API key）覆盖 .env
    async with SessionLocal() as db:
        await reload(db)
    await start_queue()
    logger.info("%s backend started (llm=%s embedding=%s mineru=%s)",
                settings.app_name, settings.llm_enabled, settings.embedding_enabled,
                settings.mineru_enabled)
    yield
    await stop_queue()


app = FastAPI(title="Zot API", version="0.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=get_settings().cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(api_router)


@app.get("/")
async def root():
    return {"app": "Zot API", "docs": "/docs", "health": "/api/v1/system/health"}
