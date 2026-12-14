from pydantic import BaseModel


class WorkspaceDocumentItem(BaseModel):
    id: str
    name: str
    size: int
    type: str
    createdAt: float
    status: str | None = None
    pageCount: int | None = None
    error: str | None = None


class WorkspaceDocumentList(BaseModel):
    items: list[WorkspaceDocumentItem]


class WorkspaceDocumentDetail(WorkspaceDocumentItem):
    text: str
