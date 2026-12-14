---------------------------- MODULE MergeQueue ----------------------------
\* TLA+ model of the S4 merge queue / isolation / acceptance-lock / drift state
\* machine (src/host/engine/{merge,isolation,attempt}.js + host-engine.js tick).
\*
\* A single shared file is used as the workspace register; "main" is its hash,
\* prep[n] is the content produced by node n's isolated copy, lock[n] is the
\* acceptance-lock hash written after done, applied[n] records that the file was
\* physically written to the main workspace. Step boundaries mirror the code
\* (enqueue -> merging -> apply -> checks -> transition-done -> lock), so that
\* stop/crash/sweep can interleave between them.
EXTENDS Naturals, FiniteSets, TLC

Nodes == {"n1", "n2"}

VARIABLES pstatus, ns, merge, prep, main, lock, applied, wrote,
          isolation, mergeQueue

vars == << pstatus, ns, merge, prep, main, lock, applied, wrote,
          isolation, mergeQueue >>

Hashes == {"c0", "c1", "c2", "external"}
Active == {"running", "verifying"}

Init ==
  /\ pstatus = "running"
  /\ ns = [n \in Nodes |-> "ready"]
  /\ merge = [n \in Nodes |-> "none"]
  /\ prep = [n \in Nodes |-> "none"]
  /\ main = "c0"
  /\ lock = [n \in Nodes |-> "none"]
  /\ applied = [n \in Nodes |-> FALSE]
  /\ wrote = [n \in Nodes |-> FALSE]
  /\ isolation = TRUE
  /\ mergeQueue = TRUE

ToggleIsolation ==
  /\ isolation' = ~isolation
  /\ UNCHANGED <<pstatus, ns, merge, prep, main, lock, applied, wrote, mergeQueue>>

ToggleMergeQueue ==
  /\ mergeQueue' = ~mergeQueue
  /\ UNCHANGED <<pstatus, ns, merge, prep, main, lock, applied, wrote, isolation>>

PauseProject ==
  /\ pstatus = "running"
  /\ pstatus' = "paused"
  /\ UNCHANGED <<ns, merge, prep, main, lock, applied, wrote, isolation, mergeQueue>>

ResumeProject ==
  /\ pstatus = "paused"
  /\ pstatus' = "running"
  /\ UNCHANGED <<ns, merge, prep, main, lock, applied, wrote, isolation, mergeQueue>>

Dispatch(n) ==
  /\ pstatus = "running"
  /\ ns[n] = "ready"
  /\ Cardinality({m \in Nodes : ns[m] \in Active}) < 2
  /\ ns' = [ns EXCEPT ![n] = "running"]
  /\ UNCHANGED <<pstatus, merge, prep, main, lock, applied, wrote, isolation, mergeQueue>>

\* turn finished: isolated copy gets prep(n); without isolation the worker wrote
\* straight into the shared workspace during the turn.
FinishTurn(n) ==
  /\ ns[n] = "running"
  /\ ns' = [ns EXCEPT ![n] = "verifying"]
  /\ prep' = [prep EXCEPT ![n] = IF n = "n1" THEN "c1" ELSE "c2"]
  /\ main' = IF isolation THEN main ELSE (IF n = "n1" THEN "c1" ELSE "c2")
  /\ wrote' = IF isolation THEN wrote ELSE [wrote EXCEPT ![n] = TRUE]
  /\ UNCHANGED <<pstatus, merge, lock, applied, isolation, mergeQueue>>

Enqueue(n) ==
  /\ isolation
  /\ mergeQueue
  /\ ns[n] = "verifying"
  /\ merge[n] = "none"
  /\ merge' = [merge EXCEPT ![n] = "queued"]
  /\ UNCHANGED <<pstatus, ns, prep, main, lock, applied, wrote, isolation, mergeQueue>>

