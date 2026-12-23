"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button, Card, Dialog, Empty, ErrorBox, Icon, SectionHeader, inputCls, useToast,
} from "@/components/ui";
import { Loading, fmtDate } from "@/components/common";
import {
  apiGet, errText, fmtBytes, isImage, parseFiles, resolveAttachmentUrl,
} from "@/lib/api";
import type { FileItem } from "@/lib/types";

// Files: GET /api/v1/files — every attachment shared in any group.
// Image thumbnails use signed_url when present; downloads resolve a
// fresh signed URL via sign-download when needed.

type Filter = "all" | "images" | "documents" | "other";

function fileKind(f: FileItem): Exclude<Filter, "all"> {
  if (isImage({ mime: f.mime, name: f.name })) return "images";
  if (
    (f.mime || "").startsWith("text/") ||
    /pdf|document|spreadsheet|presentation|msword|officedocument/.test(f.mime || "") ||
    /\.(pdf|docx?|xlsx?|pptx?|txt|md|csv)$/i.test(f.name)
  ) return "documents";
  return "other";
}

function FileThumb({ file, className }: { file: FileItem; className: string }) {
  const [url, setUrl] = useState<string | null>(file.signed_url || file.url || null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    if (!url && fileKind(file) === "images") {
      void resolveAttachmentUrl(file.group_id, file).then((u) => {
        if (!cancelled && u) setUrl(u);
      });
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.path]);
  if (fileKind(file) === "images" && url && !failed) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt={file.name} className={className} loading="lazy" onError={() => setFailed(true)} />;
  }
  return (
    <span className={`flex items-center justify-center bg-battix-bg2 text-battix-faint ${className}`}>
      <Icon name={fileKind(file) === "images" ? "image" : "file"} size={28} />
    </span>
  );
}

