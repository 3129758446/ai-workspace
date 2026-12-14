from alembic import context
from sqlalchemy.pool import NullPool

from app.config.database import make_engine
from app.config.settings import Settings
from app.models import conversation, document, document_chunk, task, user, user_session, workspace
from app.models import workspace_content, workspace_document, workspace_document_chunk


settings = Settings()
target_metadata = conversation.Base.metadata
if context.is_offline_mode():
    context.configure(dialect_name="postgresql", target_metadata=target_metadata, literal_binds=True)
    with context.begin_transaction():
        context.run_migrations()
else:
    engine = make_engine(settings, poolclass=NullPool)
    try:
        with engine.connect() as connection:
            context.configure(connection=connection, target_metadata=target_metadata)
            with context.begin_transaction():
                context.run_migrations()
    finally:
        engine.dispose()
