#!/usr/bin/env python3
"""Restore synthetic portal archives using network-isolated test containers."""
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import struct
import tarfile
import tempfile
import time
from unittest.mock import patch
from uuid import uuid4
import zlib

ROOT = Path(__file__).resolve().parents[1]
TESTS = ROOT / "supabase/tests"
spec = importlib.util.spec_from_file_location("backup", ROOT / "scripts/backup-supabase.py")
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)

PG_IMAGE = "postgres:17-bookworm"
NODE_IMAGE = "node:24-bookworm-slim"
COUNTS = {
    "bb_members": 2, "bb_squads": 1, "bb_tasks": 1, "bb_task_assignments": 1,
    "bb_badges": 1, "bb_orders": 2, "bb_config": 1, "bb_portal_push_sessions": 2,
}
ROLES = "CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;"


def command(*args, **options):
    return subprocess.run(args, check=True, timeout=180, **options).stdout


def pg(container, program, *args, stdin=None, stdout=subprocess.PIPE):
    return command("docker", "exec", "-i", container, program, "-U", "postgres", *args,
                   stdin=stdin, stdout=stdout)


def sql(container, statement):
    return pg(container, "psql", "-XAt", "-v", "ON_ERROR_STOP=1", "-c", statement)


def launch(name, containers):
    command("docker", "run", "--rm", "-d", "--network", "none", "--name", name,
            "-e", "POSTGRES_HOST_AUTH_METHOD=trust", PG_IMAGE, stdout=subprocess.DEVNULL)
    containers.append(name)
    for _ in range(45):
        check = subprocess.run(["docker", "exec", name, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"],
                               stdout=subprocess.DEVNULL, timeout=10)
        if check.returncode == 0:
            break
        time.sleep(1)
    else:
        raise RuntimeError("Isolated PostgreSQL did not start")
    sql(name, ROLES)


def snapshot(container):
    counts = ", ".join(f"'{table}', (SELECT count(*) FROM public.{table})" for table in COUNTS)
    return json.loads(sql(container, f"""
        SELECT json_build_object(
          'counts', json_build_object({counts}),
          'task_badge_squad', (SELECT json_agg(json_build_array(t.id,m.ic,b.id,s.id))
            FROM bb_task_assignments a JOIN bb_tasks t ON t.id=a.task_id
            JOIN bb_members m ON m.ic=a.member_ic JOIN bb_squads s ON s.id=m.squad
            JOIN bb_badges b ON b.member_ic=m.ic),
          'form_owner', (SELECT json_agg(json_build_array(o.order_number,m.ic,f->>'id'))
            FROM bb_orders o JOIN bb_members m ON m.ic=o.ic
            CROSS JOIN bb_config c CROSS JOIN LATERAL jsonb_array_elements(c.value::jsonb) f
            WHERE c.key='bb_custom_forms' AND f->>'id'=o.items->>'form_id'),
          'receipt_owner', (SELECT json_agg(json_build_array(o.order_number,m.ic))
            FROM bb_orders o JOIN bb_members m ON m.ic=o.ic WHERE o.has_payment_proof),
          'members', (SELECT json_agg(m ORDER BY m.ic) FROM bb_members m),
          'orders', (SELECT json_agg(o ORDER BY o.order_number) FROM bb_orders o),
          'sessions', (SELECT json_agg(s ORDER BY s.member_ic) FROM bb_portal_push_sessions s),
          'admins', json_build_object('forms',rpc_verify_admin_session(repeat('c',64)),
                                     'uniform',rpc_verify_admin_session(repeat('d',64)))
        );
    """))


def receipt_pdf():
    parts = [b"%PDF-1.4\n"]
    offsets = [0]
    for index, value in enumerate((
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] >>",
    ), 1):
        offsets.append(sum(map(len, parts)))
        parts.append(f"{index} 0 obj\n".encode() + value + b"\nendobj\n")
    xref = sum(map(len, parts))
    parts.append(b"xref\n0 4\n0000000000 65535 f \n")
    parts.extend(f"{offset:010d} 00000 n \n".encode() for offset in offsets[1:])
    parts.append(f"trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())
    return b"".join(parts)


def fixture_png():
    def chunk(name, body):
        return struct.pack(">I", len(body)) + name + body + struct.pack(">I", zlib.crc32(name + body))

    return b"\x89PNG\r\n\x1a\n" + b"".join((
        chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 0, 0, 0, 0)),
        chunk(b"IDAT", zlib.compress(b"\x00\x00")),
        chunk(b"IEND", b""),
    ))


