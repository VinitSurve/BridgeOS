import { useEffect, useRef, useState } from "react";
import {
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Download,
  File as FileIcon,
  Film,
  Folder,
  FolderPlus,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Maximize2,
  Minimize2,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { FileEntry, FileTransferState, MediaItem } from "@bridgeos/shared-types";
import {
  EmptyStateCard,
  GroupedList,
  PageHeader,
  SectionHeading,
  SegmentedControl,
  SheetModal,
} from "../components/ui/AppleUI";

interface FilesPageProps {
  connected: boolean;
  currentPath: string;
  entries: FileEntry[];
  transfers: FileTransferState[];
  thumbnails?: Record<string, string>;
  isLoading?: boolean;
  lastLatencyMs?: number | null;
  canGoBack?: boolean;
  canGoForward?: boolean;
  onBack?: () => void;
  onForward?: () => void;
  onRefresh?: () => void;
  onRequestThumbnail?: (entry: FileEntry) => void;
  onPreview?: (entry: FileEntry) => void;
  onNavigate: (path: string) => void;
  onSearch: (query: string) => void;
  onUploadPick: () => void;
  onDownload: (entry: FileEntry) => void;
  onMkdir: (folderName: string) => void;
  onRename: (entry: FileEntry, newName: string) => void;
  onDelete: (entry: FileEntry) => void;
  onTransferAction: (transferId: string, action: "pause" | "resume" | "cancel" | "retry") => void;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function FilesPage({
  connected,
  currentPath,
  entries,
  transfers,
  thumbnails = {},
  isLoading = false,
  lastLatencyMs = null,
  canGoBack = false,
  canGoForward = false,
  onBack,
  onForward,
  onRefresh,
  onRequestThumbnail,
  onPreview,
  onNavigate,
  onUploadPick,
  onDownload,
  onMkdir,
  onRename,
  onDelete,
  onTransferAction,
}: FilesPageProps) {
  const [filterText, setFilterText] = useState("");
  const [viewMode, setViewMode] = useState<"list" | "grid">("grid");
  const [sortBy, setSortBy] = useState<"name" | "modified" | "size">("name");
  const [sortAsc, setSortAsc] = useState(true);
  const [newFolderName, setNewFolderName] = useState("");
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<FileEntry | null>(null);
  const [renaming, setRenaming] = useState<{ entry: FileEntry; name: string } | null>(null);
  const [contextMenu, setContextMenu] = useState<{ entry: FileEntry; x: number; y: number } | null>(
    null,
  );

  const requestedThumbsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setSelectedId(null);
  }, [currentPath]);

  useEffect(() => {
    if (!connected) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === " " && selectedId && onPreview) {
        const entry = entries.find((item) => item.id === selectedId);
        if (entry && !entry.isDirectory) {
          e.preventDefault();
          onPreview(entry);
        }
      } else if (e.key === "Enter" && selectedId) {
        const entry = entries.find((item) => item.id === selectedId);
        if (entry) {
          e.preventDefault();
          if (entry.isDirectory) onNavigate(entry.path);
          else onPreview?.(entry);
        }
      } else if ((e.key === "Backspace" || (e.metaKey && e.key === "ArrowUp")) && currentPath !== "/") {
        e.preventDefault();
        const segs = currentPath.split("/").filter(Boolean);
        onNavigate("/" + segs.slice(0, -1).join("/"));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [connected, currentPath, entries, onNavigate, onPreview, selectedId]);

  useEffect(() => {
    if (!connected || !onRequestThumbnail) return;
    const thumbExts = new Set(["jpg", "jpeg", "png", "webp", "gif", "heic", "heif", "mp4", "mov", "mkv", "webm", "pdf"]);
    const candidates = entries
      .filter((e) => !e.isDirectory && !thumbnails[e.path] && !requestedThumbsRef.current.has(e.path))
      .filter((e) => thumbExts.has((e.name.split(".").pop() || "").toLowerCase()))
      .slice(0, 36);
    if (candidates.length === 0) return;

    let cancelled = false;
    const timers: number[] = [];
    const batchSize = 6;
    for (let i = 0; i < candidates.length; i += batchSize) {
      const batch = candidates.slice(i, i + batchSize);
      const t = window.setTimeout(() => {
        if (cancelled) return;
        for (const item of batch) {
          if (!requestedThumbsRef.current.has(item.path)) {
            requestedThumbsRef.current.add(item.path);
            onRequestThumbnail(item);
          }
        }
      }, (i / batchSize) * 45);
      timers.push(t);
    }
    return () => {
      cancelled = true;
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [connected, currentPath, entries, onRequestThumbnail]);

  if (!connected) {
    return (
      <>
        <PageHeader title="Files" subtitle="Browse Android shared storage like Finder" />
        <EmptyStateCard
          icon={<Folder size={34} />}
          title="Phone Not Connected"
          description="Connect your Android phone from Home to browse folders and transfer files."
        />
      </>
    );
  }

  const segments = currentPath.split("/").filter(Boolean);
  const parentPath = "/" + segments.slice(0, -1).join("/");
  const filtered = entries
    .filter((e) => e.name.toLowerCase().includes(filterText.toLowerCase()))
    .sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      let cmp = 0;
      if (sortBy === "modified") cmp = a.modifiedAt - b.modifiedAt;
      else if (sortBy === "size") cmp = a.sizeBytes - b.sizeBytes;
      else cmp = a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
      return sortAsc ? cmp : -cmp;
    });

  const toggleSort = (col: "name" | "modified" | "size") => {
    if (sortBy === col) setSortAsc((v) => !v);
    else {
      setSortBy(col);
      setSortAsc(true);
    }
  };

  return (
    <div onClick={() => contextMenu && setContextMenu(null)} style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <PageHeader
        title="Files"
        subtitle={`${filtered.length} items in ${currentPath === "/" ? "Phone Storage" : currentPath}${lastLatencyMs != null ? ` · ${lastLatencyMs} ms` : ""}${isLoading ? " · Updating…" : ""}`}
        action={
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            <button type="button" className="btn" onClick={() => setShowNewFolder((prev) => !prev)}>
              <FolderPlus size={15} /> New Folder
            </button>
            <button type="button" className="btn" onClick={() => (onRefresh ? onRefresh() : onNavigate(currentPath))}>
              <RefreshCw size={15} /> Refresh
            </button>
            <button type="button" className="btn btn-primary btn-lg" onClick={onUploadPick}>
              <Upload size={16} /> Upload from Mac
            </button>
          </div>
        }
      />

      {/* Finder Breadcrumbs, Search & View Controls */}
      <div
        className="card"
        style={{
          padding: "12px 16px",
          display: "flex",
          gap: 10,
          alignItems: "center",
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "inline-flex", gap: 4 }}>
          <button
            type="button"
            className="btn"
            disabled={!canGoBack && currentPath === "/"}
            onClick={() => (onBack ? onBack() : onNavigate(parentPath || "/"))}
            title="Back"
            aria-label="Back"
          >
            <ChevronLeft size={16} />
          </button>
          <button
            type="button"
            className="btn"
            disabled={!canGoForward}
            onClick={() => onForward?.()}
            title="Forward"
            aria-label="Forward"
          >
            <ChevronRight size={16} />
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 3, flex: 1, minWidth: 180, overflowX: "auto" }}>
          <button
            type="button"
            className="btn"
            style={{
              background: currentPath === "/" ? "var(--apple-fill)" : "transparent",
              padding: "0 10px",
              fontWeight: 600,
            }}
            onClick={() => onNavigate("/")}
          >
            Phone Storage
          </button>
          {segments.map((seg, idx) => {
            const targetPath = "/" + segments.slice(0, idx + 1).join("/");
            const isLast = idx === segments.length - 1;
            return (
              <span key={targetPath} style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                <ChevronRight size={14} color="var(--apple-label-3)" />
                <button
                  type="button"
                  className="btn"
                  style={{
                    background: isLast ? "var(--apple-fill)" : "transparent",
                    padding: "0 10px",
                    fontWeight: isLast ? 600 : 500,
                  }}
                  onClick={() => onNavigate(targetPath)}
                >
                  {seg}
                </button>
              </span>
            );
          })}
        </div>

        <SegmentedControl
          value={viewMode}
          onChange={setViewMode}
          options={[
            { value: "list", label: <List size={16} />, ariaLabel: "List View" },
            { value: "grid", label: <LayoutGrid size={16} />, ariaLabel: "Icon View" },
          ]}
        />

        <div style={{ position: "relative", width: 220 }}>
          <Search size={15} style={{ position: "absolute", left: 12, top: 11, color: "var(--apple-label-3)" }} />
          <input
            className="input input-search"
            placeholder="Filter folder…"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
          />
        </div>
      </div>

      {showNewFolder && (
        <div className="card" style={{ padding: "14px 18px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <FolderPlus size={18} color="var(--apple-blue)" />
          <input
            className="input"
            style={{ maxWidth: 320 }}
            placeholder="New folder name…"
            value={newFolderName}
            autoFocus
            onChange={(e) => setNewFolderName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && newFolderName.trim()) {
                onMkdir(newFolderName.trim());
                setNewFolderName("");
                setShowNewFolder(false);
              }
            }}
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={!newFolderName.trim()}
            onClick={() => {
              onMkdir(newFolderName.trim());
              setNewFolderName("");
              setShowNewFolder(false);
            }}
          >
            Create Folder
          </button>
          <button type="button" className="btn" onClick={() => setShowNewFolder(false)}>
            Cancel
          </button>
        </div>
      )}

      {/* Finder List / Icon Canvas */}
      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        {isLoading && filtered.length === 0 ? (
          <div style={{ padding: 18, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(156px, 1fr))", gap: 14 }}>
            {Array.from({ length: 8 }).map((_, idx) => (
              <div
                key={idx}
                style={{
                  height: 138,
                  borderRadius: 12,
                  background: "var(--bg-elevated)",
                  opacity: 0.55,
                }}
              />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="empty-state">No files or folders in {currentPath}.</div>
        ) : viewMode === "list" ? (
          <div>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 190px 104px 236px",
                gap: 10,
                padding: "11px 18px",
                fontSize: 13.5,
                fontWeight: 600,
                color: "var(--apple-label-2)",
                borderBottom: "1px solid var(--apple-sep)",
                background: "var(--bg-elevated)",
              }}
            >
              <button
                type="button"
                onClick={() => toggleSort("name")}
                style={{ background: "none", border: "none", color: "inherit", fontWeight: 600, display: "flex", alignItems: "center", gap: 5, cursor: "pointer", padding: 0, textAlign: "left" }}
              >
                Name <ArrowUpDown size={13} />
              </button>
              <button
                type="button"
                onClick={() => toggleSort("modified")}
                style={{ background: "none", border: "none", color: "inherit", fontWeight: 600, display: "flex", alignItems: "center", gap: 5, cursor: "pointer", padding: 0, textAlign: "left" }}
              >
                Date Modified <ArrowUpDown size={13} />
              </button>
              <button
                type="button"
                onClick={() => toggleSort("size")}
                style={{ background: "none", border: "none", color: "inherit", fontWeight: 600, display: "flex", alignItems: "center", gap: 5, cursor: "pointer", padding: 0, textAlign: "left" }}
              >
                Size <ArrowUpDown size={13} />
              </button>
              <span style={{ textAlign: "right" }}>Actions</span>
            </div>

            <div>
              {filtered.map((entry, idx) => {
                const isSelected = selectedId === entry.id;
                return (
                  <div
                    key={entry.id}
                    className={`finder-row ${idx % 2 === 1 ? "striped" : ""}`}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "1fr 190px 104px 236px",
                      gap: 10,
                      alignItems: "center",
                      minHeight: 50,
                      padding: "8px 18px",
                      background: isSelected ? "var(--apple-blue-tint)" : undefined,
                    }}
                    onClick={() => {
                      setSelectedId(entry.id);
                      if (entry.isDirectory) onNavigate(entry.path);
                      else onPreview?.(entry);
                    }}
                    onDoubleClick={() => (entry.isDirectory ? onNavigate(entry.path) : onPreview?.(entry))}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setSelectedId(entry.id);
                      setContextMenu({ entry, x: e.clientX, y: e.clientY });
                    }}
                  >
                    <button
                      type="button"
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 11,
                        background: "none",
                        border: "none",
                        color: "var(--apple-label)",
                        cursor: entry.isDirectory ? "pointer" : "default",
                        textAlign: "left",
                        minWidth: 0,
                        fontFamily: "inherit",
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (entry.isDirectory) onNavigate(entry.path);
                        else onPreview?.(entry);
                      }}
                    >
                      {entry.isDirectory ? (
                        <Folder size={20} color="var(--apple-blue)" fill="var(--apple-blue-tint)" style={{ flexShrink: 0 }} />
                      ) : (
                        <FileIcon size={19} color="var(--apple-label-2)" style={{ flexShrink: 0 }} />
                      )}
                      <span
                        style={{
                          fontWeight: 500,
                          fontSize: 15,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {entry.name}
                      </span>
                    </button>

                    <span className="tabular" style={{ fontSize: 13.5, color: "var(--apple-label-2)" }}>
                      {new Date(entry.modifiedAt).toLocaleString([], {
                        dateStyle: "short",
                        timeStyle: "short",
                      })}
                    </span>

                    <span className="tabular" style={{ fontSize: 13.5, color: "var(--apple-label-2)" }}>
                      {entry.isDirectory ? "—" : formatFileSize(entry.sizeBytes)}
                    </span>

                    <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }} onClick={(e) => e.stopPropagation()}>
                      {!entry.isDirectory && (
                        <button type="button" className="btn" onClick={() => onDownload(entry)}>
                          <Download size={14} /> Download
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn"
                        onClick={() => setRenaming({ entry, name: entry.name })}
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => setConfirmDelete(entry)}
                        aria-label={`Delete ${entry.name}`}
                      >
                        <Trash2 size={14} color="var(--apple-red)" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div
            style={{
              padding: 18,
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(156px, 1fr))",
              gap: 14,
            }}
          >
            {filtered.map((entry) => {
              const isSelected = selectedId === entry.id;
              const thumb = thumbnails[entry.path];
              const ext = (entry.name.split(".").pop() || "").toLowerCase();
              const isVideo = ["mp4", "mov", "mkv", "webm", "3gp", "m4v"].includes(ext);
              return (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(entry.id);
                    if (entry.isDirectory) onNavigate(entry.path);
                    else onPreview?.(entry);
                  }}
                  onDoubleClick={undefined}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setSelectedId(entry.id);
                    setContextMenu({ entry, x: e.clientX, y: e.clientY });
                  }}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: 8,
                    padding: "12px 10px",
                    borderRadius: 12,
                    border: "none",
                    background: isSelected ? "var(--apple-blue-tint)" : "transparent",
                    color: "var(--apple-label)",
                    cursor: "pointer",
                    fontFamily: "inherit",
                  }}
                >
                  <div
                    style={{
                      width: "100%",
                      height: 100,
                      borderRadius: 10,
                      background: entry.isDirectory ? "transparent" : "var(--bg-elevated)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      overflow: "hidden",
                      position: "relative",
                      boxShadow: entry.isDirectory ? "none" : "inset 0 0 0 0.5px var(--apple-sep)",
                    }}
                  >
                    {entry.isDirectory ? (
                      <Folder size={52} color="var(--apple-blue)" fill="var(--apple-blue-tint)" />
                    ) : thumb ? (
                      <>
                        <img
                          src={thumb}
                          alt={entry.name}
                          style={{ width: "100%", height: "100%", objectFit: "cover" }}
                          loading="lazy"
                        />
                        {isVideo && (
                          <div
                            style={{
                              position: "absolute",
                              width: 28,
                              height: 28,
                              borderRadius: "50%",
                              background: "rgba(0,0,0,0.65)",
                              color: "#fff",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            <Play size={13} fill="#fff" />
                          </div>
                        )}
                      </>
                    ) : (
                      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
                        {isVideo ? (
                          <Film size={32} color="var(--apple-label-2)" />
                        ) : ["jpg", "jpeg", "png", "webp", "gif", "heic", "heif", "svg"].includes(ext) ? (
                          <ImageIcon size={32} color="var(--apple-label-2)" />
                        ) : (
                          <FileIcon size={32} color="var(--apple-label-2)" />
                        )}
                        {ext && (
                          <span style={{ fontSize: 10, fontWeight: 700, color: "var(--apple-label-3)", textTransform: "uppercase" }}>
                            {ext}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <span
                    style={{
                      fontSize: 13,
                      fontWeight: 500,
                      textAlign: "center",
                      wordBreak: "break-word",
                      lineHeight: 1.3,
                      maxWidth: "100%",
                      display: "-webkit-box",
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: "vertical",
                      overflow: "hidden",
                    }}
                  >
                    {entry.name}
                  </span>
                  {!entry.isDirectory && (
                    <span style={{ fontSize: 11.5, color: "var(--apple-label-3)" }}>
                      {formatFileSize(entry.sizeBytes)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Transfer Queue */}
      {transfers.length > 0 && (
        <div>
          <SectionHeading
            title={`File Transfers (${transfers.length})`}
            subtitle="SHA-256 verified peer transfers"
          />
          <GroupedList>
            {transfers.map((t) => {
              const pct =
                t.totalBytes > 0
                  ? Math.min(100, Math.round((t.transferredBytes / t.totalBytes) * 100))
                  : 0;
              return (
                <div
                  key={t.transferId}
                  style={{
                    padding: "14px 18px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                    borderBottom: "1px solid var(--apple-sep)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 14.5 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <strong>{t.direction === "upload" ? "↑" : "↓"} {t.fileName}</strong>
                      <span className="pill">{t.status}</span>
                    </div>
                    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                      <span className="tabular" style={{ fontSize: 14, fontWeight: 600 }}>{pct}%</span>
                      {t.status === "active" && (
                        <button type="button" className="btn" onClick={() => onTransferAction(t.transferId, "pause")}>
                          <Pause size={14} />
                        </button>
                      )}
                      {t.status === "paused" && (
                        <button type="button" className="btn" onClick={() => onTransferAction(t.transferId, "resume")}>
                          <Play size={14} />
                        </button>
                      )}
                      {t.status === "failed" && (
                        <button type="button" className="btn" onClick={() => onTransferAction(t.transferId, "retry")}>
                          <RotateCcw size={14} />
                        </button>
                      )}
                      {(t.status === "active" || t.status === "paused" || t.status === "queued") && (
                        <button type="button" className="btn" onClick={() => onTransferAction(t.transferId, "cancel")}>
                          <X size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                  <div style={{ height: 6, borderRadius: 99, background: "var(--apple-fill)", overflow: "hidden" }}>
                    <div
                      style={{
                        width: `${pct}%`,
                        height: "100%",
                        background: t.status === "failed" ? "var(--apple-red)" : "var(--apple-blue)",
                      }}
                    />
                  </div>
                  {t.sha256Actual && (
                    <div className="mono" style={{ fontSize: 13, color: "var(--apple-green-text)" }}>
                      SHA-256 verified: {t.sha256Actual}
                    </div>
                  )}
                  {t.errorMessage && (
                    <div style={{ fontSize: 13.5, color: "var(--apple-red)" }}>{t.errorMessage}</div>
                  )}
                </div>
              );
            })}
          </GroupedList>
        </div>
      )}

      {/* Context Menu */}
      {contextMenu && (
        <div
          className="context-menu"
          style={{ left: Math.min(contextMenu.x, window.innerWidth - 210), top: Math.min(contextMenu.y, window.innerHeight - 170) }}
          onClick={(e) => e.stopPropagation()}
        >
          {contextMenu.entry.isDirectory ? (
            <button
              type="button"
              className="context-menu-item"
              onClick={() => {
                onNavigate(contextMenu.entry.path);
                setContextMenu(null);
              }}
            >
              <Folder size={15} /> Open Folder
            </button>
          ) : (
            <button
              type="button"
              className="context-menu-item"
              onClick={() => {
                onDownload(contextMenu.entry);
                setContextMenu(null);
              }}
            >
              <Download size={15} /> Download to Mac
            </button>
          )}
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              setRenaming({ entry: contextMenu.entry, name: contextMenu.entry.name });
              setContextMenu(null);
            }}
          >
            <Pencil size={15} /> Rename…
          </button>
          <button
            type="button"
            className="context-menu-item danger"
            onClick={() => {
              setConfirmDelete(contextMenu.entry);
              setContextMenu(null);
            }}
          >
            <Trash2 size={15} /> Delete…
          </button>
        </div>
      )}

      <SheetModal
        open={Boolean(confirmDelete)}
        onClose={() => setConfirmDelete(null)}
        title={`Delete “${confirmDelete?.name ?? ""}”?`}
        subtitle="This removes the item permanently from your Android device storage."
        width={420}
      >
        {confirmDelete && (
          <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
            <button type="button" className="btn" onClick={() => setConfirmDelete(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                onDelete(confirmDelete);
                setConfirmDelete(null);
              }}
            >
              Delete Permanently
            </button>
          </div>
        )}
      </SheetModal>

      <SheetModal
        open={Boolean(renaming)}
        onClose={() => setRenaming(null)}
        title={`Rename “${renaming?.entry.name ?? ""}”`}
        width={440}
      >
        {renaming && (
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <input
              className="input"
              autoFocus
              value={renaming.name}
              onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && renaming.name.trim()) {
                  onRename(renaming.entry, renaming.name.trim());
                  setRenaming(null);
                }
              }}
            />
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button type="button" className="btn" onClick={() => setRenaming(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  onRename(renaming.entry, renaming.name);
                  setRenaming(null);
                }}
              >
                Save
              </button>
            </div>
          </div>
        )}
      </SheetModal>
    </div>
  );
}

interface GalleryPageProps {
  connected: boolean;
  items: MediaItem[];
  previewDataById: Record<string, { dataUrl: string; mimeType: string }>;
  onRefreshGallery: () => void;
  onRequestPreview: (item: MediaItem) => void;
  onOpenStreamPlayer?: (item: MediaItem) => void;
  onDownloadMedia: (item: MediaItem) => void;
}

export function GalleryPage({
  connected,
  items,
  previewDataById,
  onRefreshGallery,
  onRequestPreview,
  onOpenStreamPlayer,
  onDownloadMedia,
}: GalleryPageProps) {
  const [filterKind, setFilterKind] = useState<"all" | "image" | "video">("all");
  const [albumFilter, setAlbumFilter] = useState<string>("all");
  const [selected, setSelected] = useState<MediaItem | null>(null);
  const [fullscreenPreview, setFullscreenPreview] = useState(false);

  if (!connected) {
    return (
      <>
        <PageHeader title="Gallery" subtitle="Photos, albums, and videos from your phone" />
        <EmptyStateCard
          icon={<ImageIcon size={34} />}
          title="Phone Not Connected"
          description="Connect your Android phone from Home to browse photos and videos."
        />
      </>
    );
  }

  const albums = Array.from(new Set(items.map((i) => i.albumName))).sort();
  const visible = items.filter(
    (i) =>
      (filterKind === "all" || i.mediaType === filterKind) &&
      (albumFilter === "all" || i.albumName === albumFilter),
  );

  return (
    <>
      <PageHeader
        title="Gallery"
        subtitle={`${visible.length} ${visible.length === 1 ? "item" : "items"}`}
        action={
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <SegmentedControl
              value={filterKind}
              onChange={setFilterKind}
              options={[
                { value: "all", label: `All (${items.length})` },
                { value: "image", label: "Photos" },
                { value: "video", label: "Videos" },
              ]}
            />
            <select
              className="input"
              style={{ width: 200 }}
              value={albumFilter}
              onChange={(e) => setAlbumFilter(e.target.value)}
            >
              <option value="all">All Albums</option>
              {albums.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
            <button type="button" className="btn" onClick={onRefreshGallery}>
              <RefreshCw size={15} /> Refresh
            </button>
          </div>
        }
      />

      {selected && (
        <div className="card" style={{ padding: 18 }}>
          <div style={{ display: "grid", gridTemplateColumns: "minmax(260px, 380px) 1fr", gap: 22, alignItems: "center" }}>
            <div
              style={{
                background: "var(--bg-base, #090a0d)",
                borderRadius: 12,
                overflow: "hidden",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                aspectRatio: "16 / 10",
                position: "relative",
                boxShadow: "inset 0 0 0 0.5px var(--apple-sep)",
              }}
            >
              {previewDataById[selected.id]?.mimeType.startsWith("video/") ? (
                <video
                  src={previewDataById[selected.id]!.dataUrl}
                  controls
                  autoPlay
                  style={{ width: "100%", height: "100%", objectFit: "contain" }}
                />
              ) : (
                (previewDataById[selected.id]?.dataUrl || selected.thumbnailB64) && (
                  <img
                    src={
                      previewDataById[selected.id]?.dataUrl ??
                      `data:image/jpeg;base64,${selected.thumbnailB64}`
                    }
                    alt={selected.name}
                    style={{ width: "100%", height: "100%", objectFit: "contain" }}
                  />
                )
              )}
              {selected.mediaType === "video" && onOpenStreamPlayer && (
                <button
                  type="button"
                  onClick={() => onOpenStreamPlayer(selected)}
                  title="Stream Video"
                  style={{
                    position: "absolute",
                    width: 48,
                    height: 48,
                    borderRadius: "50%",
                    border: "none",
                    background: "rgba(0,0,0,0.68)",
                    color: "#fff",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                    backdropFilter: "blur(8px)",
                  }}
                >
                  <Play size={20} fill="#fff" />
                </button>
              )}
            </div>
            <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ fontWeight: 600, fontSize: 18, letterSpacing: "-0.02em", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {selected.name}
              </div>
              <div className="tabular" style={{ fontSize: 13.5, color: "var(--apple-label-2)" }}>
                {selected.albumName} · {selected.width}×{selected.height} ·{" "}
                {(selected.sizeBytes / (1024 * 1024)).toFixed(2)} MB
                {selected.durationMs ? ` · ${Math.round(selected.durationMs / 1000)}s` : ""}
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap" }}>
                {selected.mediaType === "video" && onOpenStreamPlayer ? (
                  <button type="button" className="btn btn-primary" onClick={() => onOpenStreamPlayer(selected)}>
                    <Play size={14} /> Stream Video
                  </button>
                ) : (
                  <button type="button" className="btn btn-primary" onClick={() => setFullscreenPreview(true)}>
                    <Maximize2 size={14} /> Quick Look
                  </button>
                )}
                <button type="button" className="btn" onClick={() => onDownloadMedia(selected)}>
                  <Download size={14} /> Download
                </button>
                <button type="button" className="btn" onClick={() => setSelected(null)}>
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {visible.length === 0 ? (
        <EmptyStateCard
          icon={<ImageIcon size={34} />}
          title="No Photos or Videos"
          description="Grant Media permissions on Android and click Refresh to view your library."
        />
      ) : (
        <div className="photos-grid">
          {visible.map((item) => {
            const isSelected = selected?.id === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className="photos-tile"
                style={{
                  outline: isSelected ? "3px solid var(--apple-blue)" : "none",
                  outlineOffset: 2,
                }}
                onClick={() => {
                  setSelected(item);
                  if (item.mediaType === "video" && onOpenStreamPlayer) {
                    onOpenStreamPlayer(item);
                  } else {
                    onRequestPreview(item);
                  }
                }}
                title={`${item.name} (${item.albumName})`}
              >
                {item.thumbnailB64 ? (
                  <img
                    src={`data:image/jpeg;base64,${item.thumbnailB64}`}
                    alt={item.name}
                    style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                  />
                ) : (
                  <div
                    style={{
                      width: "100%",
                      height: "100%",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 6,
                      color: "var(--apple-label-2)",
                    }}
                  >
                    {item.mediaType === "video" ? <Film size={26} /> : <ImageIcon size={26} />}
                    <span style={{ fontSize: 13 }}>{item.mediaType.toUpperCase()}</span>
                  </div>
                )}

                {item.mediaType === "video" && (
                  <span
                    className="tabular"
                    style={{
                      position: "absolute",
                      right: 8,
                      bottom: 8,
                      background: "rgba(0,0,0,0.68)",
                      color: "#fff",
                      fontSize: 13,
                      fontWeight: 600,
                      padding: "2px 8px",
                      borderRadius: 999,
                      backdropFilter: "blur(6px)",
                    }}
                  >
                    {item.durationMs
                      ? `${Math.floor(item.durationMs / 60000)}:${String(
                          Math.floor((item.durationMs % 60000) / 1000),
                        ).padStart(2, "0")}`
                      : "VIDEO"}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Fullscreen Lightbox Modal */}
      {fullscreenPreview && selected && (
        <div
          className="sheet-backdrop"
          style={{ background: "rgba(0,0,0,0.88)" }}
          onClick={() => setFullscreenPreview(false)}
        >
          <div
            style={{
              maxWidth: "92vw",
              maxHeight: "90vh",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 14,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", color: "#fff" }}>
              <span style={{ fontSize: 16, fontWeight: 600 }}>{selected.name}</span>
              <button type="button" className="btn" onClick={() => setFullscreenPreview(false)}>
                <Minimize2 size={15} /> Close
              </button>
            </div>
            {previewDataById[selected.id]?.mimeType.startsWith("video/") ? (
              <video
                src={previewDataById[selected.id]!.dataUrl}
                controls
                autoPlay
                style={{ maxWidth: "90vw", maxHeight: "78vh", borderRadius: 12 }}
              />
            ) : (
              <img
                src={
                  previewDataById[selected.id]?.dataUrl ??
                  `data:image/jpeg;base64,${selected.thumbnailB64}`
                }
                alt={selected.name}
                style={{ maxWidth: "90vw", maxHeight: "78vh", borderRadius: 12, objectFit: "contain" }}
              />
            )}
          </div>
        </div>
      )}
    </>
  );
}
