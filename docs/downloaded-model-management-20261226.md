# 설정에서 다운로드한 모델 관리하기

2026년 12월 26일

## 사용 흐름

**설정 → AI 모델 → 다운로드한 모델**에서 용량이 큰 파일부터 확인한다. 번역 본체와 이미지 입력용 mmproj, 가속용 MTP·DFlash를 별도 항목으로 표시한다. OCR, 원문 제거, 자동 폰트 맞춤도 같은 목록에 나온다. 이름·용도·경로를 검색하거나 이전 버전, 삭제 가능 여부와 용도로 좁힐 수 있다.

- Ideogram 4.6의 **Q4(12GB) / Q4(8GB)**는 한 파일을 함께 쓰고 **Q8(16GB)**는 별도 파일로 관리한다. 검색창에 **8GB**를 입력하면 두 Q4 버전이 한 줄에 표시된다. 오른쪽 숫자는 파일 용량이다.
- 행을 펼치면 경로와 보호 사유를 볼 수 있다. 설정에서 고른 모델은 관련 설정 메뉴가 표시된다. **폴더에서 보기**는 현재 파일을 다시 확인한 뒤 운영체제의 파일 관리자를 연다.
- **모두 선택**은 화면에 표시된 삭제 가능한 파일에만 적용된다. 다른 필터에서 고른 파일은 유지하고, 가려진 선택 수를 별도로 표시한다. **선택 해제**는 전체 선택을 지운다.
- **선택 삭제**를 누르면 용도·이름·경로·예상 확보량을 보여 준다. 처음에는 **취소**에 초점이 간다. **영구 삭제**를 눌러야 확인 작업이 시작된다. 검증 중 중단하면 선택한 모든 파일이 남는다. 삭제 단계에 들어가면 중단할 수 없다.
- 파일 삭제는 즉시 반영된다. 설정 편집을 취소해도 지운 파일은 돌아오지 않는다. 현재 선택 표시는 저장된 설정을 기준으로 한다. 보호된 선택을 바꾸려면 해당 설정에서 다른 모델을 고르고 저장한 뒤 관리 메뉴를 다시 연다.
- 모델을 지운 뒤 다시 필요하면 해당 기능을 쓰거나 모델 확인을 실행할 때 앱이 현재 배포본을 받는다. 이전 배포본은 다시 받지 못할 수 있다. 앱을 재시작하거나 관리 화면을 여는 것만으로 모델을 받지 않는다.

## 용량과 보호 범위

모델 파일의 논리적 바이트 수를 더한다. 같은 볼륨의 동일한 파일 ID를 한 번만 세고 하드링크와 공유 캐시는 보호한다. 압축·희소 파일·파일 시스템 할당 단위에 따라 실제 디스크 확보량이 다를 수 있다. 설정 파일, 다운로드 기록, 런타임, 폰트 원본, 도구와 임시 파일은 합계에 넣지 않는다. 경로 확인에 실패하면 해당 위치를 제외하고 알린다.

| 영역             | 기준과 처리                                                                                                                                                                                                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 번역·인터넷 조사 | `buildBaseTranslationOptions`와 실제 `buildTavilyAnalysisSettings`로 선택을 판정한다. 별도의 Tavily 키와 Gemma 설정이 있으면 조사용 모델까지 보호한다. 31B QAT의 MTP는 CUDA 12와 RTX 50 기본 구성에서 사용한다. ROCm·Vulkan·Metal과 저메모리 구성은 실행 옵션에 따라 판단한다. |
| Hugging Face     | `hf-model-download-tasks.cjs`의 현재 고정 목록과 `simple-page-cache-paths.cjs`의 경로 계산을 재사용한다. 앱의 `hub/mgt`와 구형 `snapshots/mgt-managed` 후보만 삭제할 수 있다. 일반 snapshot과 blob, llama.cpp 캐시, 사용자가 지정한 GGUF는 보호한다.                           |
| OCR              | `runtime-integrity-manifest.json`에서 Hayai Supernova와 v2의 파일 지문을 읽는다. 두 버전 모두 공유 캐시로 보호한다. Windows ROCm의 짧은 경로, 일반 OCR 경로, Hunyuan과 구형 PaddleOCR 가중치를 조사한다. 앱 기본 위치 밖의 Paddle 캐시는 보호한다.                             |
| 원문 제거        | Qwen Image 본체와 텍스트·이미지 인코더, VAE, ControlNet, 결과 확인 모델과 FLUX·LaMa·AOT의 가중치를 구분한다. 삭제할 파일이 있으면 유휴 원문 제거 엔진을 먼저 정리한다.                                                                                                         |
| 폰트·페이지 분석 | Active21과 글리프 판독기 등 구형 고정 자산은 파일 단위로 확인한다. 필수 자산, 배포 지문이 없는 파일과 개발용 설치본은 보호한다.                                                                                                                                                |

