import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpDown,
  ChevronRight,
  Cloud,
  ExternalLink,
  Eye,
  Folder,
  FolderOpen,
  HardDrive,
  Home,
  LayoutGrid,
  List as ListIcon,
  MoreVertical,
  MoveRight,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '../../../components/ui/card';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Badge } from '../../../components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../../components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../../components/ui/dropdown-menu';
import { useMediaFoldersQuery } from '../hook/useMediaQuery';
import { useMoveFolderMutation } from '../hook/useMediaMutation';
import type { FileSystemFileItem, MediaFolderNode } from '../service/media.service';

const EXPLORER_VIEW_PREFS_KEY = 'olx_admin_media_explorer_prefs_v1';

interface MediaFoldersTabProps {
  onInspectAsset?: (mediaId: string) => void;
}

function loadSavedViewMode(): 'grid' | 'list' {
  try {
    const raw = window.localStorage.getItem(EXPLORER_VIEW_PREFS_KEY);
    if (!raw) return 'grid';
    const parsed = JSON.parse(raw);
    return parsed?.viewMode === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

export function MediaFoldersTab({ onInspectAsset }: MediaFoldersTabProps) {
  const [prefix, setPrefix] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [storageFilter, setStorageFilter] = useState<'ALL' | 'disk' | 'both' | 'cloudinary'>('ALL');
  const [sortBy, setSortBy] = useState<'latest' | 'largest' | 'name'>('latest');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(loadSavedViewMode);

  const [moveTarget, setMoveTarget] = useState<{ fromPath: string; toPath: string } | null>(null);
  const [fallbackPreviewFile, setFallbackPreviewFile] = useState<FileSystemFileItem | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    try {
      window.localStorage.setItem(EXPLORER_VIEW_PREFS_KEY, JSON.stringify({ viewMode }));
    } catch {
      // Ignore storage write errors in restricted browsing modes
    }
  }, [viewMode]);

  const { data, isLoading, isFetching, isError, error, refetch } = useMediaFoldersQuery({
    prefix,
    search: debouncedSearch || undefined,
    storage: storageFilter,
    sortBy,
    sortOrder,
    page,
    limit: 24,
  });

  const moveMutation = useMoveFolderMutation();

  const folders = data?.folders ?? [];
  const files = data?.files ?? [];
  const prefixSegments = prefix ? prefix.split('/').filter(Boolean) : [];
  const fallbackBreadcrumbs = [
    { label: 'Root', path: '' },
    ...prefixSegments.map((seg, i) => ({
      label: seg,
      path: prefixSegments.slice(0, i + 1).join('/'),
    })),
  ];
  const breadcrumbs = data?.breadcrumbs ?? fallbackBreadcrumbs;
  const pagination = data?.pagination;
  const summary = data?.summary;

  const navigateToFolder = (nextPrefix: string) => {
    setPrefix(nextPrefix);
    setPage(1);
  };

  const navigateUp = () => {
    if (!prefix) return;
    const parts = prefix.split('/').filter(Boolean);
    parts.pop();
    navigateToFolder(parts.join('/'));
  };

  const handleOpenMove = (folderPath: string) => {
    setMoveTarget({ fromPath: folderPath, toPath: folderPath });
  };

  const handleConfirmMove = async () => {
    if (!moveTarget || !moveTarget.toPath.trim() || moveTarget.toPath === moveTarget.fromPath) return;
    await moveMutation.mutateAsync({
      fromPath: moveTarget.fromPath,
      toPath: moveTarget.toPath.trim(),
    });
    setMoveTarget(null);
  };

  const handleInspectFile = (file: FileSystemFileItem) => {
    if (onInspectAsset) {
      onInspectAsset(file.id);
      return;
    }
    setFallbackPreviewFile(file);
  };

  const renderStorageBadge = (storage: FileSystemFileItem['storage']) => {
    if (storage === 'cloudinary') {
      return (
        <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-5 bg-sky-500/10 text-sky-600 border-sky-500/30">
          Cloudinary
        </Badge>
      );
    }
    if (storage === 'both') {
      return (
        <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-5 bg-emerald-500/10 text-emerald-600 border-emerald-500/30">
          Disk + Cloud
        </Badge>
      );
    }
    return (
      <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-5 bg-amber-500/10 text-amber-600 border-amber-500/30">
        Local Disk
      </Badge>
    );
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3 space-y-3">
          {/* Top DAM Controls Row */}
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => refetch()}
                disabled={isFetching}
                className="h-8 w-8 p-0 cursor-pointer"
                title="Refresh folder contents"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} />
              </Button>

              {prefix && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={navigateUp}
                  className="h-8 gap-1 text-xs cursor-pointer"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Up</span>
                </Button>
              )}

              {/* Breadcrumb Navigation */}
              <nav aria-label="Folder breadcrumbs" className="flex flex-wrap items-center gap-1 rounded-lg border bg-muted/40 px-2.5 py-1 text-xs">
                {breadcrumbs.map((crumb, idx) => {
                  const isLast = idx === breadcrumbs.length - 1;
                  return (
                    <React.Fragment key={crumb.path || 'root'}>
                      {idx > 0 && <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />}
                      <button
                        type="button"
                        onClick={() => navigateToFolder(crumb.path)}
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition cursor-pointer ${
                          isLast
                            ? 'font-semibold text-foreground bg-background shadow-2xs'
                            : 'text-muted-foreground hover:text-foreground hover:bg-background/60'
                        }`}
                      >
                        {idx === 0 && <Home className="h-3 w-3" />}
                        <span className="max-w-[180px] truncate">{crumb.label}</span>
                      </button>
                    </React.Fragment>
                  );
                })}
              </nav>

              {summary && (
                <span className="text-[11px] text-muted-foreground pl-1">
                  {summary.totalFilesInScope.toLocaleString()} files · {summary.totalFormattedInScope}
                </span>
              )}
            </div>

            {/* Search, Filter, Sort & Grid/List Bar */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-56">
                <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-2.5" />
                <Input
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Title, media ID, ad/chat ID..."
                  className="h-8 pl-8 pr-7 text-xs"
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={() => setSearchInput('')}
                    className="absolute right-2 top-2 text-muted-foreground hover:text-foreground cursor-pointer"
                    aria-label="Clear search"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <select
                value={storageFilter}
                onChange={(e) => {
                  setStorageFilter(e.target.value as 'ALL' | 'disk' | 'both' | 'cloudinary');
                  setPage(1);
                }}
                className="h-8 rounded-md border bg-background px-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              >
                <option value="ALL">All Storages</option>
                <option value="disk">Local Disk</option>
                <option value="both">Disk + Cloud</option>
                <option value="cloudinary">Cloudinary Only</option>
              </select>

              <div className="flex items-center rounded-md border bg-background">
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as 'latest' | 'largest' | 'name')}
                  className="h-8 bg-transparent pl-2 pr-1 text-xs text-foreground focus:outline-none"
                >
                  <option value="latest">Latest</option>
                  <option value="largest">Largest</option>
                  <option value="name">Name</option>
                </select>
                <button
                  type="button"
                  onClick={() => setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
                  className="h-8 px-2 border-l text-xs text-muted-foreground hover:text-foreground inline-flex items-center cursor-pointer"
                  title={sortOrder === 'desc' ? 'Descending order' : 'Ascending order'}
                >
                  <ArrowUpDown className="h-3.5 w-3.5" />
                  <span className="ml-1 uppercase text-[10px]">{sortOrder}</span>
                </button>
              </div>

              <div className="flex items-center rounded-md border bg-background p-0.5">
                <Button
                  size="sm"
                  variant={viewMode === 'grid' ? 'secondary' : 'ghost'}
                  onClick={() => setViewMode('grid')}
                  className="h-7 w-7 p-0 cursor-pointer"
                  title="Grid view"
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                </Button>
                <Button
                  size="sm"
                  variant={viewMode === 'list' ? 'secondary' : 'ghost'}
                  onClick={() => setViewMode('list')}
                  className="h-7 w-7 p-0 cursor-pointer"
                  title="List view"
                >
                  <ListIcon className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </div>

          <CardTitle className="text-xs font-medium text-muted-foreground flex items-center gap-2 pt-1">
            <FolderOpen className="h-3.5 w-3.5 text-amber-500" />
            <span>
              Unified Disk &amp; Cloudinary Explorer · Click folders like <code className="font-mono">ads → drafts → images</code> or{' '}
              <code className="font-mono">chats → id → attachments</code>
            </span>
          </CardTitle>
        </CardHeader>

        <CardContent className="space-y-6">
          {isLoading ? (
            <div className="py-12 text-center text-xs text-muted-foreground">Loading filesystem...</div>
          ) : isError ? (
            <div className="py-10 text-center border border-destructive/30 rounded-lg bg-destructive/5 space-y-2">
              <div className="text-sm font-medium text-destructive">Failed to load media folder</div>
              <div className="text-xs text-muted-foreground">
                {(error as any)?.response?.data?.error?.message || (error as Error)?.message || 'Server error while reading directory.'}
              </div>
              <div className="flex items-center justify-center gap-2 pt-1">
                <Button size="sm" variant="outline" onClick={() => refetch()} className="text-xs cursor-pointer">
                  <RefreshCw className="h-3.5 w-3.5 mr-1" />
                  Retry
                </Button>
                {prefix && (
                  <Button size="sm" variant="outline" onClick={() => navigateToFolder('')} className="text-xs cursor-pointer">
                    <Home className="h-3.5 w-3.5 mr-1" />
                    Back to Root
                  </Button>
                )}
              </div>
            </div>
          ) : folders.length === 0 && files.length === 0 ? (
            <div className="py-12 text-center border rounded-lg bg-muted/20 space-y-2">
              <Folder className="h-8 w-8 mx-auto text-muted-foreground/60" />
              <div className="text-sm font-medium">No folders or files match this filter</div>
              <div className="text-xs text-muted-foreground">
                Try clearing search/storage filters or navigate back up the directory tree.
              </div>
              {prefix && (
                <Button size="sm" variant="outline" onClick={navigateUp} className="text-xs mt-1 cursor-pointer">
                  <ArrowLeft className="h-3.5 w-3.5 mr-1" />
                  Back to Parent Folder
                </Button>
              )}
            </div>
          ) : (
            <>
              {/* Folders Section (Google Drive / Cloudinary DAM Cards) */}
              {folders.length > 0 && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Showing {folders.length} {folders.length === 1 ? 'folder' : 'folders'}
                    </h3>
                  </div>

                  {viewMode === 'grid' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                      {folders.map((folder: MediaFolderNode) => (
                        <div
                          key={folder.fullPath}
                          onClick={() => navigateToFolder(folder.fullPath)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              navigateToFolder(folder.fullPath);
                            }
                          }}
                          className="group flex items-center justify-between gap-2 rounded-lg border bg-card px-3.5 py-3 text-left transition hover:border-primary/40 hover:bg-muted/40 cursor-pointer"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <Folder className="h-5 w-5 shrink-0 text-amber-500/90 group-hover:text-amber-500" />
                            <div className="min-w-0">
                              <div className="text-sm font-medium text-foreground truncate" title={folder.fullPath}>
                                {folder.name}
                              </div>
                              <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground mt-0.5">
                                <span>{folder.fileCount.toLocaleString()} files</span>
                                <span>·</span>
                                <span className="font-medium text-foreground/80">{folder.totalFormatted}</span>
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                            <div className="hidden sm:flex items-center gap-1 text-[10px] text-muted-foreground mr-1">
                              {folder.diskCount > 0 && (
                                <span title={`${folder.diskCount} on Local Disk`} className="inline-flex items-center gap-0.5 text-amber-600">
                                  <HardDrive className="h-3 w-3" />
                                  {folder.diskCount}
                                </span>
                              )}
                              {folder.bothCount + folder.cloudCount > 0 && (
                                <span title={`${folder.bothCount + folder.cloudCount} on Cloudinary`} className="inline-flex items-center gap-0.5 text-sky-600">
                                  <Cloud className="h-3 w-3" />
                                  {folder.bothCount + folder.cloudCount}
                                </span>
                              )}
                            </div>

                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 w-7 p-0 opacity-75 hover:opacity-100 cursor-pointer"
                                  aria-label={`Folder actions for ${folder.name}`}
                                >
                                  <MoreVertical className="h-4 w-4" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem onClick={() => navigateToFolder(folder.fullPath)}>
                                  <FolderOpen className="h-3.5 w-3.5 mr-2" />
                                  Open Folder
                                </DropdownMenuItem>
                                <DropdownMenuItem onClick={() => handleOpenMove(folder.fullPath)}>
                                  <MoveRight className="h-3.5 w-3.5 mr-2" />
                                  Rename / Move
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="overflow-x-auto rounded-lg border">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b bg-muted/40 text-left text-muted-foreground">
                            <th className="py-2 px-3 font-medium">Folder</th>
                            <th className="py-2 px-3 font-medium">Files</th>
                            <th className="py-2 px-3 font-medium">Total Size</th>
                            <th className="py-2 px-3 font-medium">Disk Only</th>
                            <th className="py-2 px-3 font-medium">Disk + Cloud</th>
                            <th className="py-2 px-3 font-medium">Cloud Only</th>
                            <th className="py-2 px-3 font-medium text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {folders.map((folder: MediaFolderNode) => (
                            <tr
                              key={folder.fullPath}
                              onClick={() => navigateToFolder(folder.fullPath)}
                              className="border-b hover:bg-muted/30 cursor-pointer"
                            >
                              <td className="py-2.5 px-3 font-medium flex items-center gap-2">
                                <Folder className="h-4 w-4 text-amber-500 shrink-0" />
                                <span className="truncate max-w-[280px]">{folder.name}</span>
                              </td>
                              <td className="py-2.5 px-3">{folder.fileCount.toLocaleString()}</td>
                              <td className="py-2.5 px-3 font-medium">{folder.totalFormatted}</td>
                              <td className="py-2.5 px-3 text-amber-600">{folder.diskCount}</td>
                              <td className="py-2.5 px-3 text-emerald-600">{folder.bothCount}</td>
                              <td className="py-2.5 px-3 text-sky-600">{folder.cloudCount}</td>
                              <td className="py-2.5 px-3 text-right" onClick={(e) => e.stopPropagation()}>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => handleOpenMove(folder.fullPath)}
                                  className="h-7 text-xs gap-1 cursor-pointer"
                                >
                                  <MoveRight className="h-3 w-3" />
                                  <span>Rename / Move</span>
                                </Button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {/* Files Section */}
              {files.length > 0 && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Showing {files.length} of {pagination?.totalItems ?? files.length}{' '}
                      {(pagination?.totalItems ?? files.length) === 1 ? 'file' : 'files'}
                      {prefix ? ` in ${prefix}` : ''}
                    </h3>
                  </div>

                  {viewMode === 'grid' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
                      {files.map((file) => (
                        <div
                          key={file.id}
                          onClick={() => handleInspectFile(file)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              handleInspectFile(file);
                            }
                          }}
                          className="group rounded-lg border bg-card overflow-hidden transition hover:border-primary/40 hover:shadow-xs cursor-pointer flex flex-col"
                        >
                          <div className="aspect-video bg-muted/60 overflow-hidden relative">
                            {file.thumbUrl ? (
                              <img
                                src={file.thumbUrl}
                                alt={file.originalName}
                                loading="lazy"
                                onError={(e) => {
                                  const img = e.currentTarget;
                                  const fallback = file.path ? `/media/${file.path.replace(/^\/+/, '')}` : '';
                                  if (fallback && img.dataset.fallbackApplied !== '1' && !img.src.endsWith(fallback)) {
                                    img.dataset.fallbackApplied = '1';
                                    img.src = fallback;
                                  }
                                }}
                                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                              />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center text-xs text-muted-foreground">
                                No Preview
                              </div>
                            )}
                            <div className="absolute top-1.5 right-1.5">{renderStorageBadge(file.storage)}</div>
                            {file.width && file.height && (
                              <div className="absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-mono text-white">
                                {file.width}x{file.height}
                              </div>
                            )}
                          </div>

                          <div className="p-2.5 space-y-1.5 flex-1 flex flex-col justify-between">
                            <div>
                              <div className="text-xs font-semibold truncate text-foreground" title={file.originalName}>
                                {file.originalName}
                              </div>
                              <div className="text-[10px] font-mono text-muted-foreground truncate" title={file.id}>
                                {file.id}
                              </div>
                            </div>

                            <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-1 border-t">
                              <span className="font-medium text-foreground/80">{file.fileSizeFormatted}</span>
                              <span className="truncate max-w-[110px]" title={file.entityId || file.scope}>
                                {file.entityId ? `${file.scope}: ${file.entityId.slice(0, 8)}...` : file.scope}
                              </span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="overflow-x-auto rounded-lg border">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b bg-muted/40 text-left text-muted-foreground">
                            <th className="py-2 px-3 font-medium">Preview</th>
                            <th className="py-2 px-3 font-medium">Name &amp; ID</th>
                            <th className="py-2 px-3 font-medium">Scope / Entity</th>
                            <th className="py-2 px-3 font-medium">Storage</th>
                            <th className="py-2 px-3 font-medium">Size</th>
                            <th className="py-2 px-3 font-medium">Dimensions</th>
                            <th className="py-2 px-3 font-medium text-right">Inspect</th>
                          </tr>
                        </thead>
                        <tbody>
                          {files.map((file) => (
                            <tr
                              key={file.id}
                              onClick={() => handleInspectFile(file)}
                              className="border-b hover:bg-muted/30 cursor-pointer"
                            >
                              <td className="py-2 px-3">
                                <div className="h-9 w-12 rounded bg-muted overflow-hidden flex items-center justify-center">
                                  {file.thumbUrl ? (
                                    <img
                                      src={file.thumbUrl}
                                      alt={file.originalName}
                                      loading="lazy"
                                      onError={(e) => {
                                        const img = e.currentTarget;
                                        const fallback = file.path ? `/media/${file.path.replace(/^\/+/, '')}` : '';
                                        if (fallback && img.dataset.fallbackApplied !== '1' && !img.src.endsWith(fallback)) {
                                          img.dataset.fallbackApplied = '1';
                                          img.src = fallback;
                                        }
                                      }}
                                      className="h-full w-full object-cover"
                                    />
                                  ) : (
                                    <span className="text-[9px] text-muted-foreground">N/A</span>
                                  )}
                                </div>
                              </td>
                              <td className="py-2 px-3">
                                <div className="font-medium truncate max-w-[220px]" title={file.originalName}>
                                  {file.originalName}
                                </div>
                                <div className="text-[10px] font-mono text-muted-foreground">{file.id}</div>
                              </td>
                              <td className="py-2 px-3">
                                <span className="font-medium">{file.scope}</span>
                                {file.entityId && (
                                  <div className="text-[10px] font-mono text-muted-foreground truncate max-w-[140px]" title={file.entityId}>
                                    {file.entityId}
                                  </div>
                                )}
                              </td>
                              <td className="py-2 px-3">{renderStorageBadge(file.storage)}</td>
                              <td className="py-2 px-3 font-medium">{file.fileSizeFormatted}</td>
                              <td className="py-2 px-3 text-muted-foreground font-mono">
                                {file.width && file.height ? `${file.width}x${file.height}` : '-'}
                              </td>
                              <td className="py-2 px-3 text-right">
                                <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs cursor-pointer">
                                  <Eye className="h-3.5 w-3.5" />
                                  <span>Inspect</span>
                                </Button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {pagination && pagination.totalPages > 1 && (
                    <div className="flex items-center justify-between pt-2 border-t text-xs">
                      <span className="text-muted-foreground">
                        Page {pagination.page} of {pagination.totalPages} · {pagination.totalItems.toLocaleString()} items
                      </span>
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={page <= 1 || isFetching}
                          onClick={() => setPage((p) => Math.max(1, p - 1))}
                          className="h-7 text-xs cursor-pointer"
                        >
                          Previous
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={page >= pagination.totalPages || isFetching}
                          onClick={() => setPage((p) => p + 1)}
                          className="h-7 text-xs cursor-pointer"
                        >
                          Next
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {/* Move / Rename Modal */}
      <Dialog open={Boolean(moveTarget)} onOpenChange={(open) => !open && setMoveTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename / Move Folder Across Storages</DialogTitle>
            <DialogDescription>
              Updates both Local Disk and Cloudinary cleanly so zero orphan files remain.
            </DialogDescription>
          </DialogHeader>
          {moveTarget && (
            <div className="space-y-3 py-2 text-xs">
              <div>
                <label className="text-muted-foreground font-medium">Current Folder Prefix</label>
                <Input value={moveTarget.fromPath} disabled className="font-mono mt-1" />
              </div>
              <div>
                <label className="text-muted-foreground font-medium">New Target Prefix</label>
                <Input
                  value={moveTarget.toPath}
                  onChange={(e) => setMoveTarget({ ...moveTarget, toPath: e.target.value })}
                  className="font-mono mt-1"
                  placeholder="ads/drafts/archived"
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setMoveTarget(null)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={moveMutation.isPending || !moveTarget || moveTarget.toPath.trim() === moveTarget.fromPath}
              onClick={handleConfirmMove}
            >
              {moveMutation.isPending ? 'Moving...' : 'Apply Move'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Fallback Preview Dialog (only used if rendered without parent Asset Deep Inspection) */}
      <Dialog open={Boolean(fallbackPreviewFile)} onOpenChange={(open) => !open && setFallbackPreviewFile(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{fallbackPreviewFile?.originalName}</DialogTitle>
            <DialogDescription className="font-mono text-xs">{fallbackPreviewFile?.path}</DialogDescription>
          </DialogHeader>
          {fallbackPreviewFile && (
            <div className="space-y-3">
              {(fallbackPreviewFile.previewUrl || fallbackPreviewFile.thumbUrl) && (
                <img
                  src={fallbackPreviewFile.previewUrl || fallbackPreviewFile.thumbUrl || ''}
                  alt={fallbackPreviewFile.originalName}
                  className="max-h-[420px] w-full object-contain rounded-lg border bg-muted/40"
                />
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>
                  {fallbackPreviewFile.storageLocation} · {fallbackPreviewFile.fileSizeFormatted}
                </span>
                {fallbackPreviewFile.previewUrl && (
                  <a
                    href={fallbackPreviewFile.previewUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                  >
                    <span>Open Source</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
