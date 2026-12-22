# 2026년 12월 12일 런타임 호환성 점검

망가번역기 3.10.2를 기준으로 의존성과 실행 파일을 갱신했다. 앱의 릴리스 번호와 모델 가중치는 그대로 유지했다. 이 기록은 해당 시점의 검증 결과이며, 설치 시에는 각 런타임 명세에 기록된 URL, 크기, 해시가 기준이다.

## 적용 버전

| 대상                | 버전 및 선택 기준                                                                                                                                                                                                          |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 앱 관리 CLI         | [Codex 0.177.3](https://github.com/openai/codex/releases/tag/rust-v0.177.3), Claude Code 2.1.341 및 SDK 0.3.341, Grok 1.0.106. Windows x64와 macOS arm64 배포 파일을 각각 고정했다.                                        |
| 앱과 개발 환경      | Electron 45.7.0, Koffi 3.5.0, Vite 8.4.2, Node 26.15.0, npm 12.2.3. 저장소의 Node 버전과 CI를 맞췄다.                                                                                                                      |
| 번역 및 Hunyuan OCR | [llama.cpp v1.1.1](https://github.com/ggml-org/llama.cpp/releases/tag/v1.1.1)의 바이너리 b12977. Windows CPU, CUDA 12.4 및 13.5, Vulkan, Apple Silicon Metal을 사용한다.                                                   |
| AMD 번역            | [Lemonade b1405](https://github.com/lemonade-sdk/llamacpp-rocm/releases/tag/b1405). gfx103X, gfx110X, gfx1150, gfx1151, gfx120X, gfx908, gfx90a용 배포 파일을 각각 검증했다. gfx1150과 gfx1151의 최장 상대 경로는 141자다. |
| 31B DFlash          | [BeeLlama 0.5.1](https://github.com/Anbeeld/beellama.cpp/releases/tag/v0.5.1)의 CUDA 13.5, Radeon HIP, Metal 빌드. CUDA 12 경로는 아래의 호환성 예외를 적용한다.                                                           |
| Python과 OCR        | Windows Paddle용 Python 3.12.10, Hayai 및 FLUX CPU용 3.14.11, macOS arm64용 3.12.16. PaddleOCR 및 PaddleX 3.8.0, Transformers 5.27.1, tokenizers 0.23.3을 해당 환경별로 고정했다.                                          |
| Hayai 가속          | PyTorch CPU 및 Intel XPU 2.15.0, CUDA cu126 및 cu130 2.14.1, AMD 2.13.0+rocm10.0.0. AMD의 기종별 패키지와 해시를 보존했다.                                                                                                 |
| 이미지 복원         | Qwen Image 2.1용 [stable-diffusion.cpp 8dfbec8](https://github.com/leejet/stable-diffusion.cpp/releases/tag/master-1226-8dfbec8). Windows CUDA 12, Vulkan, ROCm 10.1과 Apple Metal을 구분한다.                             |
| 폰트 및 레이아웃    | ONNX Runtime Node와 Web 1.31.1. 기존 1.27.0 폰트 모델의 출처 표시는 보존했다. GPU 레이아웃용 Python 휠은 CUDA 12에 1.26.0, CUDA 13에 1.30.0을 유지했다.                                                                    |

## 호환성 판단

- GTX 1080, GTX 1660, RTX 2060 및 2080 계열의 번역 기본값은 CUDA 12.4다. RTX 2070 SUPER에서는 Hayai cu126과 기존 FLUX SM75 설정도 검사한다. 신규 BeeLlama는 CUDA 12.8부터 배포하므로 구형 드라이버를 쓰는 DFlash 경로에 0.4.7 CUDA 12.4를 남겼다. 기본 31B QAT MTP 모델은 b12977을 사용한다. [NVIDIA의 PTX 드라이버 호환성 설명](https://docs.nvidia.com/deploy/cuda-compatibility/minor-version-compatibility.html)을 참고한다.
- Qwen ROCm의 `stable-diffusion.dll`은 1,222,667,776바이트다. 탐지 단계에서도 압축 파일 전체를 검사하므로 탐지와 실행이 같은 패키지 명세를 사용한다. 명세와 압축 파일 크기 및 SHA-256이 일치할 때 해당 파일의 실측 크기만큼 단일 항목 한도를 허용한다. 공통 압축 해제 한도는 그대로다.
- Apple용 두 번역 런타임의 실행 파일은 macOS 13.3 이상을 대상으로 한다. 앱은 macOS 14 이상, Qwen Metal은 기존대로 macOS 26 이상이 필요하다.
- Koharu 0.83.5 기반 수정본은 기존 LibTorch 및 Diffusion ABI를 유지한다. 새 Torch 배포본에는 필요한 LibTorch 라이브러리 묶음이 빠져 있고, Diffusion 9e2415c는 기존 바인딩이 호출하는 `new_sd_ctx`와 `free_sd_ctx`를 내보내지 않는다. 별도 배포된 FLUX ROCm 환경도 기존 Python 3.12.7 조합을 유지한다.
- Koharu의 ureq 3.6.0으로 빌드하면 기본 TLS 라이브러리가 Windows 사용자 경로를 바이너리에 남겼다. 3.5.2에서 생성물 검사를 통과했다. zip은 수정본과 koharu-torch가 함께 쓰는 8.6 계열을 유지했다.

## 검증 범위

- Windows x64에서 앱 추출기로 CPU 포함 번역 런타임 14개를 풀고 실행 파일을 확인했다. GPU용 13개의 서버 옵션 160개 조합을 검사했다. RTX 4090에서 Gemma 12B 서버가 CUDA 12.4, CUDA 13.5, Vulkan 모두 일본어 인사를 한국어로 번역했다.
- CPU와 RTX 4090에서 Hayai OCR로 합성 일본어 문구를 읽었다. LaMa와 AOT는 CPU 및 CUDA, FLUX와 Qwen은 CUDA에서 256×256 합성 이미지로 복원을 확인했다. 모델 성능이나 품질을 비교한 결과는 아니다.
- R33 폰트 인코더와 순위 모델에 고정 입력 세 묶음을 넣었다. 1.30.0과 1.31.1의 출력은 CPU와 WASM에서 각각 11,877개 값이 일치했다.
- AMD gfx1100용 Qwen 탐지 및 실행 패키지 설치와 캐시 재검증, XPU 라이브러리 로드, Apple 배포 파일의 아키텍처 및 압축 해제를 확인했다. AMD GPU, Intel GPU, Apple Silicon 및 GTX·RTX 20 실기기 추론은 미검증이다.

| Windows 번들 실행 파일          |     바이트 | SHA-256                                                            |
| ------------------------------- | ---------: | ------------------------------------------------------------------ |
| `mgt-koharu-inpaint-runner.exe` | 55,480,320 | `34f7f277c25502d4e78a2ff1f8ce4bdc77278376e8b17f56d0d9662f23a74138` |
| `mgt-flux-klein.exe`            |  8,439,296 | `d6837f801e96b60990bf9779aa648d0f313e50b1eedd75d44d7083b5c32d45f2` |

## 2026년 12월 22일 추가 검증 · Windows ROCm 경로

[#212](https://github.com/ucx0204/CarrotMangaTranslator/issues/212)의 RX 7800 XT(`gfx1101`) 진단에서 Qwen Image 2.1이 `rocblas.dll+0xFDA50B`에서 `0xC0000005`로 종료됐다. 긴 경로에서도 앱의 압축 해제와 해시 검사는 통과했다. [rocBLAS](https://github.com/ROCm/rocm-libraries/blob/develop/projects/rocblas/library/src/tensile_host.cpp)가 색인을 연 뒤 [Tensile](https://github.com/ROCm/rocm-libraries/blob/develop/shared/tensile/Tensile/Source/lib/include/Tensile/PlaceholderLibrary.hpp)이 하위 파일 이름을 붙이면 일부 경로가 [Windows의 일반 경로 길이 제한](https://learn.microsoft.com/en-us/windows/win32/fileio/maximum-file-path-limitation)을 넘었다.

배포 패키지의 동일한 `rocblas.dll`로 Electron 자식 프로세스에서 `Tensile::LoadLibraryFilePreload`를 호출했다. 154자 설치 경로에서는 색인만 열렸고 264~280자인 하위 `.dat` 파일 74개를 모두 열지 못했다. 신고한 예외 코드와 DLL 오프셋이 일치했다. 설치본을 83자 경로로 옮기자 하위 파일 74개와 전체 라이브러리 데이터 264개가 모두 열렸다. 첫 설치와 기존 설치 이전, 캐시 재실행에서 로더가 정상 종료했다. GPU 대상은 실험에서 지정했다. RX 7800 XT의 이미지 추론은 실기기 확인이 남아 있다.

Windows ROCm 실행본은 기존 경로, 같은 런타임 폴더의 단축 경로, 데이터 폴더와 패키지별로 구분한 `%LOCALAPPDATA%\MGT\r-…` 순서로 선택한다. 로더에는 일반 경로로 `ROCBLAS_TENSILE_LIBPATH`를 지정한다. 기기 패키지를 교체할 때는 모든 Windows 배포본의 `rocblas/library`와 `hipblaslt/library` 아래 최장 상대 경로를 다시 재야 한다. 현재 42개 패키지에서 최댓값은 164바이트다. 구분자와 종료 문자에 8바이트를 남겨 실행 경로를 88바이트 이내로 제한한다.

## 2026년 12월 22일 추가 검증 · Claude Code 2.1.355

[#220](https://github.com/ucx0204/CarrotMangaTranslator/issues/220)에 따라 Claude Code를 2.1.341에서 2.1.355로, [Agent SDK](https://github.com/anthropics/claude-agent-sdk-typescript/releases/tag/v0.3.355)를 0.3.341에서 0.3.355로 올렸다. [Anthropic의 모델 설정 문서](https://code.claude.com/docs/en/model-config)는 Opus 5.6과 Sonnet 5.6에 Claude Code 2.1.354 이상을 권장한다.

격리된 Windows 환경에서 SDK의 `supportedModels()`를 비교했다. `opus`와 `sonnet`의 표시 이름은 같았지만 `resolvedModel`은 각각 5.5에서 5.6으로 바뀌었다. 앱은 이 값을 표시할 때만 사용한다. 요청과 저장에는 SDK의 `value`를 유지하며 계정에 없는 모델은 추가하지 않는다.

Windows x64와 macOS arm64 패키지의 npm SHA-512를 확인하고 [다운로드 계획](../src/main/runtimeSupport/cliRuntimePlan.ts)에 URL, 크기, SHA-256을 고정했다. Windows에서 새 데이터 폴더에 앱의 설치 경로로 내려받은 실행 파일의 버전과 모델 목록, 재사용을 확인했다. 유료 모델 요청은 보내지 않았다.
