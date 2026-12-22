#!/usr/bin/env bash
# Runs the Cosmos DB emulator tests (server/tests/RecipeVault.CosmosTests) in batches, each
# against a freshly started emulator. CI runs this; it runs the same way locally (Docker needed).
#
# Why batches: the Linux emulator crashes inside its own HTTP stack ("Last Chance", exit 1, not
# out of memory) under the load of one long run. Reproduced locally on 2026-12-20 with CI's
# settings (same digest, 4 CPUs, 16 GB, one partition): each of the two heaviest tests run alone
# 15 times never crashed it, while the whole suite, and the suite without those two, crashed it
# on the second run.
#
# Nothing about the tests changes: every test runs, with every assertion, once. The last batch
# runs every emulator test the named batches do not, so a new test class can never be left out,
# and every batch, the last included, must run at least one test, so a renamed class or a broken
# filter cannot make tests vanish silently.
#
# Needs COSMOS_EMULATOR_KEY (the key the emulator is started with and the tests use) and a
# built test project (CONFIGURATION, default Release; run with --no-build).
# COSMOS_EMULATOR_DOCKER_ARGS, optional, adds docker run options: locally, "--cpus 4 --memory 16g"
# gives the emulator what a GitHub runner has.
#
# Which tests: every emulator test by default. COSMOS_TEST_EXCLUDE, a test filter clause such as
# "EmulatorLargeBatch!=true", is added to every batch (CI's blocking check leaves out the tests
# marked EmulatorLargeBatch; see EmulatorLargeBatch.cs). COSMOS_TEST_ONLY, a clause such as
# "EmulatorLargeBatch=true", instead runs just those tests as one batch, which must run at least one.
#
# One batch: COSMOS_TEST_BATCH, an entry of BATCHES below or "the rest", runs only that batch, with
# the same filter, number and retry as in a whole run; a name that is neither fails. CI runs each
# batch in a job of its own this way. Changing BATCHES means changing the cosmos job's matrix in
# .github/workflows/ci.yml too: scripts/test_cosmos_batches.py, which that job runs, fails if not.
#
# Retry: with COSMOS_RETRY_CONNECTION_ERRORS=1 (CI's blocking check sets it; nothing else does),
# a named batch that failed is run once more, on a fresh emulator, ONLY when every failed test
# failed from an emulator fault, read from the batch's .trx by scripts/trx-only-connection-errors.py:
# the emulator's dropped connection (HttpIOException, ResponseEnded), a request it timed out (the
# Cosmos client throws RequestTimeout (408); a test asserting on a 408 status is NOT retried),
# or, when Docker reports the emulator container exited or dead after the batch (it crashed),
# the lost and refused connections a crash leaves behind. Any other failure fails at once, and a
# retry that fails fails the run. Every test still runs with every assertion; the retry runs the
# whole batch again and must pass all of it. Each retry prints a warning (and a line in the job
# summary) and keeps both attempts' logs, the second as <n>-<batch>-retry.*, so how often it
# happens stays visible. The soak workflow does not set it: it measures the emulator as it is.
#
# Logs are kept, never deleted: each run writes cosmos-test-logs/<UTC time>/ (gitignored; CI uploads
# it). Per batch: <n>-<batch>.log, the test output listing every test in the order it ran with its
# result and time; <n>-<batch>.trx, the same with each test's start and end time; and
# <n>-<batch>-emulator.log, the emulator's whole log and final state. Delete the folder yourself
# once you no longer need it. COSMOS_TEST_LOG_DIR sets another folder.
set -euo pipefail

: "${COSMOS_EMULATOR_KEY:?COSMOS_EMULATOR_KEY must be set}"
export COSMOS_EMULATOR_ENDPOINT="${COSMOS_EMULATOR_ENDPOINT:-https://localhost:8081}"
CONFIGURATION="${CONFIGURATION:-Release}"
PROJECT=server/tests/RecipeVault.CosmosTests
NAMESPACE=RecipeVault.CosmosTests
CONTAINER=cosmos-emulator-batch
LOG_DIR="${COSMOS_TEST_LOG_DIR:-cosmos-test-logs/$(date -u +%Y%m%d-%H%M%S)}"
mkdir -p "$LOG_DIR"
LOG_DIR="$(cd "$LOG_DIR" && pwd)"
batch_number=0
# The script's own stdout, for warnings printed from inside a function whose stdout is captured.
exec 3>&1

# azure-cosmos-emulator:latest as of 2026-12-19, pinned by digest so the emulator cannot change
# under the tests. The tests strip a header this version rejects (StripSerializationFormatsHandler).
# One partition, since the tests use one container.
IMAGE=mcr.microsoft.com/cosmosdb/linux/azure-cosmos-emulator@sha256:9a4f69121f20c1d6502db84625c71ebb441ab61b01880a7b2d3d8031c6dac429

