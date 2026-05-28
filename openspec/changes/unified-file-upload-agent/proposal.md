## Why

当前 LibreChat Agent 对话中的文件上传存在严重的用户体验问题：用户上传 xlsx/pdf/docx 等非图片文件时，有两个选项"上传至供应商"和"作为文本上传"。绝大多数用户不理解这两个选项的区别。当用户选择"上传至供应商"时，非图片文件（如表格、文档）会被静默丢弃，Agent 无法感知任何附件。这导致了大量用户困惑和文件丢失的问题。

之所以需要现在解决，是因为：
1. 这是一个高频触发的 Bug——所有使用 DeepSeek 等非多模态模型上传非图片文件的用户都会遇到
2. 用户决策成本的提高降低了产品的易用性
3. 现有的"两个选项"设计是历史遗留，不符合现代 AI Chat 产品的直觉

## What Changes

- **BREAKING**: 移除 Agent 文件上传菜单中的"上传至供应商"和"作为文本上传"两个选项
- **统一上传按钮**: 替换为一个"上传文件"按钮，用户只需选择文件即可
- **后端自动路由**: 后端根据文件类型自动判断处理方式：
  - 图片文件 → 走 base64 image_url 路径（现有多模态能力不变）
  - 非图片文件（表格/文档/音频等）→ 自动走文本解析路径（pdf/docx/xlsx 解析/OCR/STT）
- **表格解析增强**: 引入 SheetJS (xlsx) 库的高级表格解析能力，支持结构化表格数据提取（含表头、行列对齐、数值精度清洗、空行过滤）

## Capabilities

### New Capabilities
- `file-upload`: 统一的文件上传能力——一个按钮入口，后端自动按文件类型路由处理路径

### Modified Capabilities
<!-- No existing specs to modify -->

## Impact

- **Frontend**: `client/src/components/Chat/Input/Files/AttachFileMenu.tsx` — 移除下拉菜单选项，替换为单一按钮
- **Frontend**: `client/src/locales/en/translation.json` — 更新文案（移除旧 key，新增统一上传 key）
- **Backend**: `api/server/services/Files/process.js` — `processAgentFileUpload` 函数增加自动类型路由
- **Backend**: `packages/api/src/files/encode/document.ts` — 增强表格文件（xlsx/xls）的解析能力，输出结构化 Markdown 表格
- **Dependencies**: 新增 `xlsx` (SheetJS) 高级解析集成（已有依赖，增强使用方式）
- **User Experience**: 用户不再需要理解文件上传的技术细节，只需选择一个文件
