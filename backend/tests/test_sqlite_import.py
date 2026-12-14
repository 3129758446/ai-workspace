import os
import unittest
from uuid import uuid4

from sqlalchemy import select, text
from sqlalchemy.schema import CreateSchema

from app.config.database import make_engine
from app.config.settings import Settings
from app.import_sqlite import import_conversations
from app.models.conversation import Base, Conversation
from app.models.document import Document
from app.models.user import User
from app.models.workspace import Workspace


@unittest.skipUnless(os.environ.get("TEST_VECTOR_DB") == "1", "requires an isolated PostgreSQL test database")
class SQLiteWorkspaceImportTests(unittest.TestCase):
    def test_explicit_active_workspace_receives_legacy_conversation_and_attachment(self):
        # 验证历史会话及其附件被导入明确指定的活动空间。
        engine = make_engine(Settings())
        self.addCleanup(engine.dispose)
        with engine.connect() as connection, connection.begin() as transaction:
            schema = f"test_sqlite_import_{uuid4().hex}"
            connection.execute(CreateSchema(schema))
            connection.execute(text(f"SET LOCAL search_path TO {schema}"))
            Base.metadata.create_all(connection, tables=[
                User.__table__, Workspace.__table__, Conversation.__table__, Document.__table__,
            ])
            owner_id, workspace_id, archived_id = (str(uuid4()) for _ in range(3))
            connection.execute(User.__table__.insert().values(
                id=owner_id, username="test-owner", password_hash="unused",
            ))
            connection.execute(Workspace.__table__.insert().values(
                id=workspace_id, owner_id=owner_id, name="Active",
            ))
            connection.execute(Workspace.__table__.insert().values(
                id=archived_id, owner_id=owner_id, name="Archived", archived_at=text("now()"),
            ))
            identifier = "legacy-conversation"
            attachment = {"id": "old-file-id", "name": "旧附件.txt", "text": "旧正文\0"}
            details = [{"id": identifier, "title": "历史会话", "documentFiles": [attachment]}]
            for invalid_id in (str(uuid4()), archived_id):
                with (connection.begin_nested(), self.subTest(workspace_id=invalid_id),
                      self.assertRaisesRegex(ValueError, "active workspace")):
                    import_conversations(connection, details, workspace_id=invalid_id)
            self.assertIsNone(connection.scalar(select(Conversation.id)))

            self.assertEqual(import_conversations(connection, details, workspace_id=workspace_id), 1)
            self.assertEqual(connection.execute(select(Conversation.id, Conversation.workspace_id)).one(),
                             (identifier, workspace_id))
            self.assertEqual(connection.execute(select(Document.conversation_id, Document.id, Document.content)).one(),
                             (identifier, attachment["id"], attachment))
            transaction.rollback()
