import asyncio
import json
import os
import re
import sys
import unittest
from dataclasses import replace
from uuid import uuid4

import httpx
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.ai_core.chat import ChatFailure
from app.ai_core.embeddings import DIMENSIONS, DashScopeEmbeddings
from app.ai_core.rag import CHUNK_CHARS, DocumentRag, Passage, SourceDocument, index_version, pdf_passages, split_document
from app.config.database import make_async_engine
from app.config.settings import Settings
from app.crud.document_chunks import PgDocumentRepository
from app.crud.workspace_documents import merge_documents
from app.models.user import User
from app.models.workspace import Workspace
from app.models.workspace_document import WorkspaceDocument
from app.models.workspace_document_chunk import WorkspaceDocumentChunk
from app.schemas.document import DocumentUpload


class MemoryRepository:
    def __init__(self, documents, passages=()):
        # 初始化内存资料、模拟索引和调用记录。
        self.documents = documents
        self.passages = list(passages)
        self.indexes = {}
        self.scope = None

    async def load(self, conversation_id, document_ids):
        # 记录文档查询范围并返回模拟文档。
        self.scope = (conversation_id, document_ids)
        return self.documents

    async def available(self):
        # 模拟可用的向量仓库。
        return True

    async def indexed(self, conversation_id, document_id, version):
        # 判断模拟仓库是否已有指定版本的索引。
        return self.indexes.get((conversation_id, document_id)) == version

    async def store(self, conversation_id, document, version, chunks, vectors):
        # 在内存仓库记录文档已索引的版本。
        self.indexes[(conversation_id, document.id)] = version
        return True

    async def search(self, conversation_id, versions, query, limit, *, identifier=None):
        # 返回符合测试条件的模拟召回结果。
        self.scope = (conversation_id, tuple(versions))
        passages = [passage for passage in self.passages if passage.document_id in versions]
        if identifier is not None:
            pattern = rf"(?<![A-Za-z0-9_-]){re.escape(identifier)}(?![A-Za-z0-9_-])"
            passages = [replace(passage, identifier_spans=(match.span(),)) for passage in passages
                        if (match := re.search(pattern, passage.text, re.IGNORECASE))]
        return passages[:limit]


class Embeddings:
    model = "fake-embedding"
    configured = True

    def __init__(self):
        # 初始化模拟向量服务及其调用记录。
        self.calls = []

    async def embed(self, inputs, kind):
        # 记录向量请求，并返回测试使用的固定向量。
        self.calls.append(kind)
        return [[1.0, 0.0] for text in inputs]