export default function FilesView({ onNavigate }: { onNavigate?: (view: string, groupId?: string) => void }) {
  const toast = useToast();
  const [files, setFiles] = useState<FileItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const [preview, setPreview] = useState<FileItem | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setFiles(parseFiles(await apiGet("/api/v1/files")));
      setError(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: files.length, images: 0, documents: 0, other: 0 };
    for (const f of files) c[fileKind(f)]++;
    return c;
  }, [files]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return files
      .filter((f) => filter === "all" || fileKind(f) === filter)
      .filter((f) => !q || `${f.name} ${f.group_name || ""}`.toLowerCase().includes(q))
      .sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
  }, [files, filter, query]);

  async function download(f: FileItem) {
    setDownloading(f.path);
    try {
      const url = await resolveAttachmentUrl(f.group_id, f);
      if (!url) throw new Error("No download URL returned for this file.");
      const a = document.createElement("a");
      a.href = url;
      a.download = f.name;
      a.target = "_blank";
      a.rel = "noopener";
      a.click();
    } catch (e) {
      toast.push("error", `Download failed: ${errText(e)}`);
    } finally {
      setDownloading(null);
    }
  }

  const FILTERS: { id: Filter; label: string }[] = [
    { id: "all", label: "All" },
    { id: "images", label: "Images" },
    { id: "documents", label: "Documents" },
    { id: "other", label: "Other" },
  ];

  return (
    <div>
      <SectionHeader
        title="Files"
        sub="Every file and image shared in your groups, in one place."
        actions={
          <Button variant="ghost" size="sm" onClick={() => void load()} disabled={loading}>
            <Icon name="refresh" size={14} /> Refresh
          </Button>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg border border-battix-border bg-battix-bg2 p-0.5" role="tablist" aria-label="File type filter">
          {FILTERS.map((f) => (
            <button
              key={f.id} role="tab" aria-selected={filter === f.id}
              onClick={() => setFilter(f.id)}
              className={`rounded-md px-3 py-1.5 text-[13px] font-medium transition-colors ${
                filter === f.id ? "bg-battix-surface2 text-battix-text" : "text-battix-muted hover:text-battix-text"
              }`}
            >
              {f.label} <span className="text-battix-faint">{counts[f.id]}</span>
            </button>
          ))}
        </div>
        <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
          <Icon name="search" size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-battix-faint" />
          <input
            className={`${inputCls} pl-9`} placeholder="Search files…"
            value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search files"
          />
        </div>
        <div className="ml-auto flex rounded-lg border border-battix-border bg-battix-bg2 p-0.5" aria-label="Layout">
          {(["grid", "list"] as const).map((l) => (
            <button
              key={l} onClick={() => setLayout(l)} aria-pressed={layout === l} aria-label={`${l} view`}
              className={`rounded-md p-1.5 transition-colors ${layout === l ? "bg-battix-surface2 text-battix-text" : "text-battix-muted hover:text-battix-text"}`}
            >
              <Icon name={l} size={16} />
            </button>
          ))}
        </div>
      </div>

      {error && (
        <ErrorBox message={`Could not load files: ${error}. If this instance's API does not expose /files yet, deploy the latest Edge Functions.`} />
      )}
      {loading && files.length === 0 ? (
        <Loading label="Loading files…" />
      ) : !error && visible.length === 0 ? (
        <Empty title={files.length === 0 ? "No files yet" : "No matches"} icon={<Icon name="folder" size={28} />}>
          {files.length === 0
            ? "Attach a file or image in any group chat — drag, drop, paste, or use the paperclip — and it will appear here."
            : "No file matches this filter or search."}
        </Empty>
      ) : layout === "grid" ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {visible.map((f) => (
            <Card key={`${f.path}-${f.message_id || ""}`} className="group overflow-hidden p-0">
              <button className="block w-full" onClick={() => fileKind(f) === "images" ? setPreview(f) : void download(f)} aria-label={`Open ${f.name}`}>
                <FileThumb file={f} className="h-32 w-full object-cover" />
              </button>
              <div className="p-3">
                <div className="truncate text-[13px] font-medium" dir="auto" title={f.name}>{f.name}</div>
                <div className="mt-0.5 truncate text-xs text-battix-faint">
                  {[fmtBytes(f.size), f.group_name].filter(Boolean).join(" · ") || "—"}
                </div>
                <div className="mt-2 flex items-center justify-between">
                  <span className="text-[11px] text-battix-faint">{f.created_at ? fmtDate(f.created_at) : ""}</span>
                  <button
                    className="rounded-md p-1.5 text-battix-muted transition-colors hover:bg-battix-surface2 hover:text-battix-text"
                    aria-label={`Download ${f.name}`} title="Download"
                    disabled={downloading === f.path}
                    onClick={() => void download(f)}
                  >
                    <Icon name="download" size={15} />
                  </button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      ) : (
        <Card className="p-0">
          <ul className="divide-y divide-battix-border">
            {visible.map((f) => (
              <li key={`${f.path}-${f.message_id || ""}`} className="flex items-center gap-3 px-4 py-3">
                <FileThumb file={f} className="h-10 w-10 shrink-0 rounded-lg object-cover" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium" dir="auto" title={f.name}>{f.name}</div>
                  <div className="truncate text-xs text-battix-faint">
                    {[fmtBytes(f.size), f.group_name, f.sender_name, f.created_at ? fmtDate(f.created_at) : null]
                      .filter(Boolean).join(" · ")}
                  </div>
                </div>
                {onNavigate && f.group_id && (
                  <Button variant="ghost" size="sm" onClick={() => onNavigate("chat", f.group_id || undefined)}>
                    Open group
                  </Button>
                )}
                <Button variant="ghost" size="sm" disabled={downloading === f.path} onClick={() => void download(f)}>
                  <Icon name="download" size={14} /> {downloading === f.path ? "…" : "Download"}
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {preview && (
        <Dialog title={preview.name} onClose={() => setPreview(null)} wide>
          <FileThumb file={preview} className="max-h-[65vh] w-full rounded-xl object-contain" />
          <div className="mt-4 flex flex-wrap items-center gap-3 text-sm text-battix-muted">
            <span>{[fmtBytes(preview.size), preview.group_name, preview.created_at ? fmtDate(preview.created_at) : null].filter(Boolean).join(" · ")}</span>
            <span className="ml-auto flex gap-2">
              {onNavigate && preview.group_id && (
                <Button variant="ghost" size="sm" onClick={() => { setPreview(null); onNavigate("chat", preview.group_id || undefined); }}>
                  Open group
                </Button>
              )}
              <Button size="sm" disabled={downloading === preview.path} onClick={() => void download(preview)}>
                <Icon name="download" size={14} /> Download
              </Button>
            </span>
          </div>
        </Dialog>
      )}
    </div>
  );
}
