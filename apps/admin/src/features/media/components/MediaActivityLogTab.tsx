import { useState } from 'react';
import { History, RefreshCw } from 'lucide-react';
import { Card } from '../../../components/ui/card';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { useMediaAuditLogsQuery } from '../hook/useMediaQuery';

export function MediaActivityLogTab() {
  const [page, setPage] = useState(1);
  const { data, isLoading, isFetching, refetch } = useMediaAuditLogsQuery(page);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
            <History className="h-4 w-4 text-primary" />
            <span>Media Settings & Offload Activity Log</span>
          </h3>
          <p className="text-xs text-muted-foreground">
            Immutable audit log of credential updates, canary rollouts, kill switches, webhooks, and migration jobs (secrets stripped).
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={() => refetch()} disabled={isFetching} className="h-8 text-xs gap-1.5">
          <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </Button>
      </div>

      <Card className="overflow-hidden">
        {isLoading ? (
          <div className="p-10 text-center text-xs text-muted-foreground">Loading activity log...</div>
        ) : !data || data.items.length === 0 ? (
          <div className="p-10 text-center text-xs text-muted-foreground">No media activity recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-muted/50 border-b text-muted-foreground font-semibold">
                <tr>
                  <th className="p-3">Time</th>
                  <th className="p-3">Action</th>
                  <th className="p-3">Target</th>
                  <th className="p-3">Actor / IP</th>
                  <th className="p-3">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {data.items.map((log) => (
                  <tr key={log.id} className="hover:bg-muted/20">
                    <td className="p-3 whitespace-nowrap text-muted-foreground">
                      {new Date(log.createdAt).toLocaleString()}
                    </td>
                    <td className="p-3">
                      <Badge variant="outline" className="text-[10px] font-mono">
                        {log.action}
                      </Badge>
                    </td>
                    <td className="p-3 font-mono text-[11px]">
                      {log.targetType}
                      {log.targetId ? `:${log.targetId}` : ''}
                    </td>
                    <td className="p-3 text-[11px] text-muted-foreground">
                      <div>{log.actorUserId || 'system'}</div>
                      <div className="font-mono text-[10px]">{log.ipAddress || '-'}</div>
                    </td>
                    <td className="p-3 font-mono text-[11px] max-w-md truncate text-muted-foreground">
                      {log.details ? JSON.stringify(log.details) : '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {data?.pagination && data.pagination.totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>Page {data.pagination.page} of {data.pagination.totalPages}</span>
          <div className="space-x-2">
            <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
            <Button size="sm" variant="outline" disabled={page >= data.pagination.totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
          </div>
        </div>
      )}
    </div>
  );
}
