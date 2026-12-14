---------------------------- MODULE NodeLifecycle ----------------------------
\* TLA+ model of the orchestrator node/attempt/control-plane state machine.
\* Extracted from src/host/engine/{state,scheduler,controller,attempt,recovery,
\* governance,budget}.js. Every action below corresponds to a real store
\* transition or an interleaving point between two async handler steps.
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS Nodes, Workers, MaxRetries, MaxCorrections, AllowCrash

VARIABLES pstatus, approved, runtime, timer, ns, dispatching, view,
          failures, corrections, passed, humanOk, startedWhilePaused,
          reserved, budget

vars == << pstatus, approved, runtime, timer, ns, dispatching, view,
          failures, corrections, passed, humanOk, startedWhilePaused,
          reserved, budget >>

Active == {"queued", "running", "verifying"}

Init ==
  /\ pstatus = "planning"
  /\ approved = 0
  /\ runtime = FALSE
  /\ timer = FALSE
  /\ ns = [n \in Nodes |-> "draft"]
  /\ dispatching = {}
  /\ view = [n \in Nodes |-> "none"]
  /\ failures = [n \in Nodes |-> 0]
  /\ corrections = [n \in Nodes |-> 0]
  /\ passed = [n \in Nodes |-> FALSE]
  /\ humanOk = [n \in Nodes |-> FALSE]
  /\ startedWhilePaused = [n \in Nodes |-> FALSE]
  /\ reserved = [n \in Nodes |-> FALSE]
  /\ budget = 1

\* ---- plan / project control plane (plan.js / routes.js / controller.js) ----
SubmitPlan ==
  /\ pstatus = "planning"
  /\ pstatus' = "awaiting"
  /\ UNCHANGED <<approved, runtime, timer, ns, dispatching, view, failures,
                  corrections, passed, humanOk, startedWhilePaused, reserved, budget>>

\* orch_plan accepts a revision while the engine is running; approvedPlanVersion
\* is cleared immediately, but in-flight attempts keep running (attempt.js
\* run() captured the project object earlier).
SubmitRevision ==
  /\ pstatus \in {"running", "paused"}
  /\ pstatus' = "awaiting"
  /\ approved' = 0
  /\ UNCHANGED <<runtime, timer, ns, dispatching, view, failures, corrections,
                  passed, humanOk, startedWhilePaused, reserved, budget>>

ApprovePlan ==
  /\ pstatus = "awaiting"
  /\ pstatus' = "running"
  /\ approved' = 1
  /\ ns' = [n \in Nodes |-> IF ns[n] = "draft" THEN "ready" ELSE ns[n]]
  /\ UNCHANGED <<runtime, timer, dispatching, view, failures, corrections,
                  passed, humanOk, startedWhilePaused, reserved, budget>>

RejectPlan ==
  /\ pstatus = "awaiting"
  /\ pstatus' = "planning"
  /\ approved' = 0
  /\ UNCHANGED <<runtime, timer, ns, dispatching, view, failures, corrections,
                  passed, humanOk, startedWhilePaused, reserved, budget>>

StartEngine ==
  /\ pstatus = "running"
  /\ approved = 1
  /\ runtime = FALSE
  /\ runtime' = TRUE
  /\ timer' = TRUE
  /\ UNCHANGED <<pstatus, approved, ns, dispatching, view, failures, corrections,
                  passed, humanOk, startedWhilePaused, reserved, budget>>

PauseProject ==
  /\ pstatus = "running"
  /\ runtime = TRUE
  /\ pstatus' = "paused"
  /\ runtime' = FALSE
  /\ timer' = FALSE
  /\ UNCHANGED <<approved, ns, dispatching, view, failures, corrections,
                  passed, humanOk, startedWhilePaused, reserved, budget>>

ResumeProject ==
  /\ pstatus = "paused"
  /\ pstatus' = "running"
  /\ runtime' = TRUE
  /\ timer' = TRUE
  /\ UNCHANGED <<approved, ns, dispatching, view, failures, corrections,
                  passed, humanOk, startedWhilePaused, reserved, budget>>

\* controller.stop(): aborts in-flight runNode(s) and blocks running/verifying
\* nodes, but it never touches queued nodes and never clears the dispatching map.
StopProject ==
  /\ pstatus \in {"running", "paused"}
  /\ pstatus' = "paused"
  /\ runtime' = FALSE
  /\ timer' = FALSE
  /\ ns' = [n \in Nodes |-> IF ns[n] \in {"running", "verifying"}
                              THEN "blocked" ELSE ns[n]]
  /\ UNCHANGED <<approved, dispatching, view, failures, corrections, passed,
                  humanOk, startedWhilePaused, reserved, budget>>

