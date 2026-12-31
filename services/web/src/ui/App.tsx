import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, uploadFile } from "../api";
import type { AuthUser, DocumentItem } from "../api/types";
import {
  BrandLogo,
  IconAlertCircle,
  IconArchive,
  IconArrowLeft,
  IconArrowRight,
  IconCamera,
  IconCheck,
  IconChevronRight,
  IconClose,
  IconCopy,
  IconDownload,
  IconEdit,
  IconEye,
  IconEyeOff,
  IconFile,
  IconFiles,
  IconFileText,
  IconFolder,
  IconFolderPlus,
  IconGrid,
  IconHardDrive,
  IconImage,
  IconList,
  IconLock,
  IconLogOut,
  IconMenu,
  IconMoon,
  IconPlus,
  IconSearch,
  IconSettings,
  IconShield,
  IconStickyNote,
  IconSun,
  IconTrash,
  IconUpload,
  IconUser,
} from "./icons";

const MAX_FILE_BYTES = 500 * 1024 * 1024;
type ThemeMode = "light" | "dark";
type ViewMode = "grid" | "list";
type SortMode = "newest" | "oldest" | "name" | "size";

interface ToastItem {
  id: number;
  kind: "success" | "error" | "info";
  message: string;
}

interface ConfirmState {
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => Promise<void> | void;
}

function prettySize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

function fileExtension(name: string): string {
  const idx = name.lastIndexOf(".");
  if (idx <= 0 || idx === name.length - 1) return "";
  return name.slice(idx + 1).toUpperCase().slice(0, 5);
}

function fileKind(doc: DocumentItem): {
  kind: "pdf" | "image" | "text" | "archive" | "generic";
  label: string;
} {
  const ext = fileExtension(doc.name);
  if (doc.previewType === "pdf" || ext === "PDF") return { kind: "pdf", label: "PDF" };
  if (doc.previewType === "image") return { kind: "image", label: ext || "IMG" };
  if (doc.previewType === "text") return { kind: "text", label: ext || "TXT" };
  if (["ZIP", "RAR", "7Z", "TAR", "GZ", "BZ2"].includes(ext)) {
    return { kind: "archive", label: ext };
  }
  return { kind: "generic", label: ext || "FILE" };
}

function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /mac/i.test(navigator.platform || navigator.userAgent);
}

function initialTheme(): ThemeMode {
  if (typeof document !== "undefined" && document.documentElement.dataset.theme === "dark") {
    return "dark";
  }
  return "light";
}

