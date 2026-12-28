# 일본어 일반 번역의 컷과 대사 순서

## 적용 범위

원문 언어를 일본어로 지정하고 작품 읽기 방향이 자동 또는 오른쪽부터인 새 페이지에서 HayaiOCR·Hunyuan의 기존 검출 결과를 쓴다. 원문 자동 감지, 다른 언어, 왼쪽부터 읽는 작품, Paddle, 영역 번역, 효과음, 기존 블록 재검출에는 컷 순서를 적용하지 않는다.

- [컷 판정](../src/main/textDetection/panelReadingOrder.ts)은 세로 단면에서 신뢰도 0.8 이상인 컷 하나가 글자 상자 면적의 90% 이상을 포함하고 다른 컷과 충돌하지 않는지 확인한다. 같은 높이의 좌우 열은 오른쪽부터 읽는다. 같은 컷에서는 세로 범위가 충분히 겹치는 독립 말풍선 두 개가 필요하다. 합쳐진 판독 영역, 경계가 모호한 대사, 좌우 두 줄의 4컷 형식, 펼침면과 긴 스트립은 보류한다.
- 검출 파일과 OCR 배치 순서를 유지한다. [번역 요청](../src/main/pipeline/translatedPageResult.ts)은 확정된 후보 ID가 일대일로 일치할 때만 순서를 제안한다. 저장 블록과 폰트 처리는 검출 ID 순서를 유지한다. [저장 순서](../src/main/pipeline/detectedBlockOrder.ts)는 기존 행 묶기 또는 단계별 검출 순서에서 컷 판정으로 확인한 인접 쌍만 바꾼다. 미판정 쌍은 각 경로의 기존 순번을 유지하므로 요청과 저장 순번이 일부 다를 수 있다.
- 블록 유지 번역은 사용자가 정한 전체 순서를 원래 후보 ID에 대응시켜 요청한다. OCR 캐시의 `ja-panel-order-v1`은 순번이 없는 구형 일본어 다중 영역 캐시를 새 페이지에서 한 번 갱신한다. 번역 체크포인트는 원래 순번을 복구한다. 편집 순서가 바뀌면 기존 페이지 버전 검사가 재사용을 막고, 작품 방향을 왼쪽부터로 변경하면 이전 컷 순서를 적용하지 않는다.

## 확인한 범위

일본 만화 44작품에서 각 5쪽씩 연속 220쪽의 대사 1,471개를 조사했다. 요청 순서가 38작품 81쪽에서 바뀌었다. 위아래 경계 차가 지면 높이의 2.9% 미만인 인접 컷 96쌍에서 대사 314쌍을 비교하면 왼쪽 대사가 먼저 나온 경우가 147→18쌍이었다. 이 수치는 기하 조건으로 선별한 예의 변화량이다. 작품별 한 쪽씩 44쪽의 검출 마스크로 영역을 다시 구성해 대사 304개와 효과음 69개의 원래 결과가 일치함을 확인했다.

공개 검증 전 [판정 코드](../src/main/textDetection/panelReadingOrder.ts)를 SHA-256 `F924F7F6C07CE8DC5446AD6579C0F09E2AE7436523F6B2D04CD790B476034B08`로 고정했다. OpenMantra 일본어 5작품 214쪽의 CUDA 검출 대사 1,614개와 원 주석 1,592개 중 IoU 0.50 이상인 924개를 먼저 일대일 대응시켰다. 중복 후보와 동률이 없었고 정렬 전후 대응이 같았다. 기준은 원 주석의 `text` 배열 순서다. 미대응 대사, 실제 독해 순서 및 번역문의 품질은 이 수치로 판정할 수 없다.

