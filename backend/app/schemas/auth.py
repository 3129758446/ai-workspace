from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, SecretStr, StringConstraints, field_validator


Username = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[A-Za-z0-9_.-]{3,64}$")]


class Credentials(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: Username
    password: Annotated[SecretStr, Field(min_length=8, max_length=128)]

    @field_validator("username")
    @classmethod
    def normalize_username(cls, value: str) -> str:
        # 规范化用户名并校验账号格式。
        return value.lower()

    @field_validator("password")
    @classmethod
    def valid_password_encoding(cls, value: SecretStr) -> SecretStr:
        # 校验密码能否以 UTF-8 编码。
        try:
            value.get_secret_value().encode("utf-8")
        except UnicodeEncodeError:
            raise ValueError("Password must be valid Unicode.") from None
        return value


class UserView(BaseModel):
    id: str
    username: str


class UserItem(BaseModel):
    user: UserView
