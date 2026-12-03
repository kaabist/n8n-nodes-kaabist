# Changelog

## 0.1.2 (2026-12-03)

- Job · Run: the default idempotency key now includes a digest of the request body. An AI agent
  that calls the node as a tool more than once in one execution starts a job for each call instead
  of failing with "already used with a different request body"; a retried node still gets its
  first job back.

## 0.1.1 (2026-12-03)

- Published from GitHub Actions through npm trusted publishing; no change to the nodes.

## 0.1.0 (2026-12-03)

- Kaabist node: Job (Run, Estimate, Get, Get Many, Wait, Provide Input, Resume, Cancel, Delete,
  Download Artifact, Get Screenshot), Program (Get, Get Many), Proposal (Get, Get Many, Approve,
  Reject).
- Kaabist Trigger: job, schedule, program, proposal, session and credit events, with signature
  verification.
