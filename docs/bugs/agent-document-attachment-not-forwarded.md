# Bug: Agent 端点上"上传至供应商"的非图片文件不会发送给 LLM

## 摘要

在 Agent 端点（包括 DeepSeek 等 Custom 端点）上，使用"上传至供应商"模式上传 `xlsx`、`pdf`、`csv` 等非图片文件时，文件虽然成功上传到服务器并存储，但**不会被包含在发送给 LLM 的消息中**。图片文件（jpg/png/webp 等）不受影响。

## 影响范围

- **影响端点**: 所有 Agent 端点（`EModelEndpoint.agents`），包括 Custom/DeepSeek
- **不影响端点**: 非 Agent 端点（OpenAI Chat, Anthropic 等传统聊天端点）
- **不影响**: "作为文本上传"模式（使用 OCR 提取文本后通过 `fileContext` 注入）
- **影响版本**: 当前主线版本

## 复现步骤

1. 配置一个 Agent 端点（如 DeepSeek Custom 端点）
2. 打开聊天界面
3. 点击上传按钮 → 选择"上传至供应商"
4. 上传一个 `.xlsx` 文件
5. 发送消息
6. 观察 DeepSeek 响应——模型报告"没有收到附件"

## 预期行为

"上传至供应商"模式应该把文件上传到服务器，然后将文件的 base64 编码数据通过消息传递给 LLM，让 LLM 可以看到文件内容（或文件引用）。

## 根本原因

这是 LibreChat Agent 消息格式化流程中的一个缺失环节。文件传递链路在 `addDocuments` 步骤中断：

### 详细代码流

1. **`AgentClient.buildMessages`** (`api/server/controllers/agents/client.js:277-296`)
   - 调用 `processAttachments` 处理附件
   - `processAttachments` 调用 `addDocuments` 对 xlsx 等文档进行处理

2. **`addDocuments`** (`api/app/clients/BaseClient.js:1139-1152`)
   - 调用 `encodeAndFormatDocuments` 成功将文件编码为 base64，生成 `DocumentBlock`
   - 结果存入 `message.documents` 数组

3. **`encodeAndFormatDocuments`** (`packages/api/src/files/encode/document.ts:99`)
   - DeepSeek 在 `documentSupportedProviders` 和 `openAILikeProviders` 中
   - xlsx (`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`) 在 `supportedMimeTypes` 中
   - 文件成功编码为: `{ type: 'file', file: { filename, file_data: 'data:...;base64,...' } }`
   - 结果返回为 `DocumentResult`，其中 `documents` 数组包含这些 block

4. **`formatMessage`** (`api/app/clients/prompts/formatMessages.js:48-80`) ❌
   - **只处理 `image_urls`**：检查 `message.image_urls` 并调用 `formatVisionMessage`
   - **不检查 `message.documents`**、`message.videos`、`message.audios`、`message.files`

5. **`formatAgentMessages`** (`api/app/clients/prompts/formatMessages.js:145-280`) ❌
   - 只处理 `message.content` 数组（text, tool_call, thinking 等）
   - **完全忽略 `message.documents` 字段**

6. **发送到 LLM** → 消息 content 数组中没有文件块 → DeepSeek 看不到附件

### 对比：图片为什么可以

- `addImageURLs` → `encodeAndFormat` → **`message.image_urls`**
- `formatMessage` 检查 `message.image_urls.length > 0` → 调用 `formatVisionMessage`
- `formatVisionMessage` 将 `image_urls` 注入到 `message.content` 数组中的 `{ type: 'image_url', image_url: { url } }` 块
- `@librechat/agents` 的 `completionsApiContentBlockConverter.fromStandardImageBlock` 正确解析

### 对比："作为文本上传"为什么可以

- `processAgentFileUpload` 设置 `source: 'text'` + `file.text`
- `addFileContextToMessage` → `extractFileContext` 提取 `file.text` 为 `message.fileContext`
- `buildMessages` 将 `message.fileContext` prepend 到消息文本前

## 修复方向

> **注意**: 以下是基于代码分析的修复建议，尚未经过验证。

### 方案 A：在 `formatMessage`/`formatAgentMessages` 中消费 `message.documents`

在 `formatMessage`（`api/app/clients/prompts/formatMessages.js`）中，当 `message.documents` 存在时，将 document blocks 注入到 `message.content` 数组中，类似于 `formatVisionMessage` 处理 `image_urls` 的方式。

```js
// 伪代码 - 在 formatMessage 中添加:
if (Array.isArray(message.documents) && message.documents.length > 0 && role === 'user') {
  const textContent = typeof content === 'string' ? content : '';
  message.content = [
    { type: 'text', text: textContent },
    ...message.documents,
  ];
}
```

**注意**: 这需要确保 `message.documents` 中的块格式与下游 `@librechat/agents` 的 `completionsApiContentBlockConverter` 兼容。

### 方案 B：利用 `fileContext` 路径

让 `addDocuments` 在返回的文件元数据中设置合适的字段，使得 `extractFileContext` 能够提取文本内容（但 xlsx 等二进制文件不适合此方案）。

### 方案 C：补全 `encodeAndFormatDocuments` → `message.content` 的直接映射

修改 `AgentClient.buildMessages`，在 `processAttachments` 返回后，将 document/video/audio blocks 直接注入到最新消息的 `content` 数组中。

## 相关代码位置

| 文件 | 行号 | 作用 |
|:---|:---|:---|
| `api/server/controllers/agents/client.js` | 277-296 | `buildMessages` 中调用 `processAttachments` 并赋值 `this.options.attachments` |
| `api/app/clients/BaseClient.js` | 1139-1152 | `addDocuments` 将文档块存入 `message.documents` |
| `api/app/clients/BaseClient.js` | 1207-1290 | `processAttachments` 分类文件并分发到 images/documents/videos/audios |
| `api/app/clients/prompts/formatMessages.js` | 48-80 | `formatMessage` **缺失 documents/videos/audios 处理** |
| `api/app/clients/prompts/formatMessages.js` | 145-280 | `formatAgentMessages` **缺失 documents/videos/audios 处理** |
| `packages/api/src/files/encode/document.ts` | 56-76 | `formatDocumentBlock` 生成兼容的文件块格式 |
| `packages/api/src/files/encode/document.ts` | 99-230 | `encodeAndFormatDocuments` 编码文档为 base64 |
| `packages/api/src/files/context.ts` | 17-60 | `extractFileContext` 只处理 `source === 'text'` 的文件 |
| `packages/data-provider/src/file-config.ts` | 181-250 | MIME 类型定义（excelMimeTypes 包含 xlsx） |
| `packages/data-provider/src/schemas.ts` | 49-65 | `documentSupportedProviders` 包含 DeepSeek |
| `node_modules/@librechat/agents/src/llm/openai/utils/index.ts` | 254-302 | `fromStandardFileBlock` 支持 file 类型的 content block |

## 相关模式

| 模式 | 图片 | xlsx/文档 | 原因 |
|:---|:---|:---|:---|
| "上传至供应商" | ✅ 工作 | ❌ 不工作 | `image_urls` → `formatVisionMessage`；`documents` → 无消费方 |
| "作为文本上传" | ✅ 工作 | ✅ 工作 | OCR 提取文本 → `fileContext` → 注入消息文本 |
