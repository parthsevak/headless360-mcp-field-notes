# Salesforce Headless 360 MCP Server, hands-on

How external agents connect, act and stay governed: a hands-on exploration of the Salesforce Headless 360 MCP Server **beta**, with the harness, scenarios and redacted outputs behind it, plus an evolving set of design principles, a reference architecture and a readiness checklist. Explored 3 December 2026 in a Developer Edition org with a scripted client and no model in the loop.

[![Exploring the Headless 360 MCP Server beta (silent, under 2 min)](media/exploration-poster.png)](media/headless360-exploration.mp4)

*Replayed from the live terminal capture: connecting as a named user, reading through `dispatch_readonly`, a validation rule holding and a valid write going through, the read-only lane, and a limited user. Domain, IDs and emails masked.*

Why now: Salesforce in ChatGPT (Beta) [uses Salesforce's new MCP server](https://www.salesforce.com/news/press-releases/2026/12/02/chatgptforce-announcement/), MCP Server general availability [is expected in December 2026](https://www.salesforce.com/news/stories/aiforce-ecosystem-announcement/), and Salesforce [updated agent pricing](https://www.salesforce.com/news/stories/agents-pricing-packaging-update/) on 2 December. These notes explore the Headless 360 server directly; they don't test the ChatGPT plugin.

What stood out: every call ran as the named user; the org's validation rule held on every write that broke it; the read-only tool stayed read-only; a limited user's writes were declined by platform permissions with standard error codes; and the server's timeout reply told the client to check state before retrying.

> Beta software, one org, one day. Results may change before general availability. Not affiliated with or endorsed by Salesforce.

## Evolving blueprint

| Design principles | Reference architecture | Readiness checklist |
|---|---|---|
| [![principles](media/principles.png)](media/principles.png) | [![architecture](media/architecture.png)](media/architecture.png) | [![checklist](media/readiness-check.png)](media/readiness-check.png) |

Text versions are in [BLUEPRINT.md](BLUEPRINT.md).

## What's here

- **[BLUEPRINT.md](BLUEPRINT.md)**: design principles, a reference architecture outline, a 30-minute readiness check before switching on Salesforce in ChatGPT or any hosted MCP client, then what to decide before an agent writes to production.
- **`harness.mjs`**: MCP client on the official TypeScript SDK. OAuth auth code + PKCE (loopback), token refresh, scenario runner, redacted JSONL logs.
- **`scenarios/`**: the checks below, as JSON you can rerun.
- **`evidence/`**: redacted outputs and four annotated captures.
- **`media/`**: the exploration clip, its poster, and the blueprint images.
- **`metadata/`, `seed/`**: the test validation rule, the restricted-user permission set, five `MCP Lab - …` accounts.

## What I observed

| Check | Scenario | Result |
|---|---|---|
| Validation rule | `b04-b06-h360-writes` | Held on every write that broke it, whatever `userType` was sent; a valid create returned 201 with CreatedBy = the signed-in user. |
| Read-only tool | `b03-readonly` | Reads returned normally; POST/PATCH found no route (`ROUTE_NOT_FOUND`) and nothing changed. |
| Limited user | `b11-restricted`, `b11b-crud-only` | Same tools as admin; platform permissions declined its writes; hidden fields stayed hidden (`No such column`). |
| Timeout guidance | `b04-b06-h360-writes` | First write: `TIMEOUT 504`, "the write may already have been applied; check the current state before retrying". Later writes under 0.4 s. |
| Paths | `b09a-task-h360`, `b09b-task-sobject-all` | The same find-and-update task completed on both servers. |
| Beta details to plan for | `harness.mjs tools`, `b04-b06-h360-writes`, `b08-errors` | 6 tools listed (4 core + 2 UI); dispatch takes a relative path; DELETE through dispatch was accepted. |

Developer Edition orgs aren't metered under Salesforce's [agent pricing](https://www.salesforce.com/news/stories/agents-pricing-packaging-update/), so no cost figures here. See the [rate card](https://www.salesforce.com/en-us/wp-content/uploads/sites/4/assets/pdf/Flex-Credits-Rate-Card-12.2.26.pdf) for how agent actions are counted.

## Notes since publishing

A closer reading of Salesforce's 3 December Help page and Agent Identity announcement is in [docs/identity-and-metering.md](docs/identity-and-metering.md). In summary, the sources say that a personal agent signs in with an individual's identity and can do only what that individual can do; that presenting an agent as an ordinary integration to avoid registering it isn't permitted; that use of the Salesforce MCP Server will require registration regardless of purchase or renewal date; and that after metering begins, a request is metered whether or not it completes as intended, unless it fails due to Salesforce service conditions. Discover and describe calls aren't metered.

## Run it in your Developer org

1. Activate `headless-360` (and `sobject-all`) under Setup → MCP Servers.
2. Create an External Client App: callback `http://localhost:8765/callback`, scopes `mcp_api` and `refresh_token`, PKCE required, JWT access tokens.
3. Deploy `metadata/`, load `seed/accounts.csv`, then:

```sh
npm install
export SF_MCP_LOGIN_URL="https://<my-domain>.develop.my.salesforce.com"
export SF_MCP_API_BASE="https://api.salesforce.com/platform/mcp/v1/d/<my-domain>/develop/platform"
export SF_MCP_CLIENT_ID="<consumer key>"
node harness.mjs auth            # open the URL written to logs/http-auth-url.txt
node harness.mjs tools --server headless-360
node harness.mjs scenario scenarios/b04-b06-h360-writes.json
node harness.mjs scenario scenarios/b11-restricted.json --profile limited --var targetAccountId=<001...>
```

Tokens stay in `~/.config/h360-field-notes/tokens.json` (0600); logs mask tokens, JWTs and OAuth codes. Scenarios touch only `MCP Lab - …` records.

## References

- [Set Up Salesforce in ChatGPT (Beta)](https://help.salesforce.com/s/articleView?id=platform.chatgpt_setup.htm&language=en_US&type=5)
- [How Record Creation and Updates Work in Salesforce in ChatGPT (Beta)](https://help.salesforce.com/s/articleView?id=platform.chatgpt_record_crud.htm&language=en_US&type=5)
- [Headless 360 MCP Server (Beta) reference](https://developer.salesforce.com/docs/platform/hosted-mcp-servers/references/reference/headless-360-mcp.html)
- [Hosted MCP Servers security best practices](https://developer.salesforce.com/docs/platform/hosted-mcp-servers/guide/security-best-practices.html)
- [External Client App OAuth policies](https://developer.salesforce.com/docs/atlas.en-us.api_meta.meta/api_meta/meta_extlclntappoauthconfigurablepolicies.htm)
- [API Total Usage event type](https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/sforce_api_objects_eventlogfile_apitotalusage.htm)
- [How Agents Will Work with Salesforce, and What It Will Cost](https://www.salesforce.com/blog/agents-work-with-sf-cost/) (2 December 2026)
- [Understand Agent Actions in Headless Use Cases](https://help.salesforce.com/s/articleView?id=005360285&language=en_US&type=1) (published 3 December 2026)
- [Salesforce Gives AI Agents Their Own Identity and a Shared Business Context](https://www.salesforce.com/news/stories/agent-identity-business-context/) (3 December 2026)
- [Identity and metering notes](docs/identity-and-metering.md)

MIT licensed.
