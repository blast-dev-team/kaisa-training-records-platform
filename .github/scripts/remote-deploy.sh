# EC2 안에서 ubuntu 사용자로 실행되는 배포 스크립트.
# ssm-deploy.sh 가 맨 앞에 TAG · AWS_SECRETS_NAME · SERVER_NAME 를 붙여 SSM 으로 보낸다.
set -e
cd /home/ubuntu/kaisa-api
git fetch --all --tags
git checkout "$TAG"
cd backend/api
# 가드 — gitignore 로컬 파일이 수동 복사로 유출되면 nginx 가 SERVER_NAME=localhost
# 로 떠서 도메인 전면 다운 (2026-09-16 실제 사고: ERR_CONNECTION_REFUSED).
# override.yml 은 compose 가 자동 로드하므로 치명적 → 배포 실패 처리.
if [ -f docker-compose.override.yml ]; then
  echo "❌ docker-compose.override.yml 이 서버에 존재 — 로컬 전용 파일입니다. 삭제 후 재배포"
  exit 1
fi
# .env 미사용 — 앱 시크릿은 Secrets Manager(인스턴스 롤)를 컨테이너가 부팅 시
# 로드. compose interpolation 용 DB_PASSWORD 만 셸로 주입.
export AWS_REGION=ap-northeast-2
export AWS_SECRETS_NAME SERVER_NAME
export DB_PASSWORD=$(aws secretsmanager get-secret-value \
  --secret-id "$AWS_SECRETS_NAME" --region ap-northeast-2 \
  --query SecretString --output text \
  | python3 -c "import sys,json;print(json.load(sys.stdin)['DB_PASSWORD'])")
docker compose up -d --build
docker compose exec -T api alembic upgrade head
docker image prune -af   || true
docker builder prune -af || true
echo "✅ 배포 완료 ($TAG) ($(date))"
