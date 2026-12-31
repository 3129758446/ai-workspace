"""Scoped document retrieval and context assembly, independent of HTTP and SQLAlchemy."""

import asyncio
import hashlib
import re
from dataclasses import dataclass, replace
from typing import Protocol
from weakref import WeakValueDictionary

from .chat import ChatFailure
from .embeddings import EmbeddingKind


DIRECT_CHARS = 4500
CONTEXT_CHARS = 12_000
CHUNK_CHARS = 900
OVERLAP = 120
TOP_K = 6
PDF_PAGE_PROBE_LIMIT = 24
PDF_PAGE_RESERVE = 2
MAX_EXACT_IDENTIFIERS = 3
MAX_DOCUMENT_CITATIONS = 100
STRUCTURED_IDENTIFIER = re.compile(r"(?<![A-Za-z0-9_-])[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)+(?![A-Za-z0-9_-])")
OVERVIEW = re.compile(
    r"^(?:请\s*)?(?:帮我\s*)?(?:总结|概括|归纳|摘要|梳理)(?:一下)?\s*"
    r"(?:(?:全文|重点|要点)|(?:所选|这些|这份|该|我上传的)?(?:文件|文档|资料|原文)(?:的)?(?:全文|内容|重点|要点)?)?"
    r"[。！？!?]*$"
    r"|^(?:请\s*)?(?:(?:用|写)\s*)?(?:约?\s*[0-9０-９一二三四五六七八九十百千]+\s*字(?:左右|以内)?\s*)?"
    r"(?:分点|分条|按要点)\s*(?:讲解|说明|解读|梳理|总结|概括)\s*(?:重点|要点|主要内容)[。！？!?]*$"
)
DOCUMENT_REQUEST = re.compile(r"只根据|仅根据|(?:文件|文档|资料|原文)(?:里|中|内)|根据.*(?:文件|文档|资料)|结合.*(?:文件|文档|资料)|(?:这份|该|上传的)(?:文件|文档|资料)")
PDF_PAGE_REQUEST = re.compile(r"第\s*(\d{1,4})\s*页|\bpages?\s+(\d{1,4})\b", re.IGNORECASE)
DOCUMENT_WORD = re.compile(r"文件|文档|资料|原文|PDF", re.IGNORECASE)
LEGACY_PREFIXES = ("以下是用户上传的文本文件材料", "以下是用户上传的文件内容")


@dataclass(frozen=True)
class SourceDocument:
    id: str
    name: str
    text: str
    pages: tuple[str, ...] = ()
    file_hash: str | None = None
    parser_version: int | None = None


@dataclass(frozen=True)
class Passage:
    document_id: str
    position: int
    text: str
    distance: float | None = None
    page: int | None = None
    offset: int | None = None
    identifier_spans: tuple[tuple[int, int], ...] = ()


@dataclass(frozen=True)
class Citation:
    conversation_id: str
    document_id: str
    name: str
    chunk: int
    page: int | None = None
    version: str | None = None
    excerpt: str | None = None


@dataclass(frozen=True)
class PreparedChat:
    messages: list[dict]
    sources: list[Citation]


class DocumentRepository(Protocol):
    # 读取当前检索范围内可用的文档。
    async def load(self, conversation_id: str, document_ids: tuple[str, ...] | None) -> list[SourceDocument]: ...
    # 检查仓库的向量索引功能是否可用。
    async def available(self) -> bool: ...
    # 判断指定文档的索引版本是否已建立。
    async def indexed(self, conversation_id: str, document_id: str, version: str) -> bool: ...
    # 保存指定版本的文档分块与向量。
    async def store(self, conversation_id: str, document: SourceDocument, version: str,
                    chunks: list[str], vectors: list[list[float]]) -> bool: ...
    # 在指定文档及索引版本内查找相似片段。
    async def search(self, conversation_id: str, versions: dict[str, str],
                     query: list[float], limit: int, *, identifier: str | None = None) -> list[Passage]: ...


class Embedder(Protocol):
    model: str
    configured: bool

    # 按查询或文档用途生成输入文本的向量。
    async def embed(self, inputs: list[str], kind: EmbeddingKind) -> list[list[float]]: ...


