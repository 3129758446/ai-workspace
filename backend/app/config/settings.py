from pathlib import Path

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy import URL

# 配置
class Settings(BaseSettings):
    """将数据库凭据、供应商密钥和原件路径集中在后端运行时配置。"""

    model_config = SettingsConfigDict(
        env_file=Path(__file__).resolve().parents[2] / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
        hide_input_in_errors=True,
    )

    postgres_host: str = "127.0.0.1"
    postgres_port: int = 5432
    postgres_db: str = "ai_workspace"
    postgres_user: str = "postgres"
    postgres_password: SecretStr
    dashscope_api_key: SecretStr = SecretStr("")
    deepseek_api_key: SecretStr = SecretStr("")
    dashscope_embedding_api_key: SecretStr = SecretStr("")
    embedding_model: str = "text-embedding-v4"
    embedding_max_distance: float = Field(default=.5, ge=0, le=2)
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    session_cookie_secure: bool = True
    pdf_storage_dir: Path = Path(__file__).resolve().parents[2] / "data" / "pdf"

    def database_url(self) -> URL:
        # 根据数据库连接参数构造 SQLAlchemy URL。
        # 结构化构造 URL，账号密码中含 @、# 等字符时无需手工做 URL 转义。
        return URL.create(
            "postgresql+psycopg",
            username=self.postgres_user,
            password=self.postgres_password.get_secret_value(),
            host=self.postgres_host,
            port=self.postgres_port,
            database=self.postgres_db,
        )
