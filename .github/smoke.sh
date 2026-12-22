#!/usr/bin/env bash
# Builds and starts Paylix in Docker as SELFHOST.md says, with a local chain in
# place of a public one, and checks what an operator relies on. Needs only Docker.
#   bash .github/smoke.sh          KEEP=1 leaves it running
set -euo pipefail
cd "$(dirname "$0")/.."
[ ! -e .env ] || { echo "There is a .env here and this test writes its own."; exit 1; }

export COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME:-paylix-smoke}
export COMPOSE_PATH_SEPARATOR=: COMPOSE_FILE=docker-compose.yml:.github/smoke.yml
export MSYS_NO_PATHCONV=1 # Git Bash would rewrite paths inside the containers

finish() {
  status=$?
  if [ $status != 0 ]; then docker compose logs --tail 60 || true; fi
  if [ -z "${KEEP:-}" ]; then
    docker compose down --volumes --timeout 10 || true
    rm -f .env
  fi
  exit $status
}
trap finish EXIT
fail() { echo "FAILED: $*"; exit 1; }
set_env() { sed "s|^$1=.*|$1=$2|" .env > .env.next && mv .env.next .env; }

echo "== Settings"
cp .env.example .env
set_env BETTER_AUTH_SECRET "$(head -c 32 /dev/urandom | base64)"
set_env NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID 00000000000000000000000000000000
if docker compose config >/dev/null 2>&1; then fail "it starts without a database password"; fi
set_env DB_PASSWORD "$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"

echo "== Contracts"
docker compose up -d --quiet-pull chain
in_chain() { docker compose exec -T -w /contracts "$@"; }
key() { in_chain chain cast wallet private-key "test test test test test test test test test test test junk" "$1"; }
address() { in_chain chain cast wallet address "$1"; }
docker compose cp packages/contracts chain:/contracts >/dev/null
deployer=$(key 0) keeper=$(key 2)
# Not one of anvil's: those are public, and some packages in the images carry them.
relayer=0x$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
in_chain chain cast rpc anvil_setBalance "$(address "$relayer")" 0x56bc75e2d63100000 >/dev/null
in_chain -e DEPLOYER_PRIVATE_KEY="$deployer" -e PLATFORM_WALLET="$(address "$(key 3)")" \
  -e RELAYER_ADDRESS="$(address "$relayer")" -e KEEPER_ADDRESS="$(address "$keeper")" \
  chain forge script script/DeployTestnet.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --slow >/dev/null
deployed() {
  in_chain chain cat broadcast/DeployTestnet.s.sol/84532/run-latest.json | tr -d ' \n' |
    grep -oE "\"contractName\":\"$1\",\"contractAddress\":\"0x[0-9a-fA-F]{40}" | head -1 | grep -oE '0x[0-9a-fA-F]{40}'
}
set_env BASE_SEPOLIA_RPC_URL http://chain:8545
set_env BASE_SEPOLIA_PAYMENT_VAULT "$(deployed PaymentVault)"
set_env BASE_SEPOLIA_SUBSCRIPTION_MANAGER "$(deployed SubscriptionManager)"
set_env NEXT_PUBLIC_MOCK_USDC_ADDRESS "$(deployed MockUSDC)"
set_env RELAYER_PRIVATE_KEY "$relayer"
set_env KEEPER_PRIVATE_KEY "$keeper"
set_env MOCK_USDC_MINTER_PRIVATE_KEY "$deployer"
# A key that has no business here, as in files made from an older example.
echo "MAINNET_DEPLOYER_PRIVATE_KEY=$deployer" >> .env

echo "== Start"
docker compose up -d --build --wait --wait-timeout 180

echo "== Health"
health() { docker compose exec -T web wget -qO- http://127.0.0.1:3000/api/health; }
for _ in $(seq 60); do health >/dev/null 2>&1 && break; sleep 1; done
health || fail "/api/health is not 200"
echo

echo "== Ports"
published=$(docker compose ps --format '{{.Service}} {{.Ports}}' | grep -- '->' || true)
echo "$published"
[ "$(grep -c . <<< "$published")" = 1 ] && grep -q '^web 127\.0\.0\.1:' <<< "$published" ||
  fail "only the web app may be published, and only on 127.0.0.1"

echo "== Keys and users"
inside() { docker compose exec -T "$1" sh -c "$2"; }
for service in web indexer; do
  [ "$(inside $service 'id -u')" != 0 ] || fail "$service runs as root"
  [ -z "$(inside $service 'echo $MAINNET_DEPLOYER_PRIVATE_KEY$DB_PASSWORD')" ] || fail "$service has the deployer's key"
done
[ -z "$(inside web 'echo $KEEPER_PRIVATE_KEY')" ] || fail "web has the keeper's key"
[ -z "$(inside indexer 'echo $MOCK_USDC_MINTER_PRIVATE_KEY')" ] || fail "indexer has the minter's key"
secret=$(grep '^BETTER_AUTH_SECRET=' .env | cut -d= -f2-)
for service in web indexer; do
  image=$(docker inspect --format '{{.Image}}' "$(docker compose ps -q $service)")
  leaks=(-F -e "${relayer#0x}" -e "$secret")
  ! grep -q "${leaks[@]}" <<< "$(docker history --no-trunc "$image")" || fail "a secret is in the history of $service"
  # 1 is "not found"; anything else is a find or a check that did not run.
  code=0; docker run --rm --entrypoint grep "$image" -rq "${leaks[@]}" /app || code=$?
  [ $code = 1 ] || fail "a secret is in the image of $service, or it could not be searched ($code)"
  if docker run --rm --entrypoint sh "$image" -c 'find /app -name ".env*" -not -path "*/node_modules/*" | grep .'; then
    fail "an .env file is in the image of $service"
  fi
done
inside web 'touch apps/web/public/uploads/test' || fail "logos cannot be saved"

echo "== Stop"
docker compose stop --timeout 180 indexer
grep -q 'Shutdown complete' <<< "$(docker compose logs --tail 5 indexer)" || fail "the indexer did not get the stop signal"
echo "All good."
