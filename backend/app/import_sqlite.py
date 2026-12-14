"""Back up and copy legacy SQLite conversations into an empty PostgreSQL table."""

import argparse
import json
import sqlite3
from contextlib import closing
from pathlib import Path

from pydantic import ValidationError
from sqlalchemy import select, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from .config.database import make_engine
from .config.settings import Settings
from .crud.conversations import now_ms, snapshot
from .crud.documents import conversation_documents
from .models.conversation import Conversation
from .models.document import Document, document_rows
from .models.workspace import Workspace
from .schemas.conversation import ConversationDraft


def backup_database(source: Path, backup: Path) -> None:
    # 将历史 SQLite 数据库复制为独立备份，供后续读取。
    if source.resolve() == backup.resolve():
        raise ValueError("Source and backup must be different files.")
    with closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as original:
        backup.parent.mkdir(parents=True, exist_ok=True)
        with backup.open("xb"):
            pass
        with closing(sqlite3.connect(backup)) as target:
            # SQLite 在线备份会生成一致快照，包含 WAL 中已提交的内容。
            original.backup(target)
            if target.execute("PRAGMA integrity_check").fetchone() != ("ok",):
                raise ValueError("SQLite backup did not pass integrity_check.")


def read_sqlite(backup: Path) -> list[dict]:
    # 从备份中读取会话数据，并补全兼容导入需要的字段。
    with closing(sqlite3.connect(backup.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        tables = {name for (name,) in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if not tables.intersection({"conversations", "chat_state"}):
            raise ValueError("Backup contains neither conversations nor chat_state.")
        details = {}
        if "conversations" in tables:
            for conversation_id, data, created_at, updated_at in db.execute(
                "SELECT id, data_json, created_at, updated_at FROM conversations "
                "ORDER BY updated_at DESC"
            ):
                conversation = json.loads(data)
                if conversation["id"] != conversation_id:
                    raise ValueError("SQLite conversation id does not match its row.")
                conversation.setdefault("createdAt", created_at)
                conversation.setdefault("updatedAt", updated_at)
                details[conversation_id] = conversation
        # 只在现代会话表为空时回读 chat_state，避免恢复已经删除的旧会话。
        if details:
            ordered_ids = []
            if "conversation_list" in tables:
                row = db.execute("SELECT items_json FROM conversation_list WHERE id = 1").fetchone()
                if row is not None:
                    ordered_ids = [item["id"] for item in json.loads(row[0])["items"]]
            ordered_ids = dict.fromkeys([*ordered_ids, *details])
            return [details[conversation_id] for conversation_id in ordered_ids
                    if conversation_id in details]
        if "chat_state" not in tables:
            return []
        row = db.execute("SELECT state FROM chat_state WHERE id = 1").fetchone()
        if row is None:
            return []
        legacy = json.loads(row[0])
        if not legacy or not legacy.get("conversations"):
            return []
        conversations = legacy["conversations"]
        ordered_ids = legacy.get("orderedConversationIds")
        if not isinstance(ordered_ids, list):
            ordered_ids = conversations
        now = now_ms()
        details = {}
        for conversation_id in ordered_ids:
            if conversation_id in conversations:
                conversation = dict(conversations[conversation_id])
                conversation.setdefault("createdAt", now)
                conversation.setdefault("updatedAt", now)
                details[conversation["id"]] = conversation
        return list(details.values())


def import_conversations(engine, details: list[dict], *, workspace_id: str) -> int:
    # 将会话及附件导入指定空间，并在提交前核对结果。
    expected = {}
    with Session(engine) as session, session.begin():
        # 锁覆盖空表检查、写入和核对，避免导入期间混入 API 写入。
        session.execute(text("LOCK TABLE conversations IN SHARE ROW EXCLUSIVE MODE"))
        if session.scalar(select(Conversation.id).limit(1)) is not None:
            raise ValueError("PostgreSQL conversations table must be empty.")
        # 操作者显式确认目标空间，导入事务内锁定空间以免同时被归档。
        workspace = session.scalar(select(Workspace.id).where(
            Workspace.id == workspace_id, Workspace.archived_at.is_(None),
        ).with_for_update())
        if workspace is None:
            raise ValueError("The destination must be an active workspace.")
        documents = []
        for data in reversed(details):
            draft = ConversationDraft.model_validate(data)
            pinned_at = draft.pinnedAt if draft.isPinned else None
            content = draft.content()
            title = draft.title if "title" in data else None
            row = Conversation(
                id=draft.id, workspace_id=workspace, title=title, created_at=draft.createdAt, updated_at=draft.updatedAt,
                is_pinned=draft.isPinned, pinned_at=pinned_at, content=content,
            )
            session.add(row)
            documents.extend(Document(**item) for item in document_rows(draft.id, draft.documentFiles))
            expected[draft.id] = {**draft.model_dump(exclude={"title"}), "pinnedAt": pinned_at}
            if title is not None:
                expected[draft.id]["title"] = title
        session.flush()
        session.add_all(documents)
        session.flush()
        session.expire_all()
        actual = {row.id: snapshot(row, files) for row, files in session.execute(
            select(Conversation, conversation_documents()).where(Conversation.workspace_id == workspace),
        )}
        if actual != expected or len(actual) != len(details):
            raise ValueError("Imported conversation contents differ from the SQLite backup.")
    return len(expected)


def main() -> None:
    # 解析导入命令的参数，依次执行备份、读取和导入。
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--backup", required=True, type=Path)
    parser.add_argument("--workspace-id", required=True, help="ID of the active workspace confirmed by the owner")
    arguments = parser.parse_args()
    try:
        backup_database(arguments.source, arguments.backup)
        details = read_sqlite(arguments.backup)
        engine = make_engine(Settings())
        try:
            count = import_conversations(engine, details, workspace_id=arguments.workspace_id)
        finally:
            engine.dispose()
    except ValidationError as exc:
        parser.exit(1, f"Import failed validation ({exc.error_count()} errors).\n")
    except (OSError, sqlite3.Error, SQLAlchemyError, ValueError, TypeError, KeyError) as exc:
        parser.exit(1, f"Import failed: {exc}\n")
    print(f"Imported and verified {count} conversations. Backup: {arguments.backup.resolve()}")


if __name__ == "__main__":
    main()
