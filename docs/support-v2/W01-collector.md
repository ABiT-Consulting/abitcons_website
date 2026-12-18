# W01 runtime evidence collection

This utility collects directory evidence for the Support Portal baseline. It does not discover the active website origin and does not prove that the selected directory is serving support.abit.ai.

## Before collection

An authorized operator must identify the current domain/proxy binding and the service/process that serves it. Record the host, port, executable/source root, process runtime version, and effective database/configuration references without credential values. Keep this process/binding evidence alongside the collector report.

Use Node 24 or another approved runtime with `node:sqlite` support. Run the collector from its own checkout; no installation or application startup is required. Explicitly name the directory being inspected:

```bash
node /path/to/inspect-support-runtime.mjs \
  --root /verified/support/source-root \
  --output /existing/evidence-directory/support-runtime.json
```

An explicit database path may be repeated:

```bash
node /path/to/inspect-support-runtime.mjs \
  --root /verified/support/source-root \
  --database /consistent/offline-snapshot/support-erp.sqlite \
  --database /consistent/offline-snapshot/abitcons.sqlite \
  --output /existing/evidence-directory/support-runtime-with-schema.json
```

With no database arguments, the utility checks existing `data/support-erp.sqlite` and `data/abitcons.sqlite` under the selected root. It does not create missing databases or directories. A configured path in an environment file is only a declaration and is not automatically opened.

## What the report establishes

- Explicit inspected directory, collector host and Node version.
- Selected source/static-file SHA-256 fingerprints and Git HEAD/branch/dirty paths where available.
- Environment-file key names and restricted origin/port/database-path hints, with credentials omitted.
- Validated declared build metadata; HTML returned as build-info is rejected as metadata.
- Existing SQLite table/column/foreign-key structure and SQL-definition hashes, without business rows or SQL literal values.

## Preservation and limits

The utility does not import the application, load its environment into the process, start services, call APIs, change Git files, or run migrations. It disables Git hooks, filters, optional locks and lazy fetching for its metadata reads. Symlinked files and parent paths are skipped.

SQLite opens are read-only with query-only mode and extension loading disabled. WAL/journal databases are skipped because even read-only WAL access can require sidecars. Supply a consistent offline snapshot through the existing approved backup procedure when needed; this utility does not create a snapshot. File hashes and the report explicitly disclose concurrent-write limits.

Standard output is JSON. An optional output file must be a new file outside the inspected runtime, in an existing directory. Keep the report private because paths, schema names and Git filenames can still be operationally sensitive.

A successful collection or candidate CI run does not establish deployed source parity, a Client workflow baseline, T01/T02 acceptance, or production deployment. Reconcile the report with active domain/process evidence and authorized existing-Client baseline evidence before closing W01. Final before/after Client regression remains a later acceptance check.
