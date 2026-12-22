# 예제 원고와 화면 촬영 기록

2026년 12월 22일 · Windows x64 · 로컬 `master`의 `6a383638` 기준

## 파혼의 대가

[말풍선이 비어 있는 원화](manuscript.png)에 대사 네 개와 마지막 설명 한 개를 넣었다. 시종은 파혼 통보에 당황하지만 영애는 옥새가 찍혔는지만 확인한다. 왕궁을 위약금으로 받은 다음 날, 왕자가 월세를 들고 찾아온다.

원화는 Codex 내장 이미지 생성 도구로 제작했다. 각 언어의 대사는 미리 작성하고 `PageArtwork`로 식자했다. 일본어판은 영어 원고를, 나머지 네 언어판은 일본어 원고를 사용했다. 같은 페이지에서 가로쓰기와 세로쓰기, 글꼴, 줄바꿈을 비교할 수 있다. 자동 OCR·기계 번역·원문 제거 모델의 성능을 측정한 결과는 아니다.

## 화면별 원본 PNG

| 화면             | 크기        | 한국어                | English               | 日本語                | 简体中文                        | 繁體中文                        |
| ---------------- | ----------- | --------------------- | --------------------- | --------------------- | ------------------------------- | ------------------------------- |
| 첫 화면          | 1280 × 800  | [ko](ko/start.png)    | [en](en/start.png)    | [ja](ja/start.png)    | [zh-Hans](zh-Hans/start.png)    | [zh-Hant](zh-Hant/start.png)    |
| 번역 엔진과 언어 | 1152 × 864  | [ko](ko/settings.png) | [en](en/settings.png) | [ja](ja/settings.png) | [zh-Hans](zh-Hans/settings.png) | [zh-Hant](zh-Hant/settings.png) |
| OCR 및 모델 확인 | 1152 × 864  | [ko](ko/test.png)     | [en](en/test.png)     | [ja](ja/test.png)     | [zh-Hans](zh-Hans/test.png)     | [zh-Hant](zh-Hant/test.png)     |
| 새 원본 추가     | 1000 × 760  | [ko](ko/import.png)   | [en](en/import.png)   | [ja](ja/import.png)   | [zh-Hans](zh-Hans/import.png)   | [zh-Hant](zh-Hant/import.png)   |
| 보관함에 추가    | 1240 × 870  | [ko](ko/preview.png)  | [en](en/preview.png)  | [ja](ja/preview.png)  | [zh-Hans](zh-Hans/preview.png)  | [zh-Hant](zh-Hant/preview.png)  |
| 번역 전 원고     | 1360 × 936  | [ko](ko/source.png)   | [en](en/source.png)   | [ja](ja/source.png)   | [zh-Hans](zh-Hans/source.png)   | [zh-Hant](zh-Hant/source.png)   |
| 전체 처리 프리셋 | 1320 × 840  | [ko](ko/workflow.png) | [en](en/workflow.png) | [ja](ja/workflow.png) | [zh-Hans](zh-Hans/workflow.png) | [zh-Hant](zh-Hant/workflow.png) |
| 대사 편집        | 1440 × 1000 | [ko](ko/edit.png)     | [en](en/edit.png)     | [ja](ja/edit.png)     | [zh-Hans](zh-Hans/edit.png)     | [zh-Hant](zh-Hant/edit.png)     |
| 결과물 출력      | 1240 × 900  | [ko](ko/export.png)   | [en](en/export.png)   | [ja](ja/export.png)   | [zh-Hans](zh-Hans/export.png)   | [zh-Hant](zh-Hant/export.png)   |
| 식자본           | 1086 × 1448 | [ko](ko/sample.png)   | [en](en/sample.png)   | [ja](ja/sample.png)   | [zh-Hans](zh-Hans/sample.png)   | [zh-Hant](zh-Hant/sample.png)   |

## 촬영 및 확인

- 저장소의 `npm run qa:ui`가 제공하는 격리된 Chromium과 QA 브리지를 사용했다. 임시 엔트리에서 실제 `AppSessionView`와 설정, 가져오기, 페이지 작업, 출력 컴포넌트를 사용했다. 번들 글꼴은 같은 빌드의 폰트 파일을 불러왔다.
- 계정은 로그아웃 상태로 표시했다. 보관함의 작품·화·페이지, 번역문과 출력 전 확인 결과에는 예제 데이터를 넣었다. 실제 계정 연결, 서비스 호출, 사용자 보관함 접근은 하지 않았다.
- 브라우저 바깥 스크롤과 런타임 오류를 검사하고 캡처 파일을 열어 말풍선, 대사, 선택 표시와 실행 버튼을 확인했다. 한국어판은 별도로 1024 × 768, 편집 화면은 1160 × 768에서도 확인했다.
- QA 브리지의 언어와 앱 언어, 예제 원고를 각 판에 맞췄다. 기본 프리셋 이름 **전체 처리**는 한국어 이외의 화면에서도 앱이 표시한 그대로다.

## 장르 자료

[일본출판판매의 ほんのひきだし가 소개한 2026년 독자 선정작 20편](https://hon-hikidashi.jp/news/144162/)과 아래 공개 자료를 참고했다. 공표 시점, 전자책 포함 여부, 원작 소설과 만화의 합산 범위가 서로 달라 판매 순위로 환산하지 않았다.

| 참고 작품                                                 | 공개 자료                                                                                                             |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 乙女ゲームの破滅フラグしかない悪役令嬢に転生してしまった… | [작품 및 등장인물 소개](https://www.ichijinsha.co.jp/zerosum/title/otomegame/)                                        |
| 悪役令嬢は隣国の王太子に溺愛される                        | [KADOKAWA의 시리즈 누계 560만 부 발표](https://prtimes.jp/main/html/rd/p/000017234.000007006.html)                    |
| 悪役令嬢の中の人                                          | [공식 사이트의 시리즈 누계 400만 부 안내](https://nakanohito-pr.com/)                                                 |
| ループ7回目の悪役令嬢                                     | [오버랩의 종이책·전자책 누계 200만 부 발표](https://blog.over-lap.co.jp/rupunana5_juhan250626/)                       |
| 悪役令嬢ですが、幸せになってみせますわ！                  | [이치진샤의 앤솔러지 누계 150만 부 안내](https://data.ichijinsha.co.jp/detail/75803926)                               |
| 悪役令嬢レベル99                                          | [KADOKAWA의 시리즈 누계 100만 부 발표](https://group.kadokawa.co.jp/information/promotional_topics/article-9603.html) |

예제에서는 파혼이라는 익숙한 사건을 사용하고, 반전의 단서를 봉인에 두었다. 부채를 든 영애의 클로즈업 다음에 인물을 작게 그린 마지막 컷을 배치해 왕자와 영애의 처지가 뒤바뀐 순간을 보여 준다.
