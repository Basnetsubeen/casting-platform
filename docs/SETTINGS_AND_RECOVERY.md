# Controller and Fleet saves

| Action | Where it goes | After a restart |
| --- | --- | --- |
| Continue editing or stage a zone | In-memory network edits | Unsaved edits are lost. |
| Save draft | One shared file on the gateway | Open draft to resume. Another administrator's newer draft causes a conflict. An obsolete draft cannot be applied directly. |
| Review and apply | Trial configuration and previous settings on the gateway | The gateway restores the previous configuration if interrupted before confirmation. |
| Keep changes | Confirmed gateway configuration | The gateway loads the confirmed settings. Verify connectivity before confirming within two minutes. |
| Save capacity plan | Controller PostgreSQL, separate from live limits | Saved counts and reserve load on the policies page. A version conflict requires reloading before saving again. |
| Save rules under Casting | Device manager state directory | Restores validated rules. If the current file is damaged, the service tries its previous valid copy. If neither copy is valid, investigate the storage failure. |
| Save channel or Add channel | Controller PostgreSQL | The saved lineup returns. Review concurrent changes before submitting another edit. |
| Save casting page | One PostgreSQL transaction for page settings, media programme and edited instructions | If a step was removed during editing, the entire save fails. Reopen the page to review the newer instructions. |
| Save headend output and tuner settings | Controller PostgreSQL and the headend state directory | The headend loads its revision before accepting changes. The controller rechecks the stored revision before reconciling a mismatch. |
| Complete media upload | Media directory and library record | The service flushes the final filename before saving its library entry. Back up both together. |
| Save or clear a dish price | Controller PostgreSQL | Clearing the order price clears the displayed price too. |
| Request device policy approval | Fleet PostgreSQL | A pending proposal stays pending until a separate decision. |
| Save Fleet rules | Fleet PostgreSQL | Reload the rules to check the saved version. The controller and Fleet use separate databases. |

Saving a network draft includes **all** staged network changes. Review those changes as a set. Pressing Cancel in a rule editor reverts that editor's changes. The capacity planner is an estimate and does not change firewall limits. An unacknowledged save can have an uncertain outcome if the connection drops. Reopen the page and inspect the stored version before retrying.

Keep the persistent database, media, gateway, headend and device manager volumes when replacing services. The local IPTV simulator uses the named volume `headend-state` at `/var/lib/headend-service`. Its generated video files and sockets are temporary. Take independent backups before changing storage. Session data and in-progress media streams are outside this settings check.

## Local restart check

Use a local Docker socket, a locally built gateway simulator image, a local PostgreSQL 16 image and a trusted schema-only PostgreSQL archive of the migrated controller schema. The script creates its own isolated containers and anonymous volumes, then removes them on exit.

```sh
EMPTY_SCHEMA=/absolute/path/to/schema.dump \
GATEWAY_IMAGE=your-local-gateway-simulator:tag \
bash deployment/appliance-local/check-settings-restart.sh
```

The test saves a draft, confirms a firewall rule, starts a different trial and terminates the test containers abruptly after each step. It checks the gateway on each restart, verifies four synthetic database records and repeats verification after a clean shutdown. The database rows exercise storage directly. API permissions, concurrent edits and casting rule persistence are covered in the backend and device manager tests.

For the casting transaction check, use a disposable seeded controller at `http://localhost:37281` with the test account `reviewer`. With Chrome, playwright-core on NODE_PATH and the disposable password in TEST_CONTROLLER_PASSWORD, run `node cms/tests/landing-conflict.cjs`. The browser injects a stale step into an edit. It checks for a conflict, retained edits in the form and unchanged stored values on reload.

These tests do not emulate a disk controller losing its write cache. Before a hardware rollout, test a controlled supply interruption on a dedicated appliance with disposable settings, check storage health, compare the confirmed rule set and validate guest connectivity after startup.
