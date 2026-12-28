# Ideogram 글자 생성과 검토

편집기는 `src/renderer/src/api/ideogramGateway.ts`를 통해 저장이 끝난 한 페이지의
리비전, 블록 ID, 새 요청 UUID, 모델 또는 가이드, 시드와 선택한 가이드 서체를
보낸다. 입력과 결과 형식은 `src/shared/ideogramContracts.ts`에서 검증한다.

## 실행과 수명

- `src/main/ipc/ideogramIpc.ts`는 편집기 기본 프레임만 허용한다. 한 문서에는
  준비 또는 검토 중인 요청이 하나만 있을 수 있다. 창 전환, 새로고침, 렌더러 종료,
  명시적 취소 시 기존 요청은 승인을 받을 수 없다. 진행이 15분간 멈춘 작업과
  60분이 지난 검토는 만료된다.
- `src/main/jobs/ideogramLetteringJob.ts`에서 가이드는 모델 설치 없이 만든다.
  생성할 블록이 있을 때만 모델을 준비한다. 장치 선택은 원문 지우기와 같은 `src/main/inpainting/ideogramBackend.ts`를
  따른다. 지원 환경과 자산 출처는 [실행 엔진 문서](ideogram-engine-20261226.md)를 참고한다.
- 준비 중에는 페이지 읽기를 예약한다. 모델 요청은 추가로 모델 실행 권한을
  단독으로 확보하고 취소 시에도 엔진 정리가 끝날 때까지 유지한다. 검토 중에는
  페이지와 모델을 점유하지 않는다. 다른 시드를 채택했다면 `retrySeed`가 남고
  속 빈 획이 의심되면 `hollow`가 표시된다.
- 준비 전후와 승인 시 저장된 페이지를 다시 검증한다. 승인할 때는 선택만 받고
  메인에 보존된 후보로 한 번만 변경 목록을 반환한다. 편집기는 최신 리비전을
  확인한 뒤 사용자가 승인한 항목만 기존 편집 트랜잭션 하나에 적용한다.

## 재현

```powershell
node node_modules/vitest/vitest.mjs run tests/ideogramIpc.test.ts tests/ideogramIpcQa.test.ts tests/ideogramLetteringJob.test.ts tests/ideogramLetteringPreview.test.ts tests/mangaGateway.test.ts
```

이 검사는 합성 페이지와 모의 장치로 실행한다. QA 창의 후보는
메모리에만 유지한다. 실제 GPU, 원고, 외부 연결은 사용하지 않는다.
실제 장치 지원과 생성 품질은 별도 실기 검증이 필요하다.
