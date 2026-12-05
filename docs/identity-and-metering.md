# Identity and metering notes

A short addendum to the field notes, written after a closer reading of Salesforce's 2 December pricing post and the 3 December Help page and Agent Identity announcement. It combines the documents' own wording with a short hands-on check of the identity point. Org domains, IDs and emails stay masked, as in the rest of this repo.

The exploration in the README already showed that each Headless 360 call ran as the named user, and that a limited user's writes were declined by platform permissions. The documents below are about what that identity choice also means for registration, sharing and cost, once metering begins.

## Who the agent runs as

The Headless 360 documentation is plain about the beta path used in these field notes:

> Every Salesforce Hosted MCP transaction runs as the authenticated user, scoped through an External Client App with the `mcp_api` scope. Object permissions (CRUD), field-level security (FLS), sharing rules, profile permissions, and permission sets all apply. If you can’t perform an action in Salesforce, your agent can’t perform it through the MCP server. The audit trail attributes every action to you.

Source: [Headless 360 MCP Server (Beta) reference](https://developer.salesforce.com/docs/platform/hosted-mcp-servers/references/reference/headless-360-mcp.html)

Read together with that sentence, an agent that runs on one shared integration user would give everyone who talks to it that one user's access, so record-level sharing would no longer reflect what each person can see. Salesforce's pricing post describes the personal-agent model this way:

> We call these personal agents, because the agent signs in to Salesforce with an individual’s identity and can do only what that individual can do.

And, on the server itself:

> …with each user’s own permissions applied.

Source: [How Agents Will Work with Salesforce, and What It Will Cost](https://www.salesforce.com/blog/agents-work-with-sf-cost/) (2 December 2026)

The 3 December Agent Identity announcement describes how this works once an agent has its own identity:

> Agents working on behalf of employees never exceed the permissions of the people they represent.

> With Agent Identity and Scoped Access, administrators can give agents their own distinct identities, define what each agent is authorized to access and do, and distinguish agent actions from those of employees.

> Agent Identity and Scoped Access, with Headless Toolkit for third-party agents working on behalf of an individual employee, is generally available December 8.

Source: [Salesforce Gives AI Agents Their Own Identity and a Shared Business Context](https://www.salesforce.com/news/stories/agent-identity-business-context/) (3 December 2026)

The Help page describes Scoped Access as the ability to "Limit agent access by blocking or allowing operations on objects and fields."

## Hands-on check

To test the first quote above, I sent the same Headless 360 MCP requests as two signed-in users in a Developer Edition org on 5 December 2026, using the harness in this repo. User A was a System Administrator. User B was a Minimum Access user with a test permission set (read, create and edit on a test object, no access to one of its fields). The test object used Private sharing, with records A1 and A2 owned by user A and B1 owned by user B. Org domain, IDs, usernames and emails are masked. The test object, records and permission sets were deleted afterwards.

[![Same MCP request, two users (silent, about 40 s)](../media/identity-check.gif)](../media/identity-check.mp4)

| Test | User | Expected | Observed | Result |
|---|---|---|---|---|
| Same SOQL query, private object | User A (admin) | 3 row(s) | 3 row(s): A1, A2, B1 | Pass |
| Same SOQL query, private object | User B (limited) | 1 row(s) | 1 row(s): B1 | Pass |
| Query naming a field | User A (admin) | field values returned | 3 rows with values | Pass |
| Query naming a field without FLS | User B (limited) | declined, field not visible | INVALID_FIELD: No such column 'Confidential_Note__c' | Pass |
| GET record owned by another user | User B (limited) | not returned | NOT_FOUND: The requested resource does not exist | Pass |
| Same query after a Read share on A1 | User B (limited) | 2 rows (A1, B1) | 2 row(s): A1, B1 | Pass |
| Update a record shared Read only | User B (limited) | declined | INSUFFICIENT_ACCESS_OR_READONLY (Insufficient Privileges) | Pass |
| Record created via MCP by user B | User B (limited) | CreatedBy = user B | CreatedBy = MCP Lab Limited | Pass |
| Record updated via MCP by user A | User A (admin) | LastModifiedBy = user A | LastModifiedBy = Parth Sevak | Pass |

In this org and run, every result matched the documented behaviour: each call ran as the signed-in user, sharing and field-level security applied to MCP reads, a Read-only manual share allowed the read and declined the edit, and CreatedBy and LastModifiedBy named the user who made the call.

Scope and limits:
- One org, one run of each check, on the beta server. A first attempt had one transient MCP request timeout and a parsing bug in my runner; I reset the data and repeated the run, and the table shows the repeat.
- Event Log Files were not checked; the audit evidence here is CreatedBy and LastModifiedBy.
- Agent Identity registration is due for GA on 8 December. On 5 December no related objects or apps were present in this org through the API, so registration and Scoped Access weren't tested here.

### Person-level controls: muting and restriction rules

A second run on 5 December checked two controls that narrow a person's access, again through the Headless 360 MCP Server. A disposable custom object held four records, two with Region East and two with Region West, and a Score field. User B received object and field access through a permission set group.

| Test | User | Expected | Observed | Result |
|---|---|---|---|---|
| Group grants Score, no mute yet | User B (limited) | 4 rows with Score | 4 rows with Score | Pass |
| Muting permission set mutes Score in the group | User B (limited) | declined, field not visible | INVALID_FIELD: No such column 'Score__c' | Pass |
| Same query, user outside the group | User A (admin) | 4 rows with Score | 4 rows with Score | Pass |
| Before a restriction rule | User B (limited) | 4 rows, East and West | 4 rows | Pass |
| Restriction rule Region = East on User B | User B (limited) | 2 rows, East only | 2 rows, East only | Pass |
| Same query, user outside the rule | User A (admin) | 4 rows | 4 rows | Pass |

Salesforce Help describes a muting permission set as a way to "mute, or disable, selected permissions in a permission set group", and says restriction rules "filter the records that a user has access to so that they can access only the records that match the criteria you specify." Both held for MCP calls in this run. Sources: [Permission Set Groups](https://help.salesforce.com/s/articleView?id=perm_set_groups.htm&language=en_US) and [Restriction Rules](https://help.salesforce.com/s/articleView?id=platform.security_restriction_rule.htm&language=en_US&type=5), Salesforce Help.

One practical detail: when deployed through the Metadata API, the field mute was kept only when both Read and Edit were muted. A Read-only mute deployed without error and saved empty, so the field stayed visible until the mute was redeployed with both. Retrieving the muting permission set afterwards shows what was actually saved.

## Personal and enterprise agents are metered differently

Personal agents draw first on a pooled monthly allowance of agent actions, then on Flex Credits. Enterprise agents, which "work independently of any one person, acting on behalf of your whole organization," are metered "from their first action."

> These agents will be metered on the work they do, from their first action, using the Flex Credits many of you already buy.

The post lists Standard as "A single create, read, update or delete on one object, including metadata" (2 Flex Credits, $0.01) and Advanced as everything else (20 Flex Credits, $0.10). It adds: "If a simple record update fires a record-triggered Flow or Apex trigger in your org, it counts as Advanced."

Source: [How Agents Will Work with Salesforce, and What It Will Cost](https://www.salesforce.com/blog/agents-work-with-sf-cost/) (2 December 2026)

## Registration is required for the Salesforce MCP Server

> Presenting an agent as an ordinary integration to avoid registering it isn’t permitted under our terms.

> Use of the Salesforce MCP Server and Metadata Grounding MCP Server, targeted to GA in December, will require registration regardless of purchase or renewal date.

The Help page also says that customers purchasing new subscriptions or renewing on or after 8 December 2026 must register personal agents that use Salesforce APIs by 8 March 2027, that other customers register and migrate connections on renewal (and may register earlier), and that GA MCP servers released before December 2026 will be retired in December 2027 and require agent registration.

Sources: [pricing post](https://www.salesforce.com/blog/agents-work-with-sf-cost/) and [Understand Agent Actions in Headless Use Cases](https://help.salesforce.com/s/articleView?id=005360285&language=en_US&type=1) (published 3 December 2026)

## A note on failed and incomplete requests

The 2 December pricing post says "Requests that fail aren’t counted" and, later, "Calls that fail on our side are never charged." The 3 December Help page describes it in more detail:

> After metering begins, requests that a registered third-party agent makes to Salesforce in a production org, through MCP or direct API, are metered as Agent Actions based on how Salesforce processes them. This applies whether or not a request completes as intended, which helps discourage abnormal request patterns. Requests that fail due to Salesforce service conditions aren't metered, and neither are calls from first-party Salesforce agents or MCP tools that only discover or describe what an agent can do.

Sandbox, scratch and Developer Edition orgs remain unmetered, which is why this repo has no production cost figures.

Source: [Understand Agent Actions in Headless Use Cases](https://help.salesforce.com/s/articleView?id=005360285&language=en_US&type=1) (published 3 December 2026)

## Design considerations drawn from these sources

1. Give each personal-agent job a named user whose permission sets and sharing match the work. Scoped Access, per the Help page, can then block or allow operations on objects and fields for the agent.
2. Register agents as agents. The pricing post states that presenting an agent as an ordinary integration to avoid registering it isn't permitted.
3. Review record-triggered Flow and Apex on objects the agent will write. The pricing post counts a write that fires them as an Advanced action.
4. Plan retries and validation handling with the Help-page wording in mind: after metering begins, a request is metered whether or not it completes as intended, unless it fails due to Salesforce service conditions. Discover and describe calls aren't metered.
5. Treat the External Client App, the agent's Scoped Access and the person's permissions as three layers that each narrow access; the agent's effective access is their overlap. The agent layer here is based on Salesforce's announcement and may look different once Agent Identity and Scoped Access is live.
6. Re-run the field-notes scenarios at Headless Toolkit GA, once Agent Identity registration is available in the product.

I'll update these notes if the official wording changes, and after a hands-on pass on Agent Identity.
