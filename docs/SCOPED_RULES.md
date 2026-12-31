# Present rule scopes

Present uses three explicit scopes. A rule in one scope does not move facts, credentials, service configuration, or another application's policy.

| Scope | Canonical owner | Applies |
|---|---|---|
| Present-global | Configured global Present server, with `context:present-global` tag on a rule | Present clients using that authority |
| Machine | Local global brain, with `context:machine` tag | This host only |
| Repository | That repository's project brain | That repository only |

Unclassified rules keep their existing local behavior. Classify them intentionally; migration never copies all global memory or removes local rules automatically. A machine or project rule cannot silently replace an explicitly authoritative rule with the same slug. Conflicts are reported; archiving an authoritative rule leaves a retirement record.

## Normal workflow

1. On the global authority, use the existing canonical memory commands and normal rule review to create or classify an approved rule. Add `context:present-global` only to Present policy intended for the fleet. Do not add it to private, machine-specific or repository-specific rules.
2. On a client, `present rules fleet status --json` shows its current revision, age and local conflict summary. `present rules fleet refresh --json` forces a read through the already configured Auth-bound global server. Context refreshes automatically when its cached observation is more than five minutes old.
3. Edit an existing active non-immutable rule from a client with `present rules fleet edit <slug> --expected <revision> --body-file <file> --json`. The Agent Rules page also offers an inline authority editor. Only the owner writes the canonical SSSS document, after normal contradiction review and revision checks. A read-only credential cannot edit. A stale revision, unconfirmed request, unavailable review or invalid document is rejected; do not blindly retry.
4. Archive, restore, create, reclassify or edit immutable rules only through the authority's established owner workflow. Local memory commands reject attempts to mutate classified shared rules on clients.

The authenticated snapshot endpoint exposes only explicitly classified rule wording and portability metadata. It is not a vault export and never sends credentials, private facts, project documents or raw paths. It uses the existing server's read/write scopes and no new credentials. A client keeps a mode-0600, origin-bound derived cache, retains its last confirmed rules offline and reports stale or unavailable observations. A disappearance without a retirement record is not accepted. Gate checks read the same cached revision as the capsule; the gate performs no network request. No offline write is queued and no local copy is treated as a successful authority edit.

Deployment is a Core release: stage the global server, verify the endpoint and review policy, then upgrade clients. Choose the intended global rules on the authority and compare the clients' reported revisions. Client-specific settings and other applications' rules are not part of this migration.
