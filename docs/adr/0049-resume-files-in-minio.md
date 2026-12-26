# ADR-0049: Résumé files are kept in AxoFlow's own MinIO, and backed up as one set with the database

Status: Accepted (2026-12-24)

## Context

Résumé PDFs were bytes in Postgres ([ADR-0044](0044-resume-reading-and-profile.md)). The owner wants them in an object store of AxoFlow's own on cephi-server, with everything else staying in Postgres. The backups saved one database dump, and no route gave a stored PDF back.

## Decision

- **MinIO, with a known risk.** `minio/minio` is archived and says it is no longer maintained. The owner chose it knowing that. Chainguard still builds an image, free and with no support promise; whether it adds its own security fixes was not found. What limits the risk: it listens on loopback only, holds one bucket, has one client, and can be replaced.
- **Image and container.** `cgr.dev/chainguard/minio@sha256:c993248207127cc1e7d551822093bfc1c23b11b23fa27dea9b97544de95571b7` (built 2026-12-22, amd64 and arm64). Setup pulls it, so a deploy does not need the registry. An update is a new digest in a pull request. The container is `axoflow-minio-dev`, with the external volume `axoflow-minio-dev`, published on `127.0.0.1:8141` only, the web console off (`MINIO_BROWSER=off`), not on the Forgejo network and with no Tailscale entry. Other programs on the server can reach that port, so the generated credentials are the real limit. The backend uses the root credentials, because nothing else lives there.
- **The replaceable part.** `packages/storage` (`axoflow-storage`, an adapter) makes the bucket ready, puts a file and gets a file with plain S3 calls. MinIO's own client appears only in the deploy scripts, and a backup holds plain PDF files, so another store can read it.
- **New dependencies**, in `packages/storage` only: `rusty-s3` 0.12 with no default features and `rustcrypto` (signs requests and sends nothing; BSD-2-Clause, new) and `reqwest` 0.13 with no default features (sends them; already in `Cargo.lock`). `aws-sdk-s3` and `rust-s3` are much larger than three calls need, and `minio` is tied to MinIO.
- **Names.** `resumes/<32 random hex>-<SHA-256 of the file>`. A name says nothing about the person, a stored file is never overwritten, and a script can check a file by its name. Postgres holds the owner, name, size and SHA-256, and only Postgres decides who may read a file.
- **Writing.** A file is put, read back and compared before its row is written. Migration 0006 lets a row hold either the PDF or the name, size and SHA-256 of a stored file, never both.
- **Reading.** `GET /api/profile/resume` sends the account's own résumé, the one its saved profile links, after the size and SHA-256 are checked. It takes no ID or name. No link to the store ever leaves the backend.
- **Preview.** The dashboard draws the PDF inside the page with PDF.js, on phones too, where a browser's own viewer cannot be relied on in a frame. New dependency, approved by the owner on 2026-12-24: `pdfjs-dist` 6 (Apache-2.0), in `apps/dashboard` only, its `legacy` build for older iPad and phone browsers, with no wrapper library. It and its worker load on the first press, from the dashboard's own origin, with its cMaps, standard fonts and wasm built into `assets/pdfjs/`. The file is untrusted: the scripting sandbox is not loaded, no annotation layer is drawn so links are not clickable, the 6.x build uses no `eval`, and the document is destroyed when the dialog closes.
- **Removal.** The backend never deletes a file. After a complete nightly backup, the script removes files that no résumé row names and that are over 1 day old.
- **Moving the old files.** The deploy runs `axoflow-backend move-resumes` after the new version is checked, so a failed move leaves the site working. A row is switched by one statement that changes nothing unless the PDF is still the bytes that were stored. The emptied `pdf` column stays, so that older backups restore.
- **Backups.** One folder per backup holds the dump, the files that dump names and their SHA-256 list. See [deploy](../deploy.md).

## Consequences

- A replaced résumé leaves MinIO within about 2 days, and the backups after 14 nightly sets.
- A rollback to the image from before this decision cannot run on a migrated database. The pre-change set restores it.
- The backups stay on the same disk as the data, as before.
- With MinIO down, downloads and uploads answer `storage_unavailable`, and everything else works.