# Test classes per batch, space-separated.
BATCHES=(
  "CosmosIdempotencyTests"
  "CosmosRecipeRepositoryTests CosmosRecipeRepositoryContractTests"
  "CosmosVersionsAndLimitsTests"
  "SampleSeedingTests"
)

start_emulator() {
  # A container left by an earlier, interrupted run; usually there is none, so this may fail.
  docker rm --force "$CONTAINER" >/dev/null 2>&1 || true
  local extra=()
  read -r -a extra <<<"${COSMOS_EMULATOR_DOCKER_ARGS:-}"
  AZURE_COSMOS_EMULATOR_KEY="$COSMOS_EMULATOR_KEY" docker run --detach --name "$CONTAINER" "${extra[@]}" \
    --publish 8081:8081 --publish 10250-10255:10250-10255 \
    --env AZURE_COSMOS_EMULATOR_PARTITION_COUNT=1 \
    --env AZURE_COSMOS_EMULATOR_ENABLE_DATA_PERSISTENCE=false \
    --env AZURE_COSMOS_EMULATOR_KEY \
    "$IMAGE" >/dev/null
}

# The emulator's whole log, whether it died or was killed for memory, its memory use, and the
# machine's CPUs and memory. Each command is diagnostics only: if docker cannot answer (the
# container is already gone), that is itself the evidence, and it must not stop the test run.
emulator_evidence() {
  docker logs "$CONTAINER" 2>&1 || echo "(docker logs failed: container gone?)"
  echo "--- state"
  docker inspect --format 'status={{.State.Status}} oomKilled={{.State.OOMKilled}} exitCode={{.State.ExitCode}} startedAt={{.State.StartedAt}} finishedAt={{.State.FinishedAt}}' "$CONTAINER" || echo "(docker inspect failed)"
  docker stats --no-stream --format 'cpu={{.CPUPerc}} mem={{.MemUsage}}' "$CONTAINER" 2>/dev/null || echo "(docker stats failed: container not running)"
  echo "CPUs: $(nproc 2>/dev/null || echo unknown)"
  free -m 2>/dev/null || echo "(free not available)"
}

# The log file name for a batch: letters and digits only, since the trx logger rejects a file
# name with "=" in it, and then no test runs. $3 is a suffix such as "-retry".
batch_base() {
  echo "$1-${2//[^A-Za-z0-9]/+}${3:-}"
}

# Runs one filter against a fresh emulator; prints "<total> <exit code> <crashed>", where crashed
# is 1 when Docker reports the emulator container exited or dead once the tests are done (it
# should still be running), else 0. Keeps all its logs.
run_batch() {
  local number="$1" name="$2" filter="$3" suffix="${4:-}" base status total state crashed=0
  base="$(batch_base "$number" "$name" "$suffix")"
  echo "==> Batch: $name (logs: $LOG_DIR/$base.*)" >&2
  start_emulator
  # The fixture waits up to about 3 minutes for the emulator to accept requests.
  # verbosity=normal lists every test, passed or failed, in the order it finished, with its time.
  set +e
  dotnet test "$PROJECT" -c "$CONFIGURATION" --no-build --nologo --filter "$filter" \
    --logger "console;verbosity=normal" \
    --logger "trx;LogFileName=$base.trx" --results-directory "$LOG_DIR" \
    2>&1 | tee "$LOG_DIR/$base.log" >&2
  status="${PIPESTATUS[0]}"
  set -e
  # "Total tests: N" at normal verbosity ("Total: N" at the default); no line means 0, which fails.
  total="$(grep -oE 'Total( tests)?: +[0-9]+' "$LOG_DIR/$base.log" | grep -oE '[0-9]+' | tail -1 || true)"
  emulator_evidence >"$LOG_DIR/$base-emulator.log" 2>&1
  # From Docker itself, never from the emulator's log text, which the emulator writes. If inspect
  # fails the container is gone for another reason; that is not counted as a crash.
  state="$(docker inspect --format '{{.State.Status}}' "$CONTAINER" 2>/dev/null || echo unknown)"
  case "$state" in exited|dead) crashed=1 ;; esac
  if [ "$status" -ne 0 ]; then
    echo "::group::Emulator log and state ($base)" >&2
    tail -n 400 "$LOG_DIR/$base-emulator.log" >&2
    echo "::endgroup::" >&2
  fi
  # The container may already be gone; removing it is cleanup only, so a failure is not an error.
  docker rm --force "$CONTAINER" >/dev/null 2>&1 || true
  echo "${total:-0} $status $crashed"
}

# python3 on GitHub's runners; on Windows python3 can be a Store stub that only prints a message.
python_command() {
  local candidate
  for candidate in python3 python; do
    if "$candidate" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)' >/dev/null 2>&1; then
      echo "$candidate"
      return 0
    fi
  done
  return 1
}

