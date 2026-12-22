# Security review and local incident triage

Open [Security](http://localhost:3080/fleet#security) with a fleet administrator or IT technician account. The hub applies hotel, region, group and brand permissions. Viewers cannot use this page or request a review. Site names and counts are visible to authorized operators. The review records the operator, site, decision source and checklist identifiers in the hub audit log.

## What the signals mean

The property backend counts failed console sign-ins (401, 403 or 423) and other forbidden actions recorded in the staff audit log over five minutes. It uses aggregate counts even if directory sharing is disabled. The appliance monitor separately counts selected SSH authentication failure messages from up to 500 recent ssh.service journal records and checks whether the live inet hotelgw input and forward hooks have drop policies. This check does not inspect individual exceptions or establish reachability. Busy logs can undercount SSH events. Failed attempts may also be legitimate mistakes.

| Observation | Review | Critical |
| --- | --- | --- |
| Failed sign-ins | 8 | 24 |
| Other forbidden staff actions | 5 | 15 |
| SSH failure messages | 8 | 24 |
| Expected firewall policies missing | Immediate dashboard flag | Critical site alert |

The site alert engine requires two observations for opening and clearing an alert. Missing measurements hold existing alerts. Existing staff notification settings apply. The fleet page shows the latest snapshot, refreshes every 30 seconds and treats reports older than three minutes as incomplete. Review and incomplete counts may overlap. Check the site alert history for earlier episodes. The central review covers reported property activity. It does not inspect traffic payloads, detect arbitrary malware, or monitor every login to the hub itself.

## Deployment

1. Upgrade the fleet API and console first. Updated sites negotiate the x-fleet-security capability. No database migration is required for this feature.
2. Deploy the updated property backend with the updated casting-monitor in a tested, signed appliance image. Ensure CASTING_MONITOR_REQUIRED=1 and the appliance status directory is mounted read-only into the backend. A site without a monitored hotelgw firewall should leave host checks disabled until commissioned. The localhost property simulators report application events only.
3. Standard checklists work offline with the model disabled. For local model review use a trusted local Ollama instance with gemma3:4b already installed. Set FLEET_LOCAL_TRIAGE=1 on the fleet API. The default target is 127.0.0.1 in the API network namespace. For Docker Desktop with Ollama on the host, set FLEET_MODEL_HOST=desktop. Keep the model API private. Avoid binding it to guest or WAN interfaces. Verify the model origin and disable any external forwarding.
4. Click **Prioritize checks** on a site. The model receives only counts, policy states, predefined unhealthy service IDs and possible checklist IDs. No log text, names, hotel identifiers, keys, credentials, network addresses or guest records enter its request. The only accepted response is one predefined candidate ID in a strict JSON object. The application supplies every word displayed in the checklist. Review priority cannot override a missing firewall policy. The model has no access to a shell, database tools, network controls, service credentials or the recovery queue.
5. A busy, malformed or unavailable model returns the predefined checklist. The API limits concurrent calls to one per process, spaces starts by five seconds, bounds response size and times out after 30 seconds. To disable inference set FLEET_LOCAL_TRIAGE=0 and recreate the fleet API. No cloud provider is configured. See [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs) and [OWASP guidance on prompt injection](https://genai.owasp.org/llmrisk/llm01-prompt-injection/).

## Response

Check the timestamp, coverage and maintenance window. Preserve evidence, contact the hotel and validate the change against authorized activity. Use the existing reviewed rollback or VPN revocation controls where appropriate. Service recovery remains subject to existing site permission, eligible services, budgets and maintenance controls. The model cannot enable, disable or trigger those actions. Treat a suspected compromise as a human incident response matter.

For lost site administrator credentials, follow [controller recovery and commissioning](CONTROLLER_RECOVERY.md).
