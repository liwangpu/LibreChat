## Context

当前 LibreChat Agent 文件上传的架构存在一个核心断裂点：

1. **前端**：`AttachFileMenu.tsx` 用 Ariakit Dropdown 展示两个菜单项，通过 `toolResource` 传给后端
   - "上传至供应商" → `toolResource = undefined`
   - "作为文本上传" → `toolResource = EToolResources.context`
2. **后端 `processAgentFileUpload`**(`api/server/services/Files/process.js`)：根据 `tool_resource` 路由
   - `undefined` → 直接存储文件（非图片文件存了但无人消费）
   - `context` → 触发 `parseDocument`/`OCR`/`STT` 解析文本
3. **消息格式化**(`api/app/clients/prompts/formatMessages.js`)：`formatMessage` 只消费 `message.image_urls`，`formatAgentMessages` 只处理 `message.content` 中的 `text`/`tool_call`/`thinking`，两者都不读取 `message.documents`
4. **图片文件**走 `processAttachments` → `addImageURLs` → base64 `image_url`，始终正常工作

**约束**：
- 后端所有 Agent endpoint 共享同一个 `processAgentFileUpload` 函数
- 前端 `useFileHandling.ts` 中的 `startUpload` 通过 FormData 传递 `tool_resource`
- mime type 校验由 `packages/data-provider/src/file-config.ts` 的 `supportedMimeTypes` 控制
- 需保持向后兼容（非 Agent 端点的上传流程不受影响）

## Goals / Non-Goals

**Goals:**
- 移除前端"上传至供应商"/"作为文本上传"的二元选择，替换为统一"上传文件"按钮
- 后端根据文件类型（image vs non-image）自动路由处理路径
- 非图片文件（xlsx/pdf/docx）自动走文本解析路径，内容注入到 Agent 消息中
- 表格文件（xlsx/xls）使用 SheetJS 增强解析，输出结构化 Markdown 表格
- 移除不再使用的本地化 key

**Non-Goals:**
- 不改变非 Agent 端点的文件上传流程
- 不改变图片文件的处理路径（仍走 base64 image_url）
- 不改变文件存储方式（仍存在 MongoDB GridFS 或本地文件系统）
- 不涉及 file_search / execute_code 等 tool_resource 类型（仅影响默认上传路径）

## Decisions

### Decision 1: 前端统一按钮 + 后端自动路由

**方案**：前端不再区分 `tool_resource`，非图片文件统一传 `tool_resource = context`，图片文件不传 `tool_resource`（或传空字符串）。

**理由**：
- 前端改动最小：移除两个 DropdownItem，替换为单个按钮，逻辑几乎不变
- 后端只需按 mime type 判断：`tool_resource === context` 且文件类型为 image → 跳过 parser，走直接存储
- 这种拆分利用已有架构：`processAttachments` 已能处理图片，`parseDocument` 已能处理非图片

**备选方案考虑**：
- 全在后端判断（完全不改前端）：不可行，因为前端 FormData 中的 `tool_resource` 是后端路由的决定性字段
- 全在前端判断：复杂化了前端逻辑，且 mime type 判断在后端更可靠

### Decision 2: 表格解析增强方案

**方案**：在 `packages/api/src/files/encode/document.ts` 中增强表格文件解析逻辑。

**理由**：
- 已有 `xlsx` (SheetJS) npm 依赖（在 `api/package.json` 中，`@librechat/agents` 也有引入）
- 当前 `process.js` 中的表格解析（`parseDocument` 函数）仅用 `xlsx.utils.sheet_to_json` 输出 JSON，缺乏结构化表格展示
- 增强方案：解析 xlsx/xls 为结构化 Markdown 表格（含表头、边框、行列对齐），参考 huofu-mcp 中 xlsx-tools.ts 的实践：
  - `formatCellValue`（数值精度清洗：132.30000000000001 → 132.3）
  - `isEmptyRow` 过滤空行
  - `formatOutput` 输出 Markdown 表格格式
  - `resolveColumnIndex` 列索引解析

### Decision 3: 不使用 `message.documents`，复用 `fileContext` 路径

**方案**：解析后的文本以 `fileContext` 形式注入到 `message.content` 开头，而非存入 `message.documents`。

**理由**：
- 现有 `extractFileContext`（`BaseClient.js` 中）已经能处理 `source === 'text'` 的文件并注入 `fileContext`
- `message.documents` 存了但无人消费（`formatMessage`/`formatAgentMessages` 都不读取）
- 这条路最小改动：利用已有的 `createTextFile` + `source: 'text'` 流程
- 新的 xlsx 增强解析结果也以文本形式注入

### Decision 4: 保留 `upload_provider` 的行为用于非表格非图片文件

**方案**：当 `tool_resource = undefined` 且文件非图片时，保持现有行为（直接存储），但仅在兼容模式下。

**理由**：
- 有些文件（如未知 mime type）可能不适合解析
- 统一按钮场景下，用户选择这种文件应当收到明确的错误提示
- `shouldUseText` 检查已有兜底逻辑

## Risks / Trade-offs

- **[风险] 已有用户习惯"两个选项"** → 迁移期短，功能移除后用户只需适应一次点击
- **[风险] 大表格文件解析超时** → 设置合理的行数上限（如 10000 行），超出部分提示截断
- **[风险] 编码问题（CSV GBK）** → 在 xlsx 解析增强中支持 codepage 参数（参考 huofu-mcp 的 `codepage` 映射表）
- **[风险] 特殊格式兼容** → 保留 parseDocument 原有 JSON 格式作为 fallback，增强 Markdown 格式仅作为默认输出
- **[风险] 合并单元格** → 在 formatCellValue 中处理对象类型的单元格（公式结果、富文本、超链接）
