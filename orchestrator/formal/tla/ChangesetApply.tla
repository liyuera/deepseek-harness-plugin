---------------------------- MODULE ChangesetApply ----------------------------
\* TLA+ model of the S1/S2 changeset apply saga (src/host/engine/
\* changeset-service.js:368-676). apply() performs: read status + live tree hash
\* -> verify/consume decision -> write requirement ops -> write node ops ->
\* write edge ops -> invalidation -> tree version -> project planVersion ->
\* changeset status. Each step is a separate awaited store write, so two apply
\* calls (or a crash, or a concurrent tree edit) can interleave between them.
EXTENDS Naturals, TLC

VARIABLES
  treeRev,          \* hash/revision of the live task tree (each op bumps it)
  cs, csBase, csTo, \* changeset status + base/target revision (2 ops => +2)
  planV, approvedV, \* project planVersion / approvedPlanVersion
  decision,         \* none | active | consumed
  consumedCount,    \* how many times a decision was consumed (ghost)
  appliedCount,     \* how many times apply() reached status=applied (ghost)
  h1, h2,           \* handler phases: idle|read|consume|op1|ops|done
  use1, use2,       \* handler read the decision while it was still active
  partialLeft,      \* an apply attempt ended leaving the tree half-modified
  b1, t1, b2, t2    \* captured base/target revision per handler

vars == << treeRev, cs, csBase, csTo, planV, approvedV, decision,
          consumedCount, appliedCount, h1, h2, use1, use2, partialLeft,
          b1, t1, b2, t2 >>

Init ==
  /\ treeRev = 0
  /\ cs = "none"
  /\ csBase = 0
  /\ csTo = 0
  /\ planV = 0
  /\ approvedV = 0
  /\ decision = "none"
  /\ consumedCount = 0
  /\ appliedCount = 0
  /\ h1 = "idle" /\ h2 = "idle"
  /\ use1 = FALSE /\ use2 = FALSE
  /\ partialLeft = FALSE
  /\ b1 = 0 /\ t1 = 0 /\ b2 = 0 /\ t2 = 0

\* preview(): build a changeset with two ops from the current live tree; policy
\* may auto-approve (draft) or escalate (pending-approval).
Preview ==
  /\ h1 \in {"idle", "done"}
  /\ h2 \in {"idle", "done"}
  /\ cs \in {"none", "applied", "rejected", "superseded"}
  /\ treeRev < 3
  /\ cs' = "draft"
  /\ csBase' = treeRev
  /\ csTo' = treeRev + 2
  /\ decision' = "none"
  /\ UNCHANGED <<treeRev, planV, approvedV, consumedCount, appliedCount,
                 h1, h2, use1, use2, partialLeft, b1, t1, b2, t2>>

RequestApproval ==
  /\ cs = "draft"
  /\ cs' = "pending"
  /\ UNCHANGED <<treeRev, csBase, csTo, planV, approvedV, decision,
                 consumedCount, appliedCount, h1, h2, use1, use2, partialLeft,
                 b1, t1, b2, t2>>

IssueDecision ==
  /\ cs = "pending"
  /\ decision = "none"
  /\ decision' = "active"
  /\ UNCHANGED <<treeRev, cs, csBase, csTo, planV, approvedV, consumedCount,
                 appliedCount, h1, h2, use1, use2, partialLeft, b1, t1, b2, t2>>

\* getDecision + verifyDecision (subject hash bound to this changeset version).
Read1 ==
  /\ h1 = "idle"
  /\ cs \in {"draft", "pending"}
  /\ treeRev = csBase
  /\ h1' = "read"
  /\ b1' = treeRev
  /\ t1' = csTo
  /\ use1' = (decision = "active")
  /\ UNCHANGED <<treeRev, cs, csBase, csTo, planV, approvedV, decision,
                 consumedCount, appliedCount, h2, use2, partialLeft, b2, t2>>

