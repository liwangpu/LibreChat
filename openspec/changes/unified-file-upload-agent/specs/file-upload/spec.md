## ADDED Requirements

### Requirement: 统一文件上传入口
Agent 对话中的文件上传入口**必须**只暴露一个按钮，不再区分"上传至供应商"和"作为文本上传"两个选项。

#### Scenario: 菜单中只显示一个上传按钮
- **WHEN** 用户在 Agent 对话中点击文件上传按钮
- **THEN** 只显示一个"上传文件"（Upload File）入口，不再显示两个选项的 Dropdown 菜单

### Requirement: 后端自动类型路由
后端收到 Agent 文件上传请求时，**必须**根据文件 mime type 自动判断处理方式。

#### Scenario: 图片文件走 image_url 路径
- **WHEN** 用户上传一个图片文件（mime type 以 `image/` 开头）
- **THEN** 后端不走文本解析路径，直接存储文件，后续由 `processAttachments` 处理为 base64 `image_url`

#### Scenario: 非图片文件走文本解析路径
- **WHEN** 用户上传一个非图片文件（如 xlsx/pdf/docx/odt）
- **THEN** 后端自动路由到文本解析路径（`parseDocument`/`OCR`/`STT`），提取文本内容注入到 message 中

#### Scenario: 不支持的文件类型提示错误
- **WHEN** 用户上传一个既非图片也不受解析器支持的文件类型
- **THEN** 后端返回明确的错误信息，提示该文件类型不受支持

### Requirement: 表格文件结构化解析
xlsx/xls 格式的表格文件被上传到 Agent 时，系统**必须**输出格式化的 Markdown 表格作为解析结果。

#### Scenario: xlsx 表格解析为 Markdown 表格
- **WHEN** 用户上传一个包含表头的 xlsx 文件
- **THEN** 解析结果输出为带表头、边框分隔符、行列对齐的 Markdown 表格

#### Scenario: 数值精度清洗
- **WHEN** 表格中的数值存在浮点精度问题（如 132.30000000000001）
- **THEN** 解析结果中显示为合理的精度（132.3）

#### Scenario: 空行过滤
- **WHEN** 表格中包含全空行
- **THEN** 空行在解析结果中被过滤掉，不输出到最终文本

#### Scenario: 行数限制
- **WHEN** 表格文件超过 10000 行
- **THEN** 仅解析前 10000 行，并在输出中标注截断提示

### Requirement: 编码兼容
xlsx 解析器**必须**兼容常见编码格式的 CSV 文件。

#### Scenario: GBK 编码 CSV 文件解析
- **WHEN** 用户上传一个 GBK 编码的 CSV 文件
- **THEN** 系统正确解析中文内容，不乱码

### Requirement: 本地化文案更新
文件上传相关的 UI 文案**必须**同步更新。

#### Scenario: 旧文案被移除
- **WHEN** 系统加载文件上传按钮
- **THEN** `com_ui_upload_provider` 和 `com_ui_upload_ocr_text` 不再被引用

#### Scenario: 新文案可用
- **WHEN** 系统显示统一上传按钮
- **THEN** 使用新的本地化 key（如 `com_ui_upload_file`）展示文案
