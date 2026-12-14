# FastAPI 后端本地启动

应用架构和主要业务流见[后端技术文档](../docs/backend.md)，请求参数与响应见[API 文档](../docs/api.md)。

## Windows 开发环境

需要 Python 3.12、PostgreSQL 17 和项目原有的 Node.js 环境。启动本机 PostgreSQL 服务。如果数据库尚未创建，在 pgAdmin 的 Query Tool 或 PostgreSQL 的 SQL Shell 中连接 `postgres` 数据库并执行以下 SQL。

```sql
CREATE DATABASE ai_workspace;
```

在项目根目录打开 PowerShell，安装 Python 依赖并准备配置。

```powershell
Set-Location backend
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
if (!(Test-Path .env)) { Copy-Item .env.example .env }
notepad .env
```

将 `POSTGRES_PASSWORD` 填为本机 PostgreSQL 密码。默认地址为 `127.0.0.1:5432`，数据库为 `ai_workspace`，用户为 `postgres`。密码含 `#` 等字符时可在 `.env` 中使用单引号包裹。直接访问 API 的前端地址由 `CORS_ORIGINS` 控制，多个来源用逗号分隔。

若通过 Windows 安装程序安装 PostgreSQL，请确认对应服务已启动。使用 PostgreSQL 17 默认服务名的环境可检查 `postgresql-x64-17`。数据库服务器需在首次迁移前安装与 PostgreSQL 版本匹配的 pgvector。

在本地 HTTP 环境使用 `SESSION_COOKIE_SECURE=false`，生产 HTTPS 环境应使用 `true` 并配置前端站点来源。打开工作台后可注册本地测试账号，登录后创建私有空间。

在 `backend` 目录执行迁移并启动 API。

```powershell
.\.venv\Scripts\python.exe -m alembic upgrade head
.\.venv\Scripts\python.exe -m app
```

启动模块在 Windows 上为 psycopg 选择兼容的 asyncio 事件循环。完成环境配置和迁移后，也可以直接在项目根目录运行 `npm run server`。当前迁移头为 `0010_scope_task_ids`。

FastAPI 使用 8787 端口。API 文档在 `http://127.0.0.1:8787/docs`，健康检查在 `http://127.0.0.1:8787/health`。从项目根目录另开终端启动前端。

```powershell
npm install
npm run dev
```

