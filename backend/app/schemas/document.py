from typing import Annotated

from pydantic import BaseModel, Field, StringConstraints, field_validator

from .chat import DocumentIdentifier
from .conversation import FiniteNumber


class DocumentUpload(BaseModel):
    id: DocumentIdentifier
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]
    size: Annotated[int, Field(ge=1, le=1024 * 1024)]
    type: Annotated[str, Field(max_length=255)]
    extension: Annotated[str, Field(max_length=255)]
    text: Annotated[str, StringConstraints(min_length=1, max_length=1024 * 1024)]
    createdAt: FiniteNumber

    @field_validator("text")
    @classmethod
    def validate_text(cls, value: str) -> str:
        # 拒绝空白正文，并限制正文编码后的字节数。
        if not value.strip() or len(value.encode("utf-8", errors="surrogatepass")) > 1024 * 1024:
            raise ValueError("Invalid document text.")
        return value


class DocumentBatch(BaseModel):
    files: Annotated[list[DocumentUpload], Field(min_length=1, max_length=3)]

    @field_validator("files")
    @classmethod
    def unique_ids(cls, files: list[DocumentUpload]) -> list[DocumentUpload]:
        # 确保同一批上传资料的 ID 不重复。
        if len({file.id for file in files}) != len(files):
            raise ValueError("Duplicate document IDs.")
        return files
