# 당근의 Hayai OCR v2.7 Supernova 전환 검증

2026년 12월 26일 기준. 당근 3.12.2의 `d2f6b291`과 작업 중인 앱의 문자 인식을 비교했다.
기본 Hayai 경로에서 v2.7을 사용한다. 구판과 신판 모두 당근 검출기가 정한 영역을 읽는다.
검출·그룹화·읽기 순서·효과음 검토 여부·번역 모델은 이 비교에서 고정했다.

## 실행 경로와 설치

- [실행 경계](hayai-ocr-runtime-boundary.md)의 `hayai` → `hayai-regions` → [hayai-bboxes.py](../src/main/runtime/hayai-bboxes.py)를 유지한다.
  단일 페이지, 일괄 명령, [재사용 작업자](../src/main/pipeline/hayaiRecognitionSession.ts),
  고정 영역과 [폰트 판독 풀](../src/main/runtime/font-chapter-c18/hayai-pool.py)이 이 어댑터를 쓴다.
  별도로 선택한 Paddle·Hunyuan이나 외부 OCR 명령은 전환 대상에서 제외한다.
- 다운로드 권위는 [runtime-integrity-manifest.json](../src/main/runtime/runtime-integrity-manifest.json)의 `hayai` 세 항목이다.
  [v2.7 Supernova](https://huggingface.co/JustANormalTinkerer/hayai-ocr-v2.7-supernova/tree/d57661b3e03e3b60f2814a1c039b31e06091f8b0)
  `d57661b3e03e3b60f2814a1c039b31e06091f8b0`에서 아래 두 파일만 받는다.
  [공식 모델 설명](https://huggingface.co/JustANormalTinkerer/hayai-ocr-v2.7-supernova)은 Apache-2.0 라이선스를 명시한다.

| 파일                |      바이트 | SHA-256                                                            |
| ------------------- | ----------: | ------------------------------------------------------------------ |
| `model.safetensors` | 633,564,960 | `3d8c1971cfb7d2e6d8070041389673ceefed5dc597c9cefbc13be54f837f53cf` |
| `tokenizer.json`    |   1,247,253 | `f8a0a909c628a684fe463094614e236a8b1d3609e7770f77e7beafaf1056bf13` |

기존 Python·PyTorch 잠금 파일을 그대로 쓴다. 최초 실행에 신판 파일 합계 634,812,213바이트가 필요하다.
[런타임 환경](../src/main/runtime/ocr/runtime-environment.cjs)이 지정하는 `HF_HUB_CACHE` 아래
`models--JustANormalTinkerer--hayai-ocr-v2.7-supernova/snapshots/<revision>/`에서 파일별로 찾는다.
일반 설치는 OCR 런타임의 `hf-cache/hub`를 쓰며 짧은 경로나 지정 캐시를 쓰는 설치는 환경 설정을 따른다.
실행 프로세스가 모델을 열기 전에 크기와 SHA-256을 확인한다.
기존 파일을 쓸 수 있으면 원격 파일 목록이 필요 없다. 앱을 재설치해 같은 캐시를 가리키면 그대로 재사용한다.
새 캐시나 일부 파일이 없는 캐시에서는 누락 파일을 내려받는다.

이전 버전 사용자가 신판 모델을 받을 수 없으면 [검증한 v2](https://huggingface.co/JustANormalTinkerer/hayai-ocr-v2/tree/53aed13296a9d39bd7c0c0bcba745010d8142b5b)
6개 파일 및 [SigLIP2](https://huggingface.co/google/siglip2-base-patch16-naflex/tree/b53b807d3a2d5e2b3911292f2d69e5341cdc064c)
5개 파일을 로컬에서만 찾아 같은 장치에서 읽는다. v2의 기존 모델 코드도 해시가 맞아야 한다.
구판 생성자의 버전 없는 설정 조회에는 검증한 SigLIP2 설정만 전달한다.
`HF_HUB_OFFLINE=1`인 빈 캐시에서는 실행할 수 없다.
무결성 불일치, 장치 오류, 추론 오류는 오류로 전달한다. 손상 파일은 검증에서 막히므로 온라인에서 새 캐시로 다시 받는다.
기존 파일을 덮어쓰거나 지우지 않는다. 양쪽 모델 모두 [다운로드 목록](../src/main/downloadedModels/hfInventory.ts)의 공유 캐시 보호 대상이다.

`ocr-bbox-hints.json`에 실제 모델 ID와 리비전을 남긴다.
[OCR 힌트 캐시](../src/main/pipeline/ocrHintsCacheConfiguration.ts)는 장치·언어 이외에 신판 리비전도 비교한다.
리비전 누락 및 v2 대체 실행 결과는 다음 신판 판독에 재사용하지 않는다.
오프라인에서 v2로만 작업할 때는 같은 페이지를 다시 읽는 비용이 생길 수 있다.
사용자가 이미 확정한 대사와 편집 결과는 이 캐시 변경으로 재작성하지 않는다.

## 로컬 추론과 호환성

[앱의 PyTorch 추론부](../src/main/runtime/ocr/hayai_supernova.py)는 고정한 SigLIP2 인코더, 깊이별 결합,
두 방향의 시각 문맥과 인과 디코더를 구현한다. 신판은 원격 Python·컴파일러·사용자 정의 커널·CUDA 그래프에 의존하지 않는다.
지난 [v2.5 시험](hayai-v25-comparison-20261020.md)에서는 그래프 경로의 장시간 안정성이 문제였다.
이번 모델의 가중치와 토크나이저는 [Koharu 0.128.0](https://github.com/koharu-rs/koharu/tree/fae88725d2a3c41158ceaacd39a99cac630690cf/crates/koharu-ml/src/hayai_ocr)이
받은 `b00317ed69fccee5f787187d913fcf8a96f37f65`의 두 파일과 바이트 단위로 일치했다.

- 기본 묶음은 8개이고 최대 128토큰을 탐욕 탐색한다. 신판은 원본 가로세로 비율과 크기에 따라
  128·192·256·384·512 패치 중 하나를 고른다. CUDA는 행렬 연산에 FP16을 쓰고 디코더 잔차와 RMS 정규화는 FP32로 계산한다.
  CPU·ROCm·XPU는 FP32와 자동 선택 상한 256을 쓴다. 큰 한 영역이 같은 묶음의 패딩과 연산량을 함께 늘리기 때문이다.
  폰트 판독 풀의 명시적 256패치·96토큰 설정을 우선한다.
- OOM은 원래 순서로 묶음을 반분해 재시도한다. 한 개에서도 실패하면 중지한다.
  위치 보간 캐시는 최대 24개이며 GPU에서 보간용 CPU 테이블이 가중치 파일 전체를 메모리에 붙잡지 않도록 복사한다.
  신판은 페이지마다 0세대 수집과 장치 캐시 반환을 수행하고 OOM 재시도 및 구판 경로는 전체 수집을 유지한다.
- 배포 시 [검증기](../scripts/verify-packaged-runtime.cjs)가 어댑터와 공용 매니페스트를 원본과 대조한다.
  `ocr/`의 Python 파일은 신판 모듈 한 개만 허용하며 32 KiB 상한·원본 바이트 대조·SHA-256 기록을 적용한다.
  기존 384개 파일 기준에 이 모듈만 별도 집계하고 전체 바이트 상한은 유지한다.

검토한 공식 리비전의 `configuration_hayai.py`, `modeling_hayai.py`, `processing_hayai.py`는 별도 디렉터리에서
파일별 해시를 대조하고 네트워크·GPU·컴파일·그래프를 끈 참조 시험에만 사용했다. 가중치 키가 모두 맞았다.
시드 20261226으로 각 변을 1~1,024에서 고른 3,000쌍의 자동 격자가 일치했다.
CPU FP32로 자동 상한을 두지 않은 구현은 공식 참조와 공개 25개 및 일본어 첫 64개에서 판독 문자열 89개가 일치했다.
최종 CPU의 256 상한이 이 결과에 미치는 차이는 아래의 CPU 표본에서 따로 다룬다.

## 일본어 고정 영역

[JMangaBench Read 이미지](https://huggingface.co/datasets/muscgab/JMangaBench_Read/tree/ff10b200fbb32b60a5faa34fef3bf65eef8b4fa5)와
[평가기](https://github.com/muscgab/JMangaBench_Read/tree/2b9162cf7ce398b829da0306b8c6d252d23f8061/eval)의 버전을 고정했다.
정답이 있는 같은 영역을 각 인식기에 넣었다. 당근은 실제 `recognize_batch_resilient`와 `normalize_text`를 호출했다.
RIN 1.2로 정규화한 영역 전체 일치율(EM)과 문자 편집 오차율(CER)을 백분율로 표시한다.
Paddle 열은 Koharu의 [PaddleOCR-VL 1.8](https://github.com/koharu-rs/koharu/blob/fae88725d2a3c41158ceaacd39a99cac630690cf/crates/koharu-pipeline/src/stages/recognize/paddle_ocr_vl.rs)이다.

| 대상                |  영역 | 당근 v2 EM | Koharu v2.7 EM | Paddle EM | 당근 v2.7 EM | 당근 CER 변경 |
| ------------------- | ----: | ---------: | -------------: | --------: | -----------: | ------------: |
| 일반                | 7,789 |      86.63 |          95.61 |     92.77 |    **95.63** |   2.28 → 0.81 |
| 일반 중 사람 확인   | 1,266 |      72.67 |          88.47 |     82.23 |    **88.63** |   5.38 → 2.56 |
| 확인한 어려운 표본  |   784 |      62.24 |          83.04 |     75.38 |    **83.29** |   7.95 → 4.00 |
| 확인한 무작위 표본  |   482 |      89.63 |          97.30 |     93.36 |    **97.30** |   1.48 → 0.38 |
| 효과음              |   380 |      70.79 |          92.63 |     89.47 |    **92.63** |  14.14 → 2.75 |
| 효과음 중 사람 확인 |   162 |      60.49 |          89.51 |     85.80 |    **89.51** |  19.72 → 3.86 |

NFKC만 적용한 일반 일치율은 v2 78.98%, 새 앱 83.82%, Koharu v2.7 83.78%, Paddle 85.72%였다.
정규화에서 구두점 등을 얼마나 허용하는지에 따라 순위가 달라진다.

같은 페이지의 대사 간 상관을 고려해 페이지 단위로 3,000회 복원 추출했다.
표에서 변화는 당근 v2.7과 비교 대상 간 EM 차이의 95% 분위수 구간이며 단위는 %p다.
‘같은 오답’은 둘 다 틀린 영역 중 정규화된 판독 결과까지 일치하는 수다.

| 대상과 비교 기준    | 둘 다 정답 | 개선 | 퇴행 | 둘 다 오답 | 같은 오답 | 변화          |
| ------------------- | ---------: | ---: | ---: | ---------: | --------: | ------------- |
| 일반, v2            |      6,674 |  775 |   74 |        266 |       110 | +8.24~+9.75   |
| 일반 사람 확인, v2  |        901 |  221 |   19 |        125 |        45 | +13.58~+18.18 |
| 효과음, v2          |        266 |   86 |    3 |         25 |        11 | +17.38~+26.34 |
| 일반, Koharu v2.7   |      7,446 |    3 |    1 |        339 |       334 | −0.03~+0.08   |
| 효과음, Koharu v2.7 |        352 |    0 |    0 |         28 |        28 | 0             |
| 일반, Paddle        |      7,091 |  358 |  135 |        205 |       105 | +2.24~+3.46   |
| 효과음, Paddle      |        334 |   18 |    6 |         14 |         6 | +0.78~+5.69   |

Koharu v2.7과의 차이는 이 표본에서 작다. 두 구현이 같은 방식으로 틀린 일반 영역이 334개다.
사람 확인 표본 외에는 기계 판독도 라벨에 쓰였다. 모델 개발자가 이 벤치마크를 알고 있으므로
새로운 작품에서의 정확도에는 불확실성이 남는다. [개발용 사용 설명](https://github.com/muscgab/JMangaBench_Read#development-use)을 참고한다.
이 평가의 원본과 정답은 배포물·훈련·가중치 조정에 사용하지 않았다.

## 언어별 점검과 번역 입력

저장소의 [공개 예제](images/readme-v312/README.md)는 한 장면을 다섯 언어로 식자한 자료다.
같은 당근 검출 영역에서 언어별 5개 대사의 NFKC 정규화 후 공백과 구두점을 제외한 편집 거리 합을 비교했다.
합성 시험은 18px와 29px로 작성한 32장이다. 한국어는 동봉한 8개 글꼴로 대사 16개씩,
다른 언어는 Windows 글꼴 2개로 대사 8개씩을 그렸다. 합성 정답 수는 같은 정규화 후 완전히 일치하는 수다.
Windows CPU와 CUDA에서 아래 집계가 같았다.

| 언어        | 공개 예제 오차 합 v2 → v2.7 | 합성 정답 v2 → v2.7 |
| ----------- | --------------------------: | ------------------: |
| 일본어      |                       1 → 1 |        32 → 32 / 32 |
| 한국어      |                       0 → 1 |     221 → 252 / 256 |
| 영어        |                       0 → 0 |        32 → 32 / 32 |
| 간체 중국어 |                       7 → 3 |        24 → 32 / 32 |
| 번체 중국어 |                       5 → 1 |        27 → 32 / 32 |

공개 일본어 ‘玉璽’는 v2가 ‘玉塾’, 새 앱이 ‘玉壺’로 읽어 두 번 다 틀렸다.
한국어 ‘이튿날’은 새 앱에서 ‘이튼날’로 바뀌었다. 한국어 전체에 v2를 쓸 경우 합성 대사 256개의 정답이
31개 줄고 2,288자 중 편집 오류가 7개에서 70개로 늘어 언어별 구판 고정은 채택하지 않았다.
합성 문구와 공개 한 장으로 다양한 실제 한국어 작품의 정확도를 추정하기는 어렵다.

별도 익명 원고 10작품 100쪽에서는 대사 793개와 효과음 208개의 좌표·ID·순서·검출 정보가 보존됐다.
대사 92개와 효과음 90개의 문자열이 바뀌었고 양쪽 모두 빈 대사가 없었다.
이 자료는 정답이 없어 개선율 산정에서 제외했다. 원문·파일명은 기록하지 않는다.
공개·합성·익명 137쪽에서 [앱 판독 결과 처리기](../src/main/runtime/simple-page-ocr-bbox-pipeline.cjs)를 거쳐
[일반 번역 입력](../src/main/runtime/semantic-ocr/fixed-block-translation.cjs)을 만들었을 때
대사 1,202개 전부에서 OCR 문자열·ID·일반 대사 역할이 일치했다. 효과음은 별도 검토 목록에 남았다.
이 수치는 번역 모델의 한국어 문장 품질을 평가하지 않는다.

## 처리 시간과 메모리

Windows x64, RTX 4090 24 GiB, Python 3.12.7, `torch 2.14.1+cu126`과 격리된 Windows CPU용 Python 3.14.11,
`torch 2.15.0+cpu`를 썼다. 두 환경 모두 CPU 연산 스레드는 6개다. Windows CPU 패키지는
[CPU 잠금 파일](../src/main/runtime/ocr/requirements-hayai-cpu-win.lock)과 `--require-hashes`로 새로 설치했다.
모델 다운로드·프로세스 시작·가중치 로드는 제외했다. 페이지별 전체 시간에는 원본 열기, 인식, 결과 파일 쓰기,
페이지별 메모리 반환이 들어간다. RAM은 Windows 프로세스 최대 작업 집합이고 GPU는 PyTorch가 보고한 최대 할당량이다.
최대 할당량에는 드라이버나 다른 프로그램이 사용한 VRAM이 포함되지 않는다.

| 장치와 시험                  |   v2 → v2.7 시간 |    v2 → v2.7 최대 RAM | v2 → v2.7 최대 GPU |
| ---------------------------- | ---------------: | --------------------: | -----------------: |
| CUDA 137쪽 1,410영역 첫 측정 |  60.66 → 27.68초 | 1,902.0 → 1,739.8 MiB |  705.1 → 407.7 MiB |
| 같은 조건 재측정             |  57.75 → 26.67초 | 1,902.9 → 1,739.2 MiB |  705.1 → 407.7 MiB |
| CPU 공개·합성 37쪽 409영역   | 157.83 → 97.39초 | 1,412.3 → 1,234.5 MiB |          해당 없음 |

두 번째 CUDA 측정에서 메모리 반환 외의 페이지 처리 시간은 32.93초에서 26.45초가 됐다.
페이지별 정리 시간의 합은 24.81초에서 0.22초로 줄었다. 여러 페이지를 읽을 때 이 차이가 크다.
GPU 메모리의 PyTorch 최대 예약량은 754 MiB에서 500 MiB로 줄었다.
전용 프로세스를 닫을 때 모델도 해제한다.

일본어 입력을 8개씩 묶고 네 묶음마다 첫 묶음을 뽑았다. 이 2,048영역의 CUDA 처리 시간은 48.41초에서 38.22초가 됐다.
페이지별 정리가 없는 인식 속도다. 두 판본 모두 전체 측정과 해당 문자열 2,048개가 일치했다.
전체 8,169영역은 구판의 이전 실행 538.56초, 신판의 최종 실행 143.59초였다.
시스템 부하와 파일 캐시 차이가 있어 이 두 수치로 배속을 추정하지 않는다.

CPU에서 같은 일본어 첫 64영역의 v2는 23.39초, 자동 상한을 풀어 둔 신판은 29.91초로 느려졌다.
그래서 CPU·ROCm·XPU에서는 자동 패치 상한을 256으로 유지했다. 최종 CPU는 16.84초이고
공식 참조와 비교한 89개 중 차이는 ‘えー...!’와 ‘えー!!’ 한 건이었다.
64영역의 RIN 정답은 v2 58개, 자동 상한을 푼 신판 62개, 최종 CPU 63개였다.
Apple Silicon은 앱의 Hayai CPU 경로를 유지한다. Mac·AMD ROCm·Intel XPU·CUDA 13 실기기는 측정하지 않았다.

추가로 Windows CPU에서 사람이 확인한 같은 영역 1,428개를 양쪽 버전으로 읽었다.
일반 글자 1,266개의 완전 일치율은 72.67%에서 88.31%로 올랐다. 218개를 고치고 20개를 새로 틀렸다.
효과음 162개는 60.49%에서 89.51%로 올랐다. 51개를 고치고 4개를 새로 틀렸다.
신판 CPU와 GPU의 원시 문자열은 일반 글자 1,226개, 효과음 157개가 같았다.
혼잡한 PC에서 낮은 우선순위로 실행한 추가 표본은 정확도 비교에만 사용했다.

## 재현과 운영 확인

1. 사용자 데이터와 분리된 새 폴더에 `HF_HOME`과 `HF_HUB_CACHE`를 설정한다.
   [배포 검증기](../scripts/verify-hf-assets.cjs)의 Hayai 두 항목으로 원격 메타데이터·파일 크기·해시를 대조한다.
   실제 빈 캐시에서 한 번 실행해 두 파일을 검증하고 `HF_HUB_OFFLINE=1`로 다시 실행한다.
   구판 호환 시험은 신판 파일 없이 검증한 v2와 SigLIP2만 둔 별도 캐시에서 한다.
2. [공개 예제](images/readme-v312/README.md)의 언어별 `sample.png`에 대해
   [앱 검출 전처리](../src/main/textDetection/hayaiRegionPrepass.ts)로 `hayai-dialogue-effect-separated-v1`을 한 번 저장한다.
   비교 대상마다 같은 영역 파일과 서로 다른 출력 경로를 써서 아래 명령을 실행한다.
   실제 앱에서는 [명령 생성기](../src/main/runtime/simple-page-ocr-commands.cjs)와 런타임 환경이 이 인자를 구성한다.

```powershell
& $python -B -u src/main/runtime/hayai-bboxes.py --device cpu --image $image --regions $regions --output $output
& $python -B -u src/main/runtime/hayai-bboxes.py --device cpu --batch $batch
& $python -B -u src/main/runtime/hayai-bboxes.py --device cpu --worker
```

3. 일괄 입력은 `{"items":[{"image":"...","regions":"...","output":"..."}]}` 형식이다.
   작업자에는 같은 항목에 문자열 `id`를 붙여 표준 입력으로 한 줄씩 전달한다.
   각 응답의 `ok`를 확인한 뒤 `{"type":"shutdown"}`으로 종료한다.
   실제 배포 준비 스크립트로 별도 위치에 복사한 어댑터에서 공개 5쪽, 익명 10쪽, 합성 7쪽,
   빈 1쪽을 일괄 처리하고 역순과 반복을 포함한 35개 요청의 JSON 결과가 CPU와 CUDA 각각에서 일치했다.
   폰트 풀의 실제 작업자도 두 장치에서 9장 128영역을 처리했다. CUDA는 32개 입력 묶음을 포함했다.
   구판만 둔 오프라인 CPU·CUDA는 각각 기존 결과와 25개 모두 일치했다.
4. 일본어 평가는 위 버전의 `gt.jsonl`, `gt_sfx.jsonl` 순서로 동일한 RGB 영역을 준비한다.
   묶음 크기 8, `max_new_tokens=128`, `max_num_patches`는 구판 256, 신판 0으로 설정한다.
   앱의 `normalize_text`를 거친 인식 결과를 키로 매핑하고 공식 `eval/score.py`의 `score`를 적용한다.
   공통 오답은 같은 평가기의 `N` 함수로 비교한다. 페이지 단위 신뢰 구간은
   `numpy.random.default_rng(20261226)`로 매번 전체 페이지 수만큼 뽑고 순개선 건수를 영역 수로 나눠 구한다.
5. [Python 단위 시험](../tests/python/test_hayai_models.py), [경로 시험](../tests/python/test_hayai_paths.py),
   [런타임 호환성](../tests/hayaiRuntimeCompatibility.test.ts), [힌트 캐시](../tests/ocrHintsLanguageCache.test.ts)를 함께 실행한다.
   별도 스테이징에서 원본 대조 및 누락·변조·초과 파일·빈 파일·크기 상한 위반 거부를 확인했다.

신판 추론 모듈은 검증 당시 15,415바이트, SHA-256
`9d771a30f40399ae1bbd8ca6eb759b9ae349498e1b1dbfb2b2261c062048c15c`였다.
어댑터는 구판 `2945c57f8884420f1d737fdd6bfda314fd0e056cc57d6eefd61def4e8627480d`,
신판 `008959a1c4f5244decead4f374f9b638e656dd1311aa68f03d0fec81dd4b70e2`였다.
판본을 되돌릴 때는 어댑터·모델 계약·OCR 캐시 판정을 함께 되돌리고 호환 캐시를 보존한다.
구판 프로그램은 별도의 신판 캐시를 자동으로 읽지 않는다.
