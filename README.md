# KRX 영문 규정 작업판 (globalregulation)

한국거래소(KRX) 영문 규정 번역 작업판입니다. 용어 통일, 번역 수정 결정, 개정 번역(감지 → 번역 의뢰 → 검수 → 업로드), 번역 검증(신·구조문대비표 + 번역본 AI 검토)을 한 화면에서 합니다.
이 저장소만 보면 운영·수정·배포를 모두 할 수 있도록 정리했습니다.

- 사이트: https://d378i27tgm5sm3.cloudfront.net (브라우저 기본 로그인. 아이디/비밀번호는 담당자에게 따로 받으세요. **저장소에는 적지 않습니다**)
- AWS: 프로젝트 "Next Big Thing" (계정 166828110213), 리전 **ap-southeast-2** (CloudFront만 글로벌)

## 수정하고 배포하기

1. 이 저장소의 파일을 고칩니다 (`site/` 화면, `lambda/` 서버).
2. `main` 브랜치에 push 합니다.
3. GitHub Actions의 **Deploy to AWS**가 자동으로 검사 → 배포합니다 (약 2~3분). Actions 탭에서 결과를 확인하세요.
   - 검사: JS/Python 문법, JSON 형식, 비밀번호·키가 섞여 들어가지 않았는지
   - 배포: Lambda 2개 코드 교체 → `site/`를 S3에 동기화 → CloudFront 캐시 비우기
   - 직접 다시 돌리려면 Actions → Deploy to AWS → **Run workflow**

AWS 키는 저장소나 GitHub Secrets에 없습니다. GitHub OIDC로 IAM 역할 `krx-github-deploy`를 잠깐 빌려 쓰며, 이 역할은 **이 저장소의 main 브랜치 워크플로만** 쓸 수 있고 위 배포에 필요한 권한만 있습니다 (`infra/github-deploy-role-*.json`).

### claude.ai 아티팩트를 고친 경우

작업판 원본은 claude.ai 아티팩트로 만들었습니다. 아티팩트를 고쳤다면 바뀐 파일을 `site/`에 덮어쓰되, AWS용으로 바꾼 부분을 유지해야 합니다.

| 파일 | AWS용 변경 |
|---|---|
| `site/aws-runtime.js` | **AWS 전용 파일.** claude.ai 기능(공유 저장소·사용자·다운로드·AI)을 `/api`와 Gemini로 대신합니다. 아티팩트에는 없습니다 |
| `site/index.html` | jszip 스크립트 앞에 `<script src="aws-runtime.js"></script>` 한 줄 추가 |
| `site/workflow.js` | "지금 확인" 버튼, "매월 첫 영업일" 문구, 별표 표시(목록·사례·의뢰서), 별표만 바뀐 사례는 가번역 단계 건너뛰기, AI 검토 모델 표시, 대비표 "현행/개정" 칸을 머리글로 찾기(비고 칸 대비표 대응), 10초 새로고침 때 입력 화면 유지 |
| `site/home.js` | "매월 첫 영업일" 문구 |

Claude에게 "아티팩트 바뀐 부분을 globalregulation에 반영해 줘"라고 하면 위 변경을 유지한 채 반영할 수 있습니다.

## 구조

```
브라우저 ──▶ CloudFront  (CloudFront Function krx-basic-auth: 모든 요청에서 아이디/비밀번호 확인)
              ├─ /*      ──▶ S3 krx-translation-review-166828110213 (비공개, OAC)   ← site/
              └─ /api/*  ──▶ Lambda krx-decisions-api (함수 URL, IAM 인증 + OAC)   ← lambda/api/
                                ├─ DynamoDB krx-docs  (결정·사례·조문·반영본·작업 결과)
                                └─ Lambda krx-update-detector 호출 (비동기)
EventBridge Scheduler krx-monthly-update-check ──▶ Lambda krx-update-detector       ← lambda/detector/
   (매월 1~10일 09:00 KST에 깨우고, 그달 첫 영업일에만 실제 확인)
        ├─ KRX 법무포털(rule.krx.co.kr) 최근 제·개정 목록 → 대상 44개 규정 대조 → 사례 생성
        ├─ 별표만 바뀐 개정은 "번역할 별표"만 표시
        └─ Google Gemini(무료 API, 키는 SSM /krx/gemini-api-key)로 개정 요약
```

### 저장 데이터 (DynamoDB `krx-docs`, 키 = coll + id)

| 경로 | 내용 |
|---|---|
| `decisions/{id}` | 용어 통일·수정 목록 결정 |
| `updates/{uid}`, `updates/{uid}/articles/{조}` | 개정 사례와 조문별 번역·검수 |
| `current/{no}`, `current/{no}/articles/{조}` | 업로드 완료로 반영된 최신 국문·영문 (기준본 위에 덮어씀) |
| `meta/job` | 자동 확인 기록 |
| `jobs/{id}` | AI 작업(대비표 읽기·AI 검토) 결과, 화면이 받은 뒤 지움 |

