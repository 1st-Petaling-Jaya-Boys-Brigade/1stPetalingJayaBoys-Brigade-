#!/usr/bin/env python3
"""Exercise encryption, restore and fail-closed publication with synthetic data."""
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("backup", Path(__file__).with_name("backup-supabase.py"))
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)


class BackupTest(unittest.TestCase):
    def test_backup_and_decrypt_both_archives(self):
        self.exercise(False)

    def test_corrupt_readback_leaves_draft_and_reports_failure(self):
        self.exercise(True)

    @unittest.skipUnless(os.environ.get("BACKUP_LIVE_SMOKE") == "true", "private repository drill only")
    def test_postgres_restore_and_live_encrypted_release(self):
        name = "backup-db-smoke"
        subprocess.run(["docker", "run", "--rm", "-d", "--name", name,
                        "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "postgres:17-bookworm"],
                       check=True, stdout=subprocess.DEVNULL)
        tag = None
        try:
            import time
            for _ in range(30):
                if subprocess.run(["docker", "exec", name, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"],
                                  stdout=subprocess.DEVNULL).returncode == 0:
                    break
                time.sleep(1)
            else:
                self.fail("Synthetic PostgreSQL did not start")

            def pg(stage, program, *args, stdin=None, stdout=subprocess.PIPE):
                result = subprocess.run(["docker", "exec", "-i", name, program, "-U", "postgres", *args],
                                        stdin=stdin, stdout=stdout, stderr=subprocess.PIPE, timeout=120)
                if result.returncode:
                    self.fail(stage + ": " + result.stderr.decode(errors="replace"))
                return result.stdout

            pg("Synthetic schema", "psql", "-X", "-v", "ON_ERROR_STOP=1", "-c", """
                CREATE SCHEMA bb_order_security;
                CREATE SCHEMA storage;
                CREATE TABLE storage.buckets(id text, public boolean);
                CREATE TABLE storage.objects(id text);
                INSERT INTO storage.buckets VALUES ('synthetic-private', false);
                INSERT INTO storage.objects VALUES ('receipt');
                CREATE TABLE public.bb_orders(id integer);
                INSERT INTO public.bb_orders VALUES (42);
            """)
            pg("Create isolated restore database", "psql", "-X", "-v", "ON_ERROR_STOP=1",
               "-c", "CREATE DATABASE smoke_restore")
            content = b"Only synthetic data can enter this drill"

            def s3(_stage, op, *args):
                if op == "list-buckets":
                    return {"Buckets": [{"Name": "synthetic-private"}]}
                if op == "list-objects-v2":
                    return {"Contents": [{"Key": "receipt.txt", "Size": len(content),
                                          "ETag": '"fixture"', "LastModified": "2026-01-01T00:00:00Z"}]}
                Path(args[-1]).write_bytes(content)
                return {"ETag": '"fixture"', "ContentType": "text/plain"}

            with tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                key = root / "synthetic.agekey"
                subprocess.run(["age-keygen", "-o", str(key)], capture_output=True, check=True)
                recipient = subprocess.check_output(["age-keygen", "-y", str(key)], text=True).strip()
                gh = backup.release_transport()
                publish = backup.publish

                def publish_drill(prefix, *args):
                    nonlocal tag
                    tag = prefix.replace("portal-backup-", "portal-smoke-", 1)
                    publish(tag, *args)

                with patch.object(backup, "configuration", return_value=(recipient, s3, pg)), \
                     patch.object(backup, "publish", side_effect=publish_drill):
                    backup.backup()
                gh("Download synthetic recovery point", "release", "download", tag, "--dir", str(root))
                for archive in ("database.dump", "objects.tar"):
                    subprocess.run(["age", "--decrypt", "--identity", str(key),
                                    "--output", str(root / archive), str(root / (archive + ".age"))],
                                   check=True)
                with (root / "database.dump").open("rb") as source:
                    pg("Restore synthetic database", "pg_restore", "--exit-on-error", "--no-owner",
                       "--clean", "--if-exists", "--dbname", "smoke_restore", stdin=source)
                self.assertEqual(pg("Verify restored database", "psql", "-XAt", "-d", "smoke_restore",
                                    "-c", "SELECT id FROM public.bb_orders").strip(), b"42")
                with tarfile.open(root / "objects.tar") as archive:
                    self.assertEqual(archive.extractfile("objects/0").read(), content)
        finally:
            try:
                if tag:
                    gh("Remove synthetic drill release", "release", "delete", tag, "--cleanup-tag", "--yes")
            finally:
                subprocess.run(["docker", "stop", name], stdout=subprocess.DEVNULL, check=False)

    def exercise(self, corrupt):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            key = root / "test.agekey"
            subprocess.run(["age-keygen", "-o", str(key)], capture_output=True, check=True)
            recipient = subprocess.check_output(["age-keygen", "-y", str(key)], text=True).strip()
            content = b"Synthetic private receipt"
            database = b"PGDMP synthetic order status and form response"
            files = {}
            stages = []

            def pg(stage, program, *args, stdin=None, stdout=None):
                if program == "psql":
                    return json.dumps({"database_bytes": 2048, "buckets": [{"id": "receipts", "public": False}], "objects": 1})
                if program == "pg_dump":
                    self.assertIn("--schema=public", args)
                    stdout.write(database)
                    return None
                self.assertEqual(stdin.read(), database)
                return b"TABLE DATA public bb_orders"

            def s3(_stage, op, *args):
                if op == "list-buckets":
                    return {"Buckets": [{"Name": "receipts"}]}
                if op == "list-objects-v2":
                    return {"Contents": [{"Key": "folder/test receipt.pdf", "Size": len(content),
                                          "ETag": '"example-tag"', "LastModified": "2026-01-01T00:00:00Z"}]}
                self.assertIn("--if-match", args)
                Path(args[-1]).write_bytes(content)
                return {"ETag": '"example-tag"', "ContentType": "application/pdf"}

            def release(stage, *args):
                stages.append(stage)
                if stage == "Create private draft backup":
                    self.assertIn("--draft", args)
                    for value in args[-2:]:
                        src = Path(value)
                        files[src.name] = root / src.name
                        shutil.copyfile(src, files[src.name])
                if stage == "Off-site verification download":
                    for name, src in files.items():
                        target = Path(args[-1]) / name
                        shutil.copyfile(src, target)
                        if corrupt:
                            target.write_bytes(b"corrupted readback")
                if stage == "Backup retention listing":
                    return b"[]"
                return b""

            with patch.object(backup, "configuration", return_value=(recipient, s3, pg)), \
                 patch.object(backup, "release_transport", return_value=release):
                if corrupt:
                    with self.assertRaisesRegex(RuntimeError, "readback hash"):
                        backup.backup()
                else:
                    backup.backup()
            self.assertEqual("Publish verified backup" in stages, not corrupt)
            self.assertEqual("Upload completion marker" in stages, not corrupt)
            if not corrupt:
                def decrypt(name):
                    return subprocess.check_output(["age", "--decrypt", "--identity", str(key), str(files[name])])
                self.assertEqual(decrypt("database.dump.age"), database)
                with tarfile.open(fileobj=io.BytesIO(decrypt("objects.tar.age"))) as tar:
                    manifest = json.load(tar.extractfile("manifest.json"))
                    entry = manifest["objects"][0]
                    self.assertEqual(entry["key"], "folder/test receipt.pdf")
                    self.assertEqual(entry["metadata"]["ContentType"], "application/pdf")
                    self.assertEqual(tar.extractfile(entry["entry"]).read(), content)


if __name__ == "__main__":
    unittest.main()
