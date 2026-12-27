# ai-workspace API 文档

## 地址与通用规则

下文使用 FastAPI 路径。直接请求使用 `http://127.0.0.1:8787`。开发前端通过 `http://localhost:5173/local-api` 访问同一组接口。在线契约与请求模型可查 [Swagger UI](http://127.0.0.1:8787/docs)和 [OpenAPI JSON](http://127.0.0.1:8787/openapi.json)。

登录和注册写入 `ai_workspace_session` Cookie，后续私有请求携带该 Cookie。没有 `{workspace_id}` 路径参数的空间资源接口通过 `X-Workspace-Id` 选择空间。若路径已带空间 ID，请求头可省略。两者同时提供时必须一致。会话和文档标识作为 URL 路径或查询参数传输前应进行 URL 编码。浏览器写请求需来自同源或已配置的可信来源。

默认请求体为 `application/json`。PDF 上传使用 `application/pdf` 原始字节。会话、文档及内容中的数值时间字段采用 Unix 毫秒，工作空间和任务的时间字段采用带时区的 ISO 8601 字符串。返回 `204` 的接口没有正文。

## 健康检查、账号与空间

| 方法 | 路径 | 成功 | 内容 |
| --- | --- | --- | --- |
| GET | `/health` | 200 | `{"ok":true}` |
| POST | `/auth/register` | 201 | `{username,password}`，返回 `{user}` 并签发 Cookie |
| POST | `/auth/login` | 200 | `{username,password}`，返回 `{user}` 并签发 Cookie |
| GET | `/auth/me` | 200 | `{user: {id,username}}` |
| PATCH | `/auth/password` | 204 | `{currentPassword,newPassword}`，要求已登录。成功后轮换当前 Cookie 并撤销该账号的旧会话 |
| POST | `/auth/logout` | 204 | 撤销当前登录会话 |
| GET | `/workspaces` | 200 | `{items}`，含当前账号的已归档空间 |
| POST | `/workspaces` | 201 | `{name,description?,learningGoal?}`，返回 `{workspace}` |
| PATCH | `/workspaces/{workspace_id}` | 200 | 可更新 `name`、`description`、`learningGoal`、`archived`，返回 `{workspace}` |

用户名支持 3～64 位字母、数字、下划线、连字符或点，服务端规范为小写。密码长度为 8～128。 `archived` 为 `true` 时空间资源不可使用，为 `false` 时恢复。

## 会话

| 方法 | 路径 | 成功 | 内容 |
| --- | --- | --- | --- |
| GET | `/conversation-list` | 200 | `{items}` 侧栏摘要 |
| GET | `/workspaces/{workspace_id}/conversations` | 200 | 同上，空间由路径选择 |
| POST | `/conversations` | 201 | 提交 `{conversation}`，返回 `{conversation,listItem}` |
| GET | `/conversations/{conversation_id}` | 200 | `{conversation}` 详情 |
| PUT | `/conversations/{conversation_id}` | 204 | `{conversation}`，创建或覆盖快照 |
| PATCH | `/conversations/{conversation_id}` | 204 | `{title}` |
| PATCH | `/conversations/{conversation_id}/pin` | 204 | `{isPinned,pinnedAt}` |
| PUT | `/conversations/{conversation_id}/documents` | 204 | `{files}`，把本次上传的文本文件保存到空间并关联会话 |
| DELETE | `/conversations/{conversation_id}/messages` | 204 | 清空消息和会话文件关联 |
| DELETE | `/conversations/{conversation_id}` | 204 | 删除会话及其关联 |

`conversation` 要求 `id`。可带 `title`、`createdAt`、`updatedAt`、`draftInput`、`messages`、`chatHistory`、`documentFiles`、`isPinned` 和 `pinnedAt`。普通 PUT 保留已存在记录的置顶状态，未提供 `documentFiles` 时保留附件关联。置顶时 `pinnedAt` 必须是有限数值，取消置顶时必须显式为 `null`。清空和删除会话不影响资料库原件。

## 文档和 PDF

| 方法 | 路径 | 成功 | 内容 |
| --- | --- | --- | --- |
| GET | `/workspaces/{workspace_id}/documents` | 200 | `{items}` |
| POST | `/workspaces/{workspace_id}/documents` | 200 | 提交 `{files}` 文本批次，返回 `{items}` |
| GET | `/workspaces/{workspace_id}/documents/{document_id}` | 200 | 文本资料元数据及 `text` |
| DELETE | `/workspaces/{workspace_id}/documents/{document_id}` | 204 | 删除空间文档 |
| GET | `/workspace-documents` | 200 | 兼容列表路径，空间由请求头选择 |
| POST | `/workspace-documents` | 200 | 兼容文本上传路径 |
| GET | `/workspace-documents/{document_id}` | 200 | 兼容文本详情路径 |
| DELETE | `/workspace-documents/{document_id}` | 204 | 兼容删除路径 |
| GET | `/documents` | 200 | `{items}` 旧会话附件摘要 |
| GET | `/documents/detail` | 200 | 查询 `conversationId`、`documentId`，返回旧附件正文 |
| POST | `/workspaces/{workspace_id}/pdfs` | 202 | 查询 `name`，请求体为 PDF 字节，返回 `{id,status}` |
| POST | `/workspaces/{workspace_id}/pdfs/{document_id}/retry` | 202 | 失败记录重新排队，其他状态直接返回当前的 `{id,status}` |
| GET | `/workspaces/{workspace_id}/pdfs/{document_id}/original` | 200 | 查询参数 `version` 可选，响应为 `application/pdf` |

文本批次每次 1～3 份，单份最多 1 MiB，字段为 `id,name,size,type,extension,text,createdAt`。同一文档 ID 和原内容可安全重试，冲突返回 `409`。PDF 单份最多 15 MiB、100 页，可从文档列表读取其 `status`、`pageCount` 或 `error`。后台解析发现原件指纹与上传记录不符时，资料进入 `failed` 状态，错误码为 `version_mismatch`。未就绪原件预览会返回 `409`，版本参数不匹配时返回 `404`，已就绪原件的实际指纹与记录不符时返回 `409`。

## 模型和流式问答

| 方法 | 路径 | 成功 | 内容 |
| --- | --- | --- | --- |
| GET | `/chat/models` | 200 | `{items,defaults}`。每项含 `id,label,group,supportsImages` |
| POST | `/chat/completions` | 200 | `text/event-stream` |

请求示例：

```json
{
  "model": "qwen3.8-flash",
  "conversationId": "conversation-example",
  "contextMode": "selected",
  "documentIds": ["guide-md"],
  "messages": [{"role": "user", "content": "概括这份资料"}]
}
```

`model` 使用当前模型目录中的实际 ID。`messages` 支持 `user` 和 `assistant`，`content` 可为字符串，或由 `text` 和 `image_url` 组成的多模态数组。图片使用 `data:image/...;base64,` URL。请求头必须选择有效工作空间。若请求体也提供 `workspaceId`，其值须一致。

- `auto` 在提供 `conversationId` 时允许自动检索空间文档。可同时提供 `noteIds`，指定文件使用 `selected`。
- `selected` 需要至少传一份 `documentIds` 或 `noteIds`，最多 20 份文档、12 条笔记，且必须提供 `conversationId`。只选笔记时跳过文档检索。
- `off` 跳过资料检索并拒绝文档和笔记 ID，仍可以使用空间背景及对话历史。

省略 `contextMode` 时，传入文档或笔记 ID 会按 `selected` 处理，其他请求按 `auto` 处理。传入 `contextMode` 或任一资料 ID 时，最后一条消息须为本轮用户问题。

SSE 按空行分隔事件。响应可以先发多个正文增量，再发送已用于模型的来源，最后发 `[DONE]`。PDF 来源额外包含 `page`、`version`、`excerpt`。

```text
data: {"choices":[{"delta":{"content":"结论见资料。"}}]}

data: {"sources":[{"workspaceId":"空间ID","conversationId":"conversation-example","documentId":"guide-md","name":"guide.md","chunk":1}]}

data: [DONE]

```

流式阶段发生错误时收到 `data: {"error":{"code":"…","message":"…"}}`。客户端取消请求可停止流。HTTP 错误发生在响应开始前，可以直接读取状态码与 JSON 错误正文。

## 笔记和成果

| 方法 | 路径 | 成功 | 内容 |
| --- | --- | --- | --- |
| GET | `/workspaces/{workspace_id}/contents` | 200 | `{items}`，可用 `kind=note` 或 `kind=artifact` 筛选 |
| POST | `/workspaces/{workspace_id}/contents` | 201 | 提交内容与可选来源，返回 `{content}` |
| GET | `/workspaces/{workspace_id}/contents/{content_id}` | 200 | `{content}` |
| PATCH | `/workspaces/{workspace_id}/contents/{content_id}` | 200 | 至少提供 `title` 或 `body`，返回 `{content}` |
| DELETE | `/workspaces/{workspace_id}/contents/{content_id}` | 204 | 删除内容 |

创建必填 `kind,title,body`。标题最多 200 字，正文为非空 Markdown。可提交 `conversationId`、`messageId` 和最多 100 条 `sources`。来源保留 `documentId`、`chunk` 和可选名称，PDF 可附 `page`、`version`、`excerpt`。源文档删除后，结果仍可读，来源的 `available` 为 `false`。Markdown 导出在浏览器执行。

## 任务

| 方法 | 路径 | 成功 | 内容 |
| --- | --- | --- | --- |
| GET | `/tasks` | 200 | `{items}` |
| POST | `/tasks` | 201 | `{title,description?,priority?,dueAt?}`，返回 `{task}` |
| PATCH | `/tasks/{task_id}` | 200 | 可更新文本字段、优先级、状态或截止时间，返回 `{task}` |
| DELETE | `/tasks/{task_id}` | 204 | 删除指定任务 |
| POST | `/tasks/import` | 204 | `{items:[{id,title,completed}]}`，最多 100 个历史任务 |

`priority` 可为 `low`、`normal` 或 `high`。`status` 可为 `pending`、`in_progress` 或 `completed`。把 `dueAt` 设为 `null` 可以移除截止时间。响应同时给出 `remainingSeconds`、`overdueSeconds` 和 `overdue`。同一空间重复导入会保留现有记录。

## 常见错误

普通 API 一般返回 `{"error":"提示文本"}`。模型业务错误使用 `{"error":{"code":"…","message":"…"}}`，可结合 `X-Request-ID` 排查。

| 状态 | 处理 |
| --- | --- |
| 400 | 检查字段类型、资料模式和工作空间标识 |
| 401 | 检查登录状态 |
| 403 | 检查请求来源 |
| 404 | 检查资源及其所属的有效工作空间 |
| 409 | 检查重复用户名、文件冲突、PDF 状态或版本 |
| 413、415 | 检查上传大小和文件类型 |
| 429 | 模型或向量服务频率、额度受限 |
| 502、503、504 | 检查供应商连通性、服务端配置、向量库或超时 |