## 삭제 절차와 재시작

1. 신뢰된 설정 IPC에서 네이티브 경로와 저장된 설정을 읽는다. 렌더러는 경로를 삭제 인수로 넘길 수 없다. 확인 값과 중복 없는 식별자 1~256개가 필요하다. 각 식별자는 프로세스 안에서만 유효하며 경로, 볼륨·파일 ID, 크기, 변동 시각, 보호 상태, 검증 기록에 연결한다.
2. 모델 실행 리소스의 배타적 쓰기 권한과 설정 변경 큐를 확보한다. 활성 작업이 있으면 삭제를 거절한다. 앱 관리 다운로드와 `.part`도 확인한다. 각 경로의 상위 디렉터리와 파일을 검사하고 정션·심볼릭 링크를 따라가며 지우지 않는다.
3. 일반 목록 조회는 파일 전체를 읽지 않는다. 삭제를 확정하면 등록된 SHA-256과 선택 파일의 전체 내용을 스트리밍으로 대조한다. 검증이 모두 끝난 뒤 목록을 다시 만들고, 파일을 지우기 직전에 한 번 더 확인한다. 디렉터리를 재귀 삭제하지 않는다. 구조·크기·지문이 맞는 `.mgt-sha256.json`과 `.mgtmeta.json`만 원본과 함께 지운다. 실패 및 부분 성공은 항목별로 표시한다.
4. 별도 데이터 루트를 쓰는 설치본은 `.mgt-model-removals`에 삭제 승인 경로의 해시로 빈 파일을 남긴다. 기존 `실행 파일 폴더/data`에서 누락 파일을 다시 복사하는 시작 절차가 해당 모델과 검증 기록만 건너뛴다. 이전 설치의 원본과 보관함은 그대로 유지한다. 이 기록은 사용자가 다시 해당 모델을 받을 때 참조하지 않는다.

## 이전 버전 근거

현재 모델 변경 시 런타임 고정 목록을 먼저 갱신한다. 아래 호환 항목은 기존 파일 식별에만 사용한다.

- Gemma DFlash IQ4_XS는 `a8fbd7e77` 직전의 `hf-model-download-tasks.cjs`에 고정되어 있다. 기존 12B mmproj는 BF16 대소문자 차이로 생긴 경로도 표시한다.
- `b5d63fc90`의 `simple-page-defaults.cjs`에서 구형 Paddle 3종의 앱 배포 경로와 이름을 확인했다. [PaddleOCR-VL 1.5](https://huggingface.co/PaddlePaddle/PaddleOCR-VL-1.5/blob/c58f4eb0888f3eef2be7a5e9b093476b27f4af51/model.safetensors), [PP-OCRv5 서버 감지](https://huggingface.co/PaddlePaddle/PP-OCRv5_server_det/blob/ca867c897ecbca8873081573a802ad70d499cb94/inference.pdiparams), [PP-OCRv5 서버 인식](https://huggingface.co/PaddlePaddle/PP-OCRv5_server_rec/blob/b26c3587fda8da3c8ec0ce357214b4d661ff1558/inference.pdiparams)의 고정 리비전별 LFS SHA-256을 대조했다. PaddleOCR-VL 1.6 지문은 `fdb020528`의 같은 런타임 파일에서 확인한다.
- Active21의 구형 ranker 지문은 `fontMatchingRuntimeAssets.ts`의 배포 이력을 기준으로 한다. 앱 소유와 지문을 확인할 수 없는 파일은 삭제를 허용하지 않는다.

## 재현과 확인 범위

```powershell
& ./node_modules/.bin/vitest.cmd run tests/downloadedModels.test.ts tests/settingsModalSafety.test.tsx tests/settingsIpc.test.ts tests/ipcContracts.test.ts tests/i18nCatalogs.test.ts tests/i18nKeyUsage.test.ts tests/i18nDynamicKeyUsage.test.ts
npm run typecheck
npm run typecheck:electron
npm run typecheck:js
npm run arch:deps
npm run arch:budget
npm run check:css-structure
npm run check:maintainability
npm run check:duplicates
```

Windows에서 임시 모델과 모의 네트워크로 실제 파일 검증, 선택 삭제, 취소, 파일 교체, 정션·하드링크, 부분 실패, 기존 설치 이관과 재다운로드를 확인했다. 개발용 실물 캐시는 읽기 전용으로만 조회했다. 프로덕션 설정 컴포넌트와 스타일에 예시 데이터를 연결해 격리 Chromium에서 한국어·영어·일본어·중국어 간체 및 번체 화면을 확인했다. ROCm·Vulkan·Metal 확인은 설정값과 경로 계산 테스트이며 각 장치의 추론 성능을 측정하지 않았다.
