# Document Saver

## Status
Updated at the user's direction on 2026-12-16. This local-only design
supersedes the earlier Azure cloud plan.

## Goal
Build a local-only web app that lets one computer user store and manage files
of any type, with upload, list, download, delete, search, folder organization,
tags, notes, and previews for common formats. No Azure account, sign-in, or
network connection is required.

## Architecture
- TypeScript web application with a local Express API and React frontend.
- Bind both development servers to loopback only.
- Store file content and searchable metadata on the current computer under the
  user's local application data directory.
- Allow an optional `DOCUMENT_SAVER_DATA_DIR` environment variable to choose a
  different storage directory.
- Maximum upload size: 500 MB per file.
- Preview only PDF, image, and plain-text files; other types remain downloadable.
- No cloud sync, user accounts, Azure resources, or deployment.

## Functional requirements
1. Upload files of any format up to 500 MB.
2. Show the current computer's documents and support download and deletion.
3. Search by filename and filter/organize by folder and tags.
4. Add and edit notes and metadata.
5. Preview PDF, image, and plain-text documents safely; do not render arbitrary
   uploaded HTML or execute uploaded files.
6. Prevent non-local network access by binding the API and frontend to loopback.

## Security and operational requirements
- Validate upload size and metadata on the server; stream large uploads.
- Keep stored file identifiers separate from original filenames.
- Store document files with user-only local filesystem permissions where
  supported.
- Handle storage errors explicitly and avoid exposing internal details to users.
- Provide local setup, data location, and backup instructions.

## Acceptance criteria
- The project builds and its tests pass.
- Upload, list, search, download, delete, folders, tags, and notes are wired to
  persistent storage, not mock data.
- The default UI and API work without any authentication or Azure configuration.
- The UI handles empty, loading, and error states and explains preview limits.
- Documentation explains local setup, data persistence, and backup.