class DocumentRagTests(unittest.IsolatedAsyncioTestCase):
    async def test_selected_pdf_search_reserves_space_for_eligible_pages_below_top_six(self):
        documents = [
            SourceDocument("a", "warehouse.pdf", "long document " * 500, ("training", "answer", "unrelated")),
            SourceDocument("b", "field.pdf", "long document " * 500, ("training", "too far")),
        ]
        crowded = [Passage(doc.id, position, f"Training item {position}.", .22, page=1)
                   for position in range(3) for doc in documents]
        remaining = [
            Passage("b", 3, "Not sufficient for the threshold.", .51, page=2),
            Passage("a", 3, "Warehouse temperature is 27 degrees.", .47, page=2),
            Passage("a", 4, "Another chunk of the same page.", .48, page=2),
            Passage("a", 5, "Other relevant page.", .49, page=3),
        ]
        rag = DocumentRag(MemoryRepository(documents, crowded + remaining), Embeddings())
        messages = [{"role": "user", "content": "Compare the selected documents' storage temperatures."}]

        selected = await rag.prepare("space", ("a", "b"), messages)
        pages = [(source.document_id, source.page) for source in selected.sources]
        self.assertEqual(pages[:4], [("a", 1), ("b", 1), ("a", 2), ("a", 3)])
        self.assertEqual(len(pages), 8)
        self.assertIn("Warehouse temperature is 27 degrees.", selected.messages[-1]["content"])
        self.assertNotIn(("b", 2), pages)

        automatic = await rag.prepare("space", None, messages)
        self.assertEqual({source.page for source in automatic.sources}, {1})

        messages[-1]["content"] += " The relevant handbook series is GUIDE-404."
        unmatched = await rag.prepare("space", ("a", "b"), messages)
        self.assertIn("Warehouse temperature is 27 degrees.", unmatched.messages[-1]["content"])

    async def test_exact_identifiers_recover_missed_evidence_without_prefix_or_duplicate_matches(self):
        document = SourceDocument("a", "journal.md", "Long indexed document " * 500)
        candidates = [Passage("a", index, f"ORB-48170 uses WILLOW-{index}.", .2) for index in range(6)]
        candidates += [
            Passage("a", 6, "ORB-4817 uses MAPLE-914.", .80),
            Passage("a", 7, "RGN_3117 uses ASPEN-208.", .82),
        ]
        rag = DocumentRag(MemoryRepository([document], candidates), Embeddings())
        messages = [{"role": "user", "content": "Compare orb-4817 and RGN_3117, including ORB-4817 again."}]

        reply = await rag.prepare("space", ("a",), messages)

        self.assertEqual([source.chunk for source in reply.sources], [7, 8, 1, 2, 3, 4, 5, 6])
        self.assertIn("ORB-4817 uses MAPLE-914.", reply.messages[-1]["content"])
        self.assertIn("RGN_3117 uses ASPEN-208.", reply.messages[-1]["content"])

        missing = await rag.prepare("space", ("a",), [
            {"role": "user", "content": "Look up ORB-4818."},
        ])
        self.assertEqual([source.chunk for source in missing.sources], [1, 2, 3, 4, 5, 6])

    async def test_exact_identifier_uses_the_full_question_without_matching_a_truncated_prefix(self):
        document = SourceDocument("a", "journal.md", "Long indexed document " * 500)
        rag = DocumentRag(MemoryRepository([document], [
            Passage("a", 0, "ORB-4817 uses MAPLE-914.", .80),
            Passage("a", 1, "ORB-48170 uses WILLOW-601.", .80),
        ]), Embeddings())
        question = "x" * (3000 - len(" ORB-4817")) + " ORB-48170."

        reply = await rag.prepare("space", ("a",), [{"role": "user", "content": question}])

        self.assertEqual([source.chunk for source in reply.sources], [2])
        self.assertIn("ORB-48170 uses WILLOW-601.", reply.messages[-1]["content"])

    async def test_exact_evidence_keeps_the_matched_identifier_when_the_prompt_budget_is_tight(self):
        page = "背景信息" * 220 + " ORB-4817 uses MAPLE-914."
        document = SourceDocument("a", "journal.pdf", page * 6, (page,))
        rag = DocumentRag(MemoryRepository([document], [
            Passage("a", 0, page, .80, page=1, offset=0),
        ]), Embeddings())

        reply = await rag.prepare("space", ("a",), [{"role": "user", "content": "Look up ORB-4817."}],
                                  max_evidence_bytes=160)

        self.assertEqual([(source.chunk, source.page) for source in reply.sources], [(1, 1)])
        self.assertIn("ORB-4817 uses MAPLE-914.", reply.messages[-1]["content"])

    async def test_overlapping_vector_passages_share_evidence_without_losing_page_content(self):
        page = "\n".join(f"Record {index:03d} describes one distinct recovery step." for index in range(140))
        documents = [
            SourceDocument("a", "first.pdf", page * 2, (page, page), "a" * 64, 1),
            SourceDocument("b", "second.pdf", page, (page,), "b" * 64, 1),
        ]
        first_page, second_page = ([p for p in pdf_passages(documents[0]) if p.page == number] for number in (1, 2))
        other_file = pdf_passages(documents[1])[0]
        passages = [first_page[1], first_page[0], first_page[3], second_page[0], other_file]
        matches = [replace(passage, distance=.1) for passage in passages]
        messages = [{"role": "user", "content": "Compare the recovery procedures."}]

        prepared = await DocumentRag(MemoryRepository(documents, matches), Embeddings()).prepare(
            "space", ("a", "b"), messages)

        self.assertEqual([(source.document_id, source.page, source.chunk) for source in prepared.sources],
                         [("a", 1, first_page[0].position + 1), ("a", 1, first_page[3].position + 1),
                          ("a", 2, second_page[0].position + 1), ("b", 1, other_file.position + 1)])
        content = prepared.messages[-1]["content"]
        end = first_page[1].offset + len(first_page[1].text)
        self.assertIn(page[:end], content)
        self.assertIn(first_page[3].text, content)
        self.assertEqual(prepared.sources[0].excerpt, " ".join(first_page[0].text.split())[:160])

        limited = await DocumentRag(MemoryRepository(documents[:1], matches[:3]), Embeddings()).prepare(
            "space", ("a",), messages, max_evidence_bytes=300)
        self.assertEqual([source.chunk for source in limited.sources], [first_page[1].position + 1])
        self.assertIn(first_page[1].text[:150], limited.messages[-1]["content"])

    async def test_explicit_document_question_reports_missing_evidence_in_an_empty_space(self):
        # 验证空空间里的明确资料问答会报告缺少证据。
        messages = [{"role": "user", "content": "根据文档说明审批规则。"}]
        result = await DocumentRag(MemoryRepository([]), Embeddings()).prepare("space", None, messages)
        self.assertIn("没有检索到可作为依据的片段", result.messages[-1]["content"])
        self.assertFalse(result.sources)

    async def test_document_overview_reports_missing_evidence_in_an_empty_space(self):
        # 验证空空间里的资料概览会报告缺少证据。
        messages = [{"role": "user", "content": "请总结资料"}]
        result = await DocumentRag(MemoryRepository([]), Embeddings()).prepare("space", None, messages)
        self.assertIn("没有检索到可作为依据的片段", result.messages[-1]["content"])
        self.assertFalse(result.sources)

    async def test_followup_summary_uses_prior_chat_without_requiring_documents(self):
        # 验证追问总结可使用已有对话，不依赖资料库。
        messages = [{"role": "user", "content": "帮我制定计划"},
                    {"role": "assistant", "content": "先整理再核对。"},
                    {"role": "user", "content": "总结一下"}]
        result = await DocumentRag(MemoryRepository([]), Embeddings()).prepare("space", None, messages)
        self.assertEqual(result.messages, messages)
        self.assertFalse(result.sources)

    async def test_comparing_selected_long_documents_looks_for_each_document(self):
        # 验证比较多份长文档时会补查全局召回遗漏的资料。
        documents = [SourceDocument(identifier, f"{identifier}.md", "正文。" * 1800) for identifier in ("a", "b")]
        passages = [Passage("a", index, "A 的审批规则。", .1) for index in range(6)]
        passages.append(Passage("b", 7, "B 的验收规则。", .25))
        messages = [{"role": "user", "content": "比较两个制度"}]
        result = await DocumentRag(MemoryRepository(documents, passages), Embeddings()).prepare(
            "space", ("a", "b"), messages,
        )
        self.assertEqual({source.document_id for source in result.sources}, {"a", "b"})

    async def test_general_summary_does_not_automatically_load_unrelated_documents(self):
        # 验证常规对话总结不会自动读取无关资料。
        store = MemoryRepository([SourceDocument("a", "采购.md", "采购单必须审批。")])
        messages = [{"role": "user", "content": "总结一下如何学习 FastAPI。"}]
        result = await DocumentRag(store, Embeddings()).prepare("space", None, messages)
        self.assertEqual(result.messages, messages)
        self.assertFalse(result.sources)

    async def test_explicit_question_includes_later_short_documents(self):
        # 验证显式资料问答包含列表中靠后的短文档。
        documents = [
            SourceDocument(str(i), f"{i}.md", f"第{i}份材料的验收规则。\n" + "项目要求。" * 870)
            for i in range(4)
        ]
        messages = [{"role": "user", "content": "文件里如何安排验收？"}]
        result = await DocumentRag(MemoryRepository(documents), Embeddings()).prepare("chat", None, messages)
        self.assertEqual([source.document_id for source in result.sources], ["0", "1", "2", "3"])
        self.assertIn("第3份材料的验收规则", result.messages[-1]["content"])

    async def test_short_document_overview_uses_full_text_without_embedding(self):
        # 验证短文档概览使用全文，并绕过向量化。
        store = MemoryRepository([SourceDocument("a", "项目.md", "部署步骤。")])
        embed = Embeddings()
        rag = DocumentRag(store, embed)
        result = await rag.prepare("chat", ("a",), [{"role": "user", "content": "500字分点讲解重点"}])
        self.assertIn("部署步骤。", result.messages[-1]["content"])
        self.assertEqual(result.sources[0].document_id, "a")
        self.assertEqual(embed.calls, [])

    async def test_reuses_long_document_index_and_rebuilds_changed_source(self):
        # 验证长文档索引可以复用，正文变化后会重建。
        text = "这是系统上线流程与操作说明。\n\n" * 1300
        store = MemoryRepository(
            [SourceDocument("a", "上线.md", text)],
            [Passage("a", 8, "发布前要确认回滚版本。", .21)],
        )
        embed = Embeddings()
        rag = DocumentRag(store, embed)
        messages = [{"role": "user", "content": "文件里提到上线失败怎么办？"}]
        result = await rag.prepare("chat", ("a",), messages)
        self.assertIn("发布前要确认回滚版本。", result.messages[-1]["content"])
        self.assertEqual(result.sources[0].chunk, 9)
        await rag.prepare("chat", ("a",), messages)
        self.assertEqual(embed.calls.count("document"), 1)
        self.assertEqual(embed.calls.count("query"), 2)
        store.documents = [SourceDocument("a", "上线.md", text + "新增回滚规则")]
        await rag.prepare("chat", ("a",), messages)
        self.assertEqual(embed.calls.count("document"), 2)
        self.assertEqual(store.scope, ("chat", ("a",)))

    async def test_unrelated_question_does_not_include_distant_passages(self):
        # 验证无关提问不会注入距离过远的资料片段。
        store = MemoryRepository(
            [SourceDocument("a", "上线.md", "回滚流程")],
            [Passage("a", 0, "回滚流程", .92)],
        )
        messages = [{"role": "user", "content": "如何整理年度采购？"}]
        result = await DocumentRag(store, Embeddings()).prepare("chat", None, messages)
        self.assertEqual(result.messages, messages)
        self.assertEqual(result.sources, [])

    async def test_vector_degradation_distinguishes_document_questions_from_normal_chat(self):
        # 验证向量服务不可用时，资料问答和普通聊天采用各自的降级策略。
        store = MemoryRepository([SourceDocument("a", "上线.md", "上线说明。" * 2_000)])
        embedder = Embeddings()
        embedder.configured = False
        rag = DocumentRag(store, embedder)
        ordinary = [{"role": "user", "content": "如何整理年度采购？"}]
        result = await rag.prepare("space", None, ordinary)
        self.assertEqual(result.messages, ordinary)
        self.assertFalse(result.sources)
        selected = [{"role": "user", "content": "故障时如何回滚？"}]
        with self.assertRaises(ChatFailure) as error:
            await rag.prepare("space", ("a",), selected)
        self.assertEqual(error.exception.code, "EMBEDDINGS_NOT_CONFIGURED")

    async def test_source_list_only_contains_passages_that_fit_the_evidence_budget(self):
        # 验证只为符合证据预算的片段生成来源引用。
        store = MemoryRepository([
            SourceDocument("fits", "审批.md", "采购需审批。"),
            SourceDocument("omitted", "用超长标题表示截断" * 20, "考勤需签字。"),
        ])
        messages = [{"role": "user", "content": "请总结资料"}]
        result = await DocumentRag(store, Embeddings()).prepare("space", None, messages, max_evidence_bytes=150)
        self.assertEqual([source.document_id for source in result.sources], ["fits"])
        self.assertIn("[1] 审批.md", result.messages[-1]["content"])
        self.assertNotIn("考勤需签字", result.messages[-1]["content"])

    async def test_cloud_embedding_batch_order_and_query_type(self):
        # 验证向量服务的批次顺序和查询类型传参。
        seen = []

        def handle(request):
            # 模拟向量供应商改变返回项顺序时的响应。
            body = json.loads(request.content)
            self.assertEqual(request.headers["authorization"], "Bearer test-only")
            self.assertEqual(body["parameters"]["dimension"], DIMENSIONS)
            self.assertEqual(body["model"], "text-embedding-v4")
            texts = body["input"]["texts"]
            seen.append((body["parameters"]["text_type"], len(texts)))
            data = [{"text_index": index, "embedding": [float(value)] * DIMENSIONS}
                    for index, value in reversed(list(enumerate(texts)))]
            return httpx.Response(200, json={"output": {"embeddings": data}})

        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            embedder = DashScopeEmbeddings(client, "test-only", "text-embedding-v4", "https://provider.test/embeddings")
            vectors = await embedder.embed([str(index) for index in range(1, 13)], "document")
            self.assertEqual([vector[0] for vector in vectors], list(range(1, 13)))
            await embedder.embed(["2"], "query")
        self.assertEqual(seen, [("document", 10), ("document", 2), ("query", 1)])