def backup_fixture(source_db, root):
    name = hashlib.sha256(b"demo-owner").hexdigest() + "/BB-AAAAAAAAAAAAAAAA.pdf"
    png = fixture_png()
    payloads = {
        ("form-signatures", "FORM-10000000-0000-0000-0000-000000000000/0.png"): (png, "image/png"),
        ("uniform-payment-proofs", name): (receipt_pdf(), "application/pdf"),
        ("gallery", "demo.png"): (png, "image/png"),
    }
    db = json.loads(sql(source_db, backup.PG_QUERY))

    def s3(_stage, operation, *args):
        if operation == "list-buckets":
            return {"Buckets": [{"Name": bucket["id"]} for bucket in db["buckets"]]}
        if operation == "list-objects-v2":
            return {"Contents": [
                {"Key": key, "Size": len(data), "ETag": '"' + backup_digest(data) + '"',
                 "LastModified": "2026-01-01T00:00:00Z"}
                for (bucket, key), (data, _mime) in payloads.items() if bucket == args[1]
            ]}
        assert operation == "get-object"
        data, mime = payloads[args[1], args[3]]
        assert args[5] == '"' + backup_digest(data) + '"'
        Path(args[-1]).write_bytes(data)
        return {"ETag": args[5], "ContentType": mime}

    def postgres(_stage, program, *args, **options):
        return pg(source_db, program, *args, **options)

    def release(_stage, *args):
        match args[:2]:
            case ("release", "create"):
                for asset in args[-2:]:
                    shutil.copyfile(asset, root / Path(asset).name)
            case ("release", "download"):
                for asset in root.glob("*.age"):
                    shutil.copyfile(asset, Path(args[-1]) / asset.name)
            case ("release", "upload"):
                shutil.copyfile(args[-1], root / "complete.json")
            case ("release", "list"):
                return b"[]"
            case ("release", "edit"):
                return b""
            case _:
                raise AssertionError(args[:2])

    key = root / "synthetic.agekey"
    command("age-keygen", "-o", str(key), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    recipient = command("age-keygen", "-y", str(key), stdout=subprocess.PIPE, text=True).strip()
    with patch.object(backup, "configuration", return_value=(recipient, s3, postgres)), \
         patch.object(backup, "release_transport", return_value=release):
        backup.backup()
    return key, payloads


def backup_digest(content):
    return hashlib.sha256(content).hexdigest()


def restore_objects(archive_path, destination, payloads):
    with tarfile.open(archive_path) as archive:
        manifest = json.load(archive.extractfile("manifest.json"))
        assert manifest["format"] == 1
        assert {bucket["id"]: bucket["public"] for bucket in manifest["buckets"]} == {
            "form-signatures": False, "uniform-payment-proofs": False, "gallery": True,
        }
        assert {member.name for member in archive} == {"manifest.json", "objects/0", "objects/1", "objects/2"}
        assert len(manifest["objects"]) == len(payloads)
        for index, obj in enumerate(manifest["objects"]):
            assert obj["entry"] == f"objects/{index}"
            data = archive.extractfile(obj["entry"]).read()
            expected, mime = payloads.pop((obj["bucket"], obj["key"]))
            assert len(data) == obj["bytes"] and backup_digest(data) == obj["sha256"]
            assert data == expected and mime == obj["metadata"]["ContentType"]
            (destination / str(index)).write_bytes(data)
    assert not payloads
    return manifest


def main():
    for image in (PG_IMAGE, NODE_IMAGE):
        command("docker", "pull", image, stdout=subprocess.DEVNULL)
    suffix = uuid4().hex[:10]
    source_db, target_db = ("portal-restore-" + role + "-" + suffix for role in ("source", "target"))
    containers = []
    try:
        launch(source_db, containers)
        for script in (TESTS / "portal-restore-fixture.sql", ROOT / "supabase/migrations/061_private_realtime_records.sql"):
            with script.open("rb") as stream:
                pg(source_db, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", stdin=stream)
        expected = snapshot(source_db)
        assert expected["counts"] == COUNTS
        assert expected["task_badge_squad"] == [["demo-task", "demo-owner", "demo-badge", "demo-squad"]]
        assert expected["form_owner"] == [["FORM-10000000-0000-0000-0000-000000000000", "demo-owner", "demo-form"]]
        assert expected["receipt_owner"] == [["BB-AAAAAAAAAAAAAAAA", "demo-owner"]]
        with tempfile.TemporaryDirectory(prefix="portal-drill-") as directory:
            root = Path(directory)
            published = root / "release"
            published.mkdir()
            key, payloads = backup_fixture(source_db, published)
            started = time.monotonic()
            launch(target_db, containers)
            marker = json.loads((published / "complete.json").read_bytes())
            assert marker["format"] == 1
            assert {item["name"] for item in marker["files"]} == {"database.dump.age", "objects.tar.age"}
            for item in marker["files"]:
                encrypted = published / item["name"]
                assert encrypted.stat().st_size == item["bytes"] and backup.sha256(encrypted) == item["sha256"]
                command("age", "--decrypt", "--identity", str(key), "--output", str(root / encrypted.stem), str(encrypted))
            with (root / "database.dump").open("rb") as dump:
                pg(target_db, "pg_restore", "--exit-on-error", "--single-transaction", "--clean",
                   "--if-exists", "--no-owner", "--dbname", "postgres", stdin=dump)
            restored = snapshot(target_db)
            assert restored == expected
            form = expected["form_owner"][0][0]
            order = expected["receipt_owner"][0][0]
            for headers, records in (
                ({}, []),
                ({"x-portal-member-token": "a" * 64}, [order, form]),
                ({"x-portal-member-token": "b" * 64}, []),
                ({"x-portal-admin-token": "c" * 64}, [form]),
                ({"x-portal-admin-token": "d" * 64}, [order]),
            ):
                header = json.dumps(headers)
                actual = sql(target_db, f"""
                    SET ROLE anon; SET request.headers = '{header}';
                    SELECT coalesce(json_agg(order_number ORDER BY order_number), '[]') FROM public.bb_orders;
                """)
                assert json.loads(actual.splitlines()[-1]) == records
            files = root / "restored"
            files.mkdir()
            restored["storage"] = restore_objects(root / "objects.tar", files, payloads)
            (files / "records.json").write_text(json.dumps(restored), encoding="utf-8")
            command("docker", "run", "--rm", "--network", "none", "--read-only",
                    "--mount", f"type=bind,src={ROOT},dst=/portal,readonly",
                    "--mount", f"type=bind,src={files},dst=/restored,readonly",
                    NODE_IMAGE, "node", "/portal/supabase/tests/portal-restored-files.cjs")
            elapsed = time.monotonic() - started
            print(f"Recovery time: {elapsed:.2f}s (target creation through validation)")
            print("Reconciled counts:", json.dumps(restored["counts"], sort_keys=True))
            print("Matched 3 relationships and 3 files, including 2 private files.")
    finally:
        for container in reversed(containers):
            subprocess.run(["docker", "stop", container], stdout=subprocess.DEVNULL, check=False, timeout=30)


if __name__ == "__main__":
    main()
