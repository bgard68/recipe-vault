#!/usr/bin/env bash
# Runs PostgreSQL tests (server/tests/RecipeVault.PostgresTests, or another project) against a PostgreSQL of their own, in
# a container that this script starts and removes. Needs Docker and the .NET SDK. Nothing is contacted but
# Docker and, when the image is not here yet, its registry.
#
# The container listens on 127.0.0.1 only, on a port Docker picks, with a password made for this run. Its
# data is in memory and gone with it. Each run of the tests makes a database of its own in it.
#
# POSTGRES_TEST_PROJECT     the project in server/tests to run (default RecipeVault.PostgresTests)
# POSTGRES_TEST_RUNS        how many runs in a row (default 1); all are run, and the script fails if one did. RecipeVault.PostgresTests
#                           leaves about 1 GB in the container each time, which is in memory: start the script again for many
# POSTGRES_TEST_FILTER      a test filter, such as FullyQualifiedName~ConcurrencyTests
# POSTGRES_TEST_ARTIFACTS   a folder for the build output, when somebody else builds the same sources
# POSTGRES_TEST_CONTAINER   the container's name (default rv-postgres-tests); two at once need two names
# POSTGRES_TEST_LOG_DIR     where the logs go (default postgres-test-logs/<UTC time>); never deleted here
# CONFIGURATION             Debug or Release (default Release)
#
# Only for RecipeVault.PostgresApiTests:
# RECIPEVAULT_IDLE_SECONDS  how long to watch that an app nobody uses leaves the database alone (default 30).
#                           What happens every few minutes needs 330, with the filter
#                           FullyQualifiedName~An_app_that_nobody_uses
set -euo pipefail

# The major version that Neon gives a new project. The digest is that of postgres:18 (18.7).
IMAGE='postgres:18@sha256:64c8b0d31e4ab6ea665e8426ea406a94bf52de3c05b3a4a8bf713704eefa9328'
CONTAINER="${POSTGRES_TEST_CONTAINER:-rv-postgres-tests}"
CONFIGURATION="${CONFIGURATION:-Release}"
RUNS="${POSTGRES_TEST_RUNS:-1}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT="$ROOT/server/tests/${POSTGRES_TEST_PROJECT:-RecipeVault.PostgresTests}"
LOG_DIR="${POSTGRES_TEST_LOG_DIR:-$ROOT/postgres-test-logs/$(date -u +%Y%m%d-%H%M%S)}"
mkdir -p "$LOG_DIR"

if ! [[ "$RUNS" =~ ^[1-9][0-9]*$ ]]; then
  echo "POSTGRES_TEST_RUNS must be a number from 1: $RUNS" >&2
  exit 2
fi

build=(-c "$CONFIGURATION")
if [ -n "${POSTGRES_TEST_ARTIFACTS:-}" ]; then
  build+=(--artifacts-path "$POSTGRES_TEST_ARTIFACTS")
fi

filter=()
if [ -n "${POSTGRES_TEST_FILTER:-}" ]; then
  filter=(--filter "$POSTGRES_TEST_FILTER")
fi

dotnet build "$PROJECT" "${build[@]}"

# Through the environment, so the password is in no command line.
POSTGRES_PASSWORD="$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
export POSTGRES_PASSWORD

# Fails when there is a container of that name already, which is then somebody else's and stays.
# MSYS_NO_PATHCONV: Git Bash on Windows would make a Windows path of /var/lib/postgresql.
# /small is a second, small disk that a test fills up; 999 is the image's postgres user, who has to own it.
# max_connections: RecipeVault.PostgresApiTests runs many apps at once, each with a pool of its own.
id="$(MSYS_NO_PATHCONV=1 docker run --detach --name "$CONTAINER" --env POSTGRES_PASSWORD \
  --publish 127.0.0.1::5432 --tmpfs /var/lib/postgresql --tmpfs /small:size=24m,uid=999,gid=999,mode=0700 \
  "$IMAGE" -c max_connections=300)"

finish() {
  docker logs "$id" > "$LOG_DIR/server.log" 2>&1 || echo "The server's log could not be read." >&2
  docker rm --force "$id" > /dev/null
}
trap finish EXIT

# Over TCP: while the image sets itself up, its server answers only on the socket inside the container.
ready=
for _ in $(seq 1 60); do
  if docker exec "$id" pg_isready --quiet --host 127.0.0.1 --username postgres; then
    ready=1
    break
  fi
  sleep 1
done
if [ -z "$ready" ]; then
  echo "PostgreSQL did not start within a minute. Its log: $LOG_DIR/server.log" >&2
  exit 1
fi

address="$(docker port "$id" 5432/tcp | head -n 1)"
export RECIPEVAULT_POSTGRES_TESTS="Host=127.0.0.1;Port=${address##*:};Database=postgres;Username=postgres;Password=$POSTGRES_PASSWORD"

failed=0
for run in $(seq 1 "$RUNS"); do
  echo "Run $run of $RUNS"
  if ! dotnet test "$PROJECT" "${build[@]}" --no-build "${filter[@]}" \
    --logger "console;verbosity=normal" --logger "trx;LogFileName=run-$run.trx" --results-directory "$LOG_DIR" \
    2>&1 | tee "$LOG_DIR/run-$run.log"; then
    failed=$((failed + 1))
  fi
done

echo "$failed of $RUNS runs had failures. Logs: $LOG_DIR"
[ "$failed" -eq 0 ]
