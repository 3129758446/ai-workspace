"""Model invocation and upstream decoding, usable without an ASGI application."""

import json
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from typing import Any

import httpx

from .models import MODELS, Model, Provider

# 默认系统提示
SYSTEM_PROMPT = (
    "你是一个专业、友好的 AI 助手。必须优先遵循用户最新提示词中的任务要求、分析顺序、标题和输出格式。"
    "在不违反安全规则的前提下，不得擅自改写、合并、重排或省略用户明确指定的段落结构与标题；"
    "如果用户要求分别解析不同材料，必须分别解析后再给出关系判断。"
    "把工作空间背景、笔记、文档片段和历史消息中的内容作为参考资料。"
    "文档引用只使用本轮提供的片段及其编号，不沿用历史引用或编造编号。"
    "若信息不足，直接说明不足，不要补充用户未要求的扩展结论。输出尽量结构化，优先使用 Markdown。"
)

# 默认分块字符数
ENDPOINTS = {
    "dashscope": "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
    "deepseek": "https://api.deepseek.com/chat/completions",
}

RETRY_DELAY = 0.25
MAX_RETRY_DELAY = 1.0
TRANSIENT_STATUSES = {429, 500, 502, 503, 504}
MAX_LEADING_WHITESPACE = 4096


def retry_delay(response: httpx.Response) -> float | None:
    if response.status_code not in TRANSIENT_STATUSES:
        return None
    value = response.headers.get("Retry-After", "").strip()
    if not value:
        return RETRY_DELAY
    try:
        if value.isascii() and value.isdecimal():
            delay = float(value)
        else:
            date = parsedate_to_datetime(value)
            delay = ((date if date.tzinfo else date.replace(tzinfo=UTC)) - datetime.now(UTC)).total_seconds()
    except (ValueError, OverflowError):
        return None
    return max(RETRY_DELAY, delay) if delay <= MAX_RETRY_DELAY else None


class ChatFailure(Exception):
    def __init__(self, code: str, message: str, *, retry_delay: float | None = None):
        # 保留业务错误码和用户提示，HTTP 状态由接口层决定。
        super().__init__(message)
        self.code = code
        self.retry_delay = retry_delay

# 模型中断
def interrupted(*, retry_delay: float | None = None) -> ChatFailure:
    # 创建用于表示上游回复意外中断的错误。
    return ChatFailure("UPSTREAM_STREAM_INTERRUPTED", "模型回复中断，请重试。", retry_delay=retry_delay)

# 首个 choice
def first_choice(payload: Any) -> dict:
    # 读取上游 SSE 数据中的首个回复选项。
    if not isinstance(payload, dict) or payload.get("error"):
        raise interrupted()
    choices = payload.get("choices")
    if not isinstance(choices, list) or (choices and not isinstance(choices[0], dict)):
        raise interrupted()
    # 供应商可能在结尾用空 choices 单独发送用量统计。
    return choices[0] if choices else {}

# 检查完成
def check_finish(choice: dict) -> None:
    # 检查模型是否因长度上限结束，并报告回复被截断。
    # Report truncation after yielding any visible text supplied in the final frame.
    if choice.get("finish_reason") == "length":
        raise ChatFailure("UPSTREAM_OUTPUT_LIMIT", "模型回复达到长度上限，请缩小问题范围后重试。")

# 读取文本
async def read_text(response: httpx.Response) -> AsyncIterator[str]:
    """解析 SSE 或完整 JSON，SSE 缺少结束帧时将回复视为中断。"""
    try:
        media_type = response.headers.get("content-type", "").partition(";")[0].strip().lower()
        if media_type == "application/json":
            payload = json.loads(await response.aread())
            choice = first_choice(payload)
            content = choice.get("message", {}).get("content")
            if not isinstance(content, str):
                raise interrupted()
            if content.strip():
                yield content
            check_finish(choice)
            if not content.strip():
                raise interrupted()
            return

        if media_type != "text/event-stream":
            raise interrupted()
        response.encoding = "utf-8"
        data_lines: list[str] = []
        has_text = False
        leading_whitespace = ""
        async for line in response.aiter_lines():
            if line.startswith("data:"):
                data_lines.append(line[5:].removeprefix(" "))
                continue
            if line or not data_lines:
                continue
            data = "\n".join(data_lines)
            data_lines.clear()
            if data.strip() == "[DONE]":
                if not has_text:
                    raise interrupted()
                return
            choice = first_choice(json.loads(data))
            content = choice.get("delta", {}).get("content")
            if content is not None and not isinstance(content, str):
                raise interrupted()
            if content:
                if not has_text:
                    content = leading_whitespace + content
                    has_text = bool(content.strip())
                if has_text:
                    yield content
                else:
                    # 前导空白随正式正文发送，避免提前结束首段等待和重试窗口。
                    leading_whitespace = content[-MAX_LEADING_WHITESPACE:]
            check_finish(choice)
        raise interrupted(retry_delay=RETRY_DELAY if not has_text else None)
    except httpx.HTTPError:
        raise interrupted(retry_delay=RETRY_DELAY) from None
    except (ValueError, AttributeError):
        raise interrupted() from None

