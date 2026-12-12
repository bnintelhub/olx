import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  mediaService,
  MediaMigrationJobType,
  MediaOffloadSettings,
  UpdateMediaMetadataPayload,
} from '../service/media.service';
import { MEDIA_QUERY_KEYS } from './useMediaQuery';

function getApiErrorMessage(err: any, fallback: string): string {
  return err?.response?.data?.error?.message || err?.response?.data?.message || err?.message || fallback;
}

export function useDeleteMediaMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => mediaService.deleteMedia(id),
    onSuccess: (data) => {
      toast.success(
        data?.freedFormatted
          ? `Media deleted & reclaimed ${data.freedFormatted} of storage.`
          : 'Media deleted and storage reclaimed successfully.'
      );
      queryClient.invalidateQueries({ queryKey: MEDIA_QUERY_KEYS.all });
    },
    onError: (err: any) => {
      const msg = err.response?.data?.message || err.message || 'Failed to delete media';
      toast.error(msg);
    },
  });
}

export function useUpdateMediaMetadataMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: UpdateMediaMetadataPayload }) =>
      mediaService.updateMediaMetadata(id, payload),
    onSuccess: () => {
      toast.success('Media metadata updated successfully.');
      queryClient.invalidateQueries({ queryKey: MEDIA_QUERY_KEYS.all });
    },
    onError: (err: any) => {
      const msg = err.response?.data?.message || err.message || 'Failed to update media metadata';
      toast.error(msg);
    },
  });
}

export function useReplaceMediaFileMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, file }: { id: string; file: File }) =>
      mediaService.replaceMediaFile(id, file),
    onSuccess: () => {
      toast.success('Old file purged and new replacement image uploaded for processing.');
      queryClient.invalidateQueries({ queryKey: MEDIA_QUERY_KEYS.all });
    },
    onError: (err: any) => {
      const msg = err.response?.data?.message || err.message || 'Failed to replace image file';
      toast.error(msg);
    },
  });
}

export function useCleanupOrphansMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (hours?: number) => mediaService.cleanupOrphans(hours),
    onSuccess: (data) => {
      toast.success(
        `Orphan cleanup completed: ${data.deletedCount} files deleted, ${data.freedFormatted} reclaimed.`
      );
      queryClient.invalidateQueries({ queryKey: MEDIA_QUERY_KEYS.all });
    },
    onError: (err: any) => {
      const msg = err.response?.data?.message || err.message || 'Orphan cleanup failed';
      toast.error(msg);
    },
  });
}

export function useSyncBannerMediaMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => mediaService.syncBannerMedia(),
    onSuccess: (data) => {
      toast.success(data?.message || 'Banner images synchronized from disk.');
      queryClient.invalidateQueries({ queryKey: MEDIA_QUERY_KEYS.all });
    },
    onError: (err: any) => {
      const msg = err.response?.data?.message || err.message || 'Failed to sync banner images';
      toast.error(msg);
    },
  });
}

export function useCleanupDiskOrphansMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => mediaService.cleanupDiskOrphans(),
    onSuccess: (data) => {
      toast.success(
        `Disk cleanup completed: ${data?.deletedCount || 0} junk files deleted, ${data?.freedFormatted || '0 Bytes'} reclaimed.`
      );
      queryClient.invalidateQueries({ queryKey: MEDIA_QUERY_KEYS.all });
    },
    onError: (err: any) => {
      const msg = err.response?.data?.message || err.message || 'Disk cleanup failed';
      toast.error(msg);
    },
  });
}

export function useUpdateMediaSettingsMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Partial<MediaOffloadSettings>) => mediaService.updateSettings(payload),
    onSuccess: () => {
      toast.success('Media settings saved.');
      queryClient.invalidateQueries({ queryKey: MEDIA_QUERY_KEYS.all });
    },
    onError: (err: any) =>
      toast.error(err.response?.data?.error?.message || err.response?.data?.message || err.message || 'Failed to save media settings'),
  });
}

export function useSaveCredentialsMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: { cloudName: string; apiKey: string; apiSecret: string }) =>
      mediaService.saveCredentials(payload),
    onSuccess: () => {
      toast.success('Cloudinary credentials encrypted & stored.');
      queryClient.invalidateQueries({ queryKey: MEDIA_QUERY_KEYS.all });
    },
    onError: (err: any) => toast.error(getApiErrorMessage(err, 'Failed to save credentials')),
  });
}

