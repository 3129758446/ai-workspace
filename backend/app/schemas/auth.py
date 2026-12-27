from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, SecretStr, StringConstraints, field_validator


Username = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[A-Za-z0-9_.-]{3,64}$")]


def valid_password_encoding(value: SecretStr) -> SecretStr:
    try:
        value.get_secret_value().encode("utf-8")
    except UnicodeEncodeError:
        raise ValueError("Password must be valid Unicode.") from None
    return value


Password = Annotated[SecretStr, Field(min_length=8, max_length=128), AfterValidator(valid_password_encoding)]


class Credentials(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: Username
    password: Password

    @field_validator("username")
    @classmethod
    def normalize_username(cls, value: str) -> str:
        # 规范化用户名并校验账号格式。
        return value.lower()


class PasswordChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    current_password: Password = Field(alias="currentPassword")
    new_password: Password = Field(alias="newPassword")


class UserView(BaseModel):
    id: str
    username: str


class UserItem(BaseModel):
    user: UserView
