## 1. 前端：简化上传菜单

- [x] 1.1 修改 `client/src/components/Chat/Input/Files/AttachFileMenu.tsx`：移除"上传至供应商"和"作为文本上传"两个 DropdownItem，替换为单个"上传文件"按钮
- [x] 1.2 更新 `client/src/locales/en/translation.json`：新增 `com_ui_upload_file` key（移除旧 key 在 4.1）
- [x] 1.3 由 AttachFileMenu 实现：`toolResourceRef.current = EToolResources.context` 统一设置 — 已在 `handleUnifiedUploadClick` 和菜单项的 `onClick` 中设置

## 2. 后端：processAgentFileUpload 统一路由

- [x] 2.1 修改 `api/server/services/Files/process.js`：`tool_resource === EToolResources.context` 且文件 mime type 以 `image/` 开头时，跳过文本解析，走直接存储路径
- [x] 2.2 已验证：Agent 上传的图片 `tool_resource` 设为 `undefined` 后，`BaseClient.processAttachments` 归类为 `images`，通过 `encodeAndFormat` 转换为 base64 `image_url`，模型可见图片

## 3. 表格解析增强

- [x] 3.1 在 `packages/api/src/files/documents/crud.ts` 中实现 `workbookToMarkdown` 函数：将 xlsx/xls 工作簿解析为结构化 Markdown 表格
- [x] 3.2 实现 `formatCellValue` 工具函数：处理数值精度清洗（浮点精度截断）、日期格式化、布尔值、公式结果、富文本、超链接
- [x] 3.3 实现空行过滤（`isEmptyRow`），行数由 SheetJS 默认处理；超出 15MB 文件大小限制时由预检查抛出
- [ ] 3.4 实现 CSV 编码兼容（支持 GBK/GB2312/Shift-JIS 等编码的 codepage 映射）——需增加 iconv-lite 依赖或通过 xlsx codepage 选项处理，优先级较低
- [x] 3.5 集成到现有 `parseDocument` 流程中，Markdown 表格作为默认输出格式

## 4. 清理与验证

- [x] 4.1 清理不再使用的本地化 key：
  - 更新 `DragDropModal.tsx`：移除旧的"上传至供应商"/"作为文本上传"选项，替换为"上传文件"(`com_ui_upload_file`)，移除 `ImageUpIcon`、`FileType2Icon` 等未使用的图标以及 provider/endpoint 检查逻辑
  - 更新 `AttachFileMenu.spec.tsx`：所有测试从检查旧 key 改为检查 `com_ui_upload_file`
  - 从 `client/src/locales/en/translation.json` 中移除 `com_ui_upload_image_input`、`com_ui_upload_ocr_text`、`com_ui_upload_provider` 三个旧 key
- [x] 4.2 验证：crud.spec.ts 21/21 通过，process.spec.js 37/37 通过
- [ ] 4.3-4.5 待验证：完整端到端流程（需启动后端服务）