RefillBudget ==
  /\ budget < 2
  /\ budget' = 2
  /\ UNCHANGED <<pstatus, approved, runtime, timer, ns, dispatching, view,
                  failures, corrections, passed, humanOk, startedWhilePaused, reserved>>

\* ---- scheduler (scheduler.js planTick + controller.tickNow dispatch) ----
Schedule(n) ==
  /\ runtime /\ timer
  /\ pstatus = "running"
  /\ approved = 1
  /\ ns[n] \in {"ready", "stale"}
  /\ Cardinality({m \in Nodes : ns[m] \in Active}) < Workers
  /\ ns' = [ns EXCEPT ![n] = "queued"]
  /\ dispatching' = dispatching \cup {n}
  /\ view' = [view EXCEPT ![n] = "none"]
  /\ reserved' = [reserved EXCEPT ![n] = FALSE]
  /\ UNCHANGED <<pstatus, approved, runtime, timer, failures, corrections,
                  passed, humanOk, startedWhilePaused, budget>>

\* ---- runNode / attempt executor (host-engine.js + attempt.js) ----
\* runNode() reads the project row BEFORE the budget reservation and passes that
\* snapshot down to executor.run(); interleaving after this read is where stale
\* project views come from.
RunReadProject(n) ==
  /\ n \in dispatching
  /\ ns[n] = "queued"
  /\ view[n] = "none"
  /\ view' = [view EXCEPT ![n] = pstatus]
  /\ UNCHANGED <<pstatus, approved, runtime, timer, ns, dispatching, failures,
                  corrections, passed, humanOk, startedWhilePaused, reserved, budget>>

ReserveOk(n) ==
  /\ n \in dispatching
  /\ ns[n] = "queued"
  /\ view[n] # "none"
  /\ reserved[n] = FALSE
  /\ budget > 0
  /\ budget' = budget - 1
  /\ reserved' = [reserved EXCEPT ![n] = TRUE]
  /\ UNCHANGED <<pstatus, approved, runtime, timer, ns, dispatching, view,
                  failures, corrections, passed, humanOk, startedWhilePaused>>

\* governor.reserveAttempt() failure: project paused(budget-exhausted), node stays
\* queued and is removed from controller's in-memory dispatching map.
ReserveFail(n) ==
  /\ n \in dispatching
  /\ ns[n] = "queued"
  /\ view[n] # "none"
  /\ reserved[n] = FALSE
  /\ budget = 0
  /\ pstatus' = "paused"
  /\ dispatching' = dispatching \ {n}
  /\ UNCHANGED <<approved, runtime, timer, ns, view, failures, corrections,
                  passed, humanOk, startedWhilePaused, reserved, budget>>

RunStart(n) ==
  /\ n \in dispatching
  /\ ns[n] = "queued"
  /\ view[n] = "running"
  /\ reserved[n] = TRUE
  /\ ns' = [ns EXCEPT ![n] = "running"]
  /\ startedWhilePaused' = [startedWhilePaused EXCEPT ![n] = (pstatus = "paused")]
  /\ UNCHANGED <<pstatus, approved, runtime, timer, dispatching, view, failures,
                  corrections, passed, humanOk, reserved, budget>>

\* executor.run() early return "project-not-running": node stays queued forever.
RunNotRunning(n) ==
  /\ n \in dispatching
  /\ ns[n] = "queued"
  /\ view[n] # "none"
  /\ view[n] # "running"
  /\ dispatching' = dispatching \ {n}
  /\ UNCHANGED <<pstatus, approved, runtime, timer, ns, view, failures,
                  corrections, passed, humanOk, startedWhilePaused, reserved, budget>>

SessionFail(n) ==
  /\ n \in dispatching
  /\ ns[n] = "running"
  /\ ns' = [ns EXCEPT ![n] = "blocked"]
  /\ dispatching' = dispatching \ {n}
  /\ UNCHANGED <<pstatus, approved, runtime, timer, view, failures, corrections,
                  passed, humanOk, startedWhilePaused, reserved, budget>>

\* worker / approver turn produced a valid claim: running -> verifying.
ClaimDone(n) ==
  /\ n \in dispatching
  /\ ns[n] = "running"
  /\ ns' = [ns EXCEPT ![n] = "verifying"]
  /\ UNCHANGED <<pstatus, approved, runtime, timer, dispatching, view, failures,
                  corrections, passed, humanOk, startedWhilePaused, reserved, budget>>

