# Carrot Manga Translator

[한국어](README.md) · [English](README.en.md) · [日本語](README.ja.md) · [简体中文](README.zh-Hans.md) · **繁體中文**

這款桌面應用程式能辨識漫畫裡的對白，翻譯後將文字排回原本的對話框。您可以修改譯文和文字位置，再匯出為圖片或 PSD 檔案。

**[Windows 10/11 安裝程式 (.exe)](https://github.com/ucx0204/CarrotMangaTranslator/releases/download/v3.12.2/CarrotMangaTranslator-Setup-v3.12.2.exe)** · **[Apple Silicon Mac 安裝檔 (.dmg)](https://github.com/ucx0204/CarrotMangaTranslator/releases/download/v3.12.2/CarrotMangaTranslator-3.12.2-macOS-arm64.dmg)** · [v3.12.2 更新說明](docs/release-notes/v3.12.2.md)

|                                日文原稿                                |                                 繁體中文譯稿                                  |
| :--------------------------------------------------------------------: | :---------------------------------------------------------------------------: |
| ![收到退婚信的千金確認王室印章](docs/images/readme-v312/ja/sample.png) | ![千金拿到王宮後，王太子來繳房租](docs/images/readme-v312/zh-Hant/sample.png) |

[開啟日文範例原稿](docs/images/readme-v312/ja/sample.png) · [查看排版成品](docs/images/readme-v312/zh-Hant/sample.png)

兩張範例使用同一幅畫和事先寫好的台詞，在應用程式中完成排版。自動翻譯的結果會因模型而異。

## 1. 安裝並設定翻譯引擎

Windows 使用者請執行安裝程式。macOS 14 以上版本請開啟 DMG，將程式拖到「應用程式」檔案夾。不支援 Intel Mac。[安裝檔與簽章資訊](https://github.com/ucx0204/CarrotMangaTranslator/releases/tag/v3.12.2)

1. 在[啟動畫面](docs/images/readme-v312/zh-Hant/start.png)選擇 **開啟設定 → 翻譯**。
2. 將 **原文語言** 設為 **自動**，**目標語言** 設為 **繁體中文**。
3. 選擇一個翻譯引擎。以圖中的 **Codex** 為例，按一下 **使用 ChatGPT 登入**。變更設定後按 **儲存**。
4. 開啟 **設定 → 檢查／更新 → [檢查原文辨識與翻譯](docs/images/readme-v312/zh-Hant/test.png)**。OCR 用來辨識圖片中的文字。首次執行時需要連網下載檔案，請預留磁碟空間。

![翻譯引擎、語言與 ChatGPT 登入按鈕](docs/images/readme-v312/zh-Hant/settings.png)

<details>
<summary>如何選擇翻譯引擎</summary>

- **本機 Gemma** 在自己的電腦上執行，需下載適合本機硬體的模型。
- **Codex** 和 **Claude Code** 需登入有相應使用權限的帳號。
- **API** 需設定服務網址、模型 ID 和 API 金鑰。

使用外部服務時，原稿圖片或台詞可能會傳送給服務提供者。[引擎設定](docs/guide/zh-Hant.md#setup) · [隱私權政策](docs/privacy-policy.md)

</details>

## 2. 匯入一頁原稿

1. 將[日文範例原稿](docs/images/readme-v312/ja/sample.png)儲存為 PNG，或準備一張自己的圖片。
2. 選擇 **新增原稿 → [開啟圖片](docs/images/readme-v312/zh-Hant/import.png)**，選取檔案。
3. 在 **建立新作品** 中確認作品與章節標題。這次採用手動匯出，請關閉 **自動儲存到結果資料夾**，再按 **新增到資料庫**。

![作品名稱、章節名稱與自動儲存選項](docs/images/readme-v312/zh-Hant/preview.png)

## 3. 翻譯頁面

1. 在[工作區](docs/images/readme-v312/zh-Hant/source.png)右上方按 **一般翻譯**，或按 `T`。
2. 在 **頁面操作** 中切換到 **工作流程檢視**，選擇一頁。從預設清單選擇 **전체 처리**（完整處理）。這個預設名稱會以韓文顯示。
3. 確認已勾選 **翻譯** 和 **原文去除**，再按 **開始工作流程**。

![選取的頁面、完整處理預設及開始工作流程按鈕](docs/images/readme-v312/zh-Hant/workflow.png)

## 4. 校對並匯出

選取對話框後，右側的 **目前頁面文字區塊** 會顯示原文與譯文。修改譯文和換行位置，確認文字是否超出對話框。

![在右側面板編輯第二個對話框的台詞](docs/images/readme-v312/zh-Hant/edit.png)

1. 按 **匯出結果**，或按 `Ctrl+E`。
2. 選擇頁面和檔案格式。如要保留譯文，請關閉 **無文字匯出**。
3. 顯示 **可以匯出** 後，按視窗下方的 **匯出結果**，再選擇儲存位置。

![檔案格式、無文字匯出選項與匯出前檢查](docs/images/readme-v312/zh-Hant/export.png)

## 更多操作

- [匯入多個章節、壓縮檔與 PDF](docs/guide/zh-Hant.md#import) · [自動儲存](docs/guide/zh-Hant.md#autosave)
- [排版與字型](docs/guide/zh-Hant.md#edit) · [去除原文與修圖](docs/guide/zh-Hant.md#erase) · [翻譯擬聲詞](docs/guide/zh-Hant.md#sfx)
- [功能指南](docs/guide/zh-Hant.md) · [連接外部 AI 應用程式（MCP）](docs/mcp-user-guide.md)

若無法開始翻譯，請先查看「檢查原文辨識與翻譯」的結果並確認登入狀態。查閱[常見問題](docs/guide/zh-Hant.md#troubleshooting)後仍無法解決時，可[回報問題](https://github.com/ucx0204/CarrotMangaTranslator/issues)，註明程式版本、作業系統、翻譯引擎與重現步驟。請勿附上 API 金鑰或未公開的原稿。

---

[範例與畫面來源](docs/images/readme-v312/README.md) · [參與開發](CONTRIBUTING.md) · [程式碼簽章](CODE_SIGNING_POLICY.md) · [GPL-3.0-only](LICENSE) · [第三方聲明](THIRD_PARTY_NOTICES.md) · [字型授權](third_party/fonts/README.md)
