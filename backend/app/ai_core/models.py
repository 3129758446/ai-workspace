from dataclasses import dataclass
from typing import Literal


Provider = Literal["dashscope", "deepseek"]


@dataclass(frozen=True)
class Model:
    id: str
    label: str
    group: str
    provider: Provider
    supports_images: bool


MODELS = {
    model.id: model
    for model in (
        Model("qwen4-max", "千问 4 Max", "千问", "dashscope", True),
        Model("qwen3.7-plus", "千问 3.7 Plus", "千问", "dashscope", True),
        Model("qwen3.8-flash", "千问 3.8 Flash", "千问", "dashscope", True),
        Model("deepseek-v4-pro", "DS V4 Pro", "DeepSeek", "deepseek", False),
        Model("deepseek-flash", "DS V4.1 Flash", "DeepSeek", "deepseek", True),
    )
}
