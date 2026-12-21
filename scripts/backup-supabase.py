#!/usr/bin/env python3
"""Create verified, encrypted backups. The completion marker is written last."""
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
from urllib.parse import urlsplit
from uuid import uuid4

LIMIT = 64 * 1024 * 1024
PG_QUERY = """
SELECT json_build_object(
  'database_bytes', pg_database_size(current_database()),
  'buckets', coalesce((select json_agg(to_jsonb(b) order by id) from storage.buckets b), '[]'),
  'objects', (select count(*) from storage.objects)
);
"""


def run(stage, args, env=None, stdin=None, stdout=subprocess.PIPE):
    try:
        return subprocess.run(args, env=env, stdin=stdin, stdout=stdout,
                              stderr=subprocess.PIPE, check=True, timeout=600).stdout
    except subprocess.CalledProcessError as exc:
        # Command output can contain credentials, object names or private data.
        error = (exc.stderr or b"").lower()
        for pattern, reason in (
            (b"certificate verify failed", "TLS certificate verification"),
            (b"does not match host name", "TLS hostname verification"),
            (b"password authentication failed", "database authentication"),
            (b"tenant or user not found", "database pooler tenant or role"),
            (b"permission denied", "insufficient privileges"),
            (b"could not translate host name", "database DNS lookup"),
            (b"connection timed out", "connection timeout"),
            (b"invalidaccesskeyid", "unrecognized S3 access key"),
            (b"signaturedoesnotmatch", "S3 signature verification"),
            (b"accessdenied", "S3 access denied"),
            (b"preconditionfailed", "S3 object changed"),
        ):
            if pattern in error:
                raise RuntimeError(f"{stage} failed ({reason})") from exc
        raise RuntimeError(stage + " failed") from exc
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise RuntimeError(stage + " failed") from exc


def configuration():
    def required(key):
        value = os.environ.get(key)
        if not value:
            raise RuntimeError("Missing configuration " + key)
        return value

    def endpoint(key):
        value = required(key)
        u = urlsplit(value)
        if u.scheme != "https" or not u.hostname or u.username or u.password or u.query or u.fragment:
            raise RuntimeError("Invalid HTTPS endpoint " + key)
        return value

    recipient = required("BACKUP_AGE_RECIPIENT")
    if not re.fullmatch(r"(?:age1|age1pq1)[023456789acdefghjklmnpqrstuvwxyz]{58,4090}", recipient):
        raise RuntimeError("An age public recipient is required")
    source = endpoint("SOURCE_S3_ENDPOINT")

    def s3(host, prefix):
        env = {k: v for k, v in os.environ.items() if not k.startswith("AWS_")}
        env.update(AWS_ACCESS_KEY_ID=required(prefix + "_ACCESS_KEY_ID"),
                   AWS_SECRET_ACCESS_KEY=required(prefix + "_SECRET_ACCESS_KEY"),
                   AWS_DEFAULT_REGION=required(prefix + "_REGION"),
                   AWS_EC2_METADATA_DISABLED="true", AWS_CONFIG_FILE=os.devnull,
                   AWS_SHARED_CREDENTIALS_FILE=os.devnull, AWS_MAX_ATTEMPTS="1")

        def call(stage, *args):
            with tempfile.TemporaryDirectory(prefix="backup-s3-config-") as scratch:
                config = Path(scratch) / "config"
                config.write_text("[default]\ns3 =\n    addressing_style = path\n", encoding="utf-8")
                data = run(stage, ["aws", "--no-cli-pager", "--output", "json",
                                   "--endpoint-url", host, "s3api", *args],
                           dict(env, AWS_CONFIG_FILE=str(config)))
            return json.loads(data) if data and data.strip() else {}
        return call

    pg_keys = ("PGHOST", "PGPORT", "PGDATABASE", "PGUSER", "PGPASSWORD")
    pg_env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
    pg_env.update({key: required(key) for key in pg_keys})
    ca = Path(__file__).with_name("supabase-backup-ca.crt").resolve()
    if not ca.is_file():
        raise RuntimeError("Missing Supabase database CA certificate")
    image = os.environ.get("BACKUP_POSTGRES_IMAGE")
    container_ca = "/etc/supabase-backup-ca.crt"
    pg_env.update(PGSSLMODE="verify-full", PGSSLROOTCERT=container_ca if image else str(ca),
                  PGCONNECT_TIMEOUT="15")

    def postgres(stage, program, *args, stdin=None, stdout=subprocess.PIPE):
        cmd = [program, *args]
        if image:
            cmd = ["docker", "run", "--rm", "-i",
                   "--mount", f"type=bind,src={ca},dst={container_ca},readonly",
                   *[item for k in pg_env if k.startswith("PG") for item in ("--env", k)],
                   image, *cmd]
        return run(stage, cmd, pg_env, stdin, stdout)

    return recipient, s3(source, "SOURCE_S3"), postgres


def objects(source, buckets):
    entries = []
    for bucket in buckets:
        data = source("Storage inventory", "list-objects-v2", "--bucket", bucket)
        entries.extend((bucket, obj["Key"], obj["Size"], obj["ETag"], obj["LastModified"])
                       for obj in data.get("Contents", []))
    return sorted(entries)


