# 폰트 자동 맞춤 프로덕션 인계서

> 2026-12-06 일반 번역 R31의 공용 모델을 GitHub에 선게시했다. Windows x64와 Apple Silicon의 배포 빌드는 각 플랫폼의 실행 환경을 포함하고 첫 화에 필요한 모델은 같은 ZIP에서 받는다. [배포 계약과 검증 기록](font-editorial-print-20261203.md#r31-공용-모델-배포)

> 2026-12-05 같은 작품의 새 연속 두 화를 먼저 한글로 식자하고 공개판과 R31로 처리했다. 대사 249곳의 최초 서체·굵기는 공개판 146곳, R31 66곳이 맞았다. R31에서 다르게 저장한 대사 183곳을 전부 실제 크기로 다시 조판해 읽었을 때 142곳은 가까웠고 12곳은 차이가 컸다. 독백·내레이션·정보 표기는 R31이 더 많이 재현했다. 두 화 합계 처리 시간은 9분 27초에서 1분 22초였다. [화별 일관성과 본문 전체 육안 비교](font-editorial-print-20261203.md#아이돌-만화-연속-두-화의-대사와-서체-일관성)

> 2026-12-05 이 PC의 일반 Windows 앱은 R31이다. 일반 번역 폰트 맞춤은 CPU에서 실행하는 세 모델의 스레드 수를 기기별로 측정해 선택한다. 일반 앱에서 이 Ryzen의 선택은 8·16·16이었다. CPU 전용 경로로 같은 14쪽을 처리한 시간은 논리 CPU 32개를 허용하면 50.98초, 4개만 허용하면 103.24초였다. 61곳의 저장 결과가 일치했다. 바탕화면·시작 메뉴·휴대용 바로가기와 기존 보관함 연결을 검증했다. [R31 실행 파일·기기별 정책·측정](font-editorial-print-20261203.md#일반-windows-앱-r31의-기기별-cpu-설정)

> 2026-12-05 R24의 기본 Windows 개발 실행 자산과 로컬 실행본 421개 파일이 일치한다. 논리 CPU 4개, 전용 VRAM 0으로 앱의 화 단위 경로를 검증했다. 9쪽 63곳은 첫 실행 145.26초, 재실행 4.47초였다. 다른 14쪽 61곳은 폰트 작업 전체에 메모리 4GiB 상한을 걸고 첫 실행 139.36초, 재실행 4.36초였으며 최대 커밋은 2.75GiB였다. 두 작품의 서체·굵기는 GPU 가속 일반 앱의 저장 결과와 모두 같았다. 자동 릴리스 빌드에서 R24 자산을 확보하는 단계와 macOS 번들·실기 검증은 남아 있다. [실행 사양과 배포 상태](font-editorial-print-20261203.md#r24-폰트-맞춤의-windows-실행-사양과-배포-상태)

> 2026-12-05 R24에서 기존 보관함에 연결한 바탕화면·시작 메뉴·휴대용 바로가기 세 곳을 검증했다. 20작품 407쪽에서 R23과 같은 2,799개를 저장했다. 공개판은 합계 51분 38초, R24는 18분 44초였다. 실행 순서를 바꿔 같은 네 화를 처리한 시간은 R23 203.87초, R24 204.14초였다. 다른 교육 만화 여섯 편에서 표 제목의 정확 일치가 1/6→5/6곳으로 늘었다. 새로 식자한 세로쓰기 연속 두 화에서는 대사 20/91, 독백 4/39, 정보·설명 5/11곳이 일치했다. [R24 실행 경로와 검증](font-editorial-print-20261203.md#일반-windows-앱-r24)
>
> 20작품의 최초 식자와 대사 877/2,003, 독백 290/375, 내레이션 174/185, 내용 표기 45/60곳의 서체·굵기가 일치했다. 실제 조판을 읽었을 때 본문 전체 2,625곳 중 2,297곳이 정확히 맞거나 가까웠고, 44곳은 차이가 컸다. 별도로 식자한 교육 만화 두 편에서 R24는 대사 250/318, 내용 설명 20/141곳이 맞았다. [본문 전체의 시각 비교](font-editorial-print-20261203.md#20작품-본문-전체에서-실제로-보이는-서체-차이)

> 2026-12-05 원문 가나·한자의 내부 여백과 실제 한글 조판을 비교한 후보는 학습에서 제외한 열 작품의 정확 일치가 675→679/1,279곳이었다. 다른 두 작품의 연속 네 화 130쪽에서 대사 정확 일치가 321→317/582곳으로 줄어 실사용판은 R24를 유지했다. 이 네 화에서 R24가 원문의 서체·굵기 유지 또는 변경을 재현한 곳은 화 안 45/47쌍, 화 사이 40/45쌍이었다. [후보를 보류한 근거와 대사 오답 분석](font-editorial-print-20261203.md#대사의-글자-안쪽-여백을-이용한-서체-비교)

> 2026-12-05 이전 일반 Windows 앱 R15는 같은 작품의 앞 화에서 독립적으로 식별한 활자가 다음 화에서도 확인되면 이전 식자를 참조한다. 두 작품의 4화에서 대사 정확 일치가 143→213/254, 독백이 20→75/92였다. 다른 작품 51쪽에서는 앞 화의 근거가 없어 저장값 313곳이 모두 보존됐다. 기존 20작품 407쪽에서도 R13과 같은 2,799개를 저장했다. 폰트 맞춤 합계는 R15 14분 33초, 공개판 51분 38초였다. [실행 경로와 화별 검증](font-editorial-print-20261203.md#r15에서-같은-작품의-앞-화를-읽은-순서에-따른-결과)

> 2026-12-05 R13 시험 당시 일반 Windows 앱으로 20작품 407쪽을 다시 처리했다. 20화 각각 공개판보다 빨랐고 합계는 51분 38초에서 14분 12초로 줄었다. 글상자 2,799개의 서체·굵기는 R12b와 같았다. 실제 조판을 비교한 대사 92곳에서 정확 39, 가까움 22, 차이가 눈에 띔 30, 크게 다름 1이었다. [20작품 속도와 용도별 판독](font-editorial-print-20261203.md#r13으로-다시-처리한-20작품의-대사와-화별-속도)

> 2026-12-05 R13 당시 일반 앱 바로가기 세 곳으로 해당 판본을 실행했다. 중복된 원문 글자 이미지 계산을 줄였다. 네 화 122쪽에서 R12b와 같은 서체·굵기 911개를 저장했고 합산 시간은 318.17초에서 302.82초로 줄었다. [현재 실행 파일과 화별 속도](font-editorial-print-20261203.md#현재-windows-앱-r13의-화-단위-처리-시간)

> 2026-12-05 Windows R12b에서 20작품 407쪽을 다시 처리했다. 채점한 2,679곳 중 계열 일치 1,577곳, 서체·굵기 일치 1,403곳이었다. 저장값 2,799개가 모두 R10b와 같았다. 공개판 51분 38초, R12b 18분 1초였고 20화 모두 더 빨랐다. [20작품 재실행](font-editorial-print-20261203.md#r12b로-다시-처리한-20작품-407쪽)

> 2026-12-05 같은 두 작품의 다음 4화 60쪽에서 본문 357곳의 서체·굵기 일치는 공개판 1곳, R11과 R12b 각각 167곳이었다. 대사 143/254, 독백 20/92, 나레이션 3/3, 내용 표기 1/8이었다. 페이지를 넘길 때 원문의 서체 변화를 15/16쌍 재현했다. 두 화 합산 처리 시간은 공개판 655.28초, R12b 142.26초였다. [4화의 독립 식자와 실제 한글 판독](font-editorial-print-20261203.md#두-작품의-4화에서-확인한-대사독백설명)

> 2026-12-05 R12b 당시 바탕화면·시작 메뉴·휴대용 바로가기에서 해당 판본을 검증했다. 두 작품의 3화 62쪽에서 일반 번역의 본문 451곳을 채점해 공개판 3곳, R11 207곳, R12b 332곳의 서체·굵기가 직접 식자한 기준과 일치했다. 역할별로 다시 읽은 실제 한글 출력에서 정확하거나 가까웠던 경우는 대사 26/32, 속마음 12/20, 나레이션 15/16, 내용 표기 9/28, 손글씨 설명 0/8이었다. 두 화의 처리 시간은 공개판 811.50초, R11 163.11초, R12b 208.06초였다. [원문 활자 견본과 역할별 판독](font-editorial-print-20261203.md#원문-활자-견본을-쓰는-r12b의-실제-일반-번역)

> 2026-12-05 앞선 자료와 작품이 겹치지 않는 두 작품의 연속 네 화 134쪽을 먼저 한글로 식자했다. R10b의 본문 1,038곳은 계열 819곳, 굵기까지 376곳이 기준과 일치했다. 별도 100곳을 육안으로 읽었을 때 대사 31/40, 속마음 22/24, 나레이션 19/19, 내용 표기 7/14, 손글씨 설명 1/3이 정확하거나 가까웠다. 원래 WebP를 사용한 공개판에서는 디코딩 실패가 있었다. [실제 실행, 원문 일관성, 한글 육안 판독](font-editorial-print-20261203.md#일반-번역의-실제-출력)

> 2026-12-05 R10b로 20작품 407쪽을 다시 처리했다. 400쪽의 글상자 2,679곳에서 서체·굵기 정확 일치는 공개판 710곳, R10b 1,403곳이었다. 20화 모두 공개판보다 빨랐고, 페이지 경계 36쌍에서 원문 서체의 유지·변화를 재현한 경우는 공개판 35쌍, R10b 33쌍이었다. 별도 130쪽 시험의 두 작품은 과거 자료에 다른 제목과 ID로 등록된 작품의 다른 회차로 확인했다. [20작품의 실제 앱 비교와 식자 재판독](font-editorial-print-20261203.md#windows-r10b의-20작품-407쪽-검증)

> 2026-12-05 R10b 당시 기존 보관함을 사용하는 바로가기 세 곳에서 해당 판본을 검증했다. 일반 번역에서 한 화의 서체를 정한 뒤 일부 발성 대사의 크기를 보정한다. 직접 먼저 식자한 네 화 130쪽의 대사 582곳에서 서체·굵기 정확 일치 324곳, 육안상 가까움 176곳이었다. 공개판 1,110.99초, 로컬판 283.52초였다. [현재 실행 파일과 용도별 검증](font-editorial-print-20261203.md#주변-활자보다-큰-발성-대사)

> 2026-12-05 일본어 본문을 페이지 경계 전후 여섯 문구씩 이어서 읽은 24구간에서, 원문의 서체 유지·변화를 판독할 수 있었던 103번 중 공개판 81번, 로컬 R9b 93번을 재현했다. R9b는 대사끼리 이어지는 경우 54/62번, 페이지 경계에서 19/21번이었다. [연속 본문 검증과 남은 오류](font-editorial-print-20261203.md#페이지를-넘기며-읽는-본문의-서체-변화)

> 2026-12-04 추가 검증에서 두 작품의 다른 회차인 연속 4화 130쪽을 직접 식자한 뒤 공개판과 로컬 R9b를 실행했다. 대사·내레이션·내용 표기·손글씨 설명의 정확 일치는 109→452/807곳, 대사의 정확 일치 또는 육안상 가까움은 499/582곳이었다. 같은 화의 서체 관계는 42/43쌍, 인접 화는 38/43쌍을 재현했다. [용도별 오답과 실제 처리 시간](font-editorial-print-20261203.md#두-작품의-다른-회차-130쪽에서-본-대사와-설명문)

> 2026-12-04 이 PC의 일반 앱 바로가기를 R9b에 연결했다. 같은 4화 114쪽에서 자동 폰트·크기 맞춤을 켰을 때 공개판은 29분 43초, 로컬판은 첫 실행 6분 10초, 재실행 4분 14초였다. 앞 화에 견본이 추가된 뒤에도 897곳 모두 기존 R6와 같은 서체·굵기를 저장했다. [화별 실측과 실행 파일](font-editorial-print-20261203.md#같은-화의-재실행과-앞-화의-수정-반영)

> 2026-12-04 로컬 Windows R6를 일반 앱 바로가기에 연결했다. 정식 설치판 3.9.3과 같은 4화 114쪽의 폰트 맞춤을 비교해 19분 23초에서 6분 3초로 줄었으며, R5가 저장했던 897개 서체·굵기를 모두 재현했다. [실행 파일과 비교 기록](font-editorial-print-20261203.md#windows-일반-앱에서-검증한-v9)

> 2026-12-04 로컬 Windows R5는 같은 작품에서 먼저 식자한 앞 화의 서체 선택을 일반 번역에 반영한다. 서로 다른 두 작품 4화 114쪽에서 직접 고정한 기준본과 일반 대사의 서체·굵기가 691/873곳 일치했다. 기존 로컬판은 같은 원고에서 569/873곳을 맞혔다. [실행 파일과 화별 결과](font-editorial-print-20261203.md#windows-일반-앱에서-검증한-v9)

> 2026-12-04 로컬 Windows 일반 앱과 기본 개발 실행에 V9 화 단위 서체 맞춤을 연결했다. 실제 실행본으로 20작품 407페이지를 열고 저장된 2,799개 서체·굵기가 개발판과 일치하는지 확인했다. 먼저 식자한 기준본과 정확히 맞은 일반 대사는 1,403/2,679개다. 실행 파일 위치와 속도 측정은 [Windows 일반 앱 검증 기록](font-editorial-print-20261203.md#windows-일반-앱에서-검증한-v9)에 있다. 기존 공개판의 C23은 아래 인계를 따른다.

> 2026-12-04 일반 번역의 V9 개발 비교판은 화 안에서 서로 다른 원문 서체에 서로 다른 한글 서체·굵기를 배정한다.
> 20작품에서 직접 식자한 개발 견본과 기존 8화 입력 재생 결과를 [화 단위 한글 서체 대응](font-editorial-print-20261203.md#v9-개발-비교판의-화-단위-한글-서체-대응)에 기록했다.

> 2026-12-03 개발 앱의 일반 번역 비교판에 FontDNA와 Qwen 시각 인코더를 결합한 CPU 모델을 연결했다.
> 새 작품 원문과 직접 만든 한글 기준본, 실제 화 단위 적용, AMD CPU 측정 및 남은 오답은
> [일본어 만화 서체와 한글 서체의 작품 간 재현 실험](font-editorial-print-20261203.md)에 기록했다.

> 2026-12-02 일반 번역용 CPU 모델을 개발 앱에 연결했다. 24작품의 직접 선정 기준표와 기존 앱 비교는
> [일본어 원문에 어울리는 한글 서체를 고르는 CPU 모델](font-editorial-cpu-20261202.md)에 기록했다.

> 2026-10-07 기본 앱의 작은 글자 회귀, CPU 글자 verifier와 NVIDIA GPU batch 검증은
> [C23 CPU/GPU 및 글자 크기 후속 기록](font-chapter-c23-cpu-performance.md#2026-10-07-기본-앱-경로-재검증)을 먼저 읽는다.

> 2026-09-09 C23 CPU 실행 최적화와 결과 보존 검증은
> [C23 CPU 실행 최적화](font-chapter-c23-cpu-performance.md)를 본다.

> 최신 상태: 사용자 승인 C23의 로컬 앱 통합 완료. `font-chapter-c23-handoff.md`를 본다.
> 이후 비교의 B는 변경 직전 승인 앱이며, 아래 v2.5.0 설명은 당시 비교의 역사적 기록이다.

> 2026-09-07 사용자 승인 C18의 실제 화 단위 로컬 앱 통합과 미사용 화 검증은
> [C18 앱 통합 인계서](font-chapter-c18-handoff.md)를 먼저 읽는다.
> 작업은 기본 워크트리 master이며 B는 정확히 v2.5.0이다. 공개 installer 릴리스와는 구별한다.

> 2026-09-06 신라문화체의 제한적인 강한 명조 강조 보정은
> [C15 제품 인계](font-shilla-texture-c15-handoff.md)와
> [20작품 194페이지 최종 비교](font-shilla-c15-final-20-work-results.md)를 먼저 본다.
> 전체 화 군집 S18은 승격하지 않았으며, 최종 비교의 경계·가독성 반례도 함께 남겼다.

> 2026-09-06 기본 한글 폰트 교체와 실제 proxy 후보 확장은
> [폰트 풀 교체 인계서](font-palette-refresh-20260906.md)를 먼저 본다.
> R33 출력 ID는 보존하고 설치/렌더 후보를 분리한다. 화 단위 S6 연구의 제품 통합과는 별개다.

> 2026-09-06 강한 고딕의 일반체/명조 오선택을 줄이는 추가 제품 경로는
> [C10 고딕 강조 보정 인계서](font-expression-heavy-sans-handoff.md)를 먼저 본다.
> R33/proxy 외부 자산은 그대로이며, 작은 원문 유형 분류기에서 검증된 고딕 대응만 추가한다.
> C9의 명조→경찰감성체 교체는 사용자 판정과 새 화 시각 검증에서 과해 기각했다.

> 2026-08-31 글자 크기 자동 맞춤 v3 조사·구현 결과는
> `docs/font-matching-v3-source-size-handoff.md`를 이어서 본다. v3는 전역 최소 px를
> 넣지 않고 OCR 줄 geometry 손실과 per-line 측정을 교정한다.

최종 갱신: 2026-08-22 KST
현재 제품 기준: `R33 page-common + meaning-free cross-script proxy v2`
모델 버전: `manga-font-v9-r33-e049fc74c3ba`

현재 배포 상태:

- 기존 공용 대형 자산용 GitHub prerelease `font-matching-runtime-v2`: 유지
- 새 R33/proxy 자산 prerelease `font-matching-runtime-r33-proxy-20260822-r1`: 게시·재다운로드 검증 완료
- 폰트 모델·trust 파일 installer 완전 제외 및 data-root cache 다운로드 연결: 완료
- 새 프로덕션 번들 strict validate와 앱 loader/build 검증: 완료
- 외부화 보정 소스: 구현·전체 검사·Windows thin 패키징 검증 완료
- 앱 버전 릴리스/installer 게시: 사용자의 별도 지시 전까지 보류

이 문서는 현재 앱에 반영된 폰트 자동 맞춤의 정확한 상태, 출시 근거,
알려진 한계, 시행착오, 재현 명령, 정리 내역과 v3 작업 순서를 한곳에 모은다.
다음 세션은 오래된 계획서보다 이 문서를 먼저 읽는다.

## 0A. 2026-08-22 말풍선 굵기 보정

앱의 meaning-free cross-script proxy는 폰트 계열 선택과 굵기 선택을 분리했다.
기존 생성/검색 모델이 원문 픽셀에서 폰트 계열을 고르는 경로는 유지하고, 같은 계열의
여러 face 중 200/300/400/700/800 굵기는 원문 canonical support ink mass에서 예측한
한국어 ink mass에 가장 가까운 face를 고른다. 따라서 `말풍선이면 regular` 같은 역할
규칙이나 사용자 기본 서식 fallback이 아니며, 원문부터 굵은 목소리는 굵게 유지한다.

보정기는 일본어/한국어 glyph pair를 가진 development 23 faces, 11 families에서 ridge
linear fit했다. 계수는 intercept `-0.011051259957176431`, slope
`1.2340423405015548`, ridge `0.001`이다. 학습에 쓰지 않은 Nanum Gothic 4 faces의
mean absolute ink-mass error는 `0.0052464437170545546`이었다. 기존 neural proxy를
재훈련해 전체 raster를 억지로 얇게 만드는 실험은 실제 선택 face가 바뀌지 않아
채택하지 않았다.

개발 원본 runtime: `src/main/runtime/font-matching-crossscript-proxy/`

배포 시 이 디렉터리는 installer에 포함하지 않는다. 아래 5파일은
`font-matching-runtime-r33-proxy-20260822-r1` prerelease에서 data-root cache로
다운로드한다.

| 파일                 |      bytes | SHA-256                                                            |
| -------------------- | ---------: | ------------------------------------------------------------------ |
| ownership marker     |        924 | `e1df5fa7230b0290456cc0a3e46d4c399074ea72bba751807f69b43b58e36fd4` |
| candidate glyph bank |  9,068,544 | `54bd3ab75717e3ee4cf27c7443e1ed06a320f1cbdcd1ebd7afdb80c55cf644d9` |
| glyph decoder        | 14,236,244 | `cbd4c66fc1b9f6a907567703c086ad7c5fa1279c53ed6f45b2fece399a4351c6` |
| runtime manifest     |     14,306 | `3572cc0f95396250eeacb0c9ba441ff1acebf5c5e84e085b36e86076ab8bc929` |
| style encoder        |  6,111,803 | `79a76a2fe0e89e05511b47d3f3a975027906c309820a2469bd51321d47dead3f` |

실제 만화 4페이지(02/07/09/12)를 원본/R33/보정 proxy 3열 패널로 직접 확인했다.
두 목소리의 선택 굵기는 페이지 순서로 `800/400`, `400/400`, `800/400`,
`700/400`이었다. 02의 얇은 목소리는 기존 800에서 400으로 내려가고 굵은 원문
목소리는 800을 유지했다. QA 경로는 앱과 같은 family-first/weight-second 선택을
사용한다. 산출물은
`artifacts/manga-font-crossscript-proxy-page-qa-ink-cal-4p-r1`에 보존했다.
CPU 8 logical threads의 decoder two-voice warm median은 약 `659.1 ms`다.

## 0. 2026-08-21 R33 제품 전환

현재 기본 runtime은 다음이다.

`artifacts/font-matching-runtime-active21-v9-r33-page-common-user-v3-release-v2`

R33은 기존 r3h의 body/variant 출력 위에 페이지 공통 후보 prior와 로컬 family router를
추가한다. 페이지 합의는 임의의 기본 서식 폰트를 고르는 경로가 아니며, 각 행의 픽셀
후보 top-3가 실제로 지지하는 폰트만 선택할 수 있다. 일반 대사인데 짧아서 로컬 family가
장식체로 흔들린 행은 semantic role confidence가 충분할 때 페이지 body 합의에 참여한다.
SFX/강조는 별도 variant 경로를 유지하고, 자동 적용은 사용자가 정한 외곽선 굵기를
덮어쓰지 않는다.

핵심 파일:

| 파일                  |   bytes | SHA-256                                                            |
| --------------------- | ------: | ------------------------------------------------------------------ |
| ownership marker      |     755 | `3477b25beed9a2518fe024a5b6b8d766c3593f7aefe58a3e65cdc3ac71a0cd2b` |
| runtime contract      |  23,401 | `f1ec598247f86904072c0615ec38f7efe4eab3950268206cae5fa9e9ffc5f52a` |
| selection calibration |  19,146 | `aaaaa938d5fbed6070115b2d206c6cc4a35517b3b11061fb0a4d11383caa5660` |
| ranker                | 647,571 | `e049fc74c3baeeee9aba179412a3b20387304b749936c167ecc753afcc78f4aa` |

release acceptance SHA는
`80be96c4314db4d89e4bc86ea6221ae2c5eae4b54226b64701e95fd1659c0140`이다.
캐시된 실제 만화 content page 5장(02/07/09/12/17)의 old/new 렌더를 단계적으로
검토했고, 4장 개선·1장 동일·0장 악화였다. 이는 새 Gemma/인페인팅 실행이나 독립
holdout/human-gold 평가가 아니다. 그 한계와 `automatic_visual_judgment=true`가 contract에
그대로 봉인되어 있다. 실제 ORT-Web WASM 1-thread ranker median은 batch1 약 1.093배,
batch16 약 1.224배로 사용자가 허용한 2배 이내였다.

## 1. 이전 r3h manual-v2 제품 기준

기존 production v1 대신 r3h dual-branch ranker를 기본 runtime으로 연결했다.
후보는 한국어 폰트 21종이며, 픽셀 역할 예측에 따라 body/variant 점수 branch를
고른 뒤 Single Day 안전 마스크, selection calibration, 기존 페이지 일관성 정책을
거쳐 자동 적용한다.

제품 runtime:

`artifacts/font-matching-runtime-active21-v8-r3h-manual-v2-release-v1`

핵심 파일과 SHA-256:

| 파일                  |       bytes | SHA-256                                                            |
| --------------------- | ----------: | ------------------------------------------------------------------ |
| ownership marker      |         755 | `fc0e48ac7c02dac8b4da3a4a448fb579a34dbca42bb73ec3df5a248a25d2e55f` |
| runtime contract      |      21,941 | `11b430ac8782c2060d42592c3da133284ccbd90580c6991f3659c1f8e505b56a` |
| catalog               |      19,942 | `59f7ed49e2ca75d537a3dd4d91aff6d89175c885c45ca8f06b0b0f754ac45676` |
| selection calibration |      19,160 | `501c39cd12019e4334336c486a0b8a87699ea6a5e8845232af5537e0929dc3fb` |
| ranker                |     351,127 | `dfa42ae17f340768cae30f2219973eae1ff62a4c3c1544496502621e6e710c78` |
| prototype bank        |   1,720,320 | `cb4479cd7a48f052698235fd427c7fd90a91fb4ec47e74316bd574b1ffd7bcd3` |
| encoder               | 487,357,925 | `8b9db6bbe272510cedc0f5ce37ce0d1d7f90c146b7c42dd07ca14c26eff4a985` |

release acceptance record SHA는
`c2418e72d42d85be87a67973e7bd4af8b3df46c5b16a2d717280496bfec0a7fd`이다.
이 acceptance는 일반적인 gate 우회가 아니다. exact model, exact fresh work-disjoint
Gemma run, exact 수동 전수 감사에만 허용되는 고정 스키마다. strict calibration
gate가 실패했다는 사실도 contract에 그대로 남긴다.

## 2. 앱 통합과 배포 구조

공용 대형 자산용 GitHub prerelease:

`https://github.com/ucx0204/CarrotMangaTranslator/releases/tag/font-matching-runtime-v2`

- tag: `font-matching-runtime-v2`
- target commit: `e27f8509ef1b58f54a84694f9ff2a81ed56454f7`
- draft false / prerelease true
- 위 표의 7개 파일을 개별 asset으로 게시했다. marker의 GitHub asset 이름만
  `default.font-matching-runtime-artifact-owned.json`이다.
- 게시 후 별도의 새 디렉터리에 7개를 전부 다시 다운로드하여 asset count/name/bytes와
  SHA-256을 대조했다.
- 앱 빌드 후 기존 v1 cache가 전혀 없는 새 data root에서 실제
  `ensureFontMatchingRuntimeAssets`를 호출했다. catalog/prototype/encoder를 위 v2 URL에서
  내려받았고 bundle loader가 `qaOnly=false`, `releaseAccepted=true`,
  `failedCalibrationQualityAccepted=true`, model version exact match로 로드했다.
- 이것은 runtime 자산 선게시이며 앱 버전 릴리스는 아직 하지 않았다. 앱 릴리스는
  사용자의 별도 지시를 기다린다.

R33/proxy 자산 전용 GitHub prerelease:

`https://github.com/ucx0204/CarrotMangaTranslator/releases/tag/font-matching-runtime-r33-proxy-20260822-r1`

- tag: `font-matching-runtime-r33-proxy-20260822-r1`
- target commit: `a12d6a7404e68118a6eeb2ae6a19c8a1eec14173`
- draft false / prerelease true
- R33 marker/contract/calibration/ranker 4파일과 cross-script proxy 5파일을 개별
  asset으로 게시했다. 별도 release manifest까지 포함한 서버 asset 수는 10개다.
- 게시 후 새 빈 디렉터리에 전부 다시 다운로드하여 이름, byte size, SHA-256을
  업로드 전 staging과 대조했다.
- 새 빈 data root와 빈 runtime directory에서 앱의 실제 downloader를 실행했다.
  공용 v2의 3파일과 새 prerelease의 9파일을 모두 원격으로 받은 뒤 R33 bundle
  loader와 proxy ONNX loader가 strict 검증에 성공했다.
- 새 앱 installer에는 `font-matching`과 `font-matching-crossscript-proxy`
  디렉터리가 모두 없어야 하며 packaged-runtime 검증기가 이를 fail-closed로 검사한다.
- 로컬 `npm run dist:win` 결과는 291파일, unpacked 824.2 MiB였고 installer는
  365,737,807 bytes였다. 두 font runtime 디렉터리는 모두 없었으며 `app.asar`
  내부 모델 파일명 검색도 0건이었다. 이 로컬 installer는 게시하지 않았다.

주요 제품 파일:

- `src/main/pipeline/fontMatchingRuntimePaths.ts`: 새 cache version을 기본값으로 사용한다.
- `src/main/pipeline/fontMatchingRuntimeAssets.ts`: R33 4파일은 새 prerelease,
  byte-identical 대형 3파일은 기존 v1 cache 또는 immutable v2 prerelease에서 받아
  data-root cache에 완성한다. installer 원본 파일에는 의존하지 않는다.
- `src/main/pipeline/fontMatchingCrossScriptProxyAssets.ts`: proxy 5파일을 새
  prerelease에서 byte size/SHA-256 검증 다운로드한다.
- `src/main/pipeline/fontMatchingRuntimeReleaseAcceptance.ts`: legacy v1 acceptance와
  exact manual-v2 acceptance를 fail-closed로 검증한다.
- `src/main/pipeline/fontMatchingRuntimeArtifactBundleLoader.ts`: releaseAccepted와
  failed-calibration manual acceptance를 model load에 전달한다.
- `src/main/pipeline/fontMatchingRuntimeArtifactStatus.ts`: production bundle은 유효한
  release acceptance 없이는 ready가 될 수 없다. QA-only는 명시적 opt-in에서만 된다.
- `src/main/pipeline/fontMatchingPagePixelInference.ts`: QA-only 또는 exact manual-v2
  acceptance에 한해서만 failed calibration record를 실행에 사용할 수 있다.
- `src/main/pipeline/fontMatchingPixelCandidateEligibility.ts`: Single Day eligibility.
- `scripts/prepare-runtime.cjs`: 빌드 staging에서도 release acceptance를 강제한다.
- `electron-builder.config.cjs`: `font-matching`과
  `font-matching-crossscript-proxy` 디렉터리 전체를 installer에서 제외한다.
- `src/main/runtime/font-matching/`: 개발·검증용 staging 원본이다. 설치파일에는
  이 디렉터리의 소형 파일도 포함하지 않는다.
- `scripts/dev-build-cache.cjs`: `src/main/runtime/font-matching/`은 TypeScript
  산출물이 아니라 runtime-assets 단계가 소유하므로 Electron 컴파일 캐시 입력/필수
  `out/main` 산출물에서 제외한다. 이 경계가 없으면 `npm run dev`가
  `out/main/runtime/font-matching/.font-matching-runtime-artifact-owned.json` 누락으로
  컴파일 직후 실패한다.

이 구조는 새 cache directory를 사용하므로 v1 cache를 손상하지 않는다. shared file이
정확한 bytes/SHA이면 migration하고, 다르면 v2 tag에서 다시 받는다. marker, contract,
calibration, ranker와 proxy는 새 R33/proxy tag에서 받는다. 새 설치의 원격 권위는
두 immutable prerelease의 코드 고정 URL/bytes/SHA이며, cache migration은 동일 바이트의
대역폭 절약 최적화일 뿐이다.

## 3. 실제 출시 근거

### 3.1 모델/holdout 근거

r3h adapter:

`artifacts/manga-font-student-v81-role-family-adapter-production-r3h`

- checkpoint SHA: `ff580ef87c949d9b5cc8f4552490015cb621814d6cd5c122018def415792f3de`
- best epoch: 24
- r3 전체 val 9,033행: acceptable 0.680284, preferred 0.596444,
  family accuracy 0.979298
- visual 1,047행: acceptable 0.673352, preferred 0.598854,
  family accuracy 0.993314
- Single Day body false top1: 0
- Single Day eligible top1: 58/9,033 = 0.6421%
- 최대 단일 후보 점유율: 0.5053

이 평가는 checkpoint-selection용 work-disjoint validation이지 독립 release gold가 아니다.
그 권위 제한은 report에 봉인되어 있다:

`artifacts/manga-font-student-v81-role-family-evaluation-production-r3h-v1`

### 3.2 새 작품·새 페이지 Gemma 40p

기존 모델/QA의 작품을 통째로 제외한 v11-r2를 새로 만들었다. 10개 작품,
40개 서로 다른 화, 작품당 최대 5페이지다. master-v3의 24개 작품과 work overlap 0,
기존 QA/검수 page ID/path/SHA overlap 0이다. v10 reserved holdout은 열지 않았다.

fresh full run:

`artifacts/library-full-pipeline-font-qa-v11-r2/runs/baseline40/r3h-v11-work-disjoint-fresh-gemma-v1/full-gemma-20260811-r1`

- run report SHA: `61570016f17039e982c05afb066c92bf649a5ac837d3e8254b847b96bb2d11cb`
- 40/40 completed, cache off, Gemma ja→ko 40/40
- 375 blocks, model apply 337, fallback 38
- Single Day 4, 전부 emphasis 계열, body 0
- outline 337/337 정상, scale 1, 최소 대비 약 17.14

수동 원본해상도 전수 감사:

`artifacts/library-full-pipeline-font-qa-v11-r2/manual-visual-audits/r3h-v11-work-disjoint-fresh-gemma-v1-full-gemma-20260811-r1/root-original-detail-r1/manual-visual-review.json`

- file SHA: `a92a751168d0cbde436371c30e1dcfe613194b80d3eff9787df6b2375f3364eb`
- content SHA: `39e45f037d15dd42f3aa74ee987a0e272d308c13115036f182fc1a6f0dfe1157`
- GOOD 10 / ACCEPTABLE 15 / BAD 5 / N/A 10
- 실제 내용이 있는 30페이지 중 usable 25 = 83.33%
- outline loss 0, Single Day body misuse 0
- authority는 evaluation-only이며 human gold/training/calibration/pseudo/release label 권한은 없다.

사용자가 이 수준을 v2로 앱에 반영하라고 명시적으로 승인했기 때문에 exact evidence에
한정된 manual-v2 acceptance를 만들었다. calibration의 다음 실패는 숨기지 않는다.

- global accepted 31: acceptable 22/31 = 0.709677,
  preferred 13/31 = 0.419355, precision target 0.88 미달
- predicted-variant accepted 30: acceptable 22/30 = 0.733333,
  preferred 13/30 = 0.433333, precision target 0.88 미달

### 3.3 제품 스모크

preflight:

`artifacts/library-full-pipeline-font-qa-v11-r2/runs/baseline40/r3h-v2-production/preflight-20260812-r1`

- QA 허용 플래그 없이 `state=ready`
- `automaticMutationAllowed=true`
- `modelLoaded=true`
- model version exact match

fresh 1-page full-pipeline smoke:

`artifacts/library-full-pipeline-font-qa-v11-r2/runs/baseline40/r3h-v2-production/smoke1-fresh-20260812-r1`

- report SHA: `d02f9a5af26e5844bfc87f591eb26ff38668ab8d3766818cad17635e2d8af848`
- Gemma → OCR → Flux inpainting → live font inference → render completed
- 11 blocks, verified pixel inference 11, font decisions 11, applied 9
- runtime ready/automatic mutation true, page-relative experimental flag false

## 4. 현재 모델의 실제 약점

현재 가장 큰 문제는 Single Day 남발이나 outline 손실이 아니다. 두 문제는 현재 gate로
잘 억제됐다. 문제는 body/variant 역할 일반화와 페이지 내 일관성이다.

- v11 applied 337 중 dialogue 64, emphasis_dialogue 273으로 variant 비중이 매우 높다.
- 일반 본문이 너무 굵거나 개성체가 되고, 반대로 진짜 강조가 얇아지는 케이스가 있다.
- 한 페이지에서 동일 대화군이 서로 다른 서체로 갈라지는 케이스가 있다.
- r3 validation의 family accuracy 99%와 fresh page domain의 체감 사이에 큰 domain shift가 있다.
- 33행 calibration은 차원 수와 role/font 분포에 비해 너무 작고, threshold가 miss를 잘
  분리하지 못한다.

v2는 “자동으로 쓸 수 있는 실용 수준”이지 최종 품질이 아니다. 수동 lock과 fallback은
계속 존중하고, v3가 확실히 이길 때까지 v2 runtime을 비교 기준으로 고정한다.

## 5. 해본 것과 폐기 이유

다음 실험을 반복하지 않는다.

1. **r4/r5/r7 high-value label을 동일 가중치로 재학습**
   - 새 라벨 train-fit은 올랐지만 r3/visual/fresh 진단이 하락했다.
   - 181, 358, 697, 1,347 label은 모두 training-only이고 human gold가 아니다.
   - 누적 최신 데이터는 보존하되 그대로 강하게 fine-tune하지 않는다.
2. **r4a25 interpolation**
   - offline visual/145 blind에서 소폭 좋아졌지만 40p에서 일관된 승자가 아니었다.
   - runtime/ONNX 대용량 복제본은 정리했고 작은 adapter/evidence는 남겼다.
3. **r7a35**
   - offline metric은 소폭 개선됐으나 독립 40p 비교에서 improved 4, regressed 6으로 HOLD.
   - 특히 굵은 강조→얇음, fragment Single Day 회귀가 있었다.
4. **page-relative role reroute v1/v2**
   - 역할 라벨 일부는 정정했지만 실제 selected font/rendered page 개선이 없거나
     p35/p38처럼 role 정정 뒤 폰트가 나빠졌다. production 기본값은 false다.
5. **고정 body override classifier**
   - train work-LOGO에서는 precision 1.0처럼 보였지만 sealed non-val33 9,000에서
     override 27건이 전부 false positive, visual 2건도 전부 false positive였다.
   - rejection artifact:
     `artifacts/experiments/manga-font-r3h-high-precision-body-override-rejection-20260811-r2`
6. **v6-r2/hybrid와 큰 score blend**
   - r3 holdout과 Single Day 안전성에서 크게 회귀했다.
7. **v7 score 15% blend**
   - r3/visual은 소폭 개선했지만 val33과 충돌해 출시하지 않았다.
8. **token-attention residual v8.2**
   - bounded raw candidate가 gate는 통과했으나 alpha sweep에서 r3h base를 이기지 못했다.
9. **33행에 66차원 안팎 calibration**
   - 과적합/불안정하며 strict precision/preferred gate를 못 넘었다.

## 6. 데이터 권위와 절대 지켜야 할 경계

최신 누적 training-only overlay:

`artifacts/manga-font-student-v8-role-family-dataset-r10-high-value-agent-001-1600-training-only-r3-base-r1/role-family-dataset.npz`

- SHA: `e6fcff9926dbde49e9be2b032666535d07b0ca1cbcb4b1549e74b62d42df1a14`
- direct visual labels 1,347 / blind rows 1,600
- `human_gold=false`
- `review_authority=codex_agent_direct_visual_supervision`
- training-only true; calibration/evaluation/release authority false
- r3 val 9,033행은 byte-identical, validation modified 0
- val33/blind-cal/blind-eval/master val/test/adapter-validation/QA page overlap 0

v3에서 이 1,347행을 label authority 이상으로 과장하지 않는다. v11 40p 수동 감사도
evaluation-only라 학습 라벨로 바꾸면 안 된다. v10 reserved holdout은 계속 미개봉으로
유지한다. 이미 모델/정책을 보고 사용한 v11은 다음 모델 선택용 locked test가 아니다.
v3 모델을 고정한 뒤 또 다른 whole-work-disjoint fresh cohort를 만든다.

대규모 재현 cache 중 특히 다음은 삭제하지 않는다.

- `artifacts/manga-font-master-v3-siglip2-hidden-cache-v1`
- `artifacts/manga-font-student-v8-role-family-dataset-r3-body-holdout`
- 위 r10 overlay NPZ
- r3h adapter/evaluation/evaluation-only runtime/corrected graph/base
- v11-r2 selection, run, visual review
- 최종 production v2 runtime

## 7. v3 우선순위

### P0. 역할 supervision을 다시 만든다

가장 먼저 whole-work-disjoint한 body/variant 직접 라벨을 최소 10개 이상 작품에서 만든다.
말풍선, 내레이션, 일반 대사, 실제 강조, shout, sign/title, SFX를 균형화한다. 모델이 만든
`fontRole`, source category, v11 결과를 gold로 쓰지 않는다. crop과 페이지 문맥을 직접
보고, 작품 단위 fold를 사용한다.

필수 gate:

- heldout override가 0이면 neutral pass
- 1건 이상이면 heldout precision ≥ 0.90
- family accuracy 비하락
- acceptable/preferred 비하락
- Single Day body false = 0
- 각 work fold를 별도로 보고하고 macro 지표를 사용

### P1. calibration fit과 locked eval을 분리한다

현재 33행 대신 10개 이상 작품, 최소 200개 고품질 preferred 중심 calibration-fit을
만든다. role/font 균형과 work-LOGO를 유지한다. 별도의 unseen locked evaluation을
같은 시점에 분리하고 calibration 선택에 읽지 않는다. selector는 raw top3 안의 작은
rerank부터 시작하고 candidate one-hot 과적합을 경계한다.

### P2. sample-conditioned ranker는 보수적으로

다음 후보는 frozen r3h를 base로 두고 작은 bounded residual 또는 mixture-of-experts를
학습한다. train-only label을 한 번에 강하게 넣지 말고 staged curriculum/low LR/early
stop을 사용한다. selection은 non-val33 work-disjoint + visual holdout + family/Single Day
gate로만 하고, val33은 승자 고정 후 진단으로만 연다.

### P3. 페이지 일관성은 font selection과 분리해 검증

OCR geometry, visual cluster, bbox 근접성만 사용하되, ordinary cluster의 anchor가 모든
행 raw top3 안에 있을 때만 공유한다. 기존 baseline selected font를 정확히 snapshot하여
no-op/revert 시 byte-identical 복원한다. 역할 accuracy 개선만으로 승격하지 말고 실제
font change block과 rendered page를 독립 육안 비교한다.

### P4. 새 release gate

모델/selector/calibration을 모두 고정한 뒤 새 40페이지를 다음 조건으로 만든다.

- master와 whole-work disjoint
- 모든 이전 QA/라벨 page ID/path/SHA disjoint
- 10개 이상 작품, 40개 서로 다른 화
- fresh Gemma, cache off
- 기존 v2와 blind A/B
- 구조 오류 0, outline loss 0, Single Day body 0
- 내용 페이지 usable rate는 현재 v2의 83.33%를 최소 기준으로 사용
- 회귀 페이지가 있으면 anchor와 원인을 문서화하고 무리하게 승격하지 않는다.

## 8. 재현과 검증 명령

production release 재생성:

```powershell
python scripts/promote_manga_font_r3h_manual_v2_release.py promote `
  --source-runtime artifacts/manga-font-student-v81-role-family-runtime-evaluation-only-production-r3h-v1 `
  --manual-review artifacts/library-full-pipeline-font-qa-v11-r2/manual-visual-audits/r3h-v11-work-disjoint-fresh-gemma-v1-full-gemma-20260811-r1/root-original-detail-r1/manual-visual-review.json `
  --output-dir artifacts/font-matching-runtime-active21-v8-r3h-manual-v2-release-v1
```

검증:

```powershell
python scripts/promote_manga_font_r3h_manual_v2_release.py validate `
  --output-dir artifacts/font-matching-runtime-active21-v8-r3h-manual-v2-release-v1
node scripts/prepare-runtime.cjs
npm run typecheck
npm run typecheck:js
npm run arch:deps
npx vitest run tests/prepareRuntime.test.ts tests/fontMatchingRuntimeAssets.test.ts `
  tests/fontMatchingRuntimeArtifactStatus.test.ts tests/fontMatchingPagePixelInference.test.ts `
  tests/mangaFontV7RuntimeArtifact.test.ts tests/devBuildCache.test.ts tests/installerConfig.test.ts
npm run build
```

개발 실행 캐시 회귀 검증:

```powershell
npx vitest run tests/devBuildCache.test.ts tests/prepareRuntime.test.ts
npm run typecheck:js
npm run dev
```

2026-08-12에 실제 `npm run dev` 첫 실행은 runtime-assets/Electron compile을 다시
빌드한 뒤 Vite ready, Electron 시작, renderer 연결까지 통과했다. 두 번째 실행은 두
build cache 모두 `skip (input and output content are unchanged)`로 재사용하면서 같은
기동 지점까지 통과했고, Electron 종료 뒤 Vite와 repository dev lock도 정상 정리됐다.
`font-matching` marker의 권위 있는 staging 위치는
`out/app-runtime/font-matching/`이며 `out/main/runtime/font-matching/`가 아니다.

production preflight는 `--allow-qa-only-runtime` 없이 실행해야 한다.

```powershell
node scripts/run-library-full-pipeline-qa.cjs run `
  --output artifacts/library-full-pipeline-font-qa-v11-r2 `
  --cohort baseline40 `
  --candidate-id r3h-v2-production `
  --runtime-dir artifacts/font-matching-runtime-active21-v8-r3h-manual-v2-release-v1 `
  --run-id preflight-v2-production `
  --preflight
```

## 9. 2026-08-12 cleanup 기록

20개 경로, 총 7.311 GiB를 Windows 휴지통으로 옮겼다. 영구 삭제가 아니므로 필요하면
복구할 수 있다. 범주는 stale/invalid graph, gate에서 폐기된 후보의 대용량 runtime
복제본, 중단된 QA run이다.

삭제 경로:

- `artifacts/library-full-pipeline-font-qa-v11` (runner manifestPath가 빠진 invalid v1; v11-r2가 대체)
- `artifacts/library-full-pipeline-font-qa-v9/runs/baseline40/r3h-eval-v1/replay-20260811-r1`
- `artifacts/library-full-pipeline-font-qa-v9/runs/baseline40/r3h-eval-v1/replay-20260811-r2`
- `artifacts/library-full-pipeline-font-qa-v9/runs/baseline40/r3h-eval-v1/run-20260811-r1`
- `artifacts/manga-font-student-v81-role-family-onnx-production-r3h-v1`
- `artifacts/manga-font-student-v81-role-family-runtime-base-production-r3h-v1`
- `artifacts/manga-font-student-v81-role-family-onnx-production-r3k-v1-provenance`
- `artifacts/manga-font-student-v81-role-family-runtime-base-production-r3k-v1-provenance`
- `artifacts/manga-font-student-v81-role-family-onnx-r3d-v1`
- `artifacts/manga-font-student-v81-role-family-onnx-r3g-parent-v1`
- `artifacts/manga-font-student-v81-role-family-onnx-interpolated-r3h-r4h-a25-v1`
- `artifacts/manga-font-student-v81-role-family-runtime-base-interpolated-r3h-r4h-a25-v2`
- `artifacts/manga-font-student-v81-role-family-runtime-evaluation-only-interpolated-r3h-r4h-a25-v1`
- `artifacts/font-matching-runtime-active21-v8-r4a25-overlay-base-v1`
- `artifacts/manga-font-student-v81-role-family-onnx-interpolated-r3h-r5h-a50-v1`
- `artifacts/manga-font-student-v8-role-family-graph-r2c`
- `artifacts/experiments/manga-font-v2-r7-interpolated-r3h-full-restart-a35-onnx-20260811-r1`
- `artifacts/experiments/manga-font-v2-r7-interpolated-r3h-full-restart-a35-runtime-base-20260811-r1`
- `artifacts/experiments/manga-font-v2-r7-interpolated-r3h-full-restart-a35-runtime-evaluation-only-20260811-r1`
- `artifacts/experiments/manga-font-v2-r2-distill-r7a35-a03-onnx-20260811-r1`

작은 adapter, rejection report, metric/evaluation report는 학습 이력과 v3 반례로 남겼다.
중간 dataset r4-r9도 일부 스크립트의 재현 기본값이 남아 있어 이번 정리에서는 보존했다.

## 10. 다음 세션 시작 체크리스트

1. 이 문서와 `git status --short`를 먼저 읽는다.
2. final v2 runtime `validate`와 production preflight를 재실행한다.
3. 현재 작업트리의 untracked 학습/평가 scripts를 실수로 버리지 않는다.
4. v11/v10 결과를 training label이나 model-selection test로 재사용하지 않는다.
5. v3 첫 작업은 새 work-disjoint role supervision과 calibration/eval 분리다.
6. 모든 후보는 r3h/v2와 동일 페이지 blind A/B까지 통과한 뒤에만 app default를 바꾼다.

## 11. 2026-08-27 production inference scheduling and GPU backend

The chapter pipeline now completes every OCR/model request and validates its
translation payload before running the expensive typography stage. It then
disposes the shared translation endpoint, waits for that disposal to finish,
and only afterwards processes automatic font matching and source font-size
estimation for the prepared pages in canonical order. This prevents the 487 MB
font encoder from competing with llama for the deliberately narrow 8/16/24 GB
VRAM budgets. A cloned rolling work context is updated between model requests
with a no-I/O projection of each prepared page; the authoritative work context
and library callbacks are still updated only after the final page is built and
approved.

On Windows, the native `onnxruntime-node@1.27.0` DirectML execution provider is
the default for the encoder and ranker. DirectML runs after llama has exited and
supports DirectX 12 adapters from NVIDIA, AMD, and Intel. If native session
creation fails, the worker falls back to the sealed `onnxruntime-web` WASM
runtime instead of disabling font matching. Non-Windows builds retain WASM by
default. `MANGA_TRANSLATOR_FONT_MATCHING_BACKEND=wasm|dml|webgpu` is a diagnostic
override; `dml` is accepted only on Windows. The WASM fallback uses at most half
the logical processors with an eight-thread cap and can be overridden from 1
through 8 with `MANGA_TRANSLATOR_FONT_MATCHING_THREADS`.

Measured on the RTX 4090 / Ryzen 9 7950X workstation with the completed chapter
run `5179d3f9-9a67-4b9f-8f20-bd2c0727f58f`:

| Scope / backend                             |                       Result |
| ------------------------------------------- | ---------------------------: |
| Representative 7-block page, WASM 1 thread  |                     40.573 s |
| Representative page, WASM 2 / 4 / 8 threads |   22.422 / 12.755 / 11.053 s |
| Representative page, native WebGPU          |                      9.673 s |
| Representative page, DirectML cold          |                6.515-7.316 s |
| Same DirectML session, repeated page        |         3.752 s then 2.959 s |
| DirectML board-memory delta                 | 638 MiB (3,170 to 3,808 MiB) |
| 25 pages / 192 blocks, DirectML             |                     97.192 s |
| Same chapter, WASM 8 threads                |                    178.120 s |

The 25-page DirectML and WASM runs produced the same SHA-256 over all 192
selected top fonts and visual roles:
`c7c802073bee3f98ec17ad0fed304cb22e16d156618984f8658a0af2ca11c394`.
On the representative page, candidate ordering, treatment, score route, role,
and selected font were also identical. Backend floating-point scores differed
by at most `4.2525e-6`, so raw serialized inference hashes are intentionally not
used as a cross-provider equality contract.

The scheduling regression is covered in `tests/wholePagePipeline.test.ts`: all
translation requests must precede endpoint disposal, and endpoint disposal must
precede the first font inference call. Backend/thread routing is covered in
`tests/fontMatchingWasmThreads.test.ts`; concurrent font matching and source
font-size estimation remains covered in `tests/pageTypographyStages.test.ts`.
