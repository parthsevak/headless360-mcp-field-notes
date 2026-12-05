# Blueprint: agents on Salesforce through hosted MCP

## Design principles
1. **Let the platform carry the guardrails.** Permissions, field-level security and validation rules applied to every agent call explored here.
2. **One named user per agent job.** A permission set group per job, trimmed with a muting permission set.
3. **Design for checks at the moment of the call.** Report refusals plainly; read `No such column` as a field the user may not see.
4. **Make every write safe to repeat.** Look up before create, use external IDs, check state after a timeout.
5. **A read lane and a write lane.** Reads via `dispatch_readonly`; human approval before anything changes.
6. **Follow the tools' own guidance on paths.** For record work, go straight to describe → dispatch.

7. **Design with agent actions in mind.** Discover and describe are free (fair use); record-triggered Flow or Apex on objects agents write can make a write an Advanced action. Separate personal and enterprise agents by identity and register them. Per the 3 December Help page, after metering begins a request is metered whether or not it completes as intended, unless it fails due to Salesforce service conditions. ([pricing update](https://www.salesforce.com/news/stories/agents-pricing-packaging-update/), [Help, 3 December](https://help.salesforce.com/s/articleView?id=005360285&language=en_US&type=1), and [identity and metering notes](docs/identity-and-metering.md))

## Reference architecture (top to bottom)
Agent host with human approval on writes → External Client App (OAuth + PKCE, `mcp_api`, permitted users, IP and refresh token policies) → hosted MCP server → named user (permission set group) → platform controls (object permissions, FLS, sharing, validation rules) → records. Observability alongside: API Total Usage (`SALESFORCE_HOSTED_MCP`), Setup Audit Trail, CreatedBy/LastModifiedBy, client call log.

---

# Checklist: before an agent writes to production

A checklist drawn from testing the Headless 360 MCP Server beta (3 Dec 2026). Each item names what to decide and how to verify it. Items marked *(docs)* come from Salesforce documentation and weren't tested here.

## 0. 30-minute readiness check (before Salesforce in ChatGPT or any hosted MCP client)
Run in a sandbox or Developer org. Salesforce in ChatGPT needs Enterprise, Performance, Unlimited or Developer Edition and ChatGPT Business or Enterprise *(docs)*.
- [ ] **See what gets created.** Setup → Salesforce Go → Salesforce in ChatGPT (Beta): a "Salesforce in ChatGPT User" permission set, the Salesforce MCP server activated, a managed External Client App *(docs)*.
- [ ] **Choose who, narrowly.** Small pilot group. In each user's Access Summary, strip Customize Application, Modify All Data and Edit Read-Only Fields unless needed. Builder hints relax checks only for users with Customize Application *(docs)*; my validation rule still held (`b04-b06-h360-writes`).
- [ ] **Look at what they'll see.** Field-level security on sensitive fields of the three busiest objects. Hidden fields stayed hidden (`b11-restricted`: `No such column`).
- [ ] **Decide what they can change.** Record create/update is off by default; if on, set `dispatch` to Needs approval *(docs)*. Re-read validation rules on those objects.
- [ ] **Check the connection.** Setup → External Client App Manager: permitted users, IP relaxation, refresh token policy; compare session settings and login IP ranges.
- [ ] **Turn on the lights.** Setup → Event Log File Browser → API Total Usage, `API_CLIENT_CATEGORY = SALESFORCE_HOSTED_MCP`; note `USER_NAME`, `ENTITY_NAME`, `STATUS_CODE`, `COUNTS_AGAINST_API_LIMIT`. Confirm the changes in Setup Audit Trail.

## 1. Identity
- [ ] One named user per agent job. Hosted MCP has no service accounts; every call is attributed to the signed-in user.
- [ ] A permission set group per job. Use a muting permission set to remove anything a reused permission set grants beyond the job.
- [ ] External Client App set to admin-approved users (`AdminApprovedPreAuthorized`), tied to the agent's permission sets. Choose a refresh token policy deliberately.

## 2. Record access
- [ ] Test org-wide defaults and sharing rules as the agent's user, including records it must never find. (Not covered in my tests.)
- [ ] Apply restriction rules where the object supports them (custom objects, tasks, events, contracts, quotes and a few others).
- [ ] Teach the agent that `INVALID_FIELD "No such column"` can mean the field is hidden from it, so it stops guessing names.

## 3. Writes
- [ ] Make every write recognisable (external ID or natural-key lookup) and read state before retrying. A timeout can mean "may already have been applied".
- [ ] Require human approval for data-changing tools. The beta also accepted DELETE through dispatch, so plan for it.
- [ ] Keep validation rules sharp. They held on every write path tested.

## 4. Measurement
- [ ] Pull the API Total Usage event log and filter `API_CLIENT_CATEGORY = SALESFORCE_HOSTED_MCP`; watch `COUNTS_AGAINST_API_LIMIT`, `STATUS_CODE`, `USER_NAME`.
- [ ] Log every tool call on the client (task, tool, outcome, latency, tokens redacted) and set a call budget per task.
- [ ] Choose the server and path per job. For record updates, describe → dispatch, or sobject-all, used far fewer calls than starting from discover.

## 5. Change (beta to GA, Developer Edition to production)
- [ ] Pin the expected tool list and fail loudly when it changes. Contract-test tool schemas and descriptions in CI (`node harness.mjs tools` writes them to `logs/`).
- [ ] At GA, re-run the delete, timeout and retry scenarios.
- [ ] Rehearse in a production-like sandbox: session settings, login IP ranges, External Client App IP and session policies, API request limits, the event logs your licences include, and Setup Audit Trail for configuration changes.
