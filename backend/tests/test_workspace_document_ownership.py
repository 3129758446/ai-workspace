import unittest
from pathlib import Path
from runpy import run_path

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import Column, ForeignKey, MetaData, String, Table, Text, UniqueConstraint, create_engine, select
from sqlalchemy.exc import IntegrityError

from app.models.workspace_document import ConversationDocument, WorkspaceDocument


MIGRATION = Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0006_workspace_documents.py"


class WorkspaceDocumentOwnershipTest(unittest.TestCase):
    def setUp(self):
        # 初始化用于验证资料归属的数据库和工作空间。
        metadata = MetaData()
        self.workspaces = Table("workspaces", metadata, Column("id", String(36), primary_key=True))
        self.conversations = Table(
            "conversations", metadata,
            Column("id", Text, primary_key=True),
            Column("workspace_id", String(36), ForeignKey("workspaces.id", ondelete="CASCADE")),
            UniqueConstraint("workspace_id", "id"),
        )
        self.documents = WorkspaceDocument.__table__
        self.links = ConversationDocument.__table__
        self.engine = create_engine("sqlite://")
        self.addCleanup(self.engine.dispose)
        self.connection = self.engine.connect()
        self.addCleanup(self.connection.close)
        self.connection.exec_driver_sql("PRAGMA foreign_keys = ON")
        metadata.create_all(self.connection)
        with Operations.context(MigrationContext.configure(self.connection)):
            run_path(str(MIGRATION))["upgrade"]()
        self.connection.execute(self.workspaces.insert(), [{"id": "first"}, {"id": "second"}])
        self.connection.execute(self.conversations.insert(), [
            {"id": "older", "workspace_id": "first"},
            {"id": "newer", "workspace_id": "first"},
            {"id": "foreign", "workspace_id": "second"},
        ])

    def upload(self, workspace_id, text):
        # 将一份测试资料写入指定工作空间。
        self.connection.execute(self.documents.insert().values(
            id="shared-id", workspace_id=workspace_id, name="example.txt", size=5, type="text/plain",
            created_at=1, content={"text": text}, content_hash="a" * 64, status="ready",
        ))

    def attach(self, workspace_id, conversation_id):
        # 将指定资料关联到测试会话。
        self.connection.execute(self.links.insert().values(
            workspace_id=workspace_id, conversation_id=conversation_id, document_id="shared-id", position=0,
        ))

    def test_deleting_conversation_keeps_shared_workspace_document(self):
        # 验证删除会话后，共享的空间资料仍可用。
        self.upload("first", "first document")
        self.upload("second", "second document")
        self.attach("first", "older")
        self.attach("first", "newer")
        self.connection.execute(self.conversations.delete().where(self.conversations.c.id == "older"))

        self.assertEqual(self.connection.scalars(select(self.links.c.conversation_id)).all(), ["newer"])
        self.assertEqual(dict(self.connection.execute(select(self.documents.c.workspace_id, self.documents.c.content)).all()), {
            "first": {"text": "first document"}, "second": {"text": "second document"},
        })

    def test_links_require_both_conversation_and_document_in_same_workspace(self):
        # 验证只能关联同一工作空间的会话与资料。
        self.upload("first", "first document")
        for workspace_id, conversation_id in (("first", "foreign"), ("second", "foreign")):
            with self.subTest(workspace_id=workspace_id), self.assertRaises(IntegrityError):
                self.attach(workspace_id, conversation_id)

    def test_removing_document_clears_links_within_its_workspace(self):
        # 验证删除资料后，其所在空间内的关联会一并清理。
        self.upload("first", "first document")
        self.upload("second", "second document")
        self.attach("first", "older")
        self.attach("second", "foreign")

        self.connection.execute(self.documents.delete().where(
            self.documents.c.workspace_id == "first", self.documents.c.id == "shared-id",
        ))

        self.assertEqual(self.connection.scalars(select(self.links.c.conversation_id)).all(), ["foreign"])
        self.assertEqual(self.connection.scalars(select(self.documents.c.workspace_id)).all(), ["second"])