BeginMerge(n) ==
  /\ merge[n] = "queued"
  /\ merge' = [merge EXCEPT ![n] = "merging"]
  /\ UNCHANGED <<pstatus, ns, prep, main, lock, applied, wrote, isolation, mergeQueue>>

\* isolationService.apply(): writes prepared files into the main workspace.
ApplyMerge(n) ==
  /\ merge[n] = "merging"
  /\ ns[n] = "verifying"
  /\ applied[n] = FALSE
  /\ main' = prep[n]
  /\ applied' = [applied EXCEPT ![n] = TRUE]
  /\ UNCHANGED <<pstatus, ns, merge, prep, lock, wrote, isolation, mergeQueue>>

\* transition verifying -> done + lockAcceptance (separate store writes).
CommitMerge(n) ==
  /\ merge[n] = "merging"
  /\ ns[n] = "verifying"
  /\ applied[n] = TRUE
  /\ merge' = [merge EXCEPT ![n] = "applied"]
  /\ ns' = [ns EXCEPT ![n] = "done"]
  /\ lock' = [lock EXCEPT ![n] = main]
  /\ UNCHANGED <<pstatus, prep, main, applied, wrote, isolation, mergeQueue>>

\* controller.stop() hits the node while its merge is being applied.
StopNode(n) ==
  /\ pstatus = "running"
  /\ ns[n] = "verifying"
  /\ pstatus' = "paused"
  /\ ns' = [ns EXCEPT ![n] = "blocked"]
  /\ UNCHANGED <<merge, prep, main, lock, applied, wrote, isolation, mergeQueue>>

\* processQueued() sees node no longer verifying: merge record failed/skipped,
\* but the files were already applied by ApplyMerge.
FailMerge(n) ==
  /\ merge[n] = "merging"
  /\ ns[n] = "blocked"
  /\ merge' = [merge EXCEPT ![n] = "failed"]
  /\ UNCHANGED <<pstatus, ns, prep, main, lock, applied, wrote, isolation, mergeQueue>>

\* crash between merge-apply and transition-done: recovery.reconcile() turns the
\* orphan verifying node into blocked(interrupted), then processQueued skips it.
CrashDuringMerge(n) ==
  /\ merge[n] = "merging"
  /\ applied[n] = TRUE
  /\ ns[n] = "verifying"
  /\ ns' = [ns EXCEPT ![n] = "blocked"]
  /\ UNCHANGED <<pstatus, merge, prep, main, lock, applied, wrote, isolation, mergeQueue>>

SkipAfterCrash(n) ==
  /\ merge[n] = "merging"
  /\ ns[n] = "blocked"
  /\ merge' = [merge EXCEPT ![n] = "skipped"]
  /\ UNCHANGED <<pstatus, ns, prep, main, lock, applied, wrote, isolation, mergeQueue>>

\* non-mergeQueue isolated path: apply then transition to done in the attempt.
IsoApplyDone(n) ==
  /\ isolation
  /\ ~mergeQueue
  /\ ns[n] = "verifying"
  /\ main' = prep[n]
  /\ applied' = [applied EXCEPT ![n] = TRUE]
  /\ ns' = [ns EXCEPT ![n] = "done"]
  /\ merge' = [merge EXCEPT ![n] = "applied"]
  /\ lock' = [lock EXCEPT ![n] = prep[n]]
  /\ UNCHANGED <<pstatus, prep, wrote, isolation, mergeQueue>>

\* non-isolated path: worker wrote during the turn; checks passed; done is
\* recorded without re-reading / re-applying the file.
DirectDone(n) ==
  /\ ~isolation
  /\ ns[n] = "verifying"
  /\ ns' = [ns EXCEPT ![n] = "done"]
  /\ merge' = [merge EXCEPT ![n] = "applied"]
  /\ lock' = [lock EXCEPT ![n] = main]
  /\ UNCHANGED <<pstatus, prep, main, applied, wrote, isolation, mergeQueue>>