\* auto-retryable failure (timeout/crash/no-claim/...): runWithRetry keeps the
\* node in the same runNode and retries while counted failures < MaxRetries.
ClaimBlocked(n) ==
  /\ n \in dispatching
  /\ ns[n] = "running"
  /\ failures[n] < MaxRetries
  /\ ns' = [ns EXCEPT ![n] = "blocked"]
  /\ failures' = [failures EXCEPT ![n] = failures[n] + 1]
  /\ UNCHANGED <<pstatus, approved, runtime, timer, dispatching, view, corrections,
                  passed, humanOk, startedWhilePaused, reserved, budget>>

\* manual failure (session-unavailable/user-abort/...): runWithRetry stops.
ClaimManual(n) ==
  /\ n \in dispatching
  /\ ns[n] = "running"
  /\ ns' = [ns EXCEPT ![n] = "blocked"]
  /\ dispatching' = dispatching \ {n}
  /\ UNCHANGED <<pstatus, approved, runtime, timer, view, failures, corrections,
                  passed, humanOk, startedWhilePaused, reserved, budget>>

\* checks passed: verifying -> done.
ChecksPass(n) ==
  /\ n \in dispatching
  /\ ns[n] = "verifying"
  /\ ns' = [ns EXCEPT ![n] = "done"]
  /\ passed' = [passed EXCEPT ![n] = TRUE]
  /\ dispatching' = dispatching \ {n}
  /\ UNCHANGED <<pstatus, approved, runtime, timer, view, failures, corrections,
                  humanOk, startedWhilePaused, reserved, budget>>

\* checks failed, continuation turn still available.
ChecksContinue(n) ==
  /\ n \in dispatching
  /\ ns[n] = "verifying"
  /\ corrections[n] < MaxCorrections
  /\ corrections' = [corrections EXCEPT ![n] = corrections[n] + 1]
  /\ UNCHANGED <<pstatus, approved, runtime, timer, ns, dispatching, view, failures,
                  passed, humanOk, startedWhilePaused, reserved, budget>>

\* continuation rounds exhausted: awaiting-human (never auto-failed).
ChecksExhaust(n) ==
  /\ n \in dispatching
  /\ ns[n] = "verifying"
  /\ corrections[n] >= MaxCorrections
  /\ ns' = [ns EXCEPT ![n] = "awaiting"]
  /\ dispatching' = dispatching \ {n}
  /\ UNCHANGED <<pstatus, approved, runtime, timer, view, failures, corrections,
                  passed, humanOk, startedWhilePaused, reserved, budget>>

HumanApprove(n) ==
  /\ ns[n] = "awaiting"
  /\ n \notin dispatching
  /\ ns' = [ns EXCEPT ![n] = "done"]
  /\ humanOk' = [humanOk EXCEPT ![n] = TRUE]
  /\ UNCHANGED <<pstatus, approved, runtime, timer, dispatching, view, failures,
                  corrections, passed, startedWhilePaused, reserved, budget>>

HumanReject(n) ==
  /\ ns[n] = "awaiting"
  /\ n \notin dispatching
  /\ ns' = [ns EXCEPT ![n] = "blocked"]
  /\ UNCHANGED <<pstatus, approved, runtime, timer, dispatching, view, failures,
                  corrections, passed, humanOk, startedWhilePaused, reserved, budget>>

\* runWithRetry(): blocked -> ready -> queued -> running, using the stale project
\* snapshot captured by RunReadProject (the closure never re-reads project.status).
RetryReady(n) ==
  /\ n \in dispatching
  /\ ns[n] = "blocked"
  /\ failures[n] < MaxRetries
  /\ ns' = [ns EXCEPT ![n] = "ready"]
  /\ UNCHANGED <<pstatus, approved, runtime, timer, dispatching, view, failures,
                  corrections, passed, humanOk, startedWhilePaused, reserved, budget>>

RetryQueued(n) ==
  /\ n \in dispatching
  /\ ns[n] = "ready"
  /\ failures[n] < MaxRetries
  /\ ns' = [ns EXCEPT ![n] = "queued"]
  /\ UNCHANGED <<pstatus, approved, runtime, timer, dispatching, view, failures,
                  corrections, passed, humanOk, startedWhilePaused, reserved, budget>>

GiveUp(n) ==
  /\ n \in dispatching
  /\ ns[n] = "blocked"
  /\ failures[n] >= MaxRetries
  /\ ns' = [ns EXCEPT ![n] = "failed"]
  /\ dispatching' = dispatching \ {n}
  /\ UNCHANGED <<pstatus, approved, runtime, timer, view, failures, corrections,
                  passed, humanOk, startedWhilePaused, reserved, budget>>