- 모델 입력은 174쪽 2,401쌍에서 순서 역전이 312→127쌍이었다. 컷 사이 139쌍과 같은 컷의 독립 말풍선 46쌍을 교정했고 새 역전은 없었다. 74쪽에서 개선됐고 5작품 모두 역전이 줄었다. IoU 0.70에서도 610쌍 중 92→36쌍이었다.
- 저장 후와 다음 페이지 문맥은 원래 행 단위로 정렬했다. 첫 구현에서 모델 입력 전체를 덮어쓰자 역전은 125→98쌍으로 줄었지만 새 역전이 42쌍 생겼다. 기존 행의 미판정 순번을 보존한 뒤 같은 자료로 재검사한 결과는 125→57쌍, 33쪽 개선, 새 역전 0쌍이었다. 이 보완 결과는 공개 자료를 한 번 본 뒤의 회귀 검사다.
- 실측 위치와 가상 대사로 두 엔진의 신규·유지 요청을 만들고 HTTP 응답을 로컬에서 역순으로 돌려줬다. 빈 5쪽을 뺀 429쪽의 후보 3,085개는 각 조건에서 ID별 원문·번역·위치가 이전 출력과 일치했다. 모델 추론은 실행하지 않았다.
- 마스크 44쪽의 CPU 영역 생성 작업을 전후 각 9개 프로세스에서 교차 측정했다. 평균 69.62→70.03ms/쪽(+0.59%) 중 순서 판정 자체는 평균 0.12ms/쪽이었다. 프로세스 최대 RSS 중앙값은 245.73→245.98MiB, 범위는 239.59~282.84→239.56~276.69MiB였다. 공유 PC의 부하 변동이 포함된다. 모델과 GPU 호출을 추가하지 않았으며 전체 번역 시간과 VRAM은 별도 측정하지 않았다.

재현용 회귀 검사는 저장소 루트에서 `node node_modules/vitest/vitest.mjs run tests/panelReadingOrder.test.ts tests/panelTranslationOrder.test.ts tests/pageWorkflowAdapters.test.ts tests/wholePageCheckpointPipeline.test.ts`로 실행한다.

## 참고

컷 구조와 대사 순서의 관계는 [A layered method for determining manga text bubble reading order](https://research.aalto.fi/fi/publications/a-layered-method-for-determining-manga-text-bubble-reading-order/), [Manga109의 패널 정렬기](https://github.com/manga109/panel-order-estimator), [Koharu의 검출 계층](https://github.com/koharu-rs/koharu/blob/fae88725d2a3c41158ceaacd39a99cac630690cf/crates/koharu-pipeline/src/stages/detect/tree.rs)을 참고했다.

[OpenMantra](https://github.com/mantra-inc/open-mantra-dataset/tree/59341ad922284a8be219b7784feb5a79779a1447)는 Ryota Hinami, Shonosuke Ishiwatari, Kazuhiko Yasuda, Yusuke Matsui의 [Towards Fully Automated Manga Translation](https://arxiv.org/abs/2012.14271), AAAI 2021에 소개된 평가 자료다. [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/) 조건으로 로컬 평가에만 사용했다. 이미지와 대사는 배포하지 않는다.

## 효과음 검토 뒤 저장과 되돌리기

[효과음 검토](../src/main/libraryStore/librarySoundEffectMutations.ts)는 기존 블록 뒤에 번역된 효과음을 추가한다. 한 영역을 여러 블록으로 나누면 검토 기록에 첫 블록의 ID를 남긴다. [읽기 순서](../src/shared/blockReadingOrder.ts)는 기존에 지정한 순서를 먼저 적용하고, 지정하지 않은 블록은 작품의 읽기 방향과 위치를 보고 이어 붙인다.

[페이지 저장](../src/main/libraryStore/libraryPageBlockMutations.ts)은 이미 지정한 ID가 앞쪽 블록과 일대일로 대응하고, 남은 블록이 모두 순서 미지정 효과음이며 그 첫 ID가 검토 기록에 있을 때 이 부분 순서를 유지한다. 빈 배열도 유지한다. 사용자가 순서를 직접 정하면 그 전체 목록을 저장한다. 누락된 일반 대사, 중복 ID, 사라진 ID가 있는 요청의 보정은 유지한다. 이미 전체 순서로 저장된 과거 페이지를 다시 정렬하지 않는다.

실제 검토 기록 34쪽의 저장 전후 버전을 재현했다. 기존 저장에서는 7쪽에서 보이는 순서가 바뀌었고 34쪽에서 버전이 달라졌다. 수정 후에는 같은 입력의 수동 저장, 자동 저장, 직접 순서 변경과 그 이력 복원에서 양방향 순서와 버전이 예상값과 일치했다. [회귀 테스트](../tests/libraryBatchPageSave.test.ts)는 분할된 효과음, 이어서 번역한 페이지, 추가 블록 되돌리기, 비정상 순서 보정을 포함한다.
