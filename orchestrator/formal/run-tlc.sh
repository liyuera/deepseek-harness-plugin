#!/usr/bin/env bash
# 穷举运行全部 TLA+ 模型（TLC）。需要 java >= 17。
set -uo pipefail
cd "$(dirname "$0")/tla"
JAR="../tools/tla2tools.jar"
if [ ! -f "$JAR" ]; then
  echo "missing $JAR"
  exit 1
fi
if ! command -v java >/dev/null 2>&1; then echo "java not found"; exit 1; fi
run() {
  local model="$1" cfg="$2"
  local log="../report/tlc-logs/${cfg}.log"
  mkdir -p ../report/tlc-logs
  java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -config "${cfg}.cfg" -workers 2 \
    -metadir "/tmp/tla-meta-${cfg}" "${model}.tla" > "$log" 2>&1
  local result
  if grep -q "Error: Invariant" "$log"; then
    result="VIOLATED $(grep -o 'Invariant [A-Za-z0-9_]*' "$log" | head -1)"
  elif grep -q "No error has been found" "$log"; then
    result="PASS"
  else result="ERROR"; fi
  local states
  states=$(grep -o '[0-9,]* distinct states found' "$log" | tail -1)
  printf '%-22s %-10s %s\n' "$cfg" "$result" "$states"
}
echo "== NodeLifecycle =="
for cfg in Node_Owned Node_OwnedNoCrash Node_Pause Node_Approved Node_Checks Node_Capacity Node_TypeOK; do run NodeLifecycle "$cfg"; done
echo "== PlanApproval =="
for cfg in Plan_RunningLatest Plan_RunningCS Plan_PlanningClean Plan_ApprovedBound Plan_SingleGate Plan_TypeOK; do run PlanApproval "$cfg"; done
echo "== MergeQueue =="
for cfg in Merge_DoneLocked Merge_AppliedCommitted Merge_DoneProject Merge_DirectWrite Merge_TwoWriter Merge_Stranded Merge_TypeOK; do run MergeQueue "$cfg"; done
echo "== ChangesetApply =="
for cfg in CS_NoPartial CS_SingleUse CS_AppliedAtTarget CS_TypeOK; do run ChangesetApply "$cfg"; done
