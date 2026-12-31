# Artifacts and schedules

Fork conventions for artifacts and scheduled huddles.

Application 28.102 and owner `quietPaging: 1` let the dispatcher page only unsettled
operations (`runtime/huddle/operations/unsettled.ts`, ledger state index). Sweeps still
start at cursor 0 because rows keep their ordinal when rewritten. Read the full ask lane
on the first sweep after attach, maintenance release, a lost settlement and a failed
acknowledgement, since completed asks may still need it. A failed acknowledgement
counts as open work, retried on the next change and never at once. Wake an owner on a project change only
for open work, running tasks or a moved observation version. Never send the flag to an
owner without the capability.
