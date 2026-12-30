"""Extract bounded, page-aligned PDF text in an isolated parser process."""

import json
import sys
from hashlib import sha256
from io import BytesIO
from pathlib import Path

from .rag import clean_text

MAX_PDF_BYTES = 15 * 1024 * 1024
MAX_PAGES = 100
MAX_TEXT_CHARS = 240_000


class PdfProblem(ValueError):
    pass

# 运行时，将 PDF 输入作为参数，将结果输出为 JSON。
def extract_pages(path: Path, expected_digest: str | None = None) -> list[str]:
    """Keep empty pages so the index still matches the physical PDF page."""
    from pypdf import PdfReader

    with path.open("rb") as stream:
        original = stream.read(MAX_PDF_BYTES + 1)
    if len(original) > MAX_PDF_BYTES:
        raise PdfProblem("invalid")
    # 校验和解析使用同一份字节，防止恢复时错配的原件生成错误的引用。
    if expected_digest is not None and sha256(original).hexdigest() != expected_digest:
        raise PdfProblem("version_mismatch")

    reader = PdfReader(BytesIO(original))
    if reader.is_encrypted:
        raise PdfProblem("encrypted")
    if len(reader.pages) > MAX_PAGES:
        raise PdfProblem("page_limit")
    pages = []
    remaining = MAX_TEXT_CHARS
    for page in reader.pages:
        contents = page.get_contents()
        if contents is not None and len(contents.get_data()) > 8 * 1024 * 1024:
            raise PdfProblem("complex")
        text = clean_text(page.extract_text() or "")
        remaining -= len(text)
        if remaining < 0:
            raise PdfProblem("text_limit")
        pages.append(text)
    if not any(pages):
        raise PdfProblem("no_text")
    return pages


def main() -> None:
    # 读取命令行指定的 PDF，并将解析结果输出为 JSON。
    try:
        expected_digest = sys.argv[2] if len(sys.argv) > 2 else None
        result = {"pages": extract_pages(Path(sys.argv[1]), expected_digest)}
    except PdfProblem as error:
        result = {"error": str(error)}
    except Exception:
        result = {"error": "invalid"}
    print(json.dumps(result, ensure_ascii=True))


if __name__ == "__main__":
    main()