def sha256(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def release_transport():
    repo = os.environ.get("BACKUP_GITHUB_REPO", "")
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repo):
        raise RuntimeError("A dedicated private GitHub backup repository is required")
    env = {k: v for k, v in os.environ.items() if not k.startswith(("PG", "SOURCE_S3_"))}

    def gh(stage, *args):
        return run(stage, ["gh", *args, "--repo", repo], env)

    metadata = json.loads(run("Destination privacy check",
        ["gh", "repo", "view", repo, "--json", "nameWithOwner,visibility"], env))
    if metadata.get("visibility") != "PRIVATE" or metadata.get("nameWithOwner", "").lower() != repo.lower():
        raise RuntimeError("Refusing to upload backups to a repository that is not private")
    return gh


def publish(prefix, started, root, recipient, originals):
    gh = release_transport()
    published = []
    assets = []
    for original in originals:
        encrypted = root / (original.name + ".age")
        run("Encryption", ["age", "--recipient", recipient, "--output", str(encrypted), str(original)])
        original.unlink()
        if encrypted.stat().st_size > LIMIT:
            raise RuntimeError("Encrypted archive exceeds the configured backup budget")
        assets.append(encrypted)
        published.append({"name": encrypted.name, "sha256": sha256(encrypted),
                          "bytes": encrypted.stat().st_size})

    marker = root / "complete.json"
    marker.write_text(json.dumps({"format": 1, "started_at": started.isoformat(), "files": published}),
                      encoding="utf-8")
    gh("Create private draft backup", "release", "create", prefix, "--draft", "--latest=false",
       "--title", prefix, "--notes", "Encrypted database and object backups", *map(str, assets))
    readback = root / "readback"
    readback.mkdir()
    gh("Off-site verification download", "release", "download", prefix, "--pattern", "*.age",
       "--dir", str(readback))
    for item in published:
        if sha256(readback / item["name"]) != item["sha256"]:
            raise RuntimeError("Off-site readback hash did not match")
    gh("Upload completion marker", "release", "upload", prefix, str(marker))
    gh("Publish verified backup", "release", "edit", prefix, "--draft=false", "--latest=false")

    expires = started - datetime.timedelta(days=7)
    releases = json.loads(gh("Backup retention listing", "release", "list",
                             "--limit", "100", "--json", "tagName,createdAt"))
    for release in releases:
        tag = release["tagName"]
        if not re.fullmatch(r"portal-backup-\d{8}T\d{6}Z-[a-f0-9]{32}", tag):
            continue
        if datetime.datetime.fromisoformat(release["createdAt"].replace("Z", "+00:00")) < expires:
            gh("Expire old backup", "release", "delete", tag, "--cleanup-tag", "--yes")


def backup():
    recipient, source, postgres = configuration()
    started = datetime.datetime.now(datetime.timezone.utc)
    prefix = "portal-backup-" + started.strftime("%Y%m%dT%H%M%SZ") + "-" + uuid4().hex
    with tempfile.TemporaryDirectory(prefix="portal-backup-") as directory:
        root = Path(directory)
        info = json.loads(postgres("Database inventory", "psql", "-XAt", "-v",
                                   "ON_ERROR_STOP=1", "-c", PG_QUERY))
        buckets = sorted(b["id"] for b in info["buckets"])
        accessible = sorted(b["Name"] for b in source("Storage bucket list", "list-buckets").get("Buckets", []))
        if buckets != accessible or not buckets:
            raise RuntimeError("Storage credentials do not cover the database bucket inventory")
        inventory = objects(source, buckets)
        if len(inventory) != info["objects"]:
            raise RuntimeError("Storage object inventory does not match the database")
        if info["database_bytes"] + sum(item[2] for item in inventory) > LIMIT:
            raise RuntimeError("Source exceeds the configured backup budget")

        dump = root / "database.dump"
        with dump.open("wb") as output:
            postgres("Database dump", "pg_dump", "--format=custom", "--no-owner",
                     "--schema=public", "--schema=bb_order_security", stdout=output)
        with dump.open("rb") as stream:
            listing = postgres("Database archive validation", "pg_restore", "--list", stdin=stream)
        if not listing or b"TABLE DATA" not in listing:
            raise RuntimeError("Database archive contains no table data")

        archive = root / "objects.tar"
        manifest = {"format": 1, "buckets": info["buckets"], "objects": []}
        with tarfile.open(archive, "w") as tar:
            for index, (name, key, size, etag, modified) in enumerate(inventory):
                relative = "objects/" + str(index)
                payload = root / "object"
                response = source("Storage download", "get-object", "--bucket", name,
                                  "--key", key, "--if-match", etag, str(payload))
                if payload.stat().st_size != size or response.get("ETag") != etag:
                    raise RuntimeError("Storage object changed during download")
                metadata = {k: response[k] for k in ("ContentType", "CacheControl", "ContentDisposition",
                            "ContentEncoding", "ContentLanguage", "Metadata") if k in response}
                manifest["objects"].append(dict(bucket=name, key=key, entry=relative, bytes=size,
                                                sha256=sha256(payload), modified=modified, metadata=metadata))
                tar.add(payload, arcname=relative, recursive=False)
                payload.unlink()
            manifest_path = root / "manifest.json"
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
            tar.add(manifest_path, arcname="manifest.json")
        if objects(source, buckets) != inventory:
            raise RuntimeError("Storage changed during backup. Retry for a complete snapshot")

        publish(prefix, started, root, recipient, (dump, archive))
        print("Both encrypted backup archives uploaded and verified.")


if __name__ == "__main__":
    try:
        backup()
    except RuntimeError as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
    except (OSError, ValueError, KeyError, TypeError):
        print("Backup failed while reading or validating an input.", file=sys.stderr)
        sys.exit(1)
