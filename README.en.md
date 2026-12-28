# Carrot Manga Translator

[한국어](README.md) · **English** · [日本語](README.ja.md) · [简体中文](README.zh-Hans.md) · [繁體中文](README.zh-Hant.md)

Read dialogue from a manga page, translate it, and place the new text in the original balloons. You can edit the wording and layout before exporting an image or a PSD file.

**[Windows 10/11 installer (.exe)](https://github.com/ucx0204/CarrotMangaTranslator/releases/download/v3.12.2/CarrotMangaTranslator-Setup-v3.12.2.exe)** · **[Apple Silicon Mac (.dmg)](https://github.com/ucx0204/CarrotMangaTranslator/releases/download/v3.12.2/CarrotMangaTranslator-3.12.2-macOS-arm64.dmg)** · [v3.12.2 release notes](docs/release-notes/v3.12.2.md)

|                                               Japanese original                                                |                                          English translation                                          |
| :------------------------------------------------------------------------------------------------------------: | :---------------------------------------------------------------------------------------------------: |
| ![A noblewoman checks the royal seal on a letter ending her engagement](docs/images/readme-v312/ja/sample.png) | ![The prince pays rent after the noblewoman claims the palace](docs/images/readme-v312/en/sample.png) |

[Open the Japanese sample](docs/images/readme-v312/ja/sample.png) · [View the finished page](docs/images/readme-v312/en/sample.png)

Both pages use the app’s lettering tools and prepared dialogue. Automatic translations vary by model.

## 1. Install and choose a translation engine

On Windows, run the installer. On macOS 14 or later, open the DMG and drag the app to **Applications**. Intel Macs are unsupported. [Downloads and signing details](https://github.com/ucx0204/CarrotMangaTranslator/releases/tag/v3.12.2)

1. From the [start screen](docs/images/readme-v312/en/start.png), choose **Open settings → Translation**.
2. Set **Source language** to **Auto** and **Target language** to **English**.
3. Choose one engine. For **Codex**, select **Sign in with ChatGPT**. Save any changes.
4. Open **Settings → Check/update → [Test text recognition and translation](docs/images/readme-v312/en/test.png)**. OCR reads the text in the image. The first run needs an internet connection and free disk space to download the files.

![Translation settings, language selection, and the ChatGPT sign-in button](docs/images/readme-v312/en/settings.png)

<details>
<summary>Which engine should I use?</summary>

- **Local Gemma** runs on your computer. Download a model that fits your hardware.
- **Codex** and **Claude Code** require an account with access to the corresponding service.
- **API** uses a provider URL, model ID, and API key.

External services may receive page images or dialogue. See [engine settings](docs/guide/en.md#setup) and the [privacy policy](docs/privacy-policy.md).

</details>

## 2. Import one page

1. Save the [Japanese sample](docs/images/readme-v312/ja/sample.png) as a PNG or use an image of your own.
2. Choose **Add new source → [Open images](docs/images/readme-v312/en/import.png)** and select the file.
3. Under **Create new work**, check the work and chapter titles. Turn off **Automatically save to the results folder** for this manual export, then select **Add to library**.

![New work and chapter titles with automatic saving turned off](docs/images/readme-v312/en/preview.png)

## 3. Translate the page

1. In the [workspace](docs/images/readme-v312/en/source.png), select **Standard translation** at the top right or press `T`.
2. In **Page actions**, switch to **Workflow view** if needed. Select one page and choose **전체 처리** (full processing) from the preset list. The preset name appears in Korean.
3. Check that **Translation** and **Source text removal** are enabled, then select **Start workflow**.

![A single page selected with the full processing preset and the Start workflow button](docs/images/readme-v312/en/workflow.png)

## 4. Review and export

Select a balloon to see its original text and translation in the right panel. Edit the translation and line breaks, then check the fit on the page.

![Editing the second balloon in the current page’s block list](docs/images/readme-v312/en/edit.png)

1. Select **Export results** or press `Ctrl+E`.
2. Choose the page and file format. Leave **Export without text** off to include the translated dialogue.
3. Once you see **Ready to export**, select **Export results** at the bottom and choose a destination folder.

![Export format, text option, and pre-export check](docs/images/readme-v312/en/export.png)

## More tasks

- [Import chapters, archives, and PDFs](docs/guide/en.md#import) · [Automatic saving](docs/guide/en.md#autosave)
- [Edit lettering](docs/guide/en.md#edit) · [Remove text and retouch art](docs/guide/en.md#erase) · [Translate sound effects](docs/guide/en.md#sfx)
- [Feature guide](docs/guide/en.md) · [Connect external AI apps via MCP](docs/mcp-user-guide.md)

If translation fails to start, check the results of **Test text recognition and translation** and make sure you’re signed in. See [troubleshooting](docs/guide/en.md#troubleshooting) or [report an issue](https://github.com/ucx0204/CarrotMangaTranslator/issues) with your app version, OS, engine, and steps to reproduce. Omit API keys and private pages.

---

[Sample and screenshots](docs/images/readme-v312/README.md) · [Contributing](CONTRIBUTING.md) · [Code signing](CODE_SIGNING_POLICY.md) · [GPL-3.0-only](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [Font licenses](third_party/fonts/README.md)