export function useTestCredentialsMutation() {
  return useMutation({
    mutationFn: (payload?: { cloudName?: string; apiKey?: string; apiSecret?: string }) =>
      mediaService.testCredentials(payload),
    onSuccess: (res) => {
      if (res.ok) toast.success(`Connection OK (${res.latencyMs}ms): ${res.message}`);
      else toast.error(res.message);
    },
    onError: (err: any) => toast.error(getApiErrorMessage(err, 'Connection test failed')),
  });
}

export function useRotateCredentialsMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload?: { cloudName?: string; apiKey?: string; apiSecret?: string }) =>
      mediaService.rotateCredentials(payload),
    onSuccess: () => {
      toast.success('Credentials rotated successfully.');
      queryClient.invalidateQueries({ queryKey: MEDIA_QUERY_KEYS.all });
    },
    onError: (err: any) => toast.error(getApiErrorMessage(err, 'Failed to rotate credentials')),
  });
}

export function useStartMigrationJobMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: { jobType: MediaMigrationJobType; dryRun?: boolean; batchSize?: number; delayMs?: number }) =>
      mediaService.startMigrationJob(payload),
    onSuccess: (job) => {
      toast.success(`Job ${job.jobType} queued (${job.totalFiles} files).`);
      queryClient.invalidateQueries({ queryKey: MEDIA_QUERY_KEYS.all });
    },
    onError: (err: any) => toast.error(getApiErrorMessage(err, 'Failed to start job')),
  });
}

export function useControlMigrationJobMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'PAUSE' | 'CANCEL' | 'RETRY' }) =>
      mediaService.controlMigrationJob(id, action),
    onSuccess: (_d, vars) => {
      toast.success(`Job ${vars.action.toLowerCase()} signal sent.`);
      queryClient.invalidateQueries({ queryKey: MEDIA_QUERY_KEYS.all });
    },
    onError: (err: any) => toast.error(getApiErrorMessage(err, 'Failed to control job')),
  });
}

export function useMoveFolderMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: { fromPath: string; toPath: string }) => mediaService.moveFolderOrFile(payload),
    onSuccess: (res) => {
      toast.success(`Moved ${res.movedCount} asset(s) cleanly across configured storages.`);
      queryClient.invalidateQueries({ queryKey: MEDIA_QUERY_KEYS.all });
    },
    onError: (err: any) => toast.error(getApiErrorMessage(err, 'Move failed')),
  });
}

export function useBulkAssetActionMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: { ids: string[]; action: 'copy-to-cloud' | 'restore-to-disk' | 'delete' }) =>
      mediaService.bulkAssetAction(payload),
    onSuccess: (res) => {
      toast.success(`Bulk ${res.action}: ${res.succeeded}/${res.requested} succeeded.`);
      queryClient.invalidateQueries({ queryKey: MEDIA_QUERY_KEYS.all });
    },
    onError: (err: any) => toast.error(getApiErrorMessage(err, 'Bulk action failed')),
  });
}

export function useSyncCanaryMutation() {
  return useMutation({
    mutationFn: () => mediaService.syncCanaryConfig(),
    onSuccess: (res: any) => {
      toast.success(`Nginx media maps synced (${res?.offloadedCount ?? 0} offloaded entries).`);
    },
    onError: (err: any) => toast.error(getApiErrorMessage(err, 'Sync failed')),
  });
}

export function useKillSwitchMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (reason?: string) => mediaService.triggerKillSwitch(reason),
    onSuccess: () => {
      toast.warning('EMERGENCY KILL SWITCH ACTIVATED: All serving forced to Local Disk.');
      queryClient.invalidateQueries({ queryKey: MEDIA_QUERY_KEYS.all });
    },
    onError: (err: any) => toast.error(getApiErrorMessage(err, 'Kill switch failed')),
  });
}

export function usePreviewTransformationMutation() {
  return useMutation({
    mutationFn: mediaService.previewTransformations,
    onError: (err: any) => toast.error(getApiErrorMessage(err, 'Failed to render transformation preview')),
  });
}

