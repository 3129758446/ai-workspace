import math
from collections.abc import Sequence
from itertools import batched
from typing import Literal

import httpx

from .chat import ChatFailure


DIMENSIONS = 1024
EmbeddingKind = Literal["document", "query"]
DEFAULT_EMBEDDING_URL = (
    "https://dashscope.aliyuncs.com/api/v1/services/embeddings/text-embedding/text-embedding"
)

# 百炼向量模型
class DashScopeEmbeddings:
    def __init__(self, client: httpx.AsyncClient, key: str, model: str, endpoint: str):
        # 初始化 DashScope 向量模型配置和 HTTP 客户端。
        self.client = client
        self._key = key.strip()
        self.model = model
        self.endpoint = endpoint

    @property
    def configured(self) -> bool:
        # 判断当前环境是否配置了可用的 Embedding 凭据。
        return bool(self._key)

    async def embed(self, inputs: Sequence[str], kind: EmbeddingKind) -> list[list[float]]:
        """按供应商批次限制生成向量，返回顺序与输入一致。"""
        if not self.configured:
            raise ChatFailure("EMBEDDINGS_NOT_CONFIGURED", "向量检索尚未配置百炼 API Key。")
        result = []
        for batch in batched(inputs, 10):
            try:
                response = await self.client.post(
                    self.endpoint,
                    headers={"Authorization": f"Bearer {self._key}"},
                    json={
                        "model": self.model,
                        "input": {"texts": batch},
                        "parameters": {"dimension": DIMENSIONS, "text_type": kind},
                    },
                )
                if response.status_code == 429:
                    raise ChatFailure("EMBEDDING_RATE_LIMITED", "文档索引或检索达到服务额度，请稍后重试。")
                response.raise_for_status()
                # 百炼可能乱序返回，索引必须和批次文本逐项对应。
                # 按供应商返回的文本索引排序，恢复原输入顺序。
                items = sorted(response.json()["output"]["embeddings"], key=lambda item: item["text_index"])
                if [item["text_index"] for item in items] != list(range(len(batch))):
                    raise ValueError("Invalid embedding indexes")
                for item in items:
                    vector = item["embedding"]
                    if (not isinstance(vector, list) or len(vector) != DIMENSIONS
                            or not all(isinstance(value, (int, float)) and math.isfinite(value) for value in vector)
                            or not any(vector)):
                        raise ValueError("Invalid embedding vector")
                    result.append(vector)
            except httpx.TimeoutException:
                raise ChatFailure("EMBEDDING_TIMEOUT", "向量服务响应超时，请重试。") from None
            except (httpx.HTTPError, ValueError, KeyError, TypeError, OverflowError):
                raise ChatFailure("EMBEDDING_UNAVAILABLE", "向量服务暂不可用，请检查后端百炼配置。") from None
        return result