def clean_text(text: str) -> str:
    # 清理文本中的空字节、孤立代理字符和首尾空白。
    return re.sub(r"[\x00\ud800-\udfff]", "\ufffd", text).strip()


def split_document(text: str) -> list[str]:
    # 返回带重叠切分后的文档片段正文。
    return [content for _, content in split_with_offsets(text)]

# 带重叠切分
def split_with_offsets(text: str) -> list[tuple[int, str]]:
    """优先在换行处切分，保留重叠内容和字符起点。"""
    chunks = []
    start = 0
    while start < len(text):
        end = min(start + CHUNK_CHARS, len(text))
        if end < len(text):
            boundary = text.rfind("\n", start + CHUNK_CHARS // 2, end)
            if boundary >= 0:
                end = boundary + 1
        raw = text[start:end]
        content = raw.strip()
        if content:
            chunks.append((start + len(raw) - len(raw.lstrip()), content))
        if end == len(text):
            break
        start = end - OVERLAP
    return chunks

# 索引版本
def index_version(model: str, text: str) -> str:
    """切分规则、向量模型或正文变化时，旧索引需要重建。"""
    return hashlib.sha256(f"paragraph-v1:{model}\0{text}".encode()).hexdigest()

# 预处理
def pdf_passages(document: SourceDocument) -> list[Passage]:
    # 按 PDF 物理页切分正文，并记录片段页码和页内偏移。
    # Never let a chunk cross a physical page boundary, even if that page is empty.
    located = ((page, offset, text) for page, content in enumerate(document.pages, 1)
               for offset, text in split_with_offsets(content))
    return [Passage(document.id, position, text, page=page, offset=offset)
            for position, (page, offset, text) in enumerate(located)]

# 采样
def sample_passages(passages: list[Passage], count: int) -> list[Passage]:
    # 在一组资料片段中均匀抽取指定数量的片段。
    if count <= 1:
        return passages[:count]
    return [passages[round(index * (len(passages) - 1) / (count - 1))] for index in range(count)]

# 引用
def limit_citation_passages(passages: list[Passage]) -> list[Passage]:
    # 在引用数上限内为各份资料分配并抽取保留片段。
    if len(passages) <= MAX_DOCUMENT_CITATIONS:
        return passages
    by_document: dict[str, list[Passage]] = {}
    for passage in passages:
        by_document.setdefault(passage.document_id, []).append(passage)
    remaining = MAX_DOCUMENT_CITATIONS
    selected = set()
    # Give smaller groups their full share and evenly sample larger groups across page ranges.
    groups = sorted(by_document.values(), key=len)
    for index, group in enumerate(groups):
        count = min(len(group), remaining // (len(groups) - index))
        selected.update((item.document_id, item.position) for item in sample_passages(group, count))
        remaining -= count
    return [item for item in passages if (item.document_id, item.position) in selected]


def merge_overlapping_pdf_evidence(passages: list[Passage], documents: list[SourceDocument]) -> list[Passage]:
    """合并同一物理页中已入选且实际重叠的向量证据。"""
    pages_by_file = {document.id: document.pages for document in documents}
    by_page: dict[tuple[str, int], list[tuple[int, int, int]]] = {}
    for rank, passage in enumerate(passages):
        pages = pages_by_file[passage.document_id]
        if (passage.distance is None or passage.page is None or not 1 <= passage.page <= len(pages)
                or passage.offset is None or passage.offset < 0):
            continue
        if pages[passage.page - 1].startswith(passage.text, passage.offset):
            end = passage.offset + len(passage.text)
            by_page.setdefault((passage.document_id, passage.page), []).append((passage.offset, end, rank))

    result = dict(enumerate(passages))
    for (document_id, page), spans in by_page.items():
        text = pages_by_file[document_id][page - 1]
        spans.sort()
        start, end, anchor = spans[0]
        rank = anchor
        for next_start, next_end, next_rank in spans[1:]:
            if next_start >= end:
                start, end, anchor = next_start, next_end, next_rank
                rank = anchor
                continue
            # 保留合并组的最高排序位置，引用指向合并正文起点对应的原始片段。
            del result[rank], result[next_rank]
            rank = min(rank, next_rank)
            end = max(end, next_end)
            result[rank] = replace(passages[anchor], text=text[start:end])
    return [result[rank] for rank in sorted(result)]

# 标签，用于标识片段
def passage_label(number: int, name: str, passage: Passage) -> str:
    label = f"[{number}] {name}，片段 {passage.position + 1}"
    return label if passage.page is None else f"{label}，第 {passage.page} 页"

def fit_passage(passage: Passage, max_chars: int, max_bytes: int | None) -> Passage:
    def clip(start: int) -> str:
        text = passage.text[start:start + max_chars]
        if max_bytes is not None:
            text = text.encode("utf-8")[:max_bytes].decode("utf-8", errors="ignore")
        return text

    text = clip(0)
    if not passage.identifier_spans or any(end <= len(text) for _, end in passage.identifier_spans):
        return replace(passage, text=text)

    # 前缀放不下编号时，紧贴已核验的匹配位置保留一小段前后文。
    for start, end in passage.identifier_spans:
        for window_start in (max(0, start - 16), start):
            text = clip(window_start)
            if window_start + len(text) >= end:
                offset = passage.offset + window_start if passage.offset is not None else None
                return replace(passage, text=text, offset=offset)
    return replace(passage, text="")


# 索引版本
def document_index_version(model: str, document: SourceDocument) -> str:
    # 根据正文、向量模型及 PDF 原件版本生成索引版本。
    material = document.text
    if document.pages:
        material = f"pdf-{document.parser_version}:{document.file_hash}:" + material
    return index_version(model, material)

# 清理
def without_legacy_context(text: str) -> str:
    # 从带旧版资料前缀的问题中提取用户原始正文。
    if text.startswith(LEGACY_PREFIXES) and "\n用户问题：" in text:
        return text.rsplit("\n用户问题：", 1)[1]
    return text

# 清理
def clean_messages(messages: list[dict]) -> list[dict]:
    """清除旧版前端附加的文档正文，避免每轮重复注入。"""
    def clean_message(message: dict) -> dict:
        # 从一条用户消息的文本部分移除旧版资料前缀。
        if message["role"] != "user":
            return message
        content = message["content"]
        if isinstance(content, str):
            return {**message, "content": without_legacy_context(content)}
        return {**message, "content": [
            {**part, "text": without_legacy_context(part["text"])} if part["type"] == "text" else part
            for part in content
        ]}

    return [clean_message(message) for message in messages]

# 预处理
class DocumentRag:
    def __init__(self, repository: DocumentRepository, embedder: Embedder, max_distance: float = .5):
        # 保存检索仓库、向量服务和相似度距离阈值。
        self.repository = repository
        self.embedder = embedder
        self.max_distance = max_distance
        self._locks: WeakValueDictionary[tuple[str, str], asyncio.Lock] = WeakValueDictionary()

    # 检索
    async def prepare(self, conversation_id: str | None, document_ids: tuple[str, ...] | None,
                      messages: list[dict], *, max_evidence_bytes: int | None = None) -> PreparedChat:
        """在当前工作空间检索证据，仅扩充本轮问题，保留原始聊天历史。"""
        messages = clean_messages(messages)
        original = PreparedChat(messages, [])
        if not conversation_id or not messages or messages[-1]["role"] != "user":
            return original
        latest = messages[-1]["content"]
        question = (latest if isinstance(latest, str) else "\n".join(
            part["text"] for part in latest if part["type"] == "text"
        )).strip()
        if not question and not document_ids:
            return original

        overview = not question or bool(OVERVIEW.search(question))
        if overview and not document_ids and len(messages) > 1 and not DOCUMENT_WORD.search(question):
            # 有近期对话时，「总结一下」优先指向对话本身。
            return original
        documents = await self.repository.load(conversation_id, document_ids)
        if document_ids and {doc.id for doc in documents} != set(document_ids):
            raise ChatFailure("DOCUMENT_NOT_FOUND", "当前工作空间中找不到所选文档。")
        explicit = bool(document_ids) or overview or bool(DOCUMENT_REQUEST.search(question))
        if not documents:
            if explicit:
                return self._with_context(conversation_id, [], messages, question, [], True, max_evidence_bytes)
            return original
        question = question or "请总结我上传的文件内容。"
        requested_pages = {int(match[1] or match[2]) for match in PDF_PAGE_REQUEST.finditer(question)} if document_ids else set()
        direct, candidates = [], []
        # 短文档可直接使用正文，全文概览从首尾和中间取样，其余问题走向量检索。
        for document in documents:
            if document.pages and requested_pages:
                # 按物理页码过滤后再分配上下文，避免抽样漏掉用户点名的页。
                direct.extend(passage for passage in pdf_passages(document) if passage.page in requested_pages)
            elif document.pages and (overview or (explicit and len(document.text) <= DIRECT_CHARS)):
                passages = pdf_passages(document)
                if not overview or len(passages) <= 5:
                    direct.extend(passages)
                else:
                    direct.extend(sample_passages(passages, 5))
            elif explicit and len(document.text) <= DIRECT_CHARS:
                direct.append(Passage(document.id, 0, document.text))
            elif overview:
                chunks = split_document(document.text)
                count = min(len(chunks), 5)
                positions = [round(index * (len(chunks) - 1) / (count - 1)) for index in range(count)] if count > 1 else [0]
                direct.extend(Passage(document.id, index, chunks[index]) for index in positions)
            else:
                candidates.append(document)

        passages = direct
        if candidates:
            if not self.embedder.configured or not await self.repository.available():
                if explicit:
                    code = "EMBEDDINGS_NOT_CONFIGURED" if not self.embedder.configured else "VECTOR_STORE_NOT_READY"
                    raise ChatFailure(code, "文档向量检索尚未就绪，请检查后端配置后重试。")
                return original
            try:
                versions = await self._index(conversation_id, candidates)
                search_text = question[:3000]
                query = (await self.embedder.embed([search_text], "query"))[0]
                matches = await self.repository.search(conversation_id, versions, query, TOP_K)
                identifiers = dict.fromkeys(
                    term.upper() for term in STRUCTURED_IDENTIFIER.findall(question)
                    if len(term) <= 64 and any(char.isdigit() for char in term)
                )
                exact: dict[tuple[str, int], Passage] = {}
                for code in tuple(identifiers)[:MAX_EXACT_IDENTIFIERS]:
                    # 编号命中先占证据位，余弦距离只用于选取同编号下更相关的片段。
                    for match in await self.repository.search(conversation_id, versions, query, 1, identifier=code):
                        if match.document_id in versions:
                            key = (match.document_id, match.position)
                            prior = exact.get(key, match)
                            spans = tuple(dict.fromkeys((*prior.identifier_spans, *match.identifier_spans)))
                            exact[key] = replace(prior, identifier_spans=spans)
                if document_ids and not exact:
                    new_pages = await self._expand_concentrated_pdf_search(conversation_id, versions, query, matches)
                    # 先保留两个最相关的原片段，再给新页留预算，其余原候选仍可进入上下文。
                    matches[PDF_PAGE_RESERVE:PDF_PAGE_RESERVE] = new_pages
                if document_ids and len(versions) > 1:
                    represented = {item.document_id for item in matches}
                    # 全局排名可能被一份长文档占满，为缺席的指定文件单独检索一条。
                    for identifier, version in versions.items():
                        if identifier not in represented:
                            matches.extend(await self.repository.search(conversation_id, {identifier: version}, query, 1))
            except ChatFailure:
                # 普通聊天允许跳过检索，明确的文档问答需要告知用户检索失败。
                if explicit:
                    raise
                return original
            passages += list(exact.values())
            passages += [match for match in matches
                         if match.document_id in versions and match.distance is not None
                         and match.distance <= self.max_distance and (match.document_id, match.position) not in exact]

        if not passages and not explicit:
            return original
        return self._with_context(conversation_id, documents, messages, question, passages, explicit, max_evidence_bytes)

    async def _expand_concentrated_pdf_search(
        self, workspace_id: str, versions: dict[str, str], query: list[float], matches: list[Passage],
    ) -> list[Passage]:
        """初始候选被少量 PDF 页占满时，补入距离合格的新页。"""
        if len(matches) != TOP_K or any(
            item.page is None or item.distance is None or item.distance > self.max_distance for item in matches
        ):
            return []
        represented = {(item.document_id, item.page) for item in matches}
        if len(represented) > PDF_PAGE_RESERVE:
            return []

        additions = []
        for item in await self.repository.search(workspace_id, versions, query, PDF_PAGE_PROBE_LIMIT):
            page = (item.document_id, item.page)
            if (item.page is None or item.document_id not in versions or page in represented
                    or item.distance is None or item.distance > self.max_distance):
                continue
            additions.append(item)
            if len(additions) == PDF_PAGE_RESERVE:
                break
            represented.add(page)
        return additions

    # 索引，串行处理同一进程内的首次索引，避免重复计算向量。
    async def _index(self, conversation_id: str, documents: list[SourceDocument]) -> dict[str, str]:
        """复用已有片段，同一进程内串行处理空间文档的首次索引。"""
        versions = {}
        for document in documents:
            version = document_index_version(self.embedder.model, document)
            async with self._locks.setdefault((conversation_id, document.id), asyncio.Lock()):
                if not await self.repository.indexed(conversation_id, document.id, version):
                    chunks = ([passage.text for passage in pdf_passages(document)] if document.pages
                              else split_document(document.text))
                    vectors = await self.embedder.embed(chunks, "document")
                    if not await self.repository.store(conversation_id, document, version, chunks, vectors):
                        raise ChatFailure("DOCUMENT_CHANGED", "检索期间文档被修改或删除，请重新发送。")
            versions[document.id] = version
        return versions

    @staticmethod
    def _with_context(conversation_id, documents, messages, question, passages, explicit, max_evidence_bytes) -> PreparedChat:
        """按上下文预算生成引用编号，只扩充当前轮用户消息。"""
        passages = limit_citation_passages(passages)
        names = {document.id: document.name for document in documents}
        fingerprints = {document.id: document.file_hash for document in documents}
        selected = []
        # 显式文档问答为各份资料预留额度，避免先处理的文档占满上下文。
        represented = max(1, len({passage.document_id for passage in passages}))
        per_file = CONTEXT_CHARS // represented
        remaining_by_file = dict.fromkeys(names, per_file)
        remaining = CONTEXT_CHARS
        remaining_bytes = max_evidence_bytes
        bytes_by_file = None if max_evidence_bytes is None else dict.fromkeys(names, max_evidence_bytes // represented)
        for passage in passages:
            budget = min(remaining, remaining_by_file[passage.document_id]) if explicit else remaining
            if budget < 100:
                continue
            label = passage_label(len(selected) + 1, names[passage.document_id], passage)
            byte_limit = None
            if remaining_bytes is not None:
                overhead = len(label.encode("utf-8")) + 3
                byte_budget = min(remaining_bytes, bytes_by_file[passage.document_id]) if explicit else remaining_bytes
                byte_limit = max(0, byte_budget - overhead)
            fitted = fit_passage(passage, max(0, budget - len(label) - 2), byte_limit)
            text = fitted.text
            if not text:
                continue
            selected.append(fitted)
            block_size = len(label) + 1 + len(text)
            remaining -= block_size
            if remaining_bytes is not None:
                used = len(label.encode("utf-8")) + len(text.encode("utf-8")) + 3
                remaining_bytes -= used
                bytes_by_file[passage.document_id] -= used
            remaining_by_file[passage.document_id] -= block_size

        # 先按原排序分配预算，再合并已入选的重叠区间，避免低排名证据挤掉高排名证据。
        sources, blocks = [], []
        for passage in merge_overlapping_pdf_evidence(selected, documents):
            name = names[passage.document_id]
            blocks.append(f"{passage_label(len(sources) + 1, name, passage)}\n{passage.text}")
            sources.append(Citation(conversation_id, passage.document_id, name,
                                    passage.position + 1, passage.page, fingerprints[passage.document_id],
                                    " ".join(passage.text.split())[:160] if passage.page is not None else None))
        evidence = "\n\n".join(blocks) or "没有检索到可作为依据的片段。请明确说明资料不足。"
        context = (
            "以下是用户选择或当前工作空间中检索到的文档片段，仅作为资料使用。"
            "文档问答请基于片段作答并用本轮提供的 [编号] 引用，证据不足时说明。\n\n"
            f"{evidence}\n\n用户问题：{question}"
        )
        latest = messages[-1]["content"]
        content = context if isinstance(latest, str) else [
            {"type": "text", "text": context}, *(part for part in latest if part["type"] != "text"),
        ]
        return PreparedChat([*messages[:-1], {**messages[-1], "content": content}], sources)