@unittest.skipUnless(os.getenv("TEST_VECTOR_DB") == "1", "requires an isolated pgvector database")
class PgVectorRepositoryTests(unittest.TestCase):
    def test_cosine_ranking_scope_and_document_cascade(self):
        # 在隔离数据库验证余弦距离排序、空间隔离和资料级联删除。
        async def exercise():
            # 准备真实向量表数据并执行检索与删除断言。
            settings = Settings()
            engine = make_async_engine(settings)
            sessions = async_sessionmaker(engine)
            repository = PgDocumentRepository(sessions, "fake-v4")
            first, second, owner = (str(uuid4()) for _ in range(3))
            same_id = "same-doc-id"
            close = [1.] + [0.] * (DIMENSIONS - 1)
            nearer = [.6, .8] + [0.] * (DIMENSIONS - 2)
            far = [0., 1.] + [0.] * (DIMENSIONS - 2)
            try:
                self.assertTrue(await repository.available())
                async with sessions.begin() as db:
                    db.add(User(id=owner, username=f"vector-{owner}", password_hash="unused"))
                    await db.flush()
                    db.add_all([Workspace(id=space, owner_id=owner, name="向量测试") for space in (first, second)])
                for conversation, body in ((first, "第一会话"), (second, "第二会话")):
                    prefix = f"{body}，"
                    truncated = " ORB-4817"
                    first_chunk = prefix + "x" * (CHUNK_CHARS - len(prefix) - len(truncated)) + truncated
                    source_text = first_chunk + "0 " + "z" * 810 + " ORB-4817 true record."
                    chunks = split_document(source_text)
                    self.assertEqual(len(chunks), 3)
                    async with sessions.begin() as db:
                        await merge_documents(db, conversation, [DocumentUpload(
                            id=same_id, name="测试.md", text=source_text, size=len(source_text.encode("utf-8")),
                            type="text/markdown", extension="md", createdAt=1,
                        )])
                    doc, = await repository.load(conversation, None)
                    version = index_version(repository.embedding_model, doc.text)
                    self.assertTrue(await repository.store(
                        conversation, doc, version, chunks, [nearer, close, far],
                    ))
                    self.assertTrue(await repository.indexed(conversation, same_id, version))
                doc, = await repository.load(first, (same_id,))
                version = index_version(repository.embedding_model, doc.text)
                hits = await repository.search(first, {same_id: version}, close, 3)
                self.assertEqual([hit.position for hit in hits], [1, 0, 2])
                self.assertTrue(hits[1].text.startswith("第一会话，"))
                self.assertFalse(await repository.search(second, {same_id: version}, close, 3))
                exact = await repository.search(first, {same_id: version}, close, 1, identifier="orb-4817")
                self.assertEqual([hit.position for hit in exact], [2])
                span_start, span_end = exact[0].identifier_spans[0]
                self.assertEqual(exact[0].text[span_start:span_end], "ORB-4817")
                self.assertFalse(await repository.search(second, {same_id: version}, close, 3, identifier="ORB-4817"))
                async with sessions.begin() as db:
                    await db.execute(update(WorkspaceDocument).where(
                        WorkspaceDocument.workspace_id == first, WorkspaceDocument.id == same_id,
                    ).values(content={"text": "新正文"}))
                self.assertFalse(await repository.store(first, doc, version, ["旧正文"], [close]))
                self.assertFalse(await repository.search(first, {same_id: version}, close, 3))
                self.assertFalse(await repository.search(first, {same_id: version}, close, 3, identifier="ORB-4817"))
                async with sessions.begin() as db:
                    await db.execute(delete(WorkspaceDocument).where(WorkspaceDocument.workspace_id == first))
                    count = await db.scalar(select(func.count()).select_from(WorkspaceDocumentChunk).where(
                        WorkspaceDocumentChunk.workspace_id == first,
                    ))
                    self.assertEqual(count, 0)
            finally:
                async with sessions.begin() as db:
                    await db.execute(delete(User).where(User.id == owner))
                await engine.dispose()

        loop = asyncio.SelectorEventLoop if sys.platform == "win32" else None
        asyncio.run(exercise(), loop_factory=loop)
