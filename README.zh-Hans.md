# Carrot Manga Translator

[한국어](README.md) · [English](README.en.md) · [日本語](README.ja.md) · **简体中文** · [繁體中文](README.zh-Hant.md)

这款桌面应用能识别漫画里的台词，翻译后将文字排回原来的气泡。您可以修改译文和文字位置，再导出为图片或 PSD 文件。

**[Windows 10/11 安装程序 (.exe)](https://github.com/ucx0204/CarrotMangaTranslator/releases/download/v3.12.2/CarrotMangaTranslator-Setup-v3.12.2.exe)** · **[Apple Silicon Mac 安装包 (.dmg)](https://github.com/ucx0204/CarrotMangaTranslator/releases/download/v3.12.2/CarrotMangaTranslator-3.12.2-macOS-arm64.dmg)** · [v3.12.2 更新说明](docs/release-notes/v3.12.2.md)

|                                日文原稿                                |                                 简体中文译稿                                  |
| :--------------------------------------------------------------------: | :---------------------------------------------------------------------------: |
| ![收到退婚信的千金确认王室印章](docs/images/readme-v312/ja/sample.png) | ![千金拿到王宫后，王太子来交房租](docs/images/readme-v312/zh-Hans/sample.png) |

[打开日文示例原稿](docs/images/readme-v312/ja/sample.png) · [查看排版成品](docs/images/readme-v312/zh-Hans/sample.png)

两张示例使用同一幅画和预先写好的台词，在应用中完成排版。自动翻译的结果会因模型而异。

## 1. 安装并设置翻译引擎

Windows 用户运行安装程序。macOS 14 及以上版本的用户打开 DMG，将应用拖到「应用程序」文件夹。暂不支持 Intel Mac。[安装包与签名信息](https://github.com/ucx0204/CarrotMangaTranslator/releases/tag/v3.12.2)

1. 在[起始页面](docs/images/readme-v312/zh-Hans/start.png)选择 **打开设置 → 翻译**。
2. 将 **原文语言** 设为 **自动**，**目标语言** 设为 **简体中文**。
3. 选择一个翻译引擎。以图中的 **Codex** 为例，点击 **使用 ChatGPT 登录**。更改设置后点击 **保存**。
4. 打开 **设置 → 检查/更新 → [检查原文识别和翻译](docs/images/readme-v312/zh-Hans/test.png)**。OCR 用于识别图片中的文字。首次运行需要联网下载文件，请预留磁盘空间。

![翻译引擎、语言和 ChatGPT 登录按钮](docs/images/readme-v312/zh-Hans/settings.png)

<details>
<summary>如何选择翻译引擎</summary>

- **本地Gemma** 在自己的电脑上运行，需要下载适合本机配置的模型。
- **Codex** 和 **Claude Code** 需要登录有相应使用权限的账号。
- **API** 需要设置服务地址、模型 ID 和 API 密钥。

使用外部服务时，原稿图片或台词可能会发送给服务商。[引擎设置](docs/guide/zh-Hans.md#setup) · [隐私政策](docs/privacy-policy.md)

</details>

## 2. 导入一页原稿

1. 将[日文示例原稿](docs/images/readme-v312/ja/sample.png)保存为 PNG，或准备一张自己的图片。
2. 选择 **添加新原稿 → [打开图片](docs/images/readme-v312/zh-Hans/import.png)**，选取文件。
3. 在 **创建新作品** 中确认作品和章节标题。本次练习采用手动导出，请关闭 **自动保存到结果文件夹**，再点击 **添加到资料库**。

![作品名称、章节名称和自动保存选项](docs/images/readme-v312/zh-Hans/preview.png)

## 3. 翻译页面

1. 在[工作区](docs/images/readme-v312/zh-Hans/source.png)右上方点击 **普通翻译**，或按 `T`。
2. 在 **页面操作** 中切换到 **工作流视图**，选择一页。在预设列表中选择 **전체 처리**（完整处理）。此预设名称以韩文显示。
3. 确认已勾选 **翻译** 和 **原文去除**，再点击 **开始工作流**。

![选中的页面、完整处理预设和开始工作流按钮](docs/images/readme-v312/zh-Hans/workflow.png)

## 4. 校对并导出

选中气泡后，右侧的 **当前页面文本块** 会显示原文和译文。修改译文和换行位置，检查文字是否超出气泡。

![在右侧面板编辑第二个气泡的台词](docs/images/readme-v312/zh-Hans/edit.png)

1. 点击 **导出结果**，或按 `Ctrl+E`。
2. 选择页面和文件格式。要保留译文，请关闭 **无文字导出**。
3. 显示 **可以导出** 后，点击窗口下方的 **导出结果**，选择保存位置。

![文件格式、无文字导出选项及导出前检查](docs/images/readme-v312/zh-Hans/export.png)

## 更多操作

- [导入多个章节、压缩包和 PDF](docs/guide/zh-Hans.md#import) · [自动保存](docs/guide/zh-Hans.md#autosave)
- [排版与字体](docs/guide/zh-Hans.md#edit) · [去除原文和修图](docs/guide/zh-Hans.md#erase) · [翻译拟声词](docs/guide/zh-Hans.md#sfx)
- [功能指南](docs/guide/zh-Hans.md) · [连接外部 AI 应用（MCP）](docs/mcp-user-guide.md)

如果无法开始翻译，请查看“检查原文识别和翻译”的结果，并确认已登录。查阅[常见问题](docs/guide/zh-Hans.md#troubleshooting)后仍未解决时，可[提交问题](https://github.com/ucx0204/CarrotMangaTranslator/issues)，注明应用版本、操作系统、翻译引擎及复现步骤。请勿附上 API 密钥或未公开的原稿。

---

[示例与截图来源](docs/images/readme-v312/README.md) · [参与开发](CONTRIBUTING.md) · [代码签名](CODE_SIGNING_POLICY.md) · [GPL-3.0-only](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md) · [字体许可](third_party/fonts/README.md)
