# Complete a Greenhouse application

## Parent PRD

[Job application and outreach pilot](prd.md)

## What to build

Deliver the first complete application with résumé upload, document tickets, final click and receipt reconciliation. Implementation is fixture-verified; real extension and application acceptance remains open. See [P3 status](../docs/p3.md).

## Acceptance criteria

- [x] Skip optional supplemental files. Show required field and formats, allow attachment or deferral, and resume.
- [x] Replay selector plus acknowledgement text and persist screenshot, URL, text and time. Redirect alone creates a hold.
- [x] Only a confirmed receipt emits the outreach event.
- [x] Fixture checks: 004 cap changes block submit and interruptions hold the employer; 005 form restrictions reroute; 006 resumes the paused field.
- [x] CSV integration fixture: import two rows, confirm one new job, next employer job stops before Sol.
- [x] Enabling application access emits `adapter.available`; the first newly selected posting starts the report clock.
- [ ] Validate the unpacked extension on a real Greenhouse form and start the live seven-day pilot.

## Blocked by

- [004-queue-cap.md](004-queue-cap.md)
- [005-eligibility.md](005-eligibility.md)
- [006-answer-bank.md](006-answer-bank.md)
- Soft: [003-import-history.md](003-import-history.md) for the import integration check below.

## User stories addressed

User story 1, User story 8, User story 9