\* an external/human or another non-isolated worker changes the shared file.
ExternalWrite ==
  /\ main # "external"
  /\ main' = "external"
  /\ UNCHANGED <<pstatus, ns, merge, prep, lock, applied, wrote, isolation, mergeQueue>>

\* 5s drift sweep: done node's locked hash no longer matches the workspace.
Sweep(n) ==
  /\ ns[n] = "done"
  /\ lock[n] # main
  /\ ns' = [ns EXCEPT ![n] = "stale"]
  /\ UNCHANGED <<pstatus, merge, prep, main, lock, applied, wrote, isolation, mergeQueue>>

\* S5 quality gate: runs only when all leaves are done and no merge is pending.
QualityPass ==
  /\ pstatus = "running"
  /\ (\A n \in Nodes : ns[n] = "done")
  /\ (\A n \in Nodes : merge[n] # "queued" /\ merge[n] # "merging")
  /\ pstatus' = "done"
  /\ UNCHANGED <<ns, merge, prep, main, lock, applied, wrote, isolation, mergeQueue>>

Next ==
  \/ ToggleIsolation \/ ToggleMergeQueue \/ PauseProject \/ ResumeProject
  \/ ExternalWrite \/ QualityPass
  \/ \E n \in Nodes :
       ( Dispatch(n) \/ FinishTurn(n) \/ Enqueue(n) \/ BeginMerge(n)
       \/ ApplyMerge(n) \/ CommitMerge(n) \/ StopNode(n) \/ FailMerge(n)
       \/ CrashDuringMerge(n) \/ SkipAfterCrash(n) \/ IsoApplyDone(n)
       \/ DirectDone(n) \/ Sweep(n) )

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ pstatus \in {"running", "paused", "done"}
  /\ \A n \in Nodes : ns[n] \in {"ready", "running", "verifying", "blocked", "done", "stale"}
  /\ \A n \in Nodes : merge[n] \in {"none", "queued", "merging", "applied", "failed", "skipped"}
  /\ \A n \in Nodes : prep[n] \in {"none", "c1", "c2"}
  /\ \A n \in Nodes : lock[n] \in {"none", "c0", "c1", "c2", "external"}
  /\ main \in Hashes

\* I1: every done node's acceptance lock still matches the workspace.
DoneLocked ==
  \A n \in Nodes : ns[n] = "done" => lock[n] = main

\* I2: once a merge record is applied, the node is done and locked.
AppliedCommitted ==
  \A n \in Nodes : (applied[n] = TRUE /\ merge[n] = "applied") =>
      (ns[n] = "done" /\ lock[n] = main)

\* I3: a completed project is genuinely complete (all leaves done, no pending
\* merge) and all acceptance locks still match the workspace.
DoneProjectSound ==
  pstatus = "done" =>
    /\ (\A n \in Nodes : ns[n] = "done")
    /\ (\A n \in Nodes : merge[n] # "queued" /\ merge[n] # "merging")
    /\ (\A n \in Nodes : lock[n] = main)

\* I4: without isolation, a done worker's direct write is still the workspace
\* content (no later blind overwrite).
DirectWritePreserved ==
  \A n \in Nodes : (wrote[n] = TRUE /\ ns[n] = "done") => main = prep[n]

\* I4b: two direct (non-isolated) workers with different content cannot both be
\* done on a single shared file -- that is precisely the lost-update bug.
TwoWriterPreserved ==
  \A n, m \in Nodes :
    (n # m /\ ns[n] = "done" /\ ns[m] = "done" /\ wrote[n] /\ wrote[m])
      => prep[n] = prep[m]

\* I5: a merge can never be skipped/failed after its files were applied.
AppliedNotStranded ==
  \A n \in Nodes : (applied[n] = TRUE /\ merge[n] \in {"failed", "skipped"}) => FALSE

\* Debug: is "both direct workers done after both wrote" reachable?
NoBothDone ==
  ~ (ns["n1"] = "done" /\ ns["n2"] = "done" /\ wrote["n1"] /\ wrote["n2"])

====