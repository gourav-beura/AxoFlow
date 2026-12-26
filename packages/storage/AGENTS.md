# Storage

The adapter for AxoFlow's object store, which holds the résumé PDFs
([ADR-0049](../../docs/adr/0049-resume-files-in-minio.md)). It is the crate `axoflow-storage`, layer `adapter`.

- Three operations: make the bucket ready, put a file, get a file. It uses plain S3 calls only, so another S3 store can
  take MinIO's place. MinIO's own tools appear only in the deploy scripts.
- There is no delete. Only the nightly backup removes files.
- A file name is `resumes/<32 random hex>-<SHA-256>`. A stored file is never overwritten.
- No error and no `Debug` output holds a key, an address, a signed link or a credential.
- The client follows no redirect and reads no proxy setting, so the credentials go to the configured address only.
- Its tests run against the pinned MinIO image that `scripts/with-test-db.mjs` starts:
  `node scripts/with-test-db.mjs -- cargo test -p axoflow-storage --locked`, or `npm run check`.