### 서버 API (`lambda/api/app.py`)

| 경로 | 설명 |
|---|---|
| `GET /api/coll?path=` | 컬렉션 문서 전체 |
| `GET/PUT/PATCH/DELETE /api/doc?path=` | 문서 읽기/쓰기/병합/삭제 |
| `POST /api/job/run` | "지금 확인" (감지 Lambda 비동기 실행) |
| `POST /api/ai` | AI 작업 (Gemini) → `jobs/{id}`로 결과 |
| `POST /api/sin` | 대비표(.hwp/.hwpx) 업로드 → AI 정리 → `jobs/{id}` |

CloudFront를 거쳐 Lambda로 가는 PUT/PATCH/POST 요청은 본문의 SHA-256을 `x-amz-content-sha256` 헤더로 보내야 합니다 (OAC 규칙). `aws-runtime.js`가 처리합니다.

### 감지 Lambda 이벤트 (`lambda/detector/detector.py`)

| 이벤트 | 동작 |
|---|---|
| `{"trigger":"schedule"}` | 예약 실행. 첫 영업일이 아니면 바로 끝남 |
| `{"trigger":"manual"}` | 즉시 확인 |
| `{"dryRun":true}` | 저장하지 않고 결과만 반환 |
| `{"checkDate":"2027-01-01"}` | 그날 실행되는지(첫 영업일 판정) 확인 |
| `{"testGemini":true}` | Gemini 연결·사용 가능 모델 확인 |
| `{"aiJob":…}`, `{"sinJob":…}` | API가 보내는 AI 작업 |

## 자주 하는 운영 작업

### 비밀번호 바꾸기
1. `printf '아이디:새비밀번호' | base64` 로 값을 만듭니다.
2. AWS 콘솔 → CloudFront → Functions → **krx-basic-auth** → 코드에서 `Basic ...` 뒤 값을 바꾸고 **Save → Publish** (형식은 `infra/cloudfront-basic-auth.js`).
3. 1~2분 뒤 반영됩니다. 이미 접속한 사람은 브라우저를 완전히 닫았다 열어야 새 로그인 창이 뜹니다.

### Gemini API 키 바꾸기
Google AI Studio(https://aistudio.google.com/apikey)에서 키를 만들고, AWS 콘솔 → Systems Manager → Parameter Store → `/krx/gemini-api-key` → 편집 → 값 교체. 배포는 필요 없습니다.
모델은 실행할 때 사용 가능한 목록에서 고릅니다 (기본 `gemini-flash-latest`, 혼잡하면 `gemini-flash-lite-latest` 등). 요약과 AI 검토에 실제 쓴 모델이 화면에 표시됩니다.

### 임시공휴일 추가
첫 영업일 판정은 `holidays` 라이브러리의 한국 공휴일(음력·대체공휴일 포함)과 5월 1일을 씁니다. 갑자기 지정된 임시공휴일은 Lambda `krx-update-detector` → 구성 → 환경 변수 `EXTRA_HOLIDAYS`에 `2027-06-03,2027-10-11`처럼 넣습니다.

### 예약 시간 바꾸기
EventBridge Scheduler → `krx-monthly-update-check` (현재 `cron(0 9 1-10 * ? *)`, Asia/Seoul).

## 비용·주의
- 무료 플랜 범위에서 거의 0원입니다. 사용량은 AWS Settings → Billing에서 확인하세요.
- 이 저장소는 **공개**입니다. 비밀번호·API 키·개인정보를 커밋하지 마세요 (배포 전 검사가 막지만 완벽하지 않습니다).
- Gemini 무료 등급은 보낸 내용이 Google 제품 개선에 쓰일 수 있습니다. 공개 규정 문구와 번역문만 보냅니다.
- AI 가번역 버튼은 정책상 숨겨 두었습니다 (`aws-runtime.js` 끝의 CSS).

## 리소스 목록

| 종류 | 이름 |
|---|---|
| S3 | `krx-translation-review-166828110213` (`uploads/`는 1일 뒤 자동 삭제) |
| CloudFront | 배포 `E2N4ZLMGLGSPMG`, 함수 `krx-basic-auth`, OAC 2개 |
| Lambda | `krx-decisions-api`, `krx-update-detector` (python3.13, arm64) |
| IAM 역할 | `krx-decisions-lambda-role`, `krx-update-detector-role`, `krx-detector-scheduler-role`, `krx-github-deploy` |
| DynamoDB | `krx-docs` |
| SSM | `/krx/gemini-api-key` (SecureString) |
| Scheduler | `krx-monthly-update-check` |