打开 `http://localhost:5173`。Vite 会把 `/local-api` 请求转发给 FastAPI。模型配置请参见[项目 README](../README.md#模型配置)。

## AI 核心业务层

在 `backend/.env` 配置 `DASHSCOPE_API_KEY` 或 `DEEPSEEK_API_KEY`，安装 `requirements.txt` 中的依赖并重启。两家模型服务可以分别配置。也可以同时留空，只使用会话、文档和任务功能。

`app/ai_core` 负责模型选择、系统提示、异步模型调用和把供应商响应解析成文本增量。调用者可创建 `ChatService` 并异步读取 `stream()`，无需启动 FastAPI。HTTP 路由通过 `GET /chat/models` 提供可用模型目录，通过 `POST /chat/completions` 返回 SSE，并处理错误映射、客户端断连和上游连接清理。

在 `backend` 目录运行下列测试，使用模拟供应商验证核心及真实 ASGI 连接。

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -p test_chat_stream.py -v
```

## 文档资料

空间文件保存在 `workspace_documents` 表。新上传的会话附件通过 `conversation_documents` 关联，资料库独立于任一会话。资料库支持文本、Markdown 和带文本层的 PDF。

- `GET /workspaces/{workspace_id}/documents` 列出空间文件，`POST` 接收文件批次，`GET` 和 `DELETE /workspaces/{workspace_id}/documents/{document_id}` 分别读取正文和删除文件。旧版 `/workspace-documents` 接口继续使用 `X-Workspace-Id`，两套路径共用空间权限校验。
- 清空或删除会话仅移除该会话关联。显式删除空间文件会移除向量和会话关联，并保留文件 ID 以避免旧引用转向替换内容。

## PDF 阅读

从「文档资料」上传带文本层的 PDF，再等状态变为「可检索」。每个 PDF 最多 15 MiB、100 页。加密、无文本层、超限和损坏的文件会显示原因，失败记录可以重试或删除。

PDF 原件默认保存在 `backend/data/pdf`，可通过 `PDF_STORAGE_DIR` 指定绝对路径。PostgreSQL 保存解析状态、页文本、文件指纹和向量位置。备份和恢复应使用同一恢复点的数据库与原件目录。后台解析发现原件指纹与记录不符时会标记失败，错误码为 `version_mismatch`。

API 启动时同时启动解析队列。队列任务从 PostgreSQL 认领，解析在有时间限制的子进程中执行。服务重启时，已超时的处理任务可重新认领。删除后的 PDF 会立即从资料库移除，原件由后台清理，遇到文件占用时会继续重试。

- `POST /workspaces/{workspace_id}/pdfs?name=文件名.pdf` 接收 `application/pdf` 文件并返回 `202`。
- `POST /workspaces/{workspace_id}/pdfs/{document_id}/retry` 重试失败记录。
- `GET /workspaces/{workspace_id}/pdfs/{document_id}/original?version=文件指纹` 校验账号、空间和版本后读取原件。
- 长 PDF 在具体问答首次使用时建立 pgvector 索引。短 PDF 的显式问答和全文概览也能直接使用分页文本。引用和导出的 Markdown 保留物理页码，成果还会保留引用摘要。

已有项目升级时，在 `backend` 安装依赖后执行 `python -m alembic upgrade head`，再按本页启动步骤重启。前端安装依赖后，PDF.js 随阅读器按需加载。[pypdf 文档](https://pypdf.readthedocs.io/en/stable/) · [PDF.js 文档](https://mozilla.github.io/pdf.js/)

## 文档向量检索

Alembic 的 `0004_document_chunks` 启用 `vector` 扩展。`0007_workspace_document_chunks` 创建空间文件向量表。全新部署需先在 PostgreSQL 服务器安装 pgvector，再执行迁移。[pgvector 官方文档](https://github.com/pgvector/pgvector#installation)

- `PUT /conversations/{id}/documents` 提交本轮附件。文件正文使用独立的文档接口保存，聊天历史保留用户原始提问。
- `POST /chat/completions` 校验会话归属并在当前空间检索。`documentIds` 可进一步指定本轮文件。短文档问答可直接用正文，全文概览按全文选段，具体语义检索按需建立或复用索引。流式回复结束时会附上空间资料引用。
- 聊天支持 `contextMode` 的 `auto`、`selected` 和 `off`，以及显式 `noteIds`。当前空间背景、近期对话、笔记与文档证据有独立文本预算。文本预算使用 UTF-8 字节估算，供应商的实际 token 用量以模型返回为准。
- `DASHSCOPE_EMBEDDING_API_KEY` 可单独配置。留空时会用 `DASHSCOPE_API_KEY`。向量模型默认 `text-embedding-v4`，维度固定为 1024。修改 `EMBEDDING_MODEL` 后，下一次检索会按新模型重建对应片段。
- 启用云端向量化后，参与向量检索的文档片段和查询会发送给百炼。在没有配置 Embedding Key 时，普通聊天和无需向量的文档回答仍按所选聊天模型配置运行。

## 笔记与成果

`0008_workspace_contents` 创建空间级内容表。通过 `/workspaces/{workspace_id}/contents` 保存和读取笔记或成果。空间权限验证后，来源状态会根据原会话及文件检查。删除来源不影响已保存的 Markdown 正文。

## 数据存储与部署配置

默认使用本机 `5432` 上的 `ai_workspace`，数据表由 Alembic 创建。历史数据库备份位于 `backend/backups/`。

使用外部 PostgreSQL 时，通过部署环境设置 `POSTGRES_HOST`、`POSTGRES_PORT`、数据库凭据和模型密钥。数据库服务器安装 pgvector 后，再运行 Alembic 迁移。

## Compose 本地运行

[Compose 配置](../compose.yaml) 将 PostgreSQL 和后端留在容器网络内，并将 Nginx 发布到 `127.0.0.1:8082`。容器内的后端连接 `postgres:5432`，PDF 原件写入 `/app/data/pdf`。PostgreSQL 数据与 PDF 原件使用独立的命名卷。

从 [环境变量示例](.env.example) 创建 `backend/.env`，填写数据库名、账号和密码。本机通过 HTTP 访问时使用 `SESSION_COOKIE_SECURE=false`。以下命令使用同一份文件为 Compose 提供变量并配置后端。先构建前端供 Nginx 挂载，再运行一次 Alembic 迁移，最后启动全部服务。

```powershell
npm install
npm run build
docker compose --env-file backend/.env run --rm --build backend python -m alembic upgrade head
docker compose --env-file backend/.env up -d
```

打开 [本地容器工作台](http://127.0.0.1:8082/)。Nginx 将 `/local-api/` 转发至后端，并关闭代理响应缓冲以保留 SSE 流式更新。升级镜像后先执行数据库迁移，再启动新版服务。持久化数据备份需同时覆盖数据库卷和 PDF 卷。

## 任务清单

Alembic 的 `0003_tasks` 创建 `tasks` 表。任务存储名称、说明、状态、优先级、创建时间、更新时间、截止时间和完成时间。API 基于当前时间返回 `remainingSeconds`、`overdueSeconds` 和 `overdue`。

- `GET /tasks` 读取清单，`POST /tasks` 创建任务。
- `PATCH /tasks/{id}` 修改任务，`DELETE /tasks/{id}` 删除任务。
- `POST /tasks/import` 导入旧浏览器清单里的任务 ID、名称和完成状态。`0010_scope_task_ids` 将任务标识限定在所属空间，重复导入会保留该空间中已有的任务。

## 后端目录

| 文件或目录 | 职责 |
|---|---|
| `app/main.py` | 创建 FastAPI 应用，注册路由、中间件和异常处理 |
| `app/routers/` | 使用 `APIRouter` 声明业务接口，通过 `Depends(get_database)` 获取请求级 `AsyncSession` |
| `app/crud/` | 执行会话、资料、空间、任务及向量索引的数据库操作，并管理 PDF 队列 |
| `app/models/` | SQLAlchemy 数据模型 |
| `app/schemas/` | Pydantic 请求模型和字段校验 |
| `app/config/` | 读取 `backend/.env`，配置数据库、鉴权和空间访问 |
| `app/ai_core/` | 组装问答上下文，调用模型与向量服务，并解析 PDF |

Alembic 和 SQLite 一次性导入命令沿用同步连接。日常 HTTP 请求使用异步连接池。

## 导入现有 SQLite 会话

先运行 `alembic upgrade head`。由数据所有者确认目标账号和空间，在应用中创建该空间并记录其 ID。在目标数据库首次写入会话前执行导入。确认 SQLite 源文件已停止写入，然后在 `backend` 目录执行以下命令。

```powershell
$backup = "backups/chat-state-$(Get-Date -Format yyyyMMdd-HHmmss).db"
$workspaceId = "填入已确认的目标空间 ID"
.\.venv\Scripts\python.exe -m app.import_sqlite --source ../server/data/chat-state.db --backup $backup --workspace-id $workspaceId
```

导入程序先生成 SQLite 一致性备份并检查备份完整性，再将会话和旧附件写入指定空间。目标空间必须存在且未归档，PostgreSQL 会话表必须为空。导入会在提交前核对每个 ID 和会话内容，失败时整个事务回滚。备份包含聊天内容，应存放在访问受限的位置。旧式单表库也可作为导入来源。

## 验证

从项目根目录运行不依赖外部 API 的测试。需要隔离 PostgreSQL 或测试服务器的用例会跳过。

```powershell
Push-Location backend
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
Pop-Location
npm test
```

运行数据库集成用例时，先在已安装 pgvector 的实例中创建独立测试库 `ai_workspace_test`。第一个终端从项目根目录启动隔离 API。

```powershell
$env:POSTGRES_DB = "ai_workspace_test"
$env:PDF_STORAGE_DIR = Join-Path $env:TEMP "ai-workspace-test-pdfs"
$env:SESSION_COOKIE_SECURE = "false"
$env:CORS_ORIGINS = "http://127.0.0.1:5174"
Push-Location backend
.\.venv\Scripts\python.exe -m alembic upgrade head
@'
import asyncio
import uvicorn

config = uvicorn.Config("app.main:create_app", factory=True, host="127.0.0.1", port=8788)
asyncio.run(uvicorn.Server(config).serve(), loop_factory=asyncio.SelectorEventLoop)
'@ | .\.venv\Scripts\python.exe -
Pop-Location
```

第二个终端从根目录运行测试，数据库名与 PDF 目录须与测试 API 一致。

```powershell
$env:POSTGRES_DB = "ai_workspace_test"
$env:PDF_STORAGE_DIR = Join-Path $env:TEMP "ai-workspace-test-pdfs"
$env:TEST_VECTOR_DB = "1"
$env:TEST_API_URL = "http://127.0.0.1:8788"
Push-Location backend
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
Pop-Location
```

浏览器联调时另开终端启动专用 Vite 代理，连接上述隔离 API。

```powershell
@'
import { createServer } from "vite";

const server = await createServer({
  server: {
    host: "127.0.0.1", port: 5174, strictPort: true,
    proxy: { "/local-api": {
      target: "http://127.0.0.1:8788", changeOrigin: true,
      rewrite: (path) => path.replace(/^\/local-api/, ""),
    } },
  },
});
await server.listen();
'@ | node --input-type=module
```

首次运行前在项目根目录执行 `npx playwright install chromium`。然后从另一个终端运行：

```powershell
$env:TEST_FRONTEND_URL = "http://127.0.0.1:5174"
node backend/tests/browser.cjs
```

文本联调脚本使用固定 SSE 数据检查会话写入、文档复用、成果编辑和导出。另一个文件 `pdf_browser.cjs` 验证真实 PDF 的解析、页码引用与成果保存，运行前须准备 `TEST_PDF_FIXTURE` 及与样本答案对应的模拟模型和向量响应。执行过集成测试的库和原件目录只用于验证，可以按需重建。

