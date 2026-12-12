import { useQuery } from '@tanstack/react-query';
import {
  mediaService,
  GetMediaParams,
  GetMediaResponse,
  MediaOverviewResponse,
  MediaItem,
  FileSystemBrowseParams,
} from '../service/media.service';

export const MEDIA_QUERY_KEYS = {
  all: ['admin-media'] as const,
  overview: ['admin-media', 'overview'] as const,
  diskAudit: ['admin-media', 'disk-audit'] as const,
  list: (params: GetMediaParams) => [
    'admin-media',
    'list',
    params.page ?? 1,
    params.limit ?? 20,
    params.status ?? 'ALL',
    params.storage ?? 'ALL',
    params.scope ?? 'ALL',
    params.search ?? '',
    params.sortBy ?? 'createdAt',
    params.sortOrder ?? 'desc',
  ] as const,
  detail: (id: string) => ['admin-media', 'detail', id] as const,
  offloadHealth: ['admin-media', 'offload-health'] as const,
  settings: ['admin-media', 'settings'] as const,
  credentials: ['admin-media', 'credentials'] as const,
  jobs: (page: number) => ['admin-media', 'jobs', page] as const,
  folders: (params: FileSystemBrowseParams = {}) => ['admin-media', 'folders', params] as const,
  folderAssets: (folder: string, page: number) => ['admin-media', 'folder-assets', folder, page] as const,
  auditLogs: (page: number) => ['admin-media', 'audit-logs', page] as const,
};

export function useMediaOverviewQuery() {
  return useQuery<MediaOverviewResponse>({
    queryKey: MEDIA_QUERY_KEYS.overview,
    queryFn: () => mediaService.getOverview(),
    staleTime: 30000,
    refetchOnWindowFocus: false,
  });
}

export function useMediaListQuery(params: GetMediaParams) {
  return useQuery<GetMediaResponse>({
    queryKey: MEDIA_QUERY_KEYS.list(params),
    queryFn: () => mediaService.getMediaList(params),
    staleTime: 5000,
    refetchOnWindowFocus: false,
    refetchInterval: (query) => {
      const hasProcessing = query.state.data?.items?.some((item) => item.status === 'PROCESSING');
      return hasProcessing ? 1500 : false;
    },
  });
}

export function useMediaDetailQuery(id: string | null) {
  return useQuery<MediaItem>({
    queryKey: MEDIA_QUERY_KEYS.detail(id || ''),
    queryFn: () => mediaService.getMediaDetail(id!),
    enabled: Boolean(id),
    staleTime: 2000,
    refetchInterval: (query) => {
      const item = query.state.data;
      return item?.status === 'PROCESSING' ? 1500 : false;
    },
  });
}

export function useDiskAuditQuery() {
  return useQuery({
    queryKey: MEDIA_QUERY_KEYS.diskAudit,
    queryFn: () => mediaService.getDiskAudit(),
    staleTime: 10000,
    refetchOnWindowFocus: false,
  });
}

export function useOffloadHealthQuery() {
  return useQuery({
    queryKey: MEDIA_QUERY_KEYS.offloadHealth,
    queryFn: () => mediaService.getOffloadHealth(),
    staleTime: 15000,
    refetchOnWindowFocus: false,
  });
}

export function useMediaSettingsQuery() {
  return useQuery({
    queryKey: MEDIA_QUERY_KEYS.settings,
    queryFn: () => mediaService.getSettings(),
    staleTime: 15000,
    refetchOnWindowFocus: false,
  });
}

export function useMediaCredentialsQuery() {
  return useQuery({
    queryKey: MEDIA_QUERY_KEYS.credentials,
    queryFn: () => mediaService.getCredentials(),
    staleTime: 15000,
    refetchOnWindowFocus: false,
  });
}

export function useMigrationJobsQuery(page = 1) {
  return useQuery({
    queryKey: MEDIA_QUERY_KEYS.jobs(page),
    queryFn: () => mediaService.listMigrationJobs(page, 15),
    staleTime: 4000,
    refetchInterval: (query) => {
      const hasRunning = query.state.data?.items?.some(
        (j) => j.status === 'PENDING' || j.status === 'RUNNING'
      );
      return hasRunning ? 2500 : false;
    },
  });
}

export function useMediaFoldersQuery(params: FileSystemBrowseParams = {}) {
  return useQuery({
    queryKey: MEDIA_QUERY_KEYS.folders(params),
    queryFn: () => mediaService.getFolders(params),
    staleTime: 15000,
    refetchOnWindowFocus: false,
  });
}

export function useMediaFolderAssetsQuery(folder: string | null, page = 1) {
  return useQuery({
    queryKey: MEDIA_QUERY_KEYS.folderAssets(folder || '', page),
    queryFn: () => mediaService.getFolderAssets(folder!, page, 24),
    enabled: Boolean(folder),
    staleTime: 15000,
    refetchOnWindowFocus: false,
  });
}

export function useMediaAuditLogsQuery(page = 1) {
  return useQuery({
    queryKey: MEDIA_QUERY_KEYS.auditLogs(page),
    queryFn: () => mediaService.getOffloadAuditLogs(page, 30),
    staleTime: 15000,
    refetchOnWindowFocus: false,
  });
}

