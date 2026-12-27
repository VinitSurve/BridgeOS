import { useState } from "react";
import {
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

interface FilesPageProps {
  connected: boolean;
  currentPath: string;
  entries: FileEntry[];
  transfers: FileTransferState[];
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
  onNavigate,
  onUploadPick,
  onDownload,
  onMkdir,
  onRename,
  onDelete,
  onTransferAction,
}: FilesPageProps) {
  const [filterText, setFilterText] = useState("");
  const [viewMode, setViewMode] = useState<"list" | "grid">("list");
  const [newFolderName, setNewFolderName] = useState("");
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<FileEntry | null>(null);
  const [renaming, setRenaming] = useState<{ entry: FileEntry; name: string } | null>(null);
  const [contextMenu, setContextMenu] = useState<{ entry: FileEntry; x: number; y: number } | null>(
    null,
  );

  if (!connected) {
    return (
      <div className="card empty-state">
        Connect your Android phone to browse shared storage and transfer files.
      </div>
    );
  }

  const segments = currentPath.split("/").filter(Boolean);
  const parentPath = "/" + segments.slice(0, -1).join("/");
  const filtered = entries.filter((e) =>
    e.name.toLowerCase().includes(filterText.toLowerCase()),
  );

  return (
    <div
      style={{ display: "flex", flexDirection: "column", gap: 14 }}
      onClick={() => contextMenu && setContextMenu(null)}
    >
      {/* Finder Toolbar */}
      <div
        className="card"
        style={{
          padding: "10px 12px",
          display: "flex",
          gap: 8,
          alignItems: "center",
          flexWrap: "wrap",
        }}
      >
        <button
          type="button"
          className="btn"
          disabled={currentPath === "/"}
          onClick={() => onNavigate(parentPath || "/")}
          title="Up"
        >
          <ChevronLeft size={14} /> Up
        </button>

        {/* Clickable Finder Breadcrumbs */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 2,
            flex: 1,
            minWidth: 160,
            overflowX: "auto",
            fontSize: 12.5,
            fontWeight: 500,
          }}
        >
          <button
            type="button"
            className="btn"
            style={{
              background: currentPath === "/" ? "var(--apple-fill)" : "transparent",
              padding: "3px 8px",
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
              <span key={targetPath} style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                <ChevronRight size={12} color="var(--text-muted)" />
                <button
                  type="button"
                  className="btn"
                  style={{
                    background: isLast ? "var(--apple-fill)" : "transparent",
                    padding: "3px 8px",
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

        <div className="segmented">
          <button
            type="button"
            className={`segmented-btn ${viewMode === "list" ? "active" : ""}`}
            onClick={() => setViewMode("list")}
            title="List View"
            aria-label="List View"
          >
            <List size={13} />
          </button>
          <button
            type="button"
            className={`segmented-btn ${viewMode === "grid" ? "active" : ""}`}
            onClick={() => setViewMode("grid")}
            title="Icon View"
            aria-label="Icon View"
          >
            <LayoutGrid size={13} />
          </button>
        </div>

        <div style={{ position: "relative", width: 190 }}>
          <Search size={12.5} style={{ position: "absolute", left: 10, top: 8, color: "var(--text-muted)" }} />
          <input
            className="input"
            style={{ paddingLeft: 28 }}
            placeholder="Filter folder..."
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
          />
        </div>

        <button
          type="button"
          className="btn"
          onClick={() => setShowNewFolder((prev) => !prev)}
          title="New Folder"
        >
          <FolderPlus size={13} /> New Folder
        </button>

        <button type="button" className="btn" onClick={() => onNavigate(currentPath)}>
          <RefreshCw size={13} /> Refresh
        </button>

        <button type="button" className="btn btn-primary" onClick={onUploadPick}>
          <Upload size={13} /> Upload from Mac
        </button>
      </div>

      {/* Collapsible New Folder Bar */}
      {showNewFolder && (
        <div
          className="card"
          style={{
            padding: "10px 14px",
            display: "flex",
            gap: 8,
            alignItems: "center",
          }}
        >
          <FolderPlus size={15} color="var(--apple-blue)" />
          <input
            className="input"
            style={{ maxWidth: 280 }}
            placeholder="New folder name..."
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

      {/* Finder List / Icon Surface */}
      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        {filtered.length === 0 ? (
          <div className="empty-state">No files or folders in {currentPath}.</div>
        ) : viewMode === "list" ? (
          <div>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 170px 92px 210px",
                gap: 8,
                padding: "8px 14px",
                fontSize: 11,
                fontWeight: 600,
                color: "var(--text-muted)",
                borderBottom: "1px solid var(--border-subtle)",
                background: "var(--bg-elevated)",
              }}
            >
              <span>Name</span>
              <span>Date Modified</span>
              <span>Size</span>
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
                      gridTemplateColumns: "1fr 170px 92px 210px",
                      gap: 8,
                      alignItems: "center",
                      padding: "7px 14px",
                      fontSize: 12.5,
                      background: isSelected ? "var(--apple-blue-tint)" : undefined,
                    }}
                    onClick={() => setSelectedId(entry.id)}
                    onDoubleClick={() => entry.isDirectory && onNavigate(entry.path)}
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
                        gap: 9,
                        background: "none",
                        border: "none",
                        color: "var(--text-primary)",
                        cursor: entry.isDirectory ? "pointer" : "default",
                        textAlign: "left",
                        minWidth: 0,
                        fontFamily: "inherit",
                      }}
                      onClick={() => entry.isDirectory && onNavigate(entry.path)}
                    >
                      {entry.isDirectory ? (
                        <Folder size={16} color="var(--apple-blue)" fill="var(--apple-blue-tint)" style={{ flexShrink: 0 }} />
                      ) : (
                        <FileIcon size={16} color="var(--text-muted)" style={{ flexShrink: 0 }} />
                      )}
                      <span
                        style={{
                          fontWeight: 500,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {entry.name}
                      </span>
                    </button>

                    <span className="tabular" style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                      {new Date(entry.modifiedAt).toLocaleString([], {
                        dateStyle: "short",
                        timeStyle: "short",
                      })}
                    </span>

                    <span className="tabular" style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                      {entry.isDirectory ? "—" : formatFileSize(entry.sizeBytes)}
                    </span>

                    <div style={{ display: "flex", gap: 5, justifyContent: "flex-end" }}>
                      {!entry.isDirectory && (
                        <button type="button" className="btn" onClick={() => onDownload(entry)}>
                          <Download size={12} /> Download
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
                        title="Delete"
                        aria-label={`Delete ${entry.name}`}
                      >
                        <Trash2 size={12} color="var(--apple-red)" />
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
              padding: 14,
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(124px, 1fr))",
              gap: 10,
            }}
          >
            {filtered.map((entry) => {
              const isSelected = selectedId === entry.id;
              return (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(entry.id);
                    if (entry.isDirectory) onNavigate(entry.path);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setSelectedId(entry.id);
                    setContextMenu({ entry, x: e.clientX, y: e.clientY });
                  }}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: 6,
                    padding: "12px 8px",
                    borderRadius: 10,
                    border: "1px solid transparent",
                    background: isSelected ? "var(--apple-blue-tint)" : "transparent",
                    color: "var(--text-primary)",
                    cursor: "pointer",
                    fontFamily: "inherit",
                  }}
                >
                  {entry.isDirectory ? (
                    <Folder size={40} color="var(--apple-blue)" fill="var(--apple-blue-tint)" />
                  ) : (
                    <FileIcon size={38} color="var(--text-secondary)" />
                  )}
                  <span
                    style={{
                      fontSize: 11.5,
                      fontWeight: 500,
                      textAlign: "center",
                      wordBreak: "break-word",
                      lineHeight: 1.3,
                      maxWidth: "100%",
                    }}
                  >
                    {entry.name}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Finder Copy / Transfer Queue */}
      {transfers.length > 0 && (
        <div>
          <div className="apple-section-title">
            Transfer Progress ({transfers.length}) · SHA-256 Verified
          </div>
          <div className="apple-group">
            {transfers.map((t) => {
              const pct =
                t.totalBytes > 0
                  ? Math.min(100, Math.round((t.transferredBytes / t.totalBytes) * 100))
                  : 0;
              return (
                <div
                  key={t.transferId}
                  style={{
                    padding: "11px 14px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                    borderBottom: "1px solid var(--border-subtle)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <strong>{t.direction === "upload" ? "↑" : "↓"} {t.fileName}</strong>
                      <span className="pill" style={{ fontSize: 10, padding: "1px 7px" }}>
                        {t.status}
                      </span>
                    </div>
                    <div style={{ display: "flex", gap: 5, alignItems: "center" }}>
                      <span className="mono tabular" style={{ fontSize: 11 }}>{pct}%</span>
                      {t.status === "active" && (
                        <button type="button" className="btn" onClick={() => onTransferAction(t.transferId, "pause")}>
                          <Pause size={12} />
                        </button>
                      )}
                      {t.status === "paused" && (
                        <button type="button" className="btn" onClick={() => onTransferAction(t.transferId, "resume")}>
                          <Play size={12} />
                        </button>
                      )}
                      {t.status === "failed" && (
                        <button type="button" className="btn" onClick={() => onTransferAction(t.transferId, "retry")}>
                          <RotateCcw size={12} />
                        </button>
                      )}
                      {(t.status === "active" || t.status === "paused" || t.status === "queued") && (
                        <button type="button" className="btn" onClick={() => onTransferAction(t.transferId, "cancel")}>
                          <X size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                  <div style={{ height: 4, borderRadius: 99, background: "var(--apple-fill)", overflow: "hidden" }}>
                    <div
                      style={{
                        width: `${pct}%`,
                        height: "100%",
                        background: t.status === "failed" ? "var(--apple-red)" : "var(--apple-blue)",
                      }}
                    />
                  </div>
                  {t.sha256Actual && (
                    <div className="mono" style={{ fontSize: 10, color: "var(--apple-green)" }}>
                      SHA-256 verified: {t.sha256Actual}
                    </div>
                  )}
                  {t.errorMessage && (
                    <div style={{ fontSize: 11, color: "var(--apple-red)" }}>{t.errorMessage}</div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Native macOS Finder Context Menu */}
      {contextMenu && (
        <div
          className="context-menu"
          style={{ left: Math.min(contextMenu.x, window.innerWidth - 200), top: Math.min(contextMenu.y, window.innerHeight - 160) }}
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
              <Folder size={13} /> Open Folder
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
              <Download size={13} /> Download to Mac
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
            <Pencil size={13} /> Rename…
          </button>
          <button
            type="button"
            className="context-menu-item danger"
            onClick={() => {
              setConfirmDelete(contextMenu.entry);
              setContextMenu(null);
            }}
          >
            <Trash2 size={13} /> Delete…
          </button>
        </div>
      )}

      {/* Native macOS Sheet for Delete Confirmation */}
      {confirmDelete && (
        <div className="sheet-backdrop" onClick={() => setConfirmDelete(null)}>
          <div className="sheet-panel" onClick={(e) => e.stopPropagation()} style={{ width: 380 }}>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 6 }}>
              Move “{confirmDelete.name}” to Trash?
            </div>
            <div style={{ fontSize: 12.5, color: "var(--text-secondary)", marginBottom: 16 }}>
              This deletes the item directly on your Android device storage and cannot be undone.
            </div>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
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
          </div>
        </div>
      )}

      {/* Native macOS Sheet for Rename */}
      {renaming && (
        <div className="sheet-backdrop" onClick={() => setRenaming(null)}>
          <div className="sheet-panel" onClick={(e) => e.stopPropagation()} style={{ width: 400 }}>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 10 }}>
              Rename “{renaming.entry.name}”
            </div>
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
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 14 }}>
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
        </div>
      )}
    </div>
  );
}

interface GalleryPageProps {
  connected: boolean;
  items: MediaItem[];
  previewDataById: Record<string, { dataUrl: string; mimeType: string }>;
  onRefreshGallery: () => void;
  onRequestPreview: (item: MediaItem) => void;
  onDownloadMedia: (item: MediaItem) => void;
}

export function GalleryPage({
  connected,
  items,
  previewDataById,
  onRefreshGallery,
  onRequestPreview,
  onDownloadMedia,
}: GalleryPageProps) {
  const [filterKind, setFilterKind] = useState<"all" | "image" | "video">("all");
  const [albumFilter, setAlbumFilter] = useState<string>("all");
  const [selected, setSelected] = useState<MediaItem | null>(null);

  if (!connected) {
    return (
      <div className="card empty-state">
        Connect your Android phone to browse photos, albums, and videos.
      </div>
    );
  }

  const albums = Array.from(new Set(items.map((i) => i.albumName))).sort();
  const visible = items.filter(
    (i) =>
      (filterKind === "all" || i.mediaType === filterKind) &&
      (albumFilter === "all" || i.albumName === albumFilter),
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* Apple Photos Toolbar */}
      <div
        className="card"
        style={{
          padding: "10px 14px",
          display: "flex",
          gap: 10,
          alignItems: "center",
          flexWrap: "wrap",
        }}
      >
        <div className="segmented">
          <button
            type="button"
            className={`segmented-btn ${filterKind === "all" ? "active" : ""}`}
            onClick={() => setFilterKind("all")}
          >
            All ({items.length})
          </button>
          <button
            type="button"
            className={`segmented-btn ${filterKind === "image" ? "active" : ""}`}
            onClick={() => setFilterKind("image")}
          >
            Photos
          </button>
          <button
            type="button"
            className={`segmented-btn ${filterKind === "video" ? "active" : ""}`}
            onClick={() => setFilterKind("video")}
          >
            Videos
          </button>
        </div>

        <select
          className="input"
          style={{ width: 200, marginLeft: "auto" }}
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
          <RefreshCw size={13} /> Refresh
        </button>
      </div>

      {/* Photos Darkroom Quick Look Preview */}
      {selected && (
        <div className="card" style={{ padding: 14 }}>
          <div style={{ display: "flex", gap: 18, alignItems: "center", flexWrap: "wrap" }}>
            <div
              style={{
                background: "#090a0d",
                borderRadius: 10,
                padding: 8,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                minWidth: 260,
              }}
            >
              {previewDataById[selected.id]?.mimeType.startsWith("video/") ? (
                <video
                  src={previewDataById[selected.id]!.dataUrl}
                  controls
                  autoPlay
                  style={{ maxHeight: 280, maxWidth: 440, borderRadius: 6 }}
                />
              ) : (
                (previewDataById[selected.id]?.dataUrl || selected.thumbnailB64) && (
                  <img
                    src={
                      previewDataById[selected.id]?.dataUrl ??
                      `data:image/jpeg;base64,${selected.thumbnailB64}`
                    }
                    alt={selected.name}
                    style={{ maxHeight: 280, maxWidth: 400, borderRadius: 6, objectFit: "contain" }}
                  />
                )
              )}
            </div>
            <div style={{ flex: 1, minWidth: 220 }}>
              <div style={{ fontWeight: 700, fontSize: 16, letterSpacing: "-0.02em" }}>
                {selected.name}
              </div>
              <div className="tabular" style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                {selected.albumName} · {selected.width}×{selected.height} ·{" "}
                {(selected.sizeBytes / (1024 * 1024)).toFixed(2)} MB
                {selected.durationMs ? ` · ${Math.round(selected.durationMs / 1000)}s` : ""}
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 14, flexWrap: "wrap" }}>
                <button type="button" className="btn" onClick={() => onRequestPreview(selected)}>
                  Load {selected.mediaType === "video" ? "Video Stream" : "Full Preview"}
                </button>
                <button type="button" className="btn btn-primary" onClick={() => onDownloadMedia(selected)}>
                  <Download size={13} /> Download Original to Mac
                </button>
                <button type="button" className="btn" onClick={() => setSelected(null)}>
                  Close Preview
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Apple Photos Tight Aspect Grid */}
      {visible.length === 0 ? (
        <div className="card empty-state">
          No media items synced yet. Grant Media permissions on Android and click Refresh.
        </div>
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
                  outline: isSelected ? "2.5px solid var(--apple-blue)" : "none",
                  outlineOffset: 1,
                }}
                onClick={() => {
                  setSelected(item);
                  onRequestPreview(item);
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
                      gap: 4,
                      color: "var(--text-muted)",
                    }}
                  >
                    {item.mediaType === "video" ? <Film size={22} /> : <ImageIcon size={22} />}
                    <span style={{ fontSize: 10 }}>{item.mediaType.toUpperCase()}</span>
                  </div>
                )}

                {item.mediaType === "video" && (
                  <span
                    className="tabular"
                    style={{
                      position: "absolute",
                      right: 6,
                      bottom: 6,
                      background: "rgba(0,0,0,0.65)",
                      color: "#fff",
                      fontSize: 10,
                      fontWeight: 600,
                      padding: "2px 6px",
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
    </div>
  );
}
