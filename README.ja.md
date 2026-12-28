# Carrot Manga Translator

[한국어](README.md) · [English](README.en.md) · **日本語** · [简体中文](README.zh-Hans.md) · [繁體中文](README.zh-Hant.md)

マンガの画像からセリフを読み取り、翻訳した文字を元の吹き出しに配置するデスクトップアプリです。訳文や配置を調整し、画像または PSD で保存できます。

**[Windows 10・11 版 (.exe)](https://github.com/ucx0204/CarrotMangaTranslator/releases/download/v3.12.2/CarrotMangaTranslator-Setup-v3.12.2.exe)** · **[Apple Silicon Mac 版 (.dmg)](https://github.com/ucx0204/CarrotMangaTranslator/releases/download/v3.12.2/CarrotMangaTranslator-3.12.2-macOS-arm64.dmg)** · [v3.12.2 更新履歴](docs/release-notes/v3.12.2.md)

|                                            英語の原稿                                            |                                             日本語の訳文                                             |
| :----------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------: |
| ![婚約破棄を伝える手紙の封印を確かめる令嬢、英語の横書き](docs/images/readme-v312/en/sample.png) | ![王宮を手に入れた令嬢に王子が家賃を払う場面、日本語の縦書き](docs/images/readme-v312/ja/sample.png) |

[英語のサンプル原稿](docs/images/readme-v312/en/sample.png) · [日本語の完成見本](docs/images/readme-v312/ja/sample.png)

同じ絵に用意したセリフをアプリで写植した例です。自動翻訳の結果はモデルによって異なります。

## 1. インストールと翻訳の設定

Windows ではインストーラーを実行します。macOS 14 以降では DMG を開き、アプリを「アプリケーション」に移動します。Intel Mac には対応していません。[配布ファイルと署名の情報](https://github.com/ucx0204/CarrotMangaTranslator/releases/tag/v3.12.2)

1. [起動画面](docs/images/readme-v312/ja/start.png)で **設定を開く → 翻訳** を選びます。
2. **原文の言語** を **自動**、**翻訳先の言語** を **日本語** にします。
3. 翻訳エンジンを一つ選びます。画面例の **Codex** を使う場合は **ChatGPTでログイン** を押します。設定を変更したら **保存** します。
4. **設定 → 確認/更新 → [原文の読み取りと翻訳を確認](docs/images/readme-v312/ja/test.png)** を実行します。OCR は画像内の文字を読み取る機能です。初回は必要なファイルをダウンロードするため、インターネット接続とディスクの空き容量が必要です。

![翻訳エンジン、言語、ChatGPTのログインボタン](docs/images/readme-v312/ja/settings.png)

<details>
<summary>翻訳エンジンの選び方</summary>

- **ローカルGemma** は、PC の性能に合うモデルをダウンロードして手元で実行します。
- **Codex** と **Claude Code** は、それぞれ利用可能なアカウントでログインします。
- **API** は、接続先の URL、モデル ID、API キーを設定します。

外部サービスを使うと、原稿画像やセリフが送信される場合があります。[エンジンの設定](docs/guide/ja.md#setup) · [プライバシーポリシー](docs/privacy-policy.md)

</details>

## 2. 原稿を1ページ読み込む

1. [英語のサンプル原稿](docs/images/readme-v312/en/sample.png)を PNG で保存するか、手元の画像を1枚用意します。
2. **新しい原稿を追加 → [画像を開く](docs/images/readme-v312/ja/import.png)** でファイルを選びます。
3. **新しい作品を作成** で作品名と話のタイトルを確認します。今回は手動で出力するため、**結果フォルダーに自動保存** をオフにして **ライブラリに追加** を押します。

![作品名と話のタイトル、自動保存の設定](docs/images/readme-v312/ja/preview.png)

## 3. ページを翻訳する

1. [作業画面](docs/images/readme-v312/ja/source.png)の右上で **通常の翻訳** を選ぶか、`T` を押します。
2. **ページ操作** で必要に応じて **新しい画面** に切り替えます。対象を1ページ選び、プリセットから **전체 처리**（全工程を実行）を選びます。プリセット名は韓国語で表示されます。
3. **翻訳** と **原文除去** にチェックが入っていることを確認し、**処理を開始** を押します。

![対象ページ、処理の順序、処理を開始するボタン](docs/images/readme-v312/ja/workflow.png)

## 4. 訳文を確認して保存する

吹き出しを選ぶと、右側の **現在のページのブロック** に原文と訳文が表示されます。訳文や改行を調整し、文字が吹き出しに収まるか確認します。

![二つ目の吹き出しの訳文を編集中の画面](docs/images/readme-v312/ja/edit.png)

1. **結果を出力** を選ぶか、`Ctrl+E` を押します。
2. 対象ページとファイル形式を選びます。訳文を含める場合は **文字なしで出力** をオフにします。
3. **出力可能** と表示されたら、下部の **結果を出力** を押して保存先を選びます。

![ファイル形式と出力前の確認](docs/images/readme-v312/ja/export.png)

## 関連する操作

- [複数話、圧縮ファイル、PDF の読み込み](docs/guide/ja.md#import) · [自動保存](docs/guide/ja.md#autosave)
- [写植の調整](docs/guide/ja.md#edit) · [原文除去と手動補正](docs/guide/ja.md#erase) · [効果音の翻訳](docs/guide/ja.md#sfx)
- [機能別ガイド](docs/guide/ja.md) · [外部 AI アプリとの接続（MCP）](docs/mcp-user-guide.md)

翻訳が始まらない場合は「原文の読み取りと翻訳を確認」の結果とログイン状態を確認してください。[トラブルシューティング](docs/guide/ja.md#troubleshooting)で解決しない場合は、アプリのバージョン、OS、エンジン、再現手順を添えて[問題を報告](https://github.com/ucx0204/CarrotMangaTranslator/issues)してください。API キーや非公開の原稿は添付しないでください。

---

[サンプルと画面の出典](docs/images/readme-v312/README.md) · [開発への参加](CONTRIBUTING.md) · [コード署名](CODE_SIGNING_POLICY.md) · [GPL-3.0-only](LICENSE) · [第三者の権利表示](THIRD_PARTY_NOTICES.md) · [フォントのライセンス](third_party/fonts/README.md)
