# ai-workspace

个人智能知识与生产力工作空间。登录后可创建多个私有空间，在各空间内管理文档、会话、笔记、成果和待办。学习资料上传一次后，可以在同一空间的多条会话中复用。

## 能做什么

- **在空间内问答**。支持千问和 DeepSeek 模型切换、流式回复、停止生成、会话置顶和标题搜索。回答可参考自动检索的文档，也可只使用本轮选中的文件或笔记。
- **阅读和核对资料**。从「文档资料」上传文本文件或带文本层的 PDF。PDF 解析完成后可预览，点击回答中的引用可跳至对应物理页。单份 PDF 上限 15 MiB、100 页。纯扫描件、Word 与 Excel 解析属于后续范围。
- **积累可复用的内容**。手动新建笔记，或把回复保存为笔记和成果。支持 Markdown 编辑和导出，原始资料删掉后已保存的正文仍可阅读。
- **管理任务**。保存优先级、状态和截止时间，查看剩余或逾期时间。

桌面工作台采用空间导航、对话和资料概览三栏布局，窄屏可通过顶部「概览」打开当前空间的资料和成果。下面是产品界面原型。

![工作空间界面原型](AI-Workspace/images/04-interface-prototype.png)

## 本地启动

需要与项目依赖兼容的 Node.js、Python 3.12，以及安装了 pgvector 扩展的 PostgreSQL。以下命令适用于 Windows PowerShell。

在本地 PostgreSQL 中创建名为 `ai_workspace` 的数据库。从项目根目录安装依赖并配置后端。

```powershell
npm install
Set-Location backend
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
if (!(Test-Path .env)) { Copy-Item .env.example .env }
notepad .env
.\.venv\Scripts\python.exe -m alembic upgrade head
Set-Location ..
```

在 `backend/.env` 填写数据库连接信息。已有环境可在升级数据库后直接启动。当前仓库的迁移头是 `0010_scope_task_ids`。

从项目根目录打开两个 PowerShell 窗口，分别执行：

```powershell
npm run server
```

```powershell
npm run dev
```

打开 [本地工作台](http://localhost:5173/)。FastAPI 在 `127.0.0.1:8787` 监听。浏览器将业务请求发到同源的 `/local-api`，Vite 转发时移除这个前缀。API 可以在 [Swagger UI](http://127.0.0.1:8787/docs) 查看。

## 模型配置

在 `backend/.env` 配置 `DASHSCOPE_API_KEY` 或 `DEEPSEEK_API_KEY` 后重启后端。前端从模型目录读取可用型号和图片能力。语义检索使用 `DASHSCOPE_EMBEDDING_API_KEY`，此项为空时回退到 `DASHSCOPE_API_KEY`。数据库密码和模型密钥都通过后端环境加载，`backend/.env` 已加入 Git 忽略规则。

PDF 原件默认保存在 `backend/data/pdf`，可通过 `PDF_STORAGE_DIR` 配置。备份和恢复需同时覆盖 PostgreSQL 与 PDF 原件目录。

也可以通过 Docker Compose 在本机同时运行 Nginx、FastAPI 和 PostgreSQL。步骤见 [Compose 本地运行](backend/README.md#compose-本地运行)。

## 技术栈与文档

前端使用 React、TypeScript、Zustand、React Router、Vite 和 PDF.js。后端使用 FastAPI、SQLAlchemy 异步会话、Alembic、PostgreSQL、pgvector、HTTPX 和 pypdf。

| 文档 | 内容 |
| --- | --- |
| [前端技术文档](docs/frontend.md) | 路由、状态、流式交互、文档与成果 |
| [后端技术文档](docs/backend.md) | 服务分层、多空间、数据模型、RAG 与 PDF 生命周期 |
| [API 文档](docs/api.md) | 请求路径、鉴权、字段、状态码和使用示例 |
| [后端运行说明](backend/README.md) | 环境变量、历史导入、数据库迁移和联调 |
| [产品实施方案](AI-Workspace/AI-Workspace-具体实施方案.md) | 功能演进和阶段验收 |

## 验证命令

```powershell
npm run lint
npm test
npm run build
npm run test:e2e
Push-Location backend
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
Pop-Location
```

依赖数据库和 HTTP 的后端集成测试需要独立测试库。联调变量和启动步骤见 [后端验证说明](backend/README.md#验证)。