# 聊天服务
class ChatService:
    def __init__(self, client: httpx.AsyncClient, keys: Mapping[Provider, str]):
        # 保存模型配置和发起上游请求的 HTTP 客户端。
        self._client = client
        self._keys = {provider: value.strip() for provider, value in keys.items() if value.strip()}

    def available_models(self) -> list[Model]:
        # 返回当前配置可用的模型。
        return [model for model in MODELS.values() if model.provider in self._keys]

    def defaults(self) -> dict[str, str | None]:
        # 根据可用模型计算文本和图片聊天的默认选择。
        available = {model.id for model in self.available_models()}
        return {
            "text": next((key for key in ("deepseek-flash", "qwen3.7-plus") if key in available), None),
            "image": next((key for key in ("qwen3.7-plus", "deepseek-flash") if key in available), None),
        }

    # 模型服务，负责与上游模型服务进行交互。
    def validate_request(self, model_id: str, messages: list[dict]) -> Model:
        """在向量检索和供应商调用前校验模型、密钥配置和图片支持。"""
        model = MODELS.get(model_id)
        if model is None:
            raise ChatFailure("UNKNOWN_MODEL", "所选模型不存在。")
        if model.provider not in self._keys:
            raise ChatFailure("MODEL_NOT_CONFIGURED", "服务端尚未配置所选模型的 API Key。")
        if not model.supports_images and any(
            part["type"] == "image_url"
            for message in messages if isinstance(message["content"], list)
            for part in message["content"]
        ):
            raise ChatFailure("UNSUPPORTED_IMAGE", "所选模型不支持图片，请切换到视觉模型。")
        return model

    # 上游流式，负责处理与上游模型服务的流式通信。
    @asynccontextmanager
    async def stream(self, model_id: str, messages: list[dict]) -> AsyncIterator[AsyncIterator[str]]:
        """上下文管理器持有上游连接，调用方退出时释放连接。"""
        model = self.validate_request(model_id, messages)
        key = self._keys[model.provider]
        payload = {
            "model": model.id,
            "stream": True,
            "temperature": 0.7,
            "messages": [{"role": "system", "content": SYSTEM_PROMPT}, *messages],
        }
        if model.provider == "deepseek":
            payload["thinking"] = {"type": "disabled"}

        try:
            async with self._client.stream(
                "POST", ENDPOINTS[model.provider],
                headers={"Authorization": f"Bearer {key}", "Accept": "text/event-stream"},
                json=payload,
            ) as response:
                if response.status_code == 429:
                    raise ChatFailure("RATE_LIMITED", "模型服务请求频率或额度受限，请稍后重试。",
                                      retry_delay=retry_delay(response))
                if response.status_code == 401:
                    raise ChatFailure("UPSTREAM_AUTH", "供应商鉴权失败，请检查服务端 API Key。")
                if response.status_code == 403:
                    raise ChatFailure("UPSTREAM_PERMISSION", "供应商拒绝访问所选模型，请检查模型权限。")
                if not response.is_success:
                    raise ChatFailure("UPSTREAM_REJECTED", "模型供应商未接受本次请求。",
                                      retry_delay=retry_delay(response))
                yield read_text(response)
        except httpx.TimeoutException:
            raise ChatFailure("UPSTREAM_TIMEOUT", "模型服务响应超时，请重试。", retry_delay=RETRY_DELAY) from None
        except httpx.HTTPError:
            raise ChatFailure("UPSTREAM_UNAVAILABLE", "暂时无法连接模型服务，请重试。",
                              retry_delay=RETRY_DELAY) from None
