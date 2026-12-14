# CLAUDE.md

本文件说明如何在 `ai-workspace` 仓库中开发和验证。项目面向个人使用，资源归属通过登录账号和工作空间控制。

## 开发命令

从项目根目录执行以下命令。Windows 的 `npm run server` 使用 `backend/.venv` 启动 FastAPI，Python 测试从 `backend/` 目录发现并导入 `app` 包。

```powershell
npm run dev
npm run server
npm run lint
npm test
npm run build
npm run test:e2e
Push-Location backend
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
Pop-Location
```

数据库迁移从 `backend/` 执行 `.\.venv\Scripts\python.exe -m alembic upgrade head`。当前迁移头为 `0010_scope_task_ids`。数据库集成用例使用独立库，浏览器联调要显式指定 `TEST_FRONTEND_URL`。完整命令见 [后端运行说明](backend/README.md)。

## 代码入口

| 路径 | 职责 |
| --- | --- |
| `src/main.tsx`、`src/router/router.tsx` | React 启动和路由 |
| `src/layouts/WorkspaceSession.tsx`、`src/layouts/WorkspaceLayout.tsx` | 登录恢复、空间选择、工作台布局 |
| `src/pages/chat/ChatPage.tsx`、`src/hooks/chat/useSendMessage.ts` | 会话页面、附件提交、SSE 与取消 |
| `src/hooks/chat/useRemoteChatPersistence.ts`、`src/store/` | 会话列表、详情加载、写入调度和 UI 状态 |
| `backend/app/main.py`、`app/__main__.py` | FastAPI 工厂、资源生命周期和 Windows 启动 |
| `backend/app/routers/`、`crud/`、`schemas/`、`models/` | HTTP、异步数据库写入、校验与持久化模型 |
| `backend/app/ai_core/` | 模型调用、上下文预算、空间文档检索和 PDF 解析 |

## 维护约束

- 业务页面统一通过 `/local-api` 访问 FastAPI。供应商连接和密钥由后端管理。浏览器本地存储主要记录主题、模型偏好和各账号最近打开的空间。
- 私有资源访问应遵循 `WorkspaceAccess`。带空间路径和 `X-Workspace-Id` 的请求必须指向同一个空间。异步结果回到前端时，检查请求捕获的空间是否仍然生效。
- `messages` 用于页面展示，`chatHistory` 用于模型输入。流式暂存、错误消息、附件预览 URL 不应成为模型历史。会话快照与置顶写入分别处理，切换空间前等待待保存写入。
- 资料库文档独立于会话。引用应携带必要的空间标识，PDF 还需保留物理页码和文件指纹。成果正文独立保存，失效来源必须能安全回显。
- 向量检索和上下文预算由后端执行。修改分块规则或模型时，核对索引版本失效逻辑、来源编号与 PDF 页码。修改 SSE 时，覆盖成功终止、供应商中断、取消和错误响应。
- 数据表改动使用 Alembic，保留既有迁移链。数据库和本地原件须作为同一恢复集合。密钥、真实配置、PDF 原件和备份应留在忽略目录内。

设计与接口细节见 [前端技术文档](docs/frontend.md)、[后端技术文档](docs/backend.md)和 [API 文档](docs/api.md)。

<!-- superpowers-zh:begin (do not edit between these markers) -->
# Superpowers-ZH 中文增强版

本项目已安装 superpowers-zh 技能框架（20 个 skills）。

## 核心规则

1. **收到任务时，先检查是否有匹配的 skill** — 哪怕只有 1% 的可能性也要检查
2. **设计先于编码** — 收到功能需求时，先用 brainstorming skill 做需求分析
3. **测试先于实现** — 写代码前先写测试（TDD）
4. **验证先于完成** — 声称完成前必须运行验证命令

## 可用 Skills

Skills 位于 `.claude/skills/` 目录，每个 skill 有独立的 `SKILL.md` 文件。

- **brainstorming**: 在任何创造性工作之前必须使用此技能——创建功能、构建组件、添加功能或修改行为。在实现之前先探索用户意图、需求和设计。
- **chinese-code-review**: 中文 review 沟通参考——话术模板、分级标注（必须修复/建议修改/仅供参考）、国内团队常见反模式应对。仅在用户显式 /chinese-code-review 时调用，不要根据上下文自动触发。
- **chinese-commit-conventions**: 中文 commit 与 changelog 配置参考——Conventional Commits 中文适配、commitlint/husky/commitizen 中文模板、conventional-changelog 中文配置。仅在用户显式 /chinese-commit-conventions 时调用，不要根据上下文自动触发。
- **chinese-documentation**: 中文文档排版参考——中英文空格、全半角标点、术语保留、链接格式、中文文案排版指北约定。仅在用户显式 /chinese-documentation 时调用，不要根据上下文自动触发。
- **chinese-git-workflow**: 国内 Git 平台配置参考——Gitee、Coding.net、极狐 GitLab、CNB 的 SSH/HTTPS/凭据/CI 接入差异与镜像同步配置。仅在用户显式 /chinese-git-workflow 时调用，不要根据上下文自动触发。
- **dispatching-parallel-agents**: 当面对 2 个以上可以独立进行、无共享状态或顺序依赖的任务时使用
- **executing-plans**: 当你有一份书面实现计划需要在单独的会话中执行，并设有审查检查点时使用
- **finishing-a-development-branch**: 当实现完成、所有测试通过、需要决定如何集成工作时使用——通过提供合并、PR 或清理等结构化选项来引导开发工作的收尾
- **mcp-builder**: MCP 服务器构建方法论 — 系统化构建生产级 MCP 工具，让 AI 助手连接外部能力
- **receiving-code-review**: 收到代码审查反馈后、实施建议之前使用，尤其当反馈不明确或技术上有疑问时——需要技术严谨性和验证，而非敷衍附和或盲目执行
- **requesting-code-review**: 完成任务、实现重要功能或合并前使用，用于验证工作成果是否符合要求
- **subagent-driven-development**: 当在当前会话中执行包含独立任务的实现计划时使用
- **systematic-debugging**: 遇到任何 bug、测试失败或异常行为时使用，在提出修复方案之前执行
- **test-driven-development**: 在实现任何功能或修复 bug 时使用，在编写实现代码之前
- **using-git-worktrees**: 当需要开始与当前工作区隔离的功能开发，或在执行实现计划之前使用——通过原生工具或 git worktree 回退机制确保隔离工作区存在
- **using-superpowers**: 在开始任何对话时使用——确立如何查找和使用技能，要求在任何响应（包括澄清性问题）之前调用 Skill 工具
- **verification-before-completion**: 在宣称工作完成、已修复或测试通过之前使用，在提交或创建 PR 之前——必须运行验证命令并确认输出后才能声称成功；始终用证据支撑断言
- **workflow-runner**: 在 Claude Code / OpenClaw / Cursor 中直接运行 agency-orchestrator YAML 工作流——无需 API key，使用当前会话的 LLM 作为执行引擎。当用户提供 .yaml 工作流文件或要求多角色协作完成任务时触发。
- **writing-plans**: 当你有规格说明或需求用于多步骤任务时使用，在动手写代码之前
- **writing-skills**: 当创建新技能、编辑现有技能或在部署前验证技能是否有效时使用

## 如何使用

当任务匹配某个 skill 时，使用 `Skill` 工具加载对应 skill 并严格遵循其流程。绝不要用 Read 工具读取 SKILL.md 文件。

如果你认为哪怕只有 1% 的可能性某个 skill 适用于你正在做的事情，你必须调用该 skill 检查。
<!-- superpowers-zh:end -->
