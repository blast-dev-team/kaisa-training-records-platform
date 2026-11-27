#!/usr/bin/env bash
# SSM Run Command 로 EC2 에 remote-deploy.sh 를 보내 ubuntu 사용자로 실행하고 끝날 때까지 기다린다.
# SSH(22) 없이 배포하기 위함 — 서버의 SSM 에이전트가 AWS 로 나가는 연결로 명령을 받는다.
# 사용: ssm-deploy.sh <instance-id> <tag> <secrets-name> <server-name>
set -euo pipefail
INSTANCE_ID="$1" TAG="$2" SECRETS_NAME="$3" SERVER_NAME="$4"
DIR="$(cd "$(dirname "$0")" && pwd)"

SCRIPT="$(printf "TAG='%s'\nAWS_SECRETS_NAME='%s'\nSERVER_NAME='%s'\n" "$TAG" "$SECRETS_NAME" "$SERVER_NAME"; cat "$DIR/remote-deploy.sh")"
B64="$(printf '%s\n' "$SCRIPT" | base64 -w0)"
REMOTE="/tmp/kaisa-deploy-${GITHUB_RUN_ID:-manual}.sh"
# SSM 은 root 로 실행 — 레포·docker 권한이 ubuntu 기준이라 ubuntu 로 넘긴다.
RUN="echo $B64 | base64 -d > $REMOTE && chmod 755 $REMOTE && sudo -iu ubuntu bash $REMOTE; rc=\$?; rm -f $REMOTE; exit \$rc"
PARAMS="$(jq -nc --arg c "$RUN" '{commands: [$c], executionTimeout: ["1800"]}')"

CMD_ID="$(aws ssm send-command \
  --instance-ids "$INSTANCE_ID" \
  --document-name AWS-RunShellScript \
  --comment "deploy $TAG" \
  --parameters "$PARAMS" \
  --query Command.CommandId --output text)"
echo "SSM command: $CMD_ID → $INSTANCE_ID"

STATUS=Pending
for _ in $(seq 1 180); do  # 최대 15분
  sleep 5
  STATUS="$(aws ssm get-command-invocation --command-id "$CMD_ID" --instance-id "$INSTANCE_ID" \
    --query Status --output text 2>/dev/null || echo Pending)"
  case "$STATUS" in Pending|InProgress|Delayed) continue ;; *) break ;; esac
done

# 출력은 SSM 이 앞쪽 24,000자까지만 돌려준다 (배포 로그는 이 안에 들어온다).
echo "──── stdout ────"
aws ssm get-command-invocation --command-id "$CMD_ID" --instance-id "$INSTANCE_ID" \
  --query StandardOutputContent --output text
echo "──── stderr ────"
aws ssm get-command-invocation --command-id "$CMD_ID" --instance-id "$INSTANCE_ID" \
  --query StandardErrorContent --output text

if [ "$STATUS" != "Success" ]; then
  echo "❌ 배포 실패 (SSM status: $STATUS)"
  exit 1
fi
