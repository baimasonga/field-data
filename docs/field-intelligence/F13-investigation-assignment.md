# F13: investigation assignment and due dates

Project managers can assign an open investigation to an active web user with
project-management access and set or clear a calendar due date. They can also
leave the investigation unassigned. Each change requires a reason and the
current investigation revision; it is recorded in the append-only history and
the project audit. Closing an investigation prevents assignment changes until it
is reopened. The recipient receives an in-app notification when the assigned manager changes.

The manager-only assignee list is limited to 200 entries. Eligibility is
checked again and grants are locked when saving. If a manager later loses access,
the investigation shows the assignment as unavailable; a project manager can
choose someone else. Due dates are calendar dates. Automatic assignment at
creation is documented in [F15](F15-investigation-workload.md).

The Review page's Investigations section shows the assignment, due date and
history, and lets a project manager change them. The API exposes
`GET /projects/:projectId/investigations/assignees` and revision-checked
`POST /projects/:projectId/investigations/:id/assignment` with `assignedTo`,
`dueDate` and `reason`.

## Assignment notifications

Project managers see unread assignment and overdue alerts in Review → Investigations.
Manual and automatic assignments save the alert in the assignment transaction.
A same-recipient edit or creation retry preserves the existing read status.
Reassignment replaces the previous alert, and clearing or closing the case
removes its alert. Existing assignments are not backfilled as assignment alerts.

The inbox returns up to 50 unread notifications for the signed-in manager and
selected project, newest first. Responses include identifiers and timestamps.
The detail request checks current project access and scopes the findings to
readable forms. Opening the case from the inbox marks that alert as read.
A read retry has no effect on a later reassignment.

## Due-date reminders

An open assigned investigation becomes overdue when its due date is before
the current UTC calendar date. The inbox shows one reminder for the current
assignee and due date. No background service is needed. Existing open cases
with an assignee and due date are included when the migration runs.

Reading a reminder suppresses it for that assignment and due date. Changing
or clearing the date or assignee, and closing the investigation, removes the
old reminder. A reopened investigation with an assignee and due date starts
a new reminder cycle. Reminders are visible to the current recipient while
project management access is active.
