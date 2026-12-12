import { useMemo, useState } from 'react';
import { Card } from '../../../components/ui/card';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';
import {
  AlertTriangle,
  Archive,
  CloudUpload,
  Database,
  DownloadCloud,
  FileSearch,
  HardDriveDownload,
  Loader2,
  Lock,
  Pause,
  Play,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  MediaMigrationJobItem,
  MediaMigrationJobType,
  mediaService,
} from '../service/media.service';
import { useMigrationJobsQuery } from '../hook/useMediaQuery';
import {
  useControlMigrationJobMutation,
  useStartMigrationJobMutation,
} from '../hook/useMediaMutation';
import { FeatureToggleSwitch } from './FeatureToggleSwitch';
import { toast } from 'sonner';

type JobStatusFilter = 'ALL' | 'ACTIVE' | 'COMPLETED' | 'FAILED';

const OPERATION_CARDS: Array<{
  type: MediaMigrationJobType;
  label: string;
  description: string;
  icon: typeof Database;
}> = [
  {
    type: 'BACKFILL',
    label: 'Backfill Disk Index',
    description: 'Index untracked disk files and SHA-256 hashes (read-only).',
    icon: Database,
  },
  {
    type: 'COPY_TO_CLOUD',
    label: 'Copy Disk to Cloud',
    description: 'Upload verified local originals with overwrite & integrity checks.',
    icon: CloudUpload,
  },
  {
    type: 'RESTORE_TO_DISK',
    label: 'Restore Cloud to Disk',
    description: 'Pull cloud-only assets safely back onto local disk storage.',
    icon: DownloadCloud,
  },
  {
    type: 'SECURE_CLOUD_ACCESS',
    label: 'Lock Cloud Origin',
    description: 'Convert public cloud uploads into authenticated proxy-only assets.',
    icon: Lock,
  },
  {
    type: 'PURGE_LOCAL',
    label: 'Purge Cold Local Files',
    description: 'Reclaim space for verified cloud files past the grace period.',
    icon: Trash2,
  },
  {
    type: 'EXPORT_ALL',
    label: 'Export Originals',
    description: 'Compile a verifiable export bundle of all indexed originals.',
    icon: Archive,
  },
];

const OPERATION_LABELS: Record<string, string> = {
  BACKFILL: 'Backfill Disk Index',
  COPY_TO_CLOUD: 'Copy Disk -> Cloud',
  RESTORE_TO_DISK: 'Restore Cloud -> Disk',
  SECURE_CLOUD_ACCESS: 'Lock Cloud Access',
  PURGE_LOCAL: 'Purge Cold Local',
  EXPORT_ALL: 'Export Originals',
};

const BATCH_PRESETS = [25, 50, 100, 200];

function statusBadgeVariant(status: string): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (status === 'FAILED') return 'destructive';
  if (status === 'COMPLETED' || status === 'RUNNING') return 'default';
  if (status === 'PAUSED' || status === 'PENDING') return 'secondary';
  return 'outline';
}