Read2 ==
  /\ h2 = "idle"
  /\ cs \in {"draft", "pending"}
  /\ treeRev = csBase
  /\ h2' = "read"
  /\ b2' = treeRev
  /\ t2' = csTo
  /\ use2' = (decision = "active")
  /\ UNCHANGED <<treeRev, cs, csBase, csTo, planV, approvedV, decision,
                 consumedCount, appliedCount, h1, use1, partialLeft, b1, t1>>

\* consumeDecision + putDecision. Both handlers may have read active first, so
\* both "consume" the same decision (the second write is accepted as well).
Consume1 ==
  /\ h1 = "read"
  /\ use1 = TRUE
  /\ decision # "none"
  /\ h1' = "consume"
  /\ decision' = "consumed"
  /\ consumedCount' = consumedCount + 1
  /\ UNCHANGED <<treeRev, cs, csBase, csTo, planV, approvedV, appliedCount,
                 h2, use1, use2, partialLeft, b1, t1, b2, t2>>

NoDecision1 ==
  /\ h1 = "read"
  /\ use1 = FALSE
  /\ h1' = "consume"
  /\ UNCHANGED <<treeRev, cs, csBase, csTo, planV, approvedV, decision,
                 consumedCount, appliedCount, h2, use1, use2, partialLeft, b1, t1, b2, t2>>

Consume2 ==
  /\ h2 = "read"
  /\ use2 = TRUE
  /\ decision # "none"
  /\ h2' = "consume"
  /\ decision' = "consumed"
  /\ consumedCount' = consumedCount + 1
  /\ UNCHANGED <<treeRev, cs, csBase, csTo, planV, approvedV, appliedCount,
                 h1, use1, use2, partialLeft, b1, t1, b2, t2>>

NoDecision2 ==
  /\ h2 = "read"
  /\ use2 = FALSE
  /\ h2' = "consume"
  /\ UNCHANGED <<treeRev, cs, csBase, csTo, planV, approvedV, decision,
                 consumedCount, appliedCount, h1, use1, use2, partialLeft, b1, t1, b2, t2>>

\* ops: requirements / nodes / edges are written one await at a time.
Op1a ==
  /\ h1 = "consume"
  /\ h1' = "op1"
  /\ treeRev' = treeRev + 1
  /\ UNCHANGED <<cs, csBase, csTo, planV, approvedV, decision, consumedCount,
                 appliedCount, h2, use1, use2, partialLeft, b1, t1, b2, t2>>

Op1b ==
  /\ h1 = "op1"
  /\ h1' = "ops"
  /\ treeRev' = treeRev + 1
  /\ UNCHANGED <<cs, csBase, csTo, planV, approvedV, decision, consumedCount,
                 appliedCount, h2, use1, use2, partialLeft, b1, t1, b2, t2>>

Op2a ==
  /\ h2 = "consume"
  /\ h2' = "op1"
  /\ treeRev' = treeRev + 1
  /\ UNCHANGED <<cs, csBase, csTo, planV, approvedV, decision, consumedCount,
                 appliedCount, h1, use1, use2, partialLeft, b1, t1, b2, t2>>

Op2b ==
  /\ h2 = "op1"
  /\ h2' = "ops"
  /\ treeRev' = treeRev + 1
  /\ UNCHANGED <<cs, csBase, csTo, planV, approvedV, decision, consumedCount,
                 appliedCount, h1, use1, use2, partialLeft, b1, t1, b2, t2>>

\* last hash re-check succeeds -> changeset applied + project version advanced.
End1 ==
  /\ h1 = "ops"
  /\ t1 > 0
  /\ treeRev = t1
  /\ h1' = "done"
  /\ cs' = "applied"
  /\ planV' = t1
  /\ approvedV' = t1
  /\ appliedCount' = appliedCount + 1
  /\ UNCHANGED <<treeRev, csBase, csTo, decision, consumedCount,
                 h2, use1, use2, partialLeft, b1, t1, b2, t2>>

\* last hash re-check fails after ops were already written: returns
\* apply-hash-mismatch, leaves the tree half-modified (no rollback).
FailEnd1 ==
  /\ h1 = "ops"
  /\ t1 > 0
  /\ treeRev # t1
  /\ h1' = "done"
  /\ partialLeft' = TRUE
  /\ UNCHANGED <<treeRev, cs, csBase, csTo, planV, approvedV, decision,
                 consumedCount, appliedCount, h2, use1, use2, b1, t1, b2, t2>>

