"""Single-witness, one-way PostgreSQL takeover for dedicated local Docker pairs.

The private database network must have exactly one authorized writer and no
external restart policy. Only a confirmed process exit authorizes takeover.
"""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import time


def docker(*args):
    return subprocess.run(["docker", *args], check=True, capture_output=True, timeout=10,
                          text=True, stdin=subprocess.DEVNULL).stdout.strip()


def query(node, sql):
    return docker("exec", "-u", "postgres", node, "psql", "-XAtq", "-v", "ON_ERROR_STOP=1",
                  "-d", "postgres", "-c", sql)


def status(node):
    raw = docker("inspect", "--type", "container", "--format",
                 "{{.Id}} {{.State.Status}} {{.HostConfig.RestartPolicy.Name}} {{.Config.Labels.hotelpair}}", node)
    if raw not in [f"{node} {s} no managed" for s in ("running", "exited")]:
        raise RuntimeError("Unknown owner state or automatic restart enabled")
    return raw.split()[1]


def armed(primary, standby):
    # Check cluster identity and actual replay. Do not use a guessed lag in seconds.
    check = query(primary, """SELECT system_identifier, pg_current_wal_flush_lsn()
        FROM pg_control_system() WHERE NOT pg_is_in_recovery()
        AND current_setting('synchronous_commit')='remote_apply'
        AND current_setting('synchronous_standby_names')='hotel_secondary'
        AND (SELECT count(*) FROM pg_stat_replication WHERE application_name='hotel_secondary'
             AND state='streaming' AND sync_state='sync')=1""")
    if not re.fullmatch(r"[0-9]+\|[0-9A-F]+/[0-9A-F]+", check):
        return None
    cluster, lsn = check.split("|")
    if query(standby, f"""SELECT pg_is_in_recovery() AND NOT pg_is_wal_replay_paused()
        AND system_identifier={cluster} AND pg_last_wal_replay_lsn()>='{lsn}'
        AND EXISTS (SELECT FROM pg_stat_wal_receiver WHERE status='streaming')
        FROM pg_control_system()""") == "t":
        return cluster, lsn
    return None


def promote(primary, standby, network, proof):
    cluster, lsn = proof
    if status(primary) != "exited" or status(standby) != "running":
        raise RuntimeError("Ownership not verified")
    if query(standby, f"""SELECT pg_is_in_recovery() AND NOT pg_is_wal_replay_paused()
        AND system_identifier={cluster} AND pg_last_wal_replay_lsn()>='{lsn}'
        AND pg_last_wal_replay_lsn()=pg_last_wal_receive_lsn()
        AND current_setting('synchronous_standby_names')='' FROM pg_control_system()""") != "t":
        raise RuntimeError("Standby cannot prove replay")
    if status(primary) != "exited":
        raise RuntimeError("Previous owner returned")
    if query(standby, "SELECT pg_promote(true, 6)") != "t":
        raise RuntimeError("Promotion unconfirmed")
    if status(primary) != "exited" or query(standby, "SELECT pg_is_in_recovery()") != "f":
        raise RuntimeError("Manual reconciliation required")
    docker("network", "connect", "--alias", "db", network, standby)


def supervise(primary, standby, network, state):
    if len({primary, standby, network}) != 3 or not all(
            re.fullmatch("[a-f0-9]{64}", item) for item in (primary, standby, network)):
        raise ValueError("Use distinct immutable container and network IDs")
    if docker("network", "inspect", "--format", "{{.Internal}}", network) != "true":
        raise ValueError("Internal service network required")
    os.umask(0o077)
    with Path(state).open('a+') as journal:
        fcntl.flock(journal, fcntl.LOCK_EX | fcntl.LOCK_NB)
        journal.seek(0)
        if journal.read():
            raise RuntimeError("Inspect the previous transition before rearming")
        proof = None
        while True:
            if status(standby) != "running":
                raise RuntimeError("Standby unavailable")
            owner = status(primary)
            if owner == "exited":
                if not proof or time.monotonic() - checked > 5:
                    raise RuntimeError("No recent replication proof")
                break
            started = time.monotonic()
            try:
                observation = armed(primary, standby)
            except subprocess.CalledProcessError:
                if status(primary) != "exited":
                    raise
                continue
            if observation:
                if not proof:
                    print("SYNCHRONIZED", flush=True)
                proof, checked = observation, started
            elif proof:
                print("REPLICATION UNVERIFIED", flush=True)
                proof = None
            time.sleep(.25)
        def record(phase):
            print(json.dumps(dict(phase=phase, primary=primary, standby=standby, network=network,
                                  proof=proof, at=time.time())), file=journal, flush=True)
            os.fsync(journal.fileno())
        record("fenced")
        promote(primary, standby, network, proof)
        record("promoted")
        print("PROMOTED", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("primary", "standby", "network", "state"):
        parser.add_argument(key)
    supervise(**vars(parser.parse_args()))
