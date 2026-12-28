# 일반 번역의 Hayai OCR 시작 시간

Windows의 Hayai 고정 영역 판독에서 기존 CPU·NVIDIA 환경을 재사용할 때 적용한다.
[런타임 검증기](../src/main/runtime/ocr/runtime-verification.cjs)가 설치 마커와 패키지 구성,
지정한 Hub의 [Supernova 두 파일](ocr-upgrade-20261226.md)의 리비전 경로와 크기를 확인한다.
모두 맞으면 구판 전용 TorchVision과 Transformers는 패키지 존재 여부와 버전 정보를 먼저 읽고
실제 모듈은 구판 사용 시 불러온다. PyTorch 장치와 빌드, CUDA 텐서 연산, 신판 API 검사는 매번 실행한다.
파일 크기는 검사 순서만 결정한다. [작업자](../src/main/runtime/hayai-bboxes.py)는 모델을 열기 전에
SHA-256을 대조하며, 손상된 신판을 구판으로 대체하지 않는다.

설치와 설정 진단, 신판 파일 누락, 외부 명령, macOS·ROCm·XPU는 전체 검사를 유지한다.
준비 직후 신판 파일이 사라지면 구판 모델 코드를 실행하기 전에 TorchVision과 Transformers를 불러온다.
Paddle과 Hunyuan에는 적용되지 않는다. 검증 프로세스와 판독 프로세스의 수명은 분리해 유지했다.
별도 바이트코드 캐시는 첫 생성 비용 때문에 도입하지 않았다.

## 확인 방법과 측정 한계

Windows x64, RTX 4090 24 GiB, Python 3.12.9, CUDA cu126에서 동일한 오프라인 캐시와
고정 영역을 사용했다. 기존 전체 검사와 재사용 검사 각각에 앱의 명령 및 환경 생성기를 사용하고
검사 종료 직후 동일한 `--worker`를 시작했다. 익명 일본어 44작품 220쪽 1,513영역의
결과 JSON 220개가 바이트 단위로 일치했다. 검사 시간은 20.026초에서 8.978초로 55.2%,
첫 장 완료까지는 30.312초에서 18.665초로 38.4% 줄었다. 검사와 전체 판독·종료 시간의 합은
83.201초에서 69.312초로 줄었다. 검출과 번역은 측정에서 제외했다.

검사기 최대 작업 집합은 751→656 MiB, 작업자는 1,757→1,760 MiB였다.
125ms 간격으로 읽은 시스템 전체 GPU 메모리 최고치는 3,330→3,343 MiB였다.
디스크 캐시가 데워진 상태의 단일 대조이며 다른 프로세스가 수치에 영향을 준다.
별도 Windows CPU 3.14.11에서도 12쪽 86영역의 출력이 일치했고, 구판만 둔 오프라인 환경에서
전체 검사와 1쪽 10영역 판독이 성공했다.

회귀 검증은 `npm test -- tests/ocrRuntimeVerification.test.ts tests/ocrRuntimeBoundaries.test.ts tests/ocrEngineIsolation.test.ts tests/ocrScript.test.ts tests/hayaiRecognitionSession.test.ts`로 실행한다.