# run_batch, plus the one retry described at the top. Prints "<total> <exit code>" of the attempt
# that counts: the retry's, when there was one.
run_batch_with_retry() {
  local number="$1" name="$2" filter="$3" total status crashed trx python reason crash_flag=()
  read -r total status crashed < <(run_batch "$number" "$name" "$filter")
  if [ "$status" -ne 0 ] && [ "$total" -gt 0 ] && [ "${COSMOS_RETRY_CONNECTION_ERRORS:-}" = 1 ]; then
    trx="$LOG_DIR/$(batch_base "$number" "$name").trx"
    [ "$crashed" = 1 ] && crash_flag=(--emulator-crashed)
    if ! python="$(python_command)"; then
      echo "::error::Batch '$name' failed and Python 3.8+ is not available to check whether a retry is allowed; not retrying." >&3
    elif reason="$("$python" -I "$(dirname "$0")/trx-only-connection-errors.py" "${crash_flag[@]}" "$trx")"; then
      echo "::warning::Batch '$name' failed only from an emulator fault ($reason). Running it once more on a fresh emulator; the first attempt's logs are kept." >&3
      if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
        echo "- Retried Cosmos DB batch \`$name\` once: $reason" >>"$GITHUB_STEP_SUMMARY"
      fi
      read -r total status crashed < <(run_batch "$number" "$name" "$filter" "-retry")
      echo "    $name (retry): $total tests, exit $status" >&3
    else
      echo "    $name: not retried ($reason)" >&3
    fi
  fi
  echo "$total $status"
}

failed=0
sum=0
only_batch="${COSMOS_TEST_BATCH:-}"

if [ -n "$only_batch" ]; then
  known=0
  for batch in "${BATCHES[@]}" "the rest"; do
    if [ "$batch" = "$only_batch" ]; then known=1; fi
  done
  if [ "$known" -eq 0 ] || [ -n "${COSMOS_TEST_ONLY:-}" ]; then
    echo "::error::COSMOS_TEST_BATCH '$only_batch' is not a batch of this script, or COSMOS_TEST_ONLY is set too"
    exit 1
  fi
fi

if [ -n "${COSMOS_TEST_ONLY:-}" ]; then
  read -r total status _ < <(run_batch 1 "only $COSMOS_TEST_ONLY" "Category=CosmosEmulator&($COSMOS_TEST_ONLY)")
  echo "    only $COSMOS_TEST_ONLY: $total tests, exit $status"
  if [ "$total" -eq 0 ]; then
    echo "::error::'$COSMOS_TEST_ONLY' selected no tests; was the trait renamed?"
    failed=1
  fi
  [ "$status" -eq 0 ] || failed=1
  echo "==> $total Cosmos DB emulator tests ran in total"
  echo "==> Logs kept in $LOG_DIR"
  exit "$failed"
fi

exclude="${COSMOS_TEST_EXCLUDE:+&($COSMOS_TEST_EXCLUDE)}"
rest="Category=CosmosEmulator$exclude"
for batch in "${BATCHES[@]}"; do
  filter=""
  for class in $batch; do
    filter="${filter:+$filter|}FullyQualifiedName~$NAMESPACE.$class."
    rest="$rest&FullyQualifiedName!~$NAMESPACE.$class."
  done
  batch_number=$((batch_number + 1))
  # Skipped only after its classes are taken out of "the rest": another job runs it.
  if [ -n "$only_batch" ] && [ "$only_batch" != "$batch" ]; then continue; fi
  read -r total status < <(run_batch_with_retry "$batch_number" "$batch" "Category=CosmosEmulator$exclude&($filter)")
  echo "    $batch: $total tests, exit $status"
  if [ "$total" -eq 0 ]; then
    echo "::error::Batch '$batch' ran no tests; was a test class renamed?"
    failed=1
  fi
  [ "$status" -eq 0 ] || failed=1
  sum=$((sum + total))
done

# Every emulator test not in a named batch. Several classes are only here (for example
# CosmosRecipePagesTests), so no tests means the filter is broken. If every class is ever named
# in BATCHES, remove this check on purpose.
batch_number=$((batch_number + 1))
if [ -z "$only_batch" ] || [ "$only_batch" = "the rest" ]; then
  read -r total status < <(run_batch_with_retry "$batch_number" "the rest" "$rest")
  echo "    the rest: $total tests, exit $status"
  if [ "$total" -eq 0 ]; then
    echo "::error::Batch 'the rest' ran no tests; is the filter broken, or is every test class now in a named batch?"
    failed=1
  fi
  [ "$status" -eq 0 ] || failed=1
  sum=$((sum + total))
fi

echo "==> $sum Cosmos DB emulator tests ran in total"
echo "==> Logs kept in $LOG_DIR"
exit "$failed"