\* human/tool retry (orch_retry / UI retry): blocked|failed -> ready.
ManualRetry(n) ==
  /\ n \notin dispatching
  /\ ns[n] \in {"blocked", "failed"}
  /\ ns' = [ns EXCEPT ![n] = "ready"]
  /\ UNCHANGED <<pstatus, approved, runtime, timer, dispatching, view, failures,
                  corrections, passed, humanOk, startedWhilePaused, reserved, budget>>

\* effect/evidence invalidation marks a done node stale (drift / changeset apply).
MarkStale(n) ==
  /\ n \notin dispatching
  /\ ns[n] = "done"
  /\ ns' = [ns EXCEPT ![n] = "stale"]
  /\ UNCHANGED <<pstatus, approved, runtime, timer, dispatching, view, failures,
                  corrections, passed, humanOk, startedWhilePaused, reserved, budget>>

\* host reload / process crash: recovery.reconcile() interrupts in-flight attempts,
\* queued nodes are NOT reconciled.
Crash ==
  /\ AllowCrash
  /\ runtime = TRUE
  /\ runtime' = FALSE
  /\ timer' = FALSE
  /\ ns' = [n \in Nodes |-> IF ns[n] \in {"running", "verifying"}
                              THEN "blocked" ELSE ns[n]]
  /\ dispatching' = {}
  /\ UNCHANGED <<pstatus, approved, view, failures, corrections, passed, humanOk,
                  startedWhilePaused, reserved, budget>>

Restart ==
  /\ pstatus = "running"
  /\ approved = 1
  /\ runtime = FALSE
  /\ runtime' = TRUE
  /\ timer' = TRUE
  /\ UNCHANGED <<pstatus, approved, ns, dispatching, view, failures, corrections,
                  passed, humanOk, startedWhilePaused, reserved, budget>>

Next ==
  \/ SubmitPlan \/ SubmitRevision \/ ApprovePlan \/ RejectPlan
  \/ StartEngine \/ PauseProject \/ ResumeProject \/ StopProject
  \/ RefillBudget \/ Crash \/ Restart
  \/ \E n \in Nodes :
       ( Schedule(n) \/ RunReadProject(n) \/ ReserveOk(n) \/ ReserveFail(n)
       \/ RunStart(n) \/ RunNotRunning(n) \/ SessionFail(n) \/ ClaimDone(n)
       \/ ClaimBlocked(n) \/ ClaimManual(n) \/ ChecksPass(n) \/ ChecksContinue(n)
       \/ ChecksExhaust(n) \/ HumanApprove(n) \/ HumanReject(n)
       \/ RetryReady(n) \/ RetryQueued(n) \/ GiveUp(n) \/ ManualRetry(n)
       \/ MarkStale(n) )

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
\* Safety invariants. Each one is a property the design claims (see DETAIL.md /
\* README) and TLC either proves within the small bound or returns a trace.
\* ---------------------------------------------------------------------------
TypeOK ==
  /\ pstatus \in {"planning", "awaiting", "running", "paused", "done"}
  /\ approved \in {0, 1}
  /\ runtime \in BOOLEAN
  /\ timer \in BOOLEAN
  /\ \A n \in Nodes : ns[n] \in {"draft", "ready", "queued", "running",
       "verifying", "awaiting", "blocked", "done", "failed", "cancelled", "stale"}
  /\ dispatching \subseteq Nodes
  /\ \A n \in Nodes : view[n] \in {"none", "planning", "awaiting", "running", "paused", "done"}
  /\ \A n \in Nodes : failures[n] \in 0..MaxRetries
  /\ \A n \in Nodes : corrections[n] \in 0..MaxCorrections
  /\ budget \in 0..2

\* A node may only occupy an execution state once its plan is approved.
OnlyApprovedActive ==
  /\ \A n \in Nodes : ns[n] \in {"running", "verifying"} => approved = 1
  /\ \A n \in Nodes : ns[n] = "queued" => approved = 1

\* queue ownership: a queued node with no runNode in flight can never be picked
\* up again (scheduler candidates are ready/stale only).
QueuedOwned ==
  \A n \in Nodes : ns[n] = "queued" => n \in dispatching

\* no attempt may start while the project is paused.
NoStartWhilePaused ==
  \A n \in Nodes : startedWhilePaused[n] = FALSE

\* done must come from machine verification or an explicit human override.
DoneNeedsChecks ==
  \A n \in Nodes : ns[n] = "done" => (passed[n] \/ humanOk[n])

\* scheduler capacity bound.
CapacityBound ==
  Cardinality({m \in Nodes : ns[m] \in Active}) <= Workers

====