End2 ==
  /\ h2 = "ops"
  /\ t2 > 0
  /\ treeRev = t2
  /\ h2' = "done"
  /\ cs' = "applied"
  /\ planV' = t2
  /\ approvedV' = t2
  /\ appliedCount' = appliedCount + 1
  /\ UNCHANGED <<treeRev, csBase, csTo, decision, consumedCount,
                 h1, use1, use2, partialLeft, b1, t1, b2, t2>>

FailEnd2 ==
  /\ h2 = "ops"
  /\ t2 > 0
  /\ treeRev # t2
  /\ h2' = "done"
  /\ partialLeft' = TRUE
  /\ UNCHANGED <<treeRev, cs, csBase, csTo, planV, approvedV, decision,
                 consumedCount, appliedCount, h1, use1, use2, b1, t1, b2, t2>>

\* another changeset / manual edit / propagation changes the tree mid-apply.
ExternalEdit ==
  /\ treeRev < 3
  /\ treeRev' = treeRev + 1
  /\ UNCHANGED <<cs, csBase, csTo, planV, approvedV, decision, consumedCount,
                 appliedCount, h1, h2, use1, use2, partialLeft, b1, t1, b2, t2>>

\* process crash while ops are being written: handlers die, nothing rolls back.
Crash1 ==
  /\ h1 \in {"op1", "ops"}
  /\ h1' = "done"
  /\ partialLeft' = (partialLeft \/ treeRev # b1)
  /\ UNCHANGED <<treeRev, cs, csBase, csTo, planV, approvedV, decision,
                 consumedCount, appliedCount, h2, use1, use2, b1, t1, b2, t2>>

Crash2 ==
  /\ h2 \in {"op1", "ops"}
  /\ h2' = "done"
  /\ partialLeft' = (partialLeft \/ treeRev # b2)
  /\ UNCHANGED <<treeRev, cs, csBase, csTo, planV, approvedV, decision,
                 consumedCount, appliedCount, h1, use1, use2, b1, t1, b2, t2>>

Reject ==
  /\ h1 \in {"idle", "done"}
  /\ h2 \in {"idle", "done"}
  /\ cs = "pending"
  /\ cs' = "rejected"
  /\ decision' = "none"
  /\ UNCHANGED <<treeRev, csBase, csTo, planV, approvedV, consumedCount,
                 appliedCount, h1, h2, use1, use2, partialLeft, b1, t1, b2, t2>>

Next ==
  \/ Preview \/ RequestApproval \/ IssueDecision \/ ExternalEdit
  \/ Read1 \/ Read2 \/ Consume1 \/ NoDecision1 \/ Consume2 \/ NoDecision2
  \/ Op1a \/ Op1b \/ Op2a \/ Op2b \/ End1 \/ FailEnd1 \/ End2 \/ FailEnd2
  \/ Crash1 \/ Crash2 \/ Reject

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ treeRev \in 0..8
  /\ cs \in {"none", "draft", "pending", "applied", "rejected"}
  /\ csBase \in 0..3 /\ csTo \in 0..8
  /\ planV \in 0..8 /\ approvedV \in 0..8
  /\ decision \in {"none", "active", "consumed"}
  /\ consumedCount \in 0..2
  /\ appliedCount \in 0..2
  /\ h1 \in {"idle", "read", "consume", "op1", "ops", "done"}
  /\ h2 \in {"idle", "read", "consume", "op1", "ops", "done"}

\* applied changeset targets its declared revision.
AppliedAtTarget ==
  cs = "applied" => treeRev >= csTo

\* a failed/crashed apply must not leave the tree half-modified.
NoPartialLeft ==
  partialLeft = FALSE

\* a single approval decision can be consumed at most once.
SingleDecisionUse ==
  consumedCount <= 1

\* apply() cannot succeed twice for the same changeset.
ApplyOnce ==
  appliedCount <= 1

====