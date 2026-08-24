"""应用配置：pydantic-settings，环境变量 ZOT_* 前缀 + .env 文件。

三家 AI 能力（LLM/Embedding/MinerU）使用独立配置组，
对应各家官方 API，均可单独配置、独立降级。
"""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # ---- 应用 ----
    app_name: str = "CJL"
    secret_key: str = Field(
        default="zot-dev-please-change-this-secret-key-0123456789",
        alias="ZOT_SECRET_KEY",
    )
    api_port: int = Field(default=8000, alias="ZOT_API_PORT")
    cors_origins: list[str] = Field(
        default_factory=lambda: ["http://localhost:3000"], alias="ZOT_CORS_ORIGINS"
    )
    upload_dir: Path = Field(default=Path("./.data/uploads"), alias="ZOT_UPLOAD_DIR")
    data_dir: Path = Field(default=Path("./.data"), alias="ZOT_DATA_DIR")
    database_url: str = Field(
        default="sqlite+aiosqlite:///./.data/zot.db", alias="ZOT_DATABASE_URL"
    )

    # ---- LLM：DeepSeek 官方（OpenAI 兼容）----
    llm_base_url: str = Field(default="https://api.deepseek.com", alias="LLM_BASE_URL")
    llm_api_key: str = Field(default="", alias="LLM_API_KEY")
    llm_model: str = Field(default="deepseek-v4-flash", alias="LLM_MODEL")
    llm_max_tokens: int = Field(default=8192, alias="LLM_MAX_TOKENS")

    # ---- Embedding：阿里云百炼 ----
    # OpenAI 兼容模式（text_type 参数不受支持，仅用于无需区分 query/document 的场景）
    embedding_base_url: str = Field(
        default="https://dashscope.aliyuncs.com/compatible-mode/v1",
        alias="EMBEDDING_BASE_URL",
    )
    # DashScope 原生端点：text_type=query/document 两套向量空间仅原生接口支持
    embedding_native_url: str = Field(
        default="https://dashscope.aliyuncs.com/api/v1/services/embeddings/text-embedding/text-embedding",
        alias="EMBEDDING_NATIVE_URL",
    )
    embedding_api_key: str = Field(default="", alias="EMBEDDING_API_KEY")
    embedding_model: str = Field(default="text-embedding-v3", alias="EMBEDDING_MODEL")
    embedding_dimensions: int = Field(default=1024, alias="EMBEDDING_DIMENSIONS")

    # ---- Rerank：阿里云百炼（compatible-api /v1/reranks）----
    # Rerank 始终复用 Embedding 的百炼 Key（EMBEDDING_API_KEY），不单独配置
    # 支持公共域名或专属域名：https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-api/v1
    rerank_base_url: str = Field(
        default="https://dashscope.aliyuncs.com/compatible-api/v1",
        alias="RERANK_BASE_URL",
    )
    rerank_model: str = Field(default="qwen3-rerank", alias="RERANK_MODEL")

    # ---- MinerU 精准解析 API（异步任务式，非 OpenAI 兼容）----
    mineru_base_url: str = Field(default="https://mineru.net", alias="MINERU_BASE_URL")
    mineru_api_key: str = Field(default="", alias="MINERU_API_KEY")
    mineru_model_version: str = Field(default="vlm", alias="MINERU_MODEL_VERSION")
    mineru_ocr: bool = Field(default=True, alias="MINERU_OCR")
    mineru_enable_formula: bool = Field(default=True, alias="MINERU_ENABLE_FORMULA")
    mineru_enable_table: bool = Field(default=True, alias="MINERU_ENABLE_TABLE")

    # ---- 后台任务 ----
    job_concurrency: int = Field(default=2, alias="ZOT_JOB_CONCURRENCY")
    job_max_attempts: int = Field(default=5, alias="ZOT_JOB_MAX_ATTEMPTS")

    # ---- 派生路径 ----
    @property
    def db_path(self) -> Path:
        return self.data_dir / "zot.db"

    @property
    def llm_enabled(self) -> bool:
        return bool(self.llm_api_key)

    @property
    def embedding_enabled(self) -> bool:
        return bool(self.embedding_api_key)

    @property
    def rerank_enabled(self) -> bool:
        """重排序可用：始终复用 Embedding 的百炼 Key。"""
        return bool(self.embedding_api_key)

    @property
    def mineru_enabled(self) -> bool:
        return bool(self.mineru_api_key)

    def ensure_dirs(self) -> None:
        self.upload_dir.mkdir(parents=True, exist_ok=True)
        self.data_dir.mkdir(parents=True, exist_ok=True)


@lru_cache
def get_settings() -> Settings:
    return Settings()
