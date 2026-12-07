#!/usr/bin/env bash
# 영문규정운영포탈을 AWS 계정 하나에 처음부터 설치하거나(같은 명령으로) 갱신합니다.
#   1) Lambda 코드 묶음(.zip) 만들기  2) 배포용 버킷에 올리기  3) CloudFormation 스택 배포
#   4) AI API 키 자리(SSM SecureString) 만들기  5) site/ 를 S3에 올리기  6) CloudFront 캐시 비우기
#
# 사용법:  SITE_ID=아이디 SITE_PW='비밀번호' infra/deploy.sh --profile company --region ap-northeast-2 [--prefix krx]
#   - 비밀번호는 저장소에 넣지 마세요. 환경 변수로만 넘깁니다.
#   - 필요한 것: aws CLI v2, python3, pip, zip
set -euo pipefail
cd "$(dirname "$0")/.."

PROFILE=default REGION="" PREFIX=krx
while [ $# -gt 0 ]; do
  case "$1" in
    --profile) PROFILE="$2"; shift 2 ;;
    --region) REGION="$2"; shift 2 ;;
    --prefix) PREFIX="$2"; shift 2 ;;
    *) echo "unknown option $1"; exit 1 ;;
  esac
done
[ -n "$REGION" ] || { echo "--region 이 필요합니다"; exit 1; }
: "${SITE_ID:?SITE_ID(사이트 아이디)를 환경 변수로 주세요}"
: "${SITE_PW:?SITE_PW(사이트 비밀번호)를 환경 변수로 주세요}"
AWS="aws --profile $PROFILE --region $REGION"
ACCOUNT=$($AWS sts get-caller-identity --query Account --output text)
STACK="$PREFIX-regulation-portal"
CODE_BUCKET="$PREFIX-deploy-$ACCOUNT-$REGION"
BUILD=$(mktemp -d)
trap 'rm -rf -- "$BUILD"' EXIT
echo "계정 $ACCOUNT / 리전 $REGION / 스택 $STACK"

# 1) Lambda 코드
mkdir -p "$BUILD/api" "$BUILD/det"
cp lambda/api/app.py "$BUILD/api/"
cp lambda/detector/*.py "$BUILD/det/"
python3 -m pip install -q -r lambda/detector/requirements.txt -t "$BUILD/det" \
  --platform manylinux2014_aarch64 --implementation cp --python-version 3.13 --only-binary=:all:
(cd "$BUILD/api" && zip -qr ../api.zip .)
(cd "$BUILD/det" && zip -qr ../detector.zip . -x '*/__pycache__/*')
API_KEY="lambda/api-$(sha256sum "$BUILD/api.zip" | cut -c1-12).zip"
DET_KEY="lambda/detector-$(sha256sum "$BUILD/detector.zip" | cut -c1-12).zip"

# 2) 배포용 버킷 (비공개·암호화)
if ! $AWS s3api head-bucket --bucket "$CODE_BUCKET" 2>/dev/null; then
  if [ "$REGION" = us-east-1 ]; then $AWS s3api create-bucket --bucket "$CODE_BUCKET" >/dev/null
  else $AWS s3api create-bucket --bucket "$CODE_BUCKET" --create-bucket-configuration LocationConstraint="$REGION" >/dev/null; fi
  $AWS s3api put-public-access-block --bucket "$CODE_BUCKET" --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
  $AWS s3api put-bucket-encryption --bucket "$CODE_BUCKET" --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
fi
$AWS s3 cp "$BUILD/api.zip" "s3://$CODE_BUCKET/$API_KEY" --only-show-errors
$AWS s3 cp "$BUILD/detector.zip" "s3://$CODE_BUCKET/$DET_KEY" --only-show-errors

# 3) 스택
CRED=$(printf '%s:%s' "$SITE_ID" "$SITE_PW" | base64 | tr -d '\n')
$AWS cloudformation deploy --stack-name "$STACK" --template-file infra/krx-portal.yaml \
  --capabilities CAPABILITY_NAMED_IAM --no-fail-on-empty-changeset \
  --parameter-overrides Prefix="$PREFIX" CodeBucket="$CODE_BUCKET" ApiCodeKey="$API_KEY" DetectorCodeKey="$DET_KEY" BasicAuthCredential="$CRED"
out() { $AWS cloudformation describe-stacks --stack-name "$STACK" --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }
SITE_BUCKET=$(out SiteBucketName); DIST=$(out DistributionId); URL=$(out SiteUrl)

# 4) AI API 키 자리 (값은 AWS 콘솔 > Systems Manager > Parameter Store 에서 직접 넣습니다)
for k in anthropic-api-key nvidia-api-key gemini-api-key; do
  if ! $AWS ssm get-parameter --name "/$PREFIX/$k" >/dev/null 2>&1; then
    $AWS ssm put-parameter --name "/$PREFIX/$k" --type SecureString --value "REPLACE_WITH_${k//-/_}" >/dev/null
    echo "SSM /$PREFIX/$k 자리를 만들었습니다 (값을 콘솔에서 넣어 주세요)"
  fi
done

# 5) 사이트 파일 (큰 JSON은 gzip 압축본으로)
$AWS s3 sync site "s3://$SITE_BUCKET" --delete --only-show-errors --cache-control no-cache \
  --exclude 'aoi_findings.json' --exclude 'aoi_glossary.json' --exclude 'uploads/*'
for f in aoi_findings.json aoi_glossary.json; do
  if [ -f "site/$f" ]; then
    gzip -9 -c "site/$f" > "$BUILD/$f"
    $AWS s3 cp "$BUILD/$f" "s3://$SITE_BUCKET/$f" --content-type 'application/json; charset=utf-8' --content-encoding gzip --cache-control no-cache --only-show-errors
  fi
done

# 6) 캐시 비우기
$AWS cloudfront create-invalidation --distribution-id "$DIST" --paths '/*' --query Invalidation.Id --output text >/dev/null
echo "완료: $URL"
