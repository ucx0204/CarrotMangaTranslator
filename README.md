# 당근망가번역기

**한국어** · [English](README.en.md) · [日本語](README.ja.md) · [简体中文](README.zh-Hans.md) · [繁體中文](README.zh-Hant.md)

만화 이미지에서 대사를 읽고 번역해 원래 말풍선에 배치하는 데스크톱 앱입니다. 번역문과 글자 위치를 직접 수정한 뒤 이미지나 PSD로 저장할 수 있습니다.

**[Windows 10·11용 설치 파일 (.exe)](https://github.com/ucx0204/CarrotMangaTranslator/releases/download/v3.12.2/CarrotMangaTranslator-Setup-v3.12.2.exe)** · **[Apple Silicon Mac용 설치 파일 (.dmg)](https://github.com/ucx0204/CarrotMangaTranslator/releases/download/v3.12.2/CarrotMangaTranslator-3.12.2-macOS-arm64.dmg)** · [v3.12.2 변경 사항](docs/release-notes/v3.12.2.md)

|                                              일본어 원고                                              |                                                     한국어 번역                                                      |
| :---------------------------------------------------------------------------------------------------: | :------------------------------------------------------------------------------------------------------------------: |
| ![파혼 통보를 받고 왕실 인장을 확인하는 영애, 일본어 세로쓰기](docs/images/readme-v312/ja/sample.png) | ![위약금으로 왕궁을 받은 영애에게 왕세자가 월세를 내는 장면, 한국어 가로쓰기](docs/images/readme-v312/ko/sample.png) |

[일본어 예제 원고 열기](docs/images/readme-v312/ja/sample.png) · [완성 이미지 열기](docs/images/readme-v312/ko/sample.png)

같은 그림에 준비한 대사를 앱에서 배치한 예시입니다. 자동 번역 결과는 선택한 모델에 따라 달라집니다.

## 1. 설치하고 번역 설정하기

Windows에서는 설치 파일을 실행합니다. macOS 14 이상에서는 DMG를 열어 앱을 **응용 프로그램** 폴더로 옮깁니다. Intel Mac은 지원하지 않습니다. [설치 파일과 서명 정보](https://github.com/ucx0204/CarrotMangaTranslator/releases/tag/v3.12.2)

1. [첫 화면](docs/images/readme-v312/ko/start.png)에서 **설정 열기 → 번역**을 선택합니다.
2. **원문 언어**는 **자동**, **번역 언어**는 **한국어**로 둡니다.
3. 번역 엔진을 하나 선택합니다. 아래 화면처럼 **Codex**를 사용한다면 **ChatGPT로 로그인**을 누릅니다. 설정을 변경한 경우 **저장**합니다.
4. **설정 → 확인 · 업데이트 → [원문 읽기·번역 확인](docs/images/readme-v312/ko/test.png)**을 실행합니다. OCR은 그림 속 글자를 읽는 기능입니다. 처음에는 필요한 파일을 내려받으므로 인터넷 연결과 저장 공간이 필요합니다.

![번역 설정에서 엔진과 언어를 선택하고 ChatGPT로 로그인하는 위치](docs/images/readme-v312/ko/settings.png)

<details>
<summary>번역 엔진 선택 기준</summary>

| 사용 환경                                                | 선택할 엔진                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------ |
| 원고를 PC에서 처리하려는 경우                            | **Gemma 로컬**. 모델을 내려받고 하드웨어에 맞는 설정을 선택합니다. |
| Codex 또는 Claude Code를 이용할 수 있는 계정이 있는 경우 | **Codex** 또는 **Claude Code**를 선택하고 로그인합니다.            |
| 외부 번역 서비스의 API 키가 있는 경우                    | **API**에서 제공자 주소, 모델, 키를 설정합니다.                    |

외부 서비스를 사용하면 원고 이미지나 대사가 해당 서비스로 전송될 수 있습니다. [엔진별 설정](docs/guide/ko.md#번역-엔진과-언어) · [개인정보 처리 안내](docs/privacy-policy.md)

</details>

## 2. 원고 한 장 가져오기

1. 위 [일본어 예제 원고](docs/images/readme-v312/ja/sample.png)를 열어 PNG 파일로 저장하거나 가지고 있는 이미지 한 장을 준비합니다.
2. **새 원본 추가 → [이미지 열기](docs/images/readme-v312/ko/import.png)**에서 파일을 선택합니다.
3. **새 작품 만들기**에서 작품 제목과 화 제목을 확인합니다. 여기서는 마지막에 직접 출력하므로 **결과물 폴더에 자동 저장**을 끄고 **보관함에 추가**를 누릅니다.

![보관함에 추가할 작품과 화의 제목, 자동 저장 설정](docs/images/readme-v312/ko/preview.png)

## 3. 한 페이지 번역하기

1. [원고 화면](docs/images/readme-v312/ko/source.png) 오른쪽 위에서 **일반 번역**을 누릅니다. 단축키는 `T`입니다.
2. **페이지 작업** 창에서 대상 페이지 한 장을 선택하고 **프리셋 → 전체 처리**를 고릅니다. 기존 화면이 열리면 오른쪽 위 **새 버전**을 선택합니다.
3. 오른쪽 실행 순서에 **번역**과 **원문 제거**가 체크됐는지 확인하고 **작업 시작**을 누릅니다.

![전체 처리 프리셋을 선택한 페이지 작업 창과 오른쪽 아래 작업 시작 버튼](docs/images/readme-v312/ko/workflow.png)

## 4. 대사 수정하고 저장하기

원고의 말풍선을 선택하면 오른쪽 **현재 페이지 블록**에 원문과 번역문이 표시됩니다. **번역** 칸에서 문장과 줄바꿈을 수정하고 말풍선 안에 글자가 들어오는지 확인합니다.

![두 번째 말풍선의 번역문을 편집하는 화면](docs/images/readme-v312/ko/edit.png)

1. 오른쪽 위 **결과물 출력**을 누르거나 `Ctrl+E`를 사용합니다.
2. 출력할 페이지와 파일 형식을 선택합니다. 번역문까지 저장하려면 **글자 없이 출력**은 꺼 둡니다.
3. **출력 가능**을 확인하고 창 아래의 **결과물 출력**을 누른 뒤 저장할 폴더를 선택합니다.

![파일 형식, 글자 없이 출력 옵션, 출력 가능 상태와 결과물 출력 버튼](docs/images/readme-v312/ko/export.png)

## 다음 작업

- [여러 화와 압축파일·PDF 가져오기](docs/guide/ko.md#원고-가져오기와-보관함) · [결과물 자동 저장](docs/guide/ko.md#결과물-자동-저장)
- [글꼴과 말풍선 편집](docs/guide/ko.md#대사와-식자-편집) · [원문 제거와 보정](docs/guide/ko.md#원문-제거와-수동-보정) · [효과음 번역](docs/guide/ko.md#효과음-번역)
- [채팅으로 번역](docs/guide/ko.md#채팅으로-번역) · [외부 AI 앱 연결(MCP)](docs/mcp-user-guide.md) · [전체 기능 안내](docs/guide/ko.md)

번역이 시작되지 않으면 **원문 읽기·번역 확인** 결과와 번역 엔진의 로그인 상태를 확인합니다. [문제 해결](docs/guide/ko.md#문제-해결)로 해결되지 않으면 [이슈](https://github.com/ucx0204/CarrotMangaTranslator/issues)에 앱 버전, 운영체제, 사용한 엔진과 재현 순서를 적어 주세요. API 키와 비공개 원고는 첨부하지 마세요.

---

[예제와 화면 출처](docs/images/readme-v312/README.md) · [기여 안내](CONTRIBUTING.md) · [서명 정책](CODE_SIGNING_POLICY.md) · [GPL-3.0-only](LICENSE) · [서드파티 고지](THIRD_PARTY_NOTICES.md) · [폰트 라이선스](third_party/fonts/README.md)