function initialViewMode(): ViewMode {
  try {
    return window.localStorage.getItem("pl-view") === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(initialTheme);
  const [viewMode, setViewMode] = useState<ViewMode>(initialViewMode);
  const [sortMode, setSortMode] = useState<SortMode>("newest");
  const [authLoading, setAuthLoading] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [folders, setFolders] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [folder, setFolder] = useState("");
  const [tag, setTag] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [uploadName, setUploadName] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [preview, setPreview] = useState<DocumentItem | null>(null);
  const [editing, setEditing] = useState<DocumentItem | null>(null);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const searchRef = useRef<HTMLInputElement>(null);
  const toastSeq = useRef(0);
  const dragDepth = useRef(0);
  const isMac = useMemo(() => isMacPlatform(), []);

  const pushToast = useCallback((kind: ToastItem["kind"], message: string) => {
    const id = ++toastSeq.current;
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: ThemeMode = prev === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = next;
      try {
        window.localStorage.setItem("pl-theme", next);
      } catch {
        // Ignore storage errors in private browsing.
      }
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", next === "dark" ? "#141210" : "#f6f3ee");
      return next;
    });
  }, []);

  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "#141210" : "#f6f3ee");
  }, [theme]);

  const changeViewMode = (mode: ViewMode) => {
    setViewMode(mode);
    try {
      window.localStorage.setItem("pl-view", mode);
    } catch {
      // Ignore storage errors.
    }
  };

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await api.list(search, folder, tag);
      setDocuments(result.documents);
      setFolders(result.folders);
      setTags(result.tags);
      if (!search && !folder && !tag) {
        setTotalCount(result.documents.length);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load documents.");
    } finally {
      setLoading(false);
    }
  }, [search, folder, tag]);

  useEffect(() => {
    void api.auth.me()
      .then((result) => setUser(result.user))
      .catch(() => setUser(null))
      .finally(() => setAuthLoading(false));
  }, []);

  useEffect(() => {
    if (user) void refresh();
  }, [refresh, user]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
      } else if (event.key === "Escape") {
        if (confirmState) setConfirmState(null);
        else if (newFolderOpen) setNewFolderOpen(false);
        else if (editing) setEditing(null);
        else if (preview) setPreview(null);
        else if (settingsOpen) setSettingsOpen(false);
        else if (mobileNavOpen) setMobileNavOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmState, newFolderOpen, editing, preview, settingsOpen, mobileNavOpen]);

  const sortedDocuments = useMemo(() => {
    const copy = [...documents];
    switch (sortMode) {
      case "oldest":
        return copy.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      case "name":
        return copy.sort((a, b) => a.name.localeCompare(b.name));
      case "size":
        return copy.sort((a, b) => b.size - a.size);
      case "newest":
      default:
        return copy.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }
  }, [documents, sortMode]);

  const viewBytes = useMemo(
    () => documents.reduce((acc, doc) => acc + doc.size, 0),
    [documents],
  );

  async function onFiles(files: FileList | null) {
    if (!files?.length) return;
    const list = Array.from(files);
    setBusy(true);
    let uploadedCount = 0;
    let uploadError: string | null = null;
    try {
      for (const file of list) {
        if (file.size > MAX_FILE_BYTES) {
          throw new Error(`${file.name} is larger than 500 MB.`);
        }
        setUploadName(file.name);
        setProgress(0);
        await uploadFile(file, folder, setProgress);
        uploadedCount += 1;
      }
    } catch (reason) {
      uploadError = reason instanceof Error ? reason.message : "Upload failed.";
    } finally {
      setBusy(false);
      setProgress(null);
      setUploadName("");
      if (uploadedCount > 0) {
        await refresh();
        pushToast(
          "success",
          uploadedCount === 1
            ? "Document added to your library."
            : `${uploadedCount} documents added to your library.`,
        );
      }
      if (uploadError) {
        setError(uploadError);
        pushToast("error", uploadError);
      }
    }
  }

  function requestDeleteDocument(document: DocumentItem) {
    setConfirmState({
      title: "Delete document?",
      description: `“${document.name}” will be permanently removed from your local library. This action cannot be undone.`,
      confirmLabel: "Delete document",
      destructive: true,
      onConfirm: async () => {
        try {
          await api.remove(document.id);
          if (preview?.id === document.id) setPreview(null);
          if (editing?.id === document.id) setEditing(null);
          setConfirmState(null);
          await refresh();
          pushToast("success", "Document deleted.");
        } catch (reason) {
          const msg = reason instanceof Error ? reason.message : "Delete failed.";
          setError(msg);
          pushToast("error", msg);
          setConfirmState(null);
        }
      },
    });
  }

  const hasFilters = Boolean(search || folder || tag);
  const currentTitle = tag ? `#${tag}` : folder || "All documents";

  const selectFolder = (next: string) => {
    setFolder(next);
    setTag("");
    setMobileNavOpen(false);
  };

  const selectTag = (next: string) => {
    setTag(tag === next ? "" : next);
    setFolder("");
    setMobileNavOpen(false);
  };

  return (
    <>
      {authLoading ? (
        <main className="auth-loading">
          <div className="auth-loading-card">
            <span className="brand-mark brand-mark-lg">
              <BrandLogo />
            </span>
            <span className="spinner" />
          </div>
        </main>
      ) : !user ? (
        <AuthScreen
          theme={theme}
          onToggleTheme={toggleTheme}
          onAuthenticated={(authed) => {
            setUser(authed);
            setTotalCount(null);
          }}
        />
      ) : (
        <div className="app-shell">
          {mobileNavOpen && (
            <div
              className="drawer-backdrop"
              onClick={() => setMobileNavOpen(false)}
              aria-hidden="true"
            />
          )}

          <aside className={`sidebar ${mobileNavOpen ? "open" : ""}`} aria-label="Primary navigation">
            <div className="sidebar-brand-row">
              <button
                className="brand"
                onClick={() => {
                  setFolder("");
                  setTag("");
                  setSearch("");
                  setMobileNavOpen(false);
                }}
              >
                <span className="brand-mark">
                  <BrandLogo />
                </span>
                <span className="brand-copy">
                  <span className="brand-name">Private Library</span>
                  <span className="brand-sub">Local vault</span>
                </span>
              </button>
              <button
                className="icon-btn sidebar-close-btn"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close menu"
              >
                <IconClose />
              </button>
            </div>

            <div className="sidebar-scroll">
              <nav className="nav-group" aria-label="Library views">
                <p className="nav-heading">Workspace</p>
                <button
                  className={`nav-item ${!folder && !tag ? "active" : ""}`}
                  onClick={() => selectFolder("")}
                >
                  <span className="nav-icon"><IconFiles /></span>
                  <span className="nav-label">All documents</span>
                  {totalCount !== null && <span className="nav-badge">{totalCount}</span>}
                </button>
                <button
                  className="nav-item"
                  onClick={() => {
                    setMobileNavOpen(false);
                    searchRef.current?.focus();
                  }}
                >
                  <span className="nav-icon"><IconSearch /></span>
                  <span className="nav-label">Quick search</span>
                  <kbd className="nav-kbd">{isMac ? "⌘K" : "^K"}</kbd>
                </button>
              </nav>

              <div className="nav-group">
                <div className="nav-heading-row">
                  <p className="nav-heading">Folders</p>
                  <button
                    className="nav-add-btn"
                    title="New folder"
                    aria-label="Create new folder"
                    onClick={() => setNewFolderOpen(true)}
                  >
                    <IconPlus />
                  </button>
                </div>
                <div className="nav-list">
                  {folders.map((name) => (
                    <button
                      key={name}
                      className={`nav-item subtle ${folder === name ? "active" : ""}`}
                      onClick={() => selectFolder(name)}
                      title={name}
                    >
                      <span className="nav-icon"><IconFolder /></span>
                      <span className="nav-label">{name}</span>
                    </button>
                  ))}
                  {!folders.length && (
                    <button
                      className="sidebar-empty-btn"
                      onClick={() => setNewFolderOpen(true)}
                    >
                      <IconFolderPlus />
                      <span>Create your first folder</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="nav-group">
                <p className="nav-heading">Tags</p>
                <div className="nav-list">
                  {tags.map((name, index) => (
                    <button
                      key={name}
                      className={`nav-item subtle ${tag === name ? "active" : ""}`}
                      onClick={() => selectTag(name)}
                      title={name}
                    >
                      <span className={`tag-dot dot-${index % 6}`} />
                      <span className="nav-label">{name}</span>
                    </button>
                  ))}
                  {!tags.length && (
                    <p className="sidebar-empty">Tags appear when you label files.</p>
                  )}
                </div>
              </div>
            </div>

            <div className="sidebar-footer">
              <button
                className="account-card"
                onClick={() => {
                  setMobileNavOpen(false);
                  setSettingsOpen(true);
                }}
                aria-label="Open profile and security settings"
              >
                {user.avatarUpdatedAt ? (
                  <img className="account-avatar" src={avatarUrl(user)} alt="" />
                ) : (
                  <span className="account-avatar fallback">
                    {user.name.trim().charAt(0).toUpperCase() || "U"}
                  </span>
                )}
                <span className="account-info">
                  <strong>{user.name}</strong>
                  <span>{user.email}</span>
                </span>
                <span className="account-gear">
                  <IconSettings />
                </span>
              </button>
            </div>
          </aside>

          <div className="workspace">
            <header className="topbar">
              <div className="topbar-left">
                <button
                  className="icon-btn mobile-menu-btn"
                  onClick={() => setMobileNavOpen(true)}
                  aria-label="Open menu"
                >
                  <IconMenu />
                </button>
                <nav className="breadcrumb" aria-label="Breadcrumb">
                  <button
                    className="crumb-root"
                    onClick={() => {
                      setFolder("");
                      setTag("");
                    }}
                  >
                    Library
                  </button>
                  <IconChevronRight className="crumb-sep" />
                  <span className="crumb-current">{currentTitle}</span>
                </nav>
              </div>
              <div className="topbar-right">
                <div className="status-pill" title="Stored locally on this computer">
                  <span className="status-dot" />
                  <IconHardDrive />
                  <span>Local only</span>
                </div>
                <button
                  className="icon-btn"
                  onClick={toggleTheme}
                  title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
                  aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
                >
                  {theme === "dark" ? <IconSun /> : <IconMoon />}
                </button>
              </div>
            </header>

            <main
              className="content"
              onDragEnter={(event) => {
                event.preventDefault();
                dragDepth.current += 1;
                setDragActive(true);
              }}
              onDragOver={(event) => event.preventDefault()}
              onDragLeave={(event) => {
                event.preventDefault();
                dragDepth.current -= 1;
                if (dragDepth.current <= 0) {
                  dragDepth.current = 0;
                  setDragActive(false);
                }
              }}
              onDrop={(event) => {
                event.preventDefault();
                dragDepth.current = 0;
                setDragActive(false);
                void onFiles(event.dataTransfer.files);
              }}
            >
              <section className="page-hero">
                <div className="page-title-block">
                  <h1>{currentTitle}</h1>
                  <p className="page-subtitle tabular">
                    {documents.length} {documents.length === 1 ? "document" : "documents"}
                    <span className="inline-sep" aria-hidden="true">·</span>
                    {prettySize(viewBytes)}
                    {!hasFilters && folders.length > 0 && (
                      <>
                        <span className="inline-sep" aria-hidden="true">·</span>
                        {folders.length} {folders.length === 1 ? "folder" : "folders"}
                      </>
                    )}
                    {hasFilters && (
                      <>
                        <span className="inline-sep" aria-hidden="true">·</span>
                        <span className="filter-note">Filtered view</span>
                      </>
                    )}
                  </p>
                </div>

                <div className="hero-actions">
                  <button
                    className="btn btn-secondary"
                    onClick={() => setNewFolderOpen(true)}
                  >
                    <IconFolderPlus />
                    <span>New folder</span>
                  </button>
                  <label className={`btn btn-primary upload-btn ${busy ? "disabled" : ""}`}>
                    <IconUpload />
                    <span>{busy ? "Uploading…" : "Add documents"}</span>
                    <input
                      type="file"
                      multiple
                      disabled={busy}
                      onChange={(event) => {
                        void onFiles(event.target.files);
                        event.currentTarget.value = "";
                      }}
                    />
                  </label>
                </div>
              </section>

              {busy && (
                <div className="upload-banner" role="status" aria-live="polite">
                  <div className="upload-banner-head">
                    <span className="upload-banner-title">
                      <span className="spinner spinner-sm" />
                      Uploading <strong>{uploadName || "file"}</strong>
                    </span>
                    <span className="upload-pct">{progress ?? 0}%</span>
                  </div>
                  <div className="upload-track">
                    <div className="upload-fill" style={{ width: `${progress ?? 0}%` }} />
                  </div>
                </div>
              )}

              <section className="toolbar" aria-label="Search and view options">
                <div className="search-box">
                  <IconSearch className="search-icon" />
                  <input
                    ref={searchRef}
                    aria-label="Search documents"
                    placeholder="Search by filename, folder, tag, or note…"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                  {search ? (
                    <button
                      className="search-clear"
                      aria-label="Clear search"
                      onClick={() => setSearch("")}
                    >
                      <IconClose />
                    </button>
                  ) : (
                    <kbd className="search-kbd">{isMac ? "⌘ K" : "Ctrl K"}</kbd>
                  )}
                </div>

                <div className="toolbar-controls">
                  {hasFilters && (
                    <button
                      className="btn btn-ghost"
                      onClick={() => {
                        setSearch("");
                        setFolder("");
                        setTag("");
                      }}
                    >
                      <IconClose />
                      <span>Clear</span>
                    </button>
                  )}

                  <label className="sort-select" aria-label="Sort documents">
                    <select
                      value={sortMode}
                      onChange={(event) => setSortMode(event.target.value as SortMode)}
                    >
                      <option value="newest">Newest first</option>
                      <option value="oldest">Oldest first</option>
                      <option value="name">Name (A–Z)</option>
                      <option value="size">Largest first</option>
                    </select>
                  </label>

                  <div className="segmented view-toggle" role="group" aria-label="Layout view">
                    <button
                      type="button"
                      className={viewMode === "grid" ? "active" : ""}
                      onClick={() => changeViewMode("grid")}
                      title="Grid view"
                      aria-label="Grid view"
                    >
                      <IconGrid />
                    </button>
                    <button
                      type="button"
                      className={viewMode === "list" ? "active" : ""}
                      onClick={() => changeViewMode("list")}
                      title="List view"
                      aria-label="List view"
                    >
                      <IconList />
                    </button>
                  </div>
                </div>
              </section>

              {error && (
                <div className="alert-banner" role="alert">
                  <IconAlertCircle />
                  <span>{error}</span>
                  <button
                    className="icon-btn icon-btn-sm"
                    onClick={() => setError("")}
                    aria-label="Dismiss error"
                  >
                    <IconClose />
                  </button>
                </div>
              )}

              {dragActive && (
                <div className="drop-overlay">
                  <div className="drop-card">
                    <span className="drop-icon"><IconUpload /></span>
                    <strong>Drop files to upload</strong>
                    <span>
                      {folder ? `Saving into “${folder}”` : "Saving into All documents"} · Up to 500 MB per file
                    </span>
                  </div>
                </div>
              )}

              {loading ? (
                <div className="state-card">
                  <span className="spinner" />
                  <p>Loading your documents…</p>
                </div>
              ) : sortedDocuments.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-art" aria-hidden="true">
                    <div className="empty-sheet back" />
                    <div className="empty-sheet front">
                      <IconUpload />
                    </div>
                  </div>
                  <h2>{hasFilters ? "No matching documents" : "Your library is empty"}</h2>
                  <p>
                    {hasFilters
                      ? "Try adjusting your search or clearing the active filters."
                      : "Drag and drop files anywhere here, or browse your computer to add documents up to 500 MB."}
                  </p>
                  {hasFilters ? (
                    <button
                      className="btn btn-secondary"
                      onClick={() => {
                        setSearch("");
                        setFolder("");
                        setTag("");
                      }}
                    >
                      Clear all filters
                    </button>
                  ) : (
                    <label className="btn btn-primary upload-btn">
                      <IconUpload />
                      <span>Choose documents</span>
                      <input
                        type="file"
                        multiple
                        onChange={(event) => {
                          void onFiles(event.target.files);
                          event.currentTarget.value = "";
                        }}
                      />
                    </label>
                  )}
                </div>
              ) : viewMode === "grid" ? (
                <div className="document-grid">
                  {sortedDocuments.map((document) => {
                    const info = fileKind(document);
                    return (
                      <article
                        className="doc-card"
                        key={document.id}
                        tabIndex={0}
                        onClick={() => (document.previewType ? setPreview(document) : setEditing(document))}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            if (document.previewType) setPreview(document);
                            else setEditing(document);
                          }
                        }}
                      >
                        <div className="doc-card-head">
                          <div className={`file-badge ${info.kind}`}>
                            {fileBadgeIcon(info.kind)}
                            <span>{info.label}</span>
                          </div>
                          <div
                            className="doc-actions"
                            onClick={(event) => event.stopPropagation()}
                          >
                            {document.previewType && (
                              <button
                                className="action-btn"
                                title="Preview"
                                aria-label={`Preview ${document.name}`}
                                onClick={() => setPreview(document)}
                              >
                                <IconEye />
                              </button>
                            )}
                            <a
                              className="action-btn"
                              title="Download"
                              aria-label={`Download ${document.name}`}
                              href={api.downloadUrl(document.id)}
                            >
                              <IconDownload />
                            </a>
                            <button
                              className="action-btn"
                              title="Edit details"
                              aria-label={`Edit details for ${document.name}`}
                              onClick={() => setEditing(document)}
                            >
                              <IconEdit />
                            </button>
                            <button
                              className="action-btn danger"
                              title="Delete"
                              aria-label={`Delete ${document.name}`}
                              onClick={() => requestDeleteDocument(document)}
                            >
                              <IconTrash />
                            </button>
                          </div>
                        </div>

                        <div className="doc-card-body">
                          <h3 title={document.name}>{document.name}</h3>
                          <p className="doc-meta-line">
                            <span>{prettySize(document.size)}</span>
                            <span className="dot-sep" />
                            <span>{formatDate(document.updatedAt || document.createdAt)}</span>
                            {document.notes && (
                              <>
                                <span className="dot-sep" />
                                <span className="note-indicator" title="Has notes">
                                  <IconStickyNote />
                                </span>
                              </>
                            )}
                          </p>
                        </div>

                        <div className="doc-card-foot">
                          {document.folder ? (
                            <span className="chip chip-folder">
                              <IconFolder />
                              <span>{document.folder}</span>
                            </span>
                          ) : (
                            <span className="chip chip-muted">Unfiled</span>
                          )}
                          {document.tags.slice(0, 2).map((item) => (
                            <span className="chip chip-tag" key={item}>
                              #{item}
                            </span>
                          ))}
                          {document.tags.length > 2 && (
                            <span className="chip chip-muted">+{document.tags.length - 2}</span>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <div className="table-shell">
                  <table className="doc-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th className="col-folder">Folder</th>
                        <th className="col-tags">Tags</th>
                        <th className="col-size">Size</th>
                        <th className="col-date">Updated</th>
                        <th className="col-actions"><span className="sr-only">Actions</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {sortedDocuments.map((document) => {
                        const info = fileKind(document);
                        return (
                          <tr
                            key={document.id}
                            onClick={() => (document.previewType ? setPreview(document) : setEditing(document))}
                          >
                            <td className="cell-name">
                              <span className={`file-badge-sm ${info.kind}`}>
                                {fileBadgeIcon(info.kind)}
                              </span>
                              <div className="cell-name-text">
                                <strong title={document.name}>{document.name}</strong>
                                <span>
                                  {info.label}
                                  {document.notes ? " · Has note" : ""}
                                </span>
                              </div>
                            </td>
                            <td className="col-folder">
                              {document.folder ? (
                                <span className="chip chip-folder">
                                  <IconFolder />
                                  <span>{document.folder}</span>
                                </span>
                              ) : (
                                <span className="text-subtle">—</span>
                              )}
                            </td>
                            <td className="col-tags">
                              <div className="table-tags">
                                {document.tags.length ? (
                                  <>
                                    {document.tags.slice(0, 2).map((item) => (
                                      <span className="chip chip-tag" key={item}>
                                        #{item}
                                      </span>
                                    ))}
                                    {document.tags.length > 2 && (
                                      <span className="chip chip-muted">
                                        +{document.tags.length - 2}
                                      </span>
                                    )}
                                  </>
                                ) : (
                                  <span className="text-subtle">—</span>
                                )}
                              </div>
                            </td>
                            <td className="col-size tabular">{prettySize(document.size)}</td>
                            <td className="col-date tabular">
                              {formatDate(document.updatedAt || document.createdAt)}
                            </td>
                            <td
                              className="col-actions"
                              onClick={(event) => event.stopPropagation()}
                            >
                              <div className="row-actions">
                                {document.previewType && (
                                  <button
                                    className="action-btn"
                                    title="Preview"
                                    aria-label={`Preview ${document.name}`}
                                    onClick={() => setPreview(document)}
                                  >
                                    <IconEye />
                                  </button>
                                )}
                                <a
                                  className="action-btn"
                                  title="Download"
                                  aria-label={`Download ${document.name}`}
                                  href={api.downloadUrl(document.id)}
                                >
                                  <IconDownload />
                                </a>
                                <button
                                  className="action-btn"
                                  title="Edit details"
                                  aria-label={`Edit details for ${document.name}`}
                                  onClick={() => setEditing(document)}
                                >
                                  <IconEdit />
                                </button>
                                <button
                                  className="action-btn danger"
                                  title="Delete"
                                  aria-label={`Delete ${document.name}`}
                                  onClick={() => requestDeleteDocument(document)}
                                >
                                  <IconTrash />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </main>
          </div>

          {preview && (
            <PreviewModal
              document={preview}
              onClose={() => setPreview(null)}
              onEdit={() => {
                const target = preview;
                setPreview(null);
                setEditing(target);
              }}
              onNotify={pushToast}
            />
          )}

          {editing && (
            <EditDocumentModal
              document={editing}
              existingFolders={folders}
              existingTags={tags}
              onClose={() => setEditing(null)}
              onSaved={async () => {
                setEditing(null);
                await refresh();
                pushToast("success", "Document details saved.");
              }}
              onError={(msg) => {
                setError(msg);
                pushToast("error", msg);
              }}
            />
          )}

          {newFolderOpen && (
            <NewFolderModal
              onClose={() => setNewFolderOpen(false)}
              onCreate={(name) => {
                setFolder(name);
                setTag("");
                setNewFolderOpen(false);
                setMobileNavOpen(false);
                pushToast("info", `Switched to folder “${name}”. Upload files to save here.`);
              }}
            />
          )}

          {settingsOpen && (
            <SettingsModal
              user={user}
              onClose={() => setSettingsOpen(false)}
              onUpdated={(updatedUser) => setUser(updatedUser)}
              onNotify={pushToast}
              onRequestConfirm={setConfirmState}
              onLogout={async () => {
                await api.auth.logout();
                setUser(null);
                setSettingsOpen(false);
                setTotalCount(null);
              }}
            />
          )}

          {confirmState && (
            <ConfirmModal
              state={confirmState}
              onCancel={() => setConfirmState(null)}
            />
          )}
        </div>
      )}

      {toasts.length > 0 && (
        <div className="toast-stack" aria-live="polite" aria-atomic="true">
          {toasts.map((toast) => (
            <div className={`toast ${toast.kind}`} key={toast.id}>
              <span className="toast-icon">
                {toast.kind === "success" ? <IconCheck /> : <IconAlertCircle />}
              </span>
              <span>{toast.message}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function PreviewModal({
  document: doc,
  onClose,
  onEdit,
  onNotify,
}: {
  document: DocumentItem;
  onClose: () => void;
  onEdit: () => void;
  onNotify: (kind: ToastItem["kind"], msg: string) => void;
}) {
  const info = fileKind(doc);
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="modal preview-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`Preview ${doc.name}`}
      >
        <header className="modal-header">
          <div className="preview-title-group">
            <span className={`file-badge-sm ${info.kind}`}>
              {fileBadgeIcon(info.kind)}
            </span>
            <div className="modal-title-text">
              <strong title={doc.name}>{doc.name}</strong>
              <span>
                {info.label} · {prettySize(doc.size)} · {doc.contentType}
              </span>
            </div>
          </div>
          <div className="modal-header-actions">
            <button className="btn btn-secondary btn-sm" onClick={onEdit}>
              <IconEdit />
              <span>Details</span>
            </button>
            <a className="btn btn-primary btn-sm" href={api.downloadUrl(doc.id)}>
              <IconDownload />
              <span>Download</span>
            </a>
            <button className="icon-btn" onClick={onClose} aria-label="Close preview">
              <IconClose />
            </button>
          </div>
        </header>
        <div className="preview-stage">
          {doc.previewType === "image" ? (
            <img className="image-preview" src={api.previewUrl(doc.id)} alt={doc.name} />
          ) : doc.previewType === "pdf" ? (
            <iframe
              title={`PDF preview: ${doc.name}`}
              src={api.previewUrl(doc.id)}
            />
          ) : (
            <TextPreview url={api.previewUrl(doc.id)} onNotify={onNotify} />
          )}
        </div>
      </section>
    </div>
  );
}

function EditDocumentModal({
  document: doc,
  existingFolders,
  existingTags,
  onClose,
  onSaved,
  onError,
}: {
  document: DocumentItem;
  existingFolders: string[];
  existingTags: string[];
  onClose: () => void;
  onSaved: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const [editFolder, setEditFolder] = useState(doc.folder);
  const [tagList, setTagList] = useState<string[]>(doc.tags);
  const [tagDraft, setTagDraft] = useState("");
  const [editNotes, setEditNotes] = useState(doc.notes);
  const [saving, setSaving] = useState(false);

  const commitTags = (raw: string) => {
    const pieces = raw
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    if (!pieces.length) return;
    setTagList((prev) => {
      const seen = new Set(prev.map((t) => t.toLocaleLowerCase()));
      const next = [...prev];
      for (const piece of pieces) {
        if (!seen.has(piece.toLocaleLowerCase())) {
          seen.add(piece.toLocaleLowerCase());
          next.push(piece);
        }
      }
      return next;
    });
    setTagDraft("");
  };

  const suggestedTags = existingTags.filter(
    (t) => !tagList.some((current) => current.toLocaleLowerCase() === t.toLocaleLowerCase()),
  );

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    const pending = tagDraft.trim()
      ? tagDraft.split(",").map((v) => v.trim()).filter(Boolean)
      : [];
    const seen = new Set(tagList.map((t) => t.toLocaleLowerCase()));
    const finalTags = [...tagList];
    for (const p of pending) {
      if (!seen.has(p.toLocaleLowerCase())) {
        seen.add(p.toLocaleLowerCase());
        finalTags.push(p);
      }
    }
    try {
      await api.update(doc.id, {
        folder: editFolder,
        tags: finalTags,
        notes: editNotes,
      });
      await onSaved();
    } catch (reason) {
      onError(reason instanceof Error ? reason.message : "Could not save changes.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <section
        className="modal edit-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Edit document details"
      >
        <header className="modal-header">
          <div className="modal-title-text">
            <span className="modal-eyebrow">File details</span>
            <h2 title={doc.name}>{doc.name}</h2>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </header>

        <form className="modal-form" onSubmit={(event) => void save(event)}>
          <label className="field">
            <span className="field-label">Folder</span>
            <input
              list="existing-folders"
              value={editFolder}
              maxLength={512}
              placeholder="e.g. Work / Reports"
              onChange={(event) => setEditFolder(event.target.value)}
            />
            <datalist id="existing-folders">
              {existingFolders.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </label>

          <div className="field">
            <span className="field-label">
              Tags <span className="field-hint">Press Enter or comma to add</span>
            </span>
            <div className="tag-editor">
              {tagList.map((item) => (
                <span className="tag-pill" key={item}>
                  #{item}
                  <button
                    type="button"
                    aria-label={`Remove tag ${item}`}
                    onClick={() => setTagList((prev) => prev.filter((t) => t !== item))}
                  >
                    <IconClose />
                  </button>
                </span>
              ))}
              <input
                value={tagDraft}
                maxLength={100}
                placeholder={tagList.length ? "Add another…" : "e.g. invoices, 2026"}
                onChange={(event) => {
                  const val = event.target.value;
                  if (val.includes(",")) commitTags(val);
                  else setTagDraft(val);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    commitTags(tagDraft);
                  } else if (event.key === "Backspace" && !tagDraft && tagList.length) {
                    setTagList((prev) => prev.slice(0, -1));
                  }
                }}
              />
            </div>
            {suggestedTags.length > 0 && (
              <div className="tag-suggestions">
                {suggestedTags.slice(0, 6).map((item) => (
                  <button
                    type="button"
                    key={item}
                    className="suggestion-chip"
                    onClick={() => commitTags(item)}
                  >
                    <IconPlus />
                    {item}
                  </button>
                ))}
              </div>
            )}
          </div>

          <label className="field">
            <span className="field-label">Notes</span>
            <textarea
              value={editNotes}
              maxLength={10000}
              rows={4}
              placeholder="Add context, references, or a short summary…"
              onChange={(event) => setEditNotes(event.target.value)}
            />
          </label>

          <footer className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? "Saving…" : "Save changes"}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}

function NewFolderModal({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (name: string) => void;
}) {
  const [name, setName] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="modal compact-modal" role="dialog" aria-modal="true" aria-label="Create folder">
        <header className="modal-header">
          <div className="modal-title-text">
            <span className="modal-eyebrow">Organize</span>
            <h2>New folder</h2>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </header>
        <form
          className="modal-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) onCreate(name.trim());
          }}
        >
          <label className="field">
            <span className="field-label">Folder name</span>
            <input
              ref={inputRef}
              value={name}
              maxLength={512}
              placeholder="e.g. Taxes / 2026"
              onChange={(event) => setName(event.target.value)}
              required
            />
            <span className="field-help">
              Use slashes like <code>Work / Invoices</code> for nested organization.
            </span>
          </label>
          <footer className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={!name.trim()}>
              Open folder
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}

function ConfirmModal({
  state,
  onCancel,
}: {
  state: ConfirmState;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <section className="modal compact-modal" role="alertdialog" aria-modal="true" aria-label={state.title}>
        <div className="confirm-body">
          <span className={`confirm-icon ${state.destructive ? "danger" : "info"}`}>
            <IconAlertCircle />
          </span>
          <div>
            <h2>{state.title}</h2>
            <p>{state.description}</p>
          </div>
        </div>
        <footer className="modal-footer">
          <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className={`btn ${state.destructive ? "btn-danger" : "btn-primary"}`}
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void Promise.resolve(state.onConfirm()).finally(() => setBusy(false));
            }}
          >
            {busy ? "Working…" : state.confirmLabel}
          </button>
        </footer>
      </section>
    </div>
  );
}

function SettingsModal({
  user,
  onClose,
  onUpdated,
  onNotify,
  onRequestConfirm,
  onLogout,
}: {
  user: AuthUser;
  onClose: () => void;
  onUpdated: (user: AuthUser) => void;
  onNotify: (kind: ToastItem["kind"], msg: string) => void;
  onRequestConfirm: (state: ConfirmState) => void;
  onLogout: () => Promise<void>;
}) {
  const [section, setSection] = useState<"profile" | "security">("profile");
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email);
  const [profilePassword, setProfilePassword] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [deletePassword, setDeletePassword] = useState("");
  const [totpPassword, setTotpPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [totpSecret, setTotpSecret] = useState("");
  const [totpQr, setTotpQr] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  async function uploadAvatar(event: React.ChangeEvent<HTMLInputElement>) {
    const image = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!image) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(image.type) || image.size > 2 * 1024 * 1024) {
      setError("Choose a PNG, JPEG, or WebP image up to 2 MB.");
      return;
    }
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const result = await api.auth.uploadAvatar(image);
      onUpdated(result.user);
      setSuccess("Profile photo updated.");
      onNotify("success", "Profile photo updated.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not update your photo.");
    } finally {
      setBusy(false);
    }
  }

  async function removeAvatar() {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      await api.auth.deleteAvatar();
      onUpdated({ ...user, avatarUpdatedAt: undefined });
      setSuccess("Profile photo removed.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not remove your photo.");
    } finally {
      setBusy(false);
    }
  }

  async function saveProfile(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const result = await api.auth.updateProfile(name, email, profilePassword);
      onUpdated(result.user);
      setName(result.user.name);
      setEmail(result.user.email);
      setProfilePassword("");
      setSuccess("Profile updated.");
      onNotify("success", "Profile updated.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not update your profile.");
    } finally {
      setBusy(false);
    }
  }

  async function savePassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSuccess("");
    if (newPassword !== confirmPassword) {
      setError("New passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      await api.auth.changePassword(currentPassword, newPassword);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setSuccess("Password changed. Other active sessions were signed out.");
      onNotify("success", "Password changed.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not change your password.");
    } finally {
      setBusy(false);
    }
  }

  function revokeSessions() {
    onRequestConfirm({
      title: "Sign out other devices?",
      description: "Every other active session for this account will be signed out immediately.",
      confirmLabel: "Sign out others",
      onConfirm: async () => {
        setError("");
        setSuccess("");
        setBusy(true);
        try {
          await api.auth.revokeOtherSessions();
          setSuccess("All other sessions have been signed out.");
          onNotify("success", "Other sessions signed out.");
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : "Could not sign out other sessions.");
        } finally {
          setBusy(false);
        }
      },
    });
  }

  async function logout() {
    setError("");
    setBusy(true);
    try {
      await onLogout();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not sign out.");
      setBusy(false);
    }
  }

  function deleteAccount() {
    if (!deletePassword) {
      setError("Enter your password to delete the account.");
      return;
    }
    onRequestConfirm({
      title: "Delete account permanently?",
      description: "This will permanently erase your account, all saved documents, and your profile photo. This cannot be undone.",
      confirmLabel: "Delete everything",
      destructive: true,
      onConfirm: async () => {
        setError("");
        setSuccess("");
        setBusy(true);
        try {
          await api.auth.deleteAccount(deletePassword);
          await onLogout();
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : "Could not delete the account.");
          setBusy(false);
        }
      },
    });
  }

  async function beginTotpSetup() {
    if (!totpPassword) {
      setError("Enter your password to set up two-step verification.");
      return;
    }
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const result = await api.auth.beginTwoFactorSetup(totpPassword);
      setTotpSecret(result.secret);
      setTotpQr(result.qrCodeDataUrl);
      setSuccess("Scan the QR code, then enter the 6-digit code.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not start two-step setup.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmTotpSetup() {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const result = await api.auth.confirmTwoFactorSetup(totpCode);
      onUpdated(result.user);
      setTotpSecret("");
      setTotpQr("");
      setTotpPassword("");
      setTotpCode("");
      setSuccess("Two-step verification is enabled.");
      onNotify("success", "Two-step verification enabled.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not enable two-step verification.");
    } finally {
      setBusy(false);
    }
  }

  async function disableTotp() {
    if (!totpPassword || !totpCode) {
      setError("Enter your password and a current 6-digit code.");
      return;
    }
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const result = await api.auth.disableTwoFactor(totpPassword, totpCode);
      onUpdated(result.user);
      setTotpPassword("");
      setTotpCode("");
      setSuccess("Two-step verification is disabled.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not disable two-step verification.");
    } finally {
      setBusy(false);
    }
  }

  async function copySecret() {
    try {
      await navigator.clipboard.writeText(totpSecret);
      onNotify("success", "Setup key copied to clipboard.");
    } catch {
      onNotify("error", "Could not copy setup key.");
    }
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <section
        className="modal settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Profile and security settings"
      >
        <header className="settings-header">
          <label className="settings-avatar-button" title="Change profile photo">
            {user.avatarUpdatedAt ? (
              <img src={avatarUrl(user)} alt={`${user.name}'s profile`} />
            ) : (
              <span>{user.name.trim().charAt(0).toUpperCase() || "U"}</span>
            )}
            <span className="avatar-badge">
              <IconCamera />
            </span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              disabled={busy}
              onChange={(event) => void uploadAvatar(event)}
            />
          </label>
          <div className="modal-title-text">
            <span className="modal-eyebrow">Account settings</span>
            <h2>{user.name}</h2>
            <span>{user.email}</span>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close settings">
            <IconClose />
          </button>
        </header>

        <div className="settings-body">
          <nav className="settings-nav" aria-label="Settings sections">
            <button
              className={section === "profile" ? "active" : ""}
              onClick={() => {
                setSection("profile");
                setError("");
                setSuccess("");
              }}
            >
              <IconUser />
              <span>Profile</span>
            </button>
            <button
              className={section === "security" ? "active" : ""}
              onClick={() => {
                setSection("security");
                setError("");
                setSuccess("");
              }}
            >
              <IconShield />
              <span>Security</span>
            </button>
          </nav>

          <div className="settings-panel">
            {error && (
              <div className="inline-notice error" role="alert">
                <IconAlertCircle />
                <span>{error}</span>
              </div>
            )}
            {success && (
              <div className="inline-notice success" role="status">
                <IconCheck />
                <span>{success}</span>
              </div>
            )}

            {section === "profile" ? (
              <>
                <div className="settings-section-head">
                  <h3>Personal details</h3>
                  <p>Update the name, email, or photo for this local account.</p>
                </div>
                <form className="settings-form" onSubmit={(event) => void saveProfile(event)}>
                  <label className="field">
                    <span className="field-label">Full name</span>
                    <input
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      autoComplete="name"
                      minLength={2}
                      maxLength={80}
                      required
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">Email address</span>
                    <input
                      type="email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      autoComplete="email"
                      maxLength={254}
                      required
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">Confirm with current password</span>
                    <input
                      type="password"
                      value={profilePassword}
                      onChange={(event) => setProfilePassword(event.target.value)}
                      autoComplete="current-password"
                      placeholder="Enter your password to save changes"
                      required
                    />
                  </label>
                  <div className="settings-form-actions">
                    {user.avatarUpdatedAt && (
                      <button
                        className="btn btn-ghost danger-text"
                        type="button"
                        onClick={() => void removeAvatar()}
                        disabled={busy}
                      >
                        Remove photo
                      </button>
                    )}
                    <button className="btn btn-primary" disabled={busy}>
                      {busy ? "Saving…" : "Save profile"}
                    </button>
                  </div>
                </form>
              </>
            ) : (
              <>
                <div className="settings-section-head">
                  <h3>Password &amp; security</h3>
                  <p>Manage your sign-in credentials, 2FA, and active sessions.</p>
                </div>

                <div className="info-card">
                  <span className="info-card-icon"><IconLock /></span>
                  <div>
                    <strong>Isolated local account</strong>
                    <p>Every document endpoint requires a valid session and returns only files owned by your account.</p>
                  </div>
                </div>

                <div className="settings-block">
                  <h4>Change password</h4>
                  <form className="settings-form" onSubmit={(event) => void savePassword(event)}>
                    <label className="field">
                      <span className="field-label">Current password</span>
                      <input
                        type="password"
                        value={currentPassword}
                        onChange={(event) => setCurrentPassword(event.target.value)}
                        autoComplete="current-password"
                        required
                      />
                    </label>
                    <div className="field-row">
                      <label className="field">
                        <span className="field-label">New password</span>
                        <input
                          type="password"
                          value={newPassword}
                          onChange={(event) => setNewPassword(event.target.value)}
                          autoComplete="new-password"
                          minLength={10}
                          placeholder="Min. 10 characters"
                          required
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">Confirm new password</span>
                        <input
                          type="password"
                          value={confirmPassword}
                          onChange={(event) => setConfirmPassword(event.target.value)}
                          autoComplete="new-password"
                          minLength={10}
                          required
                        />
                      </label>
                    </div>
                    <div className="settings-form-actions">
                      <button className="btn btn-primary" disabled={busy}>
                        {busy ? "Updating…" : "Update password"}
                      </button>
                    </div>
                  </form>
                </div>

                <div className="settings-card-box">
                  <div className="settings-card-head">
                    <div>
                      <strong>Two-step verification</strong>
                      <span>
                        {user.totpEnabled
                          ? "Enabled with an authenticator app"
                          : "Require a 6-digit code when signing in"}
                      </span>
                    </div>
                    <span className={`pill-status ${user.totpEnabled ? "on" : "off"}`}>
                      {user.totpEnabled ? "Enabled" : "Off"}
                    </span>
                  </div>

                  {user.totpEnabled ? (
                    <div className="totp-grid">
                      <label className="field">
                        <span className="field-label">Password</span>
                        <input
                          type="password"
                          value={totpPassword}
                          onChange={(event) => setTotpPassword(event.target.value)}
                          autoComplete="current-password"
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">6-digit code</span>
                        <input
                          inputMode="numeric"
                          maxLength={6}
                          value={totpCode}
                          onChange={(event) => setTotpCode(event.target.value.replace(/\D/g, ""))}
                          placeholder="000000"
                        />
                      </label>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => void disableTotp()}
                        disabled={busy}
                      >
                        Disable
                      </button>
                    </div>
                  ) : !totpQr ? (
                    <div className="totp-grid single">
                      <label className="field">
                        <span className="field-label">Confirm password</span>
                        <input
                          type="password"
                          value={totpPassword}
                          onChange={(event) => setTotpPassword(event.target.value)}
                          autoComplete="current-password"
                          placeholder="Enter password to begin setup"
                        />
                      </label>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => void beginTotpSetup()}
                        disabled={busy}
                      >
                        Set up 2FA
                      </button>
                    </div>
                  ) : (
                    <div className="totp-setup">
                      <div className="qr-frame">
                        <img src={totpQr} alt="Authenticator setup QR code" />
                      </div>
                      <div className="totp-setup-steps">
                        <p>Scan this QR code with an authenticator app, or enter the key manually:</p>
                        <div className="secret-row">
                          <code>{totpSecret}</code>
                          <button
                            type="button"
                            className="icon-btn icon-btn-sm"
                            onClick={() => void copySecret()}
                            title="Copy setup key"
                            aria-label="Copy setup key"
                          >
                            <IconCopy />
                          </button>
                        </div>
                        <div className="totp-confirm-row">
                          <input
                            inputMode="numeric"
                            maxLength={6}
                            value={totpCode}
                            onChange={(event) => setTotpCode(event.target.value.replace(/\D/g, ""))}
                            placeholder="Enter 6-digit code"
                          />
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => void confirmTotpSetup()}
                            disabled={busy || totpCode.length !== 6}
                          >
                            Verify &amp; enable
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div className="settings-card-box row-between">
                  <div>
                    <strong>Other signed-in sessions</strong>
                    <span>Immediately end access on every other browser or session.</span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={revokeSessions}
                    disabled={busy}
                  >
                    Sign out others
                  </button>
                </div>

                <div className="warning-card">
                  <strong>About local file encryption</strong>
                  <p>
                    Documents are stored on this computer and are not encrypted at rest by this app.
                    Enable Windows device encryption or BitLocker to protect files if your device is lost.
                  </p>
                </div>

                <div className="danger-card">
                  <div>
                    <strong>Delete account and library</strong>
                    <p>Permanently remove this account, all documents, and your profile photo.</p>
                  </div>
                  <div className="danger-row">
                    <input
                      type="password"
                      value={deletePassword}
                      onChange={(event) => setDeletePassword(event.target.value)}
                      autoComplete="current-password"
                      placeholder="Confirm password"
                    />
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={deleteAccount}
                      disabled={busy}
                    >
                      Delete account
                    </button>
                  </div>
                </div>
              </>
            )}

            <footer className="settings-footer">
              <button
                className="btn btn-ghost danger-text"
                onClick={() => void logout()}
                disabled={busy}
              >
                <IconLogOut />
                <span>Sign out</span>
              </button>
            </footer>
          </div>
        </div>
      </section>
    </div>
  );
}

function AuthScreen({
  theme,
  onToggleTheme,
  onAuthenticated,
}: {
  theme: ThemeMode;
  onToggleTheme: () => void;
  onAuthenticated: (user: AuthUser) => void;
}) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [challengeToken, setChallengeToken] = useState("");
  const [verificationCode, setVerificationCode] = useState("");

  const passwordScore = useMemo(() => {
    if (!password) return 0;
    let score = 0;
    if (password.length >= 10) score += 1;
    if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score += 1;
    if (/\d/.test(password)) score += 1;
    if (/[^A-Za-z0-9]/.test(password) || password.length >= 16) score += 1;
    return score;
  }, [password]);

  return (
    <main className="auth-shell">
      <section className="auth-hero">
        <div className="auth-brand">
          <span className="brand-mark">
            <BrandLogo />
          </span>
          <span className="auth-brand-name">Private Library</span>
        </div>

        <div className="auth-copy">
          <h1>
            Your papers,
            <br />
            kept in order.
          </h1>
          <p className="auth-lead">
            A quiet, personal archive that lives on this computer. Upload, file into
            folders, tag, and read your documents without sending them anywhere.
          </p>

          <div className="archive-motif" aria-hidden="true">
            <div className="motif-sheet sheet-back">
              <span className="motif-tab" />
              <div className="motif-line w-45" />
              <div className="motif-line w-70" />
              <div className="motif-line w-55" />
            </div>
            <div className="motif-sheet sheet-mid">
              <span className="motif-tab" />
              <div className="motif-line w-60" />
              <div className="motif-line w-80" />
              <div className="motif-line w-40" />
            </div>
            <div className="motif-sheet sheet-front">
              <span className="motif-meta">
                <span>ARCHIVE</span>
                <span>LOCAL · 2026</span>
              </span>
              <span className="motif-title">Tax Return 2025.pdf</span>
              <div className="motif-rule" />
              <div className="motif-line w-85" />
              <div className="motif-line w-70" />
              <div className="motif-line w-50" />
              <div className="motif-tags">
                <span>Finance</span>
                <span>2025</span>
              </div>
            </div>
          </div>
        </div>

        <div className="auth-hero-foot">
          <span>Stored locally on this device</span>
          <span className="foot-dot" aria-hidden="true">·</span>
          <span>Offline sign-in</span>
          <span className="foot-dot" aria-hidden="true">·</span>
          <span>Up to 500 MB per file</span>
        </div>
      </section>

      <section className="auth-pane">
        <div className="auth-pane-top">
          <button
            className="icon-btn"
            onClick={onToggleTheme}
            title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          >
            {theme === "dark" ? <IconSun /> : <IconMoon />}
          </button>
        </div>

        <div className="auth-card">
          {!challengeToken && (
            <div className="auth-segmented" role="tablist" aria-label="Authentication mode">
              <button
                role="tab"
                aria-selected={mode === "login"}
                className={mode === "login" ? "active" : ""}
                onClick={() => {
                  setMode("login");
                  setError("");
                  setNotice("");
                }}
              >
                Sign in
              </button>
              <button
                role="tab"
                aria-selected={mode === "signup"}
                className={mode === "signup" ? "active" : ""}
                onClick={() => {
                  setMode("signup");
                  setError("");
                  setNotice("");
                }}
              >
                Create account
              </button>
            </div>
          )}

          <div className="auth-card-head">
            <h2>
              {challengeToken
                ? "Two-step verification"
                : mode === "login"
                  ? "Welcome back"
                  : "Create your library"}
            </h2>
            <p>
              {challengeToken
                ? "Enter the 6-digit code from your authenticator app."
                : mode === "login"
                  ? "Sign in to access your private documents."
                  : "Set up a local account in seconds — no cloud needed."}
            </p>
          </div>

          {error && (
            <div className="inline-notice error" role="alert">
              <IconAlertCircle />
              <span>{error}</span>
            </div>
          )}

          {notice && (
            <div className="inline-notice success" role="status">
              <IconCheck />
              <span>{notice}</span>
            </div>
          )}

          {challengeToken ? (
            <form
              className="auth-form"
              onSubmit={(event) => {
                event.preventDefault();
                void (async () => {
                  setBusy(true);
                  setError("");
                  try {
                    const result = await api.auth.verifyTwoFactor(challengeToken, verificationCode);
                    onAuthenticated(result.user);
                  } catch (reason) {
                    setError(reason instanceof Error ? reason.message : "Could not verify the code.");
                  } finally {
                    setBusy(false);
                  }
                })();
              }}
            >
              <label className="field">
                <span className="field-label">Authentication code</span>
                <input
                  className="otp-input"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  value={verificationCode}
                  onChange={(event) => setVerificationCode(event.target.value.replace(/\D/g, ""))}
                  autoComplete="one-time-code"
                  placeholder="000 000"
                  required
                />
              </label>
              <button className="btn btn-primary btn-lg auth-submit" type="submit" disabled={busy}>
                <span>{busy ? "Verifying…" : "Verify & sign in"}</span>
                <IconArrowRight />
              </button>
              <button
                type="button"
                className="btn btn-ghost auth-back"
                onClick={() => {
                  setChallengeToken("");
                  setVerificationCode("");
                  setError("");
                }}
              >
                <IconArrowLeft />
                <span>Back to sign in</span>
              </button>
            </form>
          ) : (
            <form
              className="auth-form"
              onSubmit={(event) => {
                event.preventDefault();
                void (async () => {
                  setBusy(true);
                  setError("");
                  setNotice("");
                  try {
                    if (mode === "signup") {
                      await api.auth.signup(name, email, password);
                      setMode("login");
                      setName("");
                      setPassword("");
                      setShowPassword(false);
                      setNotice("Account created. Sign in with your email and password.");
                    } else {
                      const result = await api.auth.login(email, password);
                      if ("requiresTwoFactor" in result && result.requiresTwoFactor) {
                        setChallengeToken(result.challengeToken || "");
                      } else if (result.user) {
                        onAuthenticated(result.user);
                      }
                    }
                  } catch (reason) {
                    setError(reason instanceof Error ? reason.message : "Could not complete this request.");
                  } finally {
                    setBusy(false);
                  }
                })();
              }}
            >
              {mode === "signup" && (
                <label className="field">
                  <span className="field-label">Full name</span>
                  <input
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    autoComplete="name"
                    placeholder="Alex Morgan"
                    required
                  />
                </label>
              )}
              <label className="field">
                <span className="field-label">Email address</span>
                <input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  autoComplete="email"
                  placeholder="you@example.com"
                  required
                />
              </label>
              <label className="field">
                <span className="field-label">Password</span>
                <div className="password-wrap">
                  <input
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete={mode === "signup" ? "new-password" : "current-password"}
                    placeholder={mode === "signup" ? "At least 10 characters" : "Enter your password"}
                    required
                    minLength={mode === "signup" ? 10 : 1}
                  />
                  <button
                    type="button"
                    className="password-toggle"
                    onClick={() => setShowPassword((value) => !value)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    title={showPassword ? "Hide password" : "Show password"}
                  >
                    {showPassword ? <IconEyeOff /> : <IconEye />}
                  </button>
                </div>
                {mode === "signup" && password.length > 0 && (
                  <div className="strength-meter" aria-hidden="true">
                    <div className="strength-bars">
                      {[1, 2, 3, 4].map((level) => (
                        <span
                          key={level}
                          className={passwordScore >= level ? `on level-${passwordScore}` : ""}
                        />
                      ))}
                    </div>
                    <span className="strength-label">
                      {password.length < 10
                        ? "Too short (min. 10 chars)"
                        : passwordScore >= 4
                          ? "Strong password"
                          : passwordScore >= 3
                            ? "Good password"
                            : "Add numbers or symbols"}
                    </span>
                  </div>
                )}
              </label>

              <button className="btn btn-primary btn-lg auth-submit" type="submit" disabled={busy}>
                <span>{busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}</span>
                <IconArrowRight />
              </button>
            </form>
          )}

          <p className="auth-foot">
            <IconHardDrive />
            <span>Your documents never leave this device.</span>
          </p>
        </div>
      </section>
    </main>
  );
}

function avatarUrl(user: AuthUser): string {
  const version = user.avatarUpdatedAt ? encodeURIComponent(user.avatarUpdatedAt) : "";
  return `/api/auth/avatar?v=${version}`;
}

function fileBadgeIcon(kind: ReturnType<typeof fileKind>["kind"]) {
  switch (kind) {
    case "image":
      return <IconImage />;
    case "pdf":
      return <IconFileText />;
    case "text":
      return <IconFileText />;
    case "archive":
      return <IconArchive />;
    default:
      return <IconFile />;
  }
}

function TextPreview({
  url,
  onNotify,
}: {
  url: string;
  onNotify: (kind: ToastItem["kind"], msg: string) => void;
}) {
  const [text, setText] = useState("Loading preview…");
  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not load this preview.");
        const buffer = await response.arrayBuffer();
        setText(new TextDecoder("utf-8", { fatal: false }).decode(buffer));
      })
      .catch((reason) => {
        if (reason.name !== "AbortError") setText("Preview unavailable.");
      });
    return () => controller.abort();
  }, [url]);

  return (
    <div className="text-preview-wrap">
      <button
        type="button"
        className="btn btn-secondary btn-sm text-copy-btn"
        onClick={() => {
          void navigator.clipboard
            .writeText(text)
            .then(() => onNotify("success", "Copied text to clipboard."))
            .catch(() => onNotify("error", "Could not copy text."));
        }}
      >
        <IconCopy />
        <span>Copy</span>
      </button>
      <pre className="text-preview">{text}</pre>
    </div>
  );
}