export function MigrationEnginePanel() {
  const { data: jobsData, isLoading: jobsLoading } = useMigrationJobsQuery(1);
  const startJobMutation = useStartMigrationJobMutation();
  const controlJobMutation = useControlMigrationJobMutation();

  const [selectedJobType, setSelectedJobType] = useState<MediaMigrationJobType>('BACKFILL');
  const [batchSize, setBatchSize] = useState(50);
  const [dryRun, setDryRun] = useState(false);
  const [statusFilter, setStatusFilter] = useState<JobStatusFilter>('ALL');
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [previewResult, setPreviewResult] = useState<{
    jobType: MediaMigrationJobType;
    estimatedFiles: number;
    estimatedFormatted: string;
    estimatedGb: number;
  } | null>(null);
  const [errorModalJob, setErrorModalJob] = useState<MediaMigrationJobItem | null>(null);

  const jobs = jobsData?.items ?? [];

  const activeJobsCount = useMemo(
    () => jobs.filter((j) => j.status === 'PENDING' || j.status === 'RUNNING').length,
    [jobs]
  );

  const filteredJobs = useMemo(() => {
    return jobs.filter((job) => {
      if (statusFilter === 'ACTIVE') return job.status === 'PENDING' || job.status === 'RUNNING' || job.status === 'PAUSED';
      if (statusFilter === 'COMPLETED') return job.status === 'COMPLETED';
      if (statusFilter === 'FAILED') return job.status === 'FAILED' || job.failedFiles > 0;
      return true;
    });
  }, [jobs, statusFilter]);

  const handlePreviewScope = async () => {
    setIsPreviewLoading(true);
    try {
      const res = await mediaService.previewMigrationJob(selectedJobType);
      setPreviewResult(res);
    } catch (err: any) {
      toast.error(err?.response?.data?.error?.message || 'Failed to estimate job scope');
    } finally {
      setIsPreviewLoading(false);
    }
  };

  const handleStartJob = () => {
    startJobMutation.mutate({
      jobType: selectedJobType,
      dryRun,
      batchSize,
      delayMs: 50,
    });
  };

  return (
    <Card className="p-5 border-border/80 space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <HardDriveDownload className="h-4 w-4 text-primary" />
            <h3 className="text-sm font-semibold text-foreground">
              Background Migration Engine
            </h3>
            <Badge variant={activeJobsCount > 0 ? 'default' : 'outline'} className="text-[11px] tabular-nums">
              {activeJobsCount > 0 ? `${activeJobsCount} Running` : 'Worker Idle'}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            Runs in an isolated low-priority worker process with batched checkpoints. Preview scope before queueing mutations.
          </p>
        </div>
      </div>

      {/* Operation Selection Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
        {OPERATION_CARDS.map((op) => {
          const Icon = op.icon;
          const selected = selectedJobType === op.type;
          return (
            <button
              key={op.type}
              type="button"
              onClick={() => {
                setSelectedJobType(op.type);
                setPreviewResult(null);
              }}
              className={`text-left rounded-lg border p-3 transition-colors ${
                selected
                  ? 'border-primary bg-primary/5 ring-1 ring-primary/30'
                  : 'border-border bg-background hover:bg-muted/30'
              }`}
            >
              <div className="flex items-center gap-2 mb-1">
                <Icon className={`h-3.5 w-3.5 ${selected ? 'text-primary' : 'text-muted-foreground'}`} />
                <span className="text-xs font-semibold text-foreground">{op.label}</span>
              </div>
              <p className="text-[11px] text-muted-foreground leading-snug">{op.description}</p>
            </button>
          );
        })}
      </div>

      {/* Launch Configuration Bar */}
      <div className="rounded-lg border bg-muted/20 p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-medium text-muted-foreground">Batch Size:</span>
            <div className="inline-flex rounded-md border bg-background p-0.5">
              {BATCH_PRESETS.map((size) => (
                <button
                  key={size}
                  type="button"
                  onClick={() => setBatchSize(size)}
                  className={`px-2 py-1 rounded text-[11px] font-medium tabular-nums transition-colors ${
                    batchSize === size
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {size}
                </button>
              ))}
            </div>
          </div>

          <label className="flex items-center gap-2 cursor-pointer">
            <FeatureToggleSwitch
              label="Enable Dry-Run simulation"
              checked={dryRun}
              onChange={setDryRun}
            />
            <span className="font-medium text-foreground">Dry-Run Mode</span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {previewResult && (
            <div className="px-3 py-1 rounded-md border bg-background text-xs font-medium tabular-nums text-foreground">
              Scope: {previewResult.estimatedFiles.toLocaleString()} files ({previewResult.estimatedFormatted})
            </div>
          )}

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handlePreviewScope}
            disabled={isPreviewLoading}
            className="h-8 text-xs gap-1.5"
          >
            {isPreviewLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileSearch className="h-3.5 w-3.5" />
            )}
            Preview Scope
          </Button>

          <Button
            type="button"
            size="sm"
            onClick={handleStartJob}
            disabled={startJobMutation.isPending}
            className="h-8 text-xs gap-1.5 font-medium"
          >
            {startJobMutation.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            {dryRun ? 'Simulate Job' : 'Start Migration Job'}
          </Button>
        </div>
      </div>

      {/* Job History Header & Status Filters */}
      <div className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h4 className="text-xs font-semibold text-foreground">Recent Execution Ledger</h4>
          <div className="inline-flex rounded-lg border bg-muted/30 p-0.5 self-start sm:self-auto">
            {(['ALL', 'ACTIVE', 'COMPLETED', 'FAILED'] as JobStatusFilter[]).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                  statusFilter === tab
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {tab === 'ALL'
                  ? 'All'
                  : tab === 'ACTIVE'
                    ? 'Active'
                    : tab === 'COMPLETED'
                      ? 'Completed'
                      : 'With Errors'}
              </button>
            ))}
          </div>
        </div>

        {/* Clean Responsive Table */}
        <div className="rounded-lg border overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-muted/40 border-b text-muted-foreground">
              <tr>
                <th className="text-left font-medium py-2.5 px-3">Operation</th>
                <th className="text-left font-medium py-2.5 px-3">Status</th>
                <th className="text-left font-medium py-2.5 px-3 min-w-[160px]">Progress</th>
                <th className="text-left font-medium py-2.5 px-3">Result Breakdown</th>
                <th className="text-left font-medium py-2.5 px-3">Started</th>
                <th className="text-right font-medium py-2.5 px-3">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {jobsLoading && jobs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-muted-foreground">
                    Loading migration job history...
                  </td>
                </tr>
              ) : filteredJobs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-muted-foreground">
                    No migration jobs match the selected filter.
                  </td>
                </tr>
              ) : (
                filteredJobs.map((job) => {
                  const total = Math.max(0, job.totalFiles || 0);
                  const processed = Math.max(0, job.processedFiles || 0);
                  const pct = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : job.status === 'COMPLETED' ? 100 : 0;
                  const failedList = job.errorSummary?.failedItems ?? [];

                  return (
                    <tr key={job.id} className="hover:bg-muted/20 transition-colors">
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-foreground">
                            {OPERATION_LABELS[job.jobType] || job.jobType}
                          </span>
                          {job.dryRun && (
                            <Badge variant="outline" className="text-[10px] py-0 px-1.5 font-normal">
                              Dry-Run
                            </Badge>
                          )}
                        </div>
                        <div className="text-[10px] font-mono text-muted-foreground mt-0.5 truncate max-w-[180px]">
                          {job.id}
                        </div>
                      </td>

                      <td className="py-2.5 px-3">
                        <Badge variant={statusBadgeVariant(job.status)} className="text-[10px] font-medium">
                          {job.status}
                        </Badge>
                      </td>

                      <td className="py-2.5 px-3">
                        <div className="w-full max-w-[180px] space-y-1">
                          <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                            <div
                              className={`h-full transition-all ${
                                job.status === 'FAILED' ? 'bg-destructive' : 'bg-primary'
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <div className="text-[11px] tabular-nums text-muted-foreground">
                            {processed.toLocaleString()} / {total.toLocaleString()} ({pct}%)
                          </div>
                        </div>
                      </td>

                      <td className="py-2.5 px-3">
                        <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 text-[11px] font-medium">
                            OK {job.succeededFiles}
                          </span>
                          {job.skippedFiles > 0 && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-muted text-muted-foreground text-[11px]">
                              Skip {job.skippedFiles}
                            </span>
                          )}
                          {job.failedFiles > 0 && (
                            <button
                              type="button"
                              onClick={() => setErrorModalJob(job)}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-destructive/10 text-destructive hover:bg-destructive/20 text-[11px] font-medium transition-colors"
                            >
                              <AlertTriangle className="h-3 w-3" />
                              Inspect Errors ({job.failedFiles})
                            </button>
                          )}
                        </div>
                        {job.errorSummary?.message && job.failedFiles === 0 && (
                          <p className="text-[11px] text-destructive mt-1 truncate max-w-[200px]">
                            {job.errorSummary.message}
                          </p>
                        )}
                        {failedList.length > 0 && (
                          <p className="text-[10px] text-muted-foreground mt-0.5 truncate max-w-[220px]">
                            Last: {failedList[0]?.error}
                          </p>
                        )}
                      </td>

                      <td className="py-2.5 px-3 text-muted-foreground tabular-nums whitespace-nowrap">
                        {job.startedAt
                          ? new Date(job.startedAt).toLocaleString()
                          : new Date(job.createdAt).toLocaleString()}
                      </td>

                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {(job.status === 'PENDING' || job.status === 'RUNNING') && (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2 text-[11px] gap-1"
                                disabled={controlJobMutation.isPending}
                                onClick={() => controlJobMutation.mutate({ id: job.id, action: 'PAUSE' })}
                              >
                                <Pause className="h-3 w-3" />
                                Pause
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2 text-[11px] gap-1 text-destructive hover:text-destructive"
                                disabled={controlJobMutation.isPending}
                                onClick={() => controlJobMutation.mutate({ id: job.id, action: 'CANCEL' })}
                              >
                                <XCircle className="h-3 w-3" />
                                Cancel
                              </Button>
                            </>
                          )}

                          {job.status === 'PAUSED' && (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2 text-[11px] gap-1"
                                disabled={controlJobMutation.isPending}
                                onClick={() => controlJobMutation.mutate({ id: job.id, action: 'RETRY' })}
                              >
                                <RotateCcw className="h-3 w-3" />
                                Resume
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2 text-[11px] gap-1 text-destructive hover:text-destructive"
                                disabled={controlJobMutation.isPending}
                                onClick={() => controlJobMutation.mutate({ id: job.id, action: 'CANCEL' })}
                              >
                                <XCircle className="h-3 w-3" />
                                Cancel
                              </Button>
                            </>
                          )}

                          {job.status === 'FAILED' && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 px-2 text-[11px] gap-1"
                              disabled={controlJobMutation.isPending}
                              onClick={() => controlJobMutation.mutate({ id: job.id, action: 'RETRY' })}
                            >
                              <RotateCcw className="h-3 w-3" />
                              Retry
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Dedicated Error Inspector Modal (prevents long inline error tables from breaking row heights) */}
      <Dialog open={Boolean(errorModalJob)} onOpenChange={(open) => !open && setErrorModalJob(null)}>
        <DialogHeader>
          <DialogTitle>
            Failed Asset Diagnostics ({errorModalJob?.failedFiles ?? 0} Errors)
          </DialogTitle>
          <DialogDescription className="text-xs">
            Job ID: <code className="font-mono">{errorModalJob?.id}</code> · Operation:{' '}
            {errorModalJob ? OPERATION_LABELS[errorModalJob.jobType] || errorModalJob.jobType : ''}
          </DialogDescription>
        </DialogHeader>

        {errorModalJob && (
          <div className="space-y-3 py-2">
            {errorModalJob.errorSummary?.message && (
              <div className="rounded-md border border-destructive/30 bg-destructive/5 p-2.5 text-xs text-destructive">
                {errorModalJob.errorSummary.message}
              </div>
            )}

            <div className="max-h-72 overflow-y-auto rounded-lg border divide-y text-xs">
              {(errorModalJob.errorSummary?.failedItems ?? []).length === 0 ? (
                <div className="p-4 text-center text-muted-foreground">
                  No per-file item traces were recorded for this job.
                </div>
              ) : (
                (errorModalJob.errorSummary?.failedItems ?? []).map((item, idx) => (
                  <div key={`${item.id}-${idx}`} className="p-2.5 space-y-1">
                    <div className="font-mono text-[11px] text-foreground break-all">{item.path || item.id}</div>
                    <div className="text-[11px] text-destructive">{item.error}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => setErrorModalJob(null)}>
            Close
          </Button>
        </DialogFooter>
      </Dialog>
    </Card>
  );
}
