import { useState } from "react";
import {
  ArrowUp,
  Download,
  File as FileIcon,
  Folder,
  FolderPlus,
  Pause,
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
  const [newFolderName, setNewFolderName] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<FileEntry | null>(null);
  const [renaming, setRenaming] = useState<{ entry: FileEntry; name: string } | null>(null);

  if (!connected) {
    return (
      <div className="card empty-state">
        Connect your Android phone to browse shared storage and transfer files.
      </div>
    );
  }

  const parentPath =
    currentPath === "/"
      ? "/"
      : "/" +
        currentPath
          .split("/")
          .filter(Boolean)
          .slice(0, -1)
          .join("/");

  const filtered = entries.filter((e) =>
    e.name.toLowerCase().includes(filterText.toLowerCase()),
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="card" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <button
          type="button"
          className="btn"
          disabled={currentPath === "/"}
          onClick={() => onNavigate(parentPath || "/")}
        >
          <ArrowUp size={14} /> Up
        </button>
        <div className="mono" style={{ fontSize: 13, fontWeight: 600, flex: 1 }}>
          {currentPath}
        </div>
        <div style={{ position: "relative", width: 220 }}>
          <Search size={13} style={{ position: "absolute", left: 10, top: 10, color: "var(--text-muted)" }} />
          <input
            className="input"
            style={{ paddingLeft: 30 }}
            placeholder="Filter folder..."
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
          />
        </div>
        <button type="button" className="btn" onClick={() => onNavigate(currentPath)}>
          <RefreshCw size={14} /> Refresh
        </button>
        <button type="button" className="btn btn-primary" onClick={onUploadPick}>
          <Upload size={14} /> Upload from Mac
        </button>
      </div>

      <div className="card" style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input
          className="input"
          style={{ maxWidth: 260 }}
          placeholder="New folder name..."
          value={newFolderName}
          onChange={(e) => setNewFolderName(e.target.value)}
        />
        <button
          type="button"
          className="btn"
          disabled={!newFolderName.trim()}
          onClick={() => {
            onMkdir(newFolderName.trim());
            setNewFolderName("");
          }}
        >
          <FolderPlus size={14} /> Create Folder
        </button>
      </div>

      <div className="card">
        {filtered.length === 0 ? (
          <div className="empty-state">No files or folders in {currentPath}.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {filtered.map((entry) => (
              <div
                key={entry.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "8px 10px",
                  borderRadius: 8,
                  background: "var(--bg-elevated)",
                }}
              >
                <button
                  type="button"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    background: "none",
                    border: "none",
                    color: "var(--text-primary)",
                    cursor: entry.isDirectory ? "pointer" : "default",
                    textAlign: "left",
                    flex: 1,
                  }}
                  onClick={() => entry.isDirectory && onNavigate(entry.path)}
                >
                  {entry.isDirectory ? (
                    <Folder size={17} color="var(--accent)" />
                  ) : (
                    <FileIcon size={17} color="var(--text-muted)" />
                  )}
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{entry.name}</div>
                    <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                      {entry.isDirectory
                        ? "Folder"
                        : `${(entry.sizeBytes / 1024).toFixed(1)} KB · ${entry.mimeType}`}{" "}
                      · {new Date(entry.modifiedAt).toLocaleString()}
                    </div>
                  </div>
                </button>
                <div style={{ display: "flex", gap: 6 }}>
                  {!entry.isDirectory && (
                    <button type="button" className="btn" onClick={() => onDownload(entry)}>
                      <Download size={13} /> Download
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
                  >
                    <Trash2 size={13} color="var(--red)" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {transfers.length > 0 && (
        <div className="card">
          <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 10 }}>
            Transfer Queue ({transfers.length}) — SHA-256 Verified
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {transfers.map((t) => {
              const pct =
                t.totalBytes > 0 ? Math.min(100, Math.round((t.transferredBytes / t.totalBytes) * 100)) : 0;
              return (
                <div
                  key={t.transferId}
                  style={{
                    padding: "10px 12px",
                    borderRadius: 8,
                    background: "var(--bg-elevated)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}>
                    <div>
                      <strong>{t.direction === "upload" ? "↑" : "↓"} {t.fileName}</strong>{" "}
                      <span className="pill" style={{ marginLeft: 6 }}>{t.status}</span>
                    </div>
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <span className="mono">{pct}%</span>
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
                  <div style={{ height: 6, borderRadius: 99, background: "var(--border-subtle)", overflow: "hidden" }}>
                    <div style={{ width: `${pct}%`, height: "100%", background: t.status === "failed" ? "var(--red)" : "var(--accent)" }} />
                  </div>
                  {t.sha256Actual && (
                    <div className="mono" style={{ fontSize: 10, color: "var(--green)" }}>
                      SHA-256 verified: {t.sha256Actual}
                    </div>
                  )}
                  {t.errorMessage && (
                    <div style={{ fontSize: 11, color: "var(--red)" }}>{t.errorMessage}</div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {confirmDelete && (
        <div className="card" style={{ borderColor: "var(--red)" }}>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>
            Confirm deletion of “{confirmDelete.name}”?
          </div>
          <div style={{ display: "flex", gap: 8 }}>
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
            <button type="button" className="btn" onClick={() => setConfirmDelete(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {renaming && (
        <div className="card" style={{ borderColor: "var(--accent)" }}>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>Rename “{renaming.entry.name}”</div>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              className="input"
              value={renaming.name}
              onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
            />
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
            <button type="button" className="btn" onClick={() => setRenaming(null)}>
              Cancel
            </button>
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
      <div className="card" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <button
          type="button"
          className={`btn ${filterKind === "all" ? "btn-primary" : ""}`}
          onClick={() => setFilterKind("all")}
        >
          All ({items.length})
        </button>
        <button
          type="button"
          className={`btn ${filterKind === "image" ? "btn-primary" : ""}`}
          onClick={() => setFilterKind("image")}
        >
          Photos
        </button>
        <button
          type="button"
          className={`btn ${filterKind === "video" ? "btn-primary" : ""}`}
          onClick={() => setFilterKind("video")}
        >
          Videos
        </button>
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
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      {selected && (
        <div className="card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ display: "flex", gap: 14, alignItems: "center", width: "100%" }}>
            {previewDataById[selected.id]?.mimeType.startsWith("video/") ? (
              <video
                src={previewDataById[selected.id]!.dataUrl}
                controls
                autoPlay
                style={{ maxHeight: 260, maxWidth: 420, borderRadius: 10, background: "#000" }}
              />
            ) : (previewDataById[selected.id]?.dataUrl || selected.thumbnailB64) && (
              <img
                src={
                  previewDataById[selected.id]?.dataUrl ??
                  `data:image/jpeg;base64,${selected.thumbnailB64}`
                }
                alt={selected.name}
                style={{ maxHeight: 240, maxWidth: 360, borderRadius: 10, objectFit: "contain" }}
              />
            )}
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 700, fontSize: 15 }}>{selected.name}</div>
              <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                {selected.albumName} · {selected.width}×{selected.height} ·{" "}
                {(selected.sizeBytes / (1024 * 1024)).toFixed(2)} MB
                {selected.durationMs ? ` · ${Math.round(selected.durationMs / 1000)}s` : ""}
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                <button type="button" className="btn" onClick={() => onRequestPreview(selected)}>
                  Load {selected.mediaType === "video" ? "Video Stream" : "Full Preview"}
                </button>
                <button type="button" className="btn btn-primary" onClick={() => onDownloadMedia(selected)}>
                  <Download size={14} /> Download Original to Mac
                </button>
                <button type="button" className="btn" onClick={() => setSelected(null)}>
                  Close Preview
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {visible.length === 0 ? (
        <div className="card empty-state">
          No media items synced yet. Grant Media permissions on Android and click Refresh.
        </div>
      ) : (
        <div className="grid-4">
          {visible.map((item) => (
            <button
              key={item.id}
              type="button"
              className="card"
              style={{ padding: 8, textAlign: "left", cursor: "pointer" }}
              onClick={() => {
                setSelected(item);
                onRequestPreview(item);
              }}
            >
              <div
                style={{
                  height: 120,
                  borderRadius: 8,
                  overflow: "hidden",
                  background: "var(--bg-elevated)",
                  display: "grid",
                  placeItems: "center",
                }}
              >
                {item.thumbnailB64 ? (
                  <img
                    src={`data:image/jpeg;base64,${item.thumbnailB64}`}
                    alt={item.name}
                    style={{ width: "100%", height: "100%", objectFit: "cover" }}
                  />
                ) : (
                  <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                    {item.mediaType.toUpperCase()}
                  </span>
                )}
              </div>
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  marginTop: 6,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {item.name}
              </div>
              <div style={{ fontSize: 10, color: "var(--text-muted)" }}>{item.albumName}</div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
