---------------------------- MODULE PlanApproval ----------------------------
\* TLA+ model of the plan submit / approve / reject saga (plan.js:373-810).
\* Handlers are split into the same read -> decide -> write steps as the code;
\* every step is an independent store write, so two handlers can interleave
\* between any two steps. No CAS / expectedVersion is used anywhere in this saga.
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS MaxPlanVersions

VARIABLES pstatus, planV, approvedV, treeRev, gate, cs,
          aPhase, aReadV, aReadTree, rPhase, rReadV

vars == << pstatus, planV, approvedV, treeRev, gate, cs,
          aPhase, aReadV, aReadTree, rPhase, rReadV >>

Versions == 1..MaxPlanVersions

Init ==
  /\ pstatus = "planning"
  /\ planV = 0
  /\ approvedV = 0
  /\ treeRev = 0
  /\ gate = [v \in Versions |-> "none"]
  /\ cs = [v \in Versions |-> "none"]
  /\ aPhase = "idle"
  /\ aReadV = 0
  /\ aReadTree = 0
  /\ rPhase = "idle"
  /\ rReadV = 0

Submit ==
  /\ planV < MaxPlanVersions
  /\ planV' = planV + 1
  /\ treeRev' = treeRev + 1
  /\ approvedV' = 0
  /\ pstatus' = "awaiting"
  /\ gate' = [v \in Versions |->
       IF v = planV + 1 THEN "awaiting"
       ELSE IF gate[v] = "awaiting" THEN "cancelled" ELSE gate[v]]
  /\ cs' = [v \in Versions |->
       IF v = planV + 1 THEN "pending"
       ELSE IF cs[v] = "pending" THEN "superseded" ELSE cs[v]]
  /\ UNCHANGED <<aPhase, aReadV, aReadTree, rPhase, rReadV>>

ApproveRead ==
  /\ aPhase = "idle"
  /\ pstatus = "awaiting"
  /\ gate[planV] = "awaiting"
  /\ aPhase' = "read"
  /\ aReadV' = planV
  /\ aReadTree' = treeRev
  /\ UNCHANGED <<pstatus, planV, approvedV, treeRev, gate, cs, rPhase, rReadV>>

ApproveHashCheck ==
  /\ aPhase = "read"
  /\ treeRev = aReadTree
  /\ aPhase' = "hashok"
  /\ UNCHANGED <<pstatus, planV, approvedV, treeRev, gate, cs, aReadV, aReadTree, rPhase, rReadV>>

ApproveDecision ==
  /\ aPhase = "hashok"
  /\ aPhase' = "decided"
  /\ UNCHANGED <<pstatus, planV, approvedV, treeRev, gate, cs, aReadV, aReadTree, rPhase, rReadV>>

ApproveGate ==
  /\ aPhase = "decided"
  /\ aPhase' = "gate"
  /\ gate' = [gate EXCEPT ![aReadV] = "done"]
  /\ UNCHANGED <<pstatus, planV, approvedV, treeRev, cs, aReadV, aReadTree, rPhase, rReadV>>

ApproveChangeset ==
  /\ aPhase = "gate"
  /\ aPhase' = "cs"
  /\ cs' = [cs EXCEPT ![aReadV] = "applied"]
  /\ UNCHANGED <<pstatus, planV, approvedV, treeRev, gate, aReadV, aReadTree, rPhase, rReadV>>

ApproveProject ==
  /\ aPhase = "cs"
  /\ aPhase' = "done"
  /\ pstatus' = "running"
  /\ approvedV' = aReadV
  /\ UNCHANGED <<planV, treeRev, gate, cs, aReadV, aReadTree, rPhase, rReadV>>

RejectRead ==
  /\ rPhase = "idle"
  /\ pstatus = "awaiting"
  /\ rPhase' = "read"
  /\ rReadV' = planV
  /\ UNCHANGED <<pstatus, planV, approvedV, treeRev, gate, cs, aPhase, aReadV, aReadTree>>

RejectDecision ==
  /\ rPhase = "read"
  /\ rPhase' = "decided"
  /\ UNCHANGED <<pstatus, planV, approvedV, treeRev, gate, cs, aPhase, aReadV, aReadTree, rReadV>>

RejectGate ==
  /\ rPhase = "decided"
  /\ rPhase' = "gate"
  /\ gate' = [gate EXCEPT ![rReadV] = "cancelled"]
  /\ UNCHANGED <<pstatus, planV, approvedV, treeRev, cs, aPhase, aReadV, aReadTree, rReadV>>

RejectChangeset ==
  /\ rPhase = "gate"
  /\ rPhase' = "cs"
  /\ cs' = [cs EXCEPT ![rReadV] = "rejected"]
  /\ UNCHANGED <<pstatus, planV, approvedV, treeRev, gate, aPhase, aReadV, aReadTree, rReadV>>

RejectProject ==
  /\ rPhase = "cs"
  /\ rPhase' = "done"
  /\ pstatus' = "planning"
  /\ approvedV' = 0
  /\ UNCHANGED <<planV, treeRev, gate, cs, aPhase, aReadV, aReadTree, rReadV>>

Next ==
  \/ Submit \/ ApproveRead \/ ApproveHashCheck \/ ApproveDecision
  \/ ApproveGate \/ ApproveChangeset \/ ApproveProject
  \/ RejectRead \/ RejectDecision \/ RejectGate \/ RejectChangeset \/ RejectProject

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ pstatus \in {"planning", "awaiting", "running"}
  /\ planV \in 0..MaxPlanVersions
  /\ approvedV \in 0..MaxPlanVersions
  /\ treeRev \in 0..MaxPlanVersions
  /\ \A v \in Versions : gate[v] \in {"none", "awaiting", "done", "cancelled"}
  /\ \A v \in Versions : cs[v] \in {"none", "pending", "applied", "rejected", "superseded"}

RunningLatestPlan ==
  pstatus = "running" =>
    /\ approvedV = planV
    /\ gate[planV] = "done"
    /\ cs[planV] = "applied"

RunningHasAppliedChangeset ==
  pstatus = "running" => cs[planV] = "applied"

PlanningClean ==
  pstatus = "planning" =>
    /\ approvedV = 0
    /\ (planV = 0 \/ (gate[planV] # "done" /\ cs[planV] # "applied"))

ApprovedBound ==
  approvedV > 0 => (gate[approvedV] = "done" /\ cs[approvedV] = "applied")

SinglePendingGate ==
  Cardinality({v \in Versions : gate[v] = "awaiting"}) <= 1

====