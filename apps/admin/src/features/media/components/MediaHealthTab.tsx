import { useEffect, useState } from 'react';
import { Activity, AlertTriangle, Cloud, Edit3, HardDrive, Layers, Lock, Server, ShieldAlert, Zap } from 'lucide-react';
import { Card } from '../../../components/ui/card';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { useAuthStore } from '../../../stores/auth.store';
import { useOffloadHealthQuery } from '../hook/useMediaQuery';
import { useKillSwitchMutation, useUpdateMediaSettingsMutation } from '../hook/useMediaMutation';

export function MediaHealthTab() {
  const { data: health, isLoading } = useOffloadHealthQuery();
  const killSwitchMutation = useKillSwitchMutation();
  const updateSettingsMutation = useUpdateMediaSettingsMutation();
  const isSuperAdmin = useAuthStore((s) => s.user?.role === 'SUPER_ADMIN');

  const [isEditingCap, setIsEditingCap] = useState(false);
  const [capGbInput, setCapGbInput] = useState('5');

  const currentCapGb = Number(
    (
      (health?.mediaStorage?.capBytes ?? health?.settings?.localDiskCapBytes ?? 5 * 1024 ** 3) /
      1024 ** 3
    ).toFixed(2)
  );

  useEffect(() => {
    if (!isEditingCap) {
      setCapGbInput(String(currentCapGb));
    }
  }, [currentCapGb, isEditingCap]);

  if (isLoading || !health) {
    return (
      <div className="py-12 text-center text-xs text-muted-foreground">
        Loading offload health & quota telemetry...
      </div>
    );
  }

  const { disk, mediaStorage, storageBreakdown, settings, cloudinaryUsage, jobs, alerts } = health;
  const mediaPct = Math.min(100, Math.max(0, mediaStorage?.usagePercent ?? 0));
  const vpsPct = Math.min(100, Math.max(0, disk.usagePercent));
  const minSafeCapBytes = mediaStorage?.minSafeCapBytes ?? Math.max(mediaStorage?.usedBytes ?? 0, 100 * 1024 * 1024);
  const minSafeCapGb = Number((minSafeCapBytes / 1024 ** 3).toFixed(2));
  const parsedCapInputGb = Number(capGbInput);
  const parsedCapInputBytes = Number.isFinite(parsedCapInputGb) ? Math.round(parsedCapInputGb * 1024 ** 3) : 0;
  const isCapBelowUsed = Number.isFinite(parsedCapInputGb) && parsedCapInputBytes < (mediaStorage?.usedBytes ?? 0);
  const isCapBelowSafeReserve =
    Number.isFinite(parsedCapInputGb) && parsedCapInputBytes > 0 && parsedCapInputBytes < minSafeCapBytes;
  const isCapInputValid =
    Number.isFinite(parsedCapInputGb) && parsedCapInputBytes >= minSafeCapBytes && parsedCapInputGb <= 10000;

  const cloudQuotaPct =
    cloudinaryUsage.creditsUsagePercent !== null
      ? Math.min(100, Math.max(0, cloudinaryUsage.creditsUsagePercent))
      : null;

  const handleSaveCap = async () => {
    if (!isSuperAdmin || !isCapInputValid) return;
    await updateSettingsMutation.mutateAsync({ localDiskCapGb: Number(parsedCapInputGb.toFixed(2)) });
    setIsEditingCap(false);
  };

  return (
    <div className="space-y-4">
      {/* Live Alert Banner Stack with SuperAdmin Quick Remediation */}
      {alerts.length > 0 && (
        <div className="space-y-2">
          {alerts.map((alert) => {
            const isCapAlert = alert.code.startsWith('MEDIA_CAP_');
            return (
              <div
                key={alert.code}
                className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-2.5 text-xs ${
                  alert.severity === 'critical'
                    ? 'border-destructive/40 bg-destructive/10 text-destructive'
                    : 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                }`}
              >
                <div className="flex items-center gap-2 font-medium">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>{alert.message}</span>
                </div>
                <div className="flex items-center gap-2">
                  {isCapAlert && (
                    <>
                      {isSuperAdmin && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-[11px] bg-background"
                          disabled={updateSettingsMutation.isPending}
                          onClick={() => updateSettingsMutation.mutate({ localDiskCapGb: Number((currentCapGb + 5).toFixed(2)) })}
                        >
                          Extend Cap (+5 GB)
                        </Button>
                      )}
                      {settings.credentialsConfigured && settings.storageMode === 'disk' && (
                        <Button
                          size="sm"
                          className="h-7 text-[11px]"
                          disabled={updateSettingsMutation.isPending}
                          onClick={() => updateSettingsMutation.mutate({ storageMode: 'cloudinary' })}
                        >
                          Switch Uploads to Cloud
                        </Button>
                      )}
                    </>
                  )}
                  <Badge variant="outline" className="text-[10px] font-mono">
                    {alert.code}
                  </Badge>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Health & Quota Panels (4 distinct cards separating Media Cap from VPS OS Disk) */}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        {/* Card 1: Configured Local Media Storage Cap */}
        <Card className="p-4 space-y-3 border-emerald-500/20">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-bold text-foreground">
              <HardDrive className="h-4 w-4 text-emerald-600" />
              <span>Local Media Storage Cap</span>
            </div>
            <Badge
              variant={
                mediaPct >= settings.diskOffloadNewPercent
                  ? 'destructive'
                  : mediaPct >= settings.diskWarnPercent
                  ? 'secondary'
                  : 'outline'
              }
              className="text-[10px] font-mono"
            >
              {mediaPct}% of cap
            </Badge>
          </div>
          <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
            <div
              className={`h-full transition-all ${
                mediaPct >= settings.diskEmergencyMigratePercent
                  ? 'bg-destructive'
                  : mediaPct >= settings.diskWarnPercent
                  ? 'bg-amber-500'
                  : 'bg-emerald-500'
              }`}
              style={{ width: `${mediaPct}%` }}
            />
          </div>
          <div className="grid grid-cols-2 text-[11px] text-muted-foreground gap-1">
            <span>Media Used: <strong className="text-foreground">{mediaStorage?.formattedUsed || '0 B'}</strong></span>
            <span className="text-right">Cap: <strong className="text-foreground">{mediaStorage?.formattedCap || `${currentCapGb} GB`}</strong></span>
            <span>Local Assets: <strong className="text-foreground">{mediaStorage?.localAssetCount?.toLocaleString() ?? 0}</strong></span>
            <span className="text-right">Remaining: <strong className="text-foreground">{mediaStorage?.formattedFree || '-'}</strong></span>
            <span>
              {mediaStorage?.reservePercent ?? 35}% Traffic Reserve:{' '}
              <strong className="text-amber-600">{mediaStorage?.reserveFormatted || '0 B'}</strong>
            </span>
            <span className="text-right">
              Min Safe Cap: <strong className="text-foreground">{mediaStorage?.minSafeCapFormatted || '-'}</strong>
            </span>
          </div>

          <div className="pt-2 border-t space-y-2">
            {!isSuperAdmin ? (
              <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                <Lock className="h-3 w-3 shrink-0" />
                <span>Only SuperAdmin can resize the VPS media cap.</span>
              </div>
            ) : !isEditingCap ? (
              <div className="flex items-center justify-between gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setCapGbInput(String(currentCapGb));
                    setIsEditingCap(true);
                  }}
                  className="h-7 text-[11px] gap-1 cursor-pointer"
                >
                  <Edit3 className="h-3 w-3" />
                  <span>Modify Cap</span>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={updateSettingsMutation.isPending}
                  onClick={() => updateSettingsMutation.mutate({ localDiskCapGb: Number((currentCapGb + 5).toFixed(2)) })}
                  className="h-7 text-[11px] text-emerald-600 cursor-pointer"
                >
                  +5 GB
                </Button>
              </div>
            ) : (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5">
                  <Input
                    type="number"
                    step={0.1}
                    min={minSafeCapGb}
                    max={10000}
                    value={capGbInput}
                    onChange={(e) => setCapGbInput(e.target.value)}
                    className="h-7 text-xs font-mono"
                    aria-label="Local Media Cap GB"
                  />
                  <Button
                    size="sm"
                    disabled={!isCapInputValid || updateSettingsMutation.isPending}
                    onClick={handleSaveCap}
                    className="h-7 text-[11px] px-2.5 cursor-pointer"
                  >
                    {updateSettingsMutation.isPending ? 'Saving...' : 'Save'}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setIsEditingCap(false)}
                    className="h-7 text-[11px] px-2 cursor-pointer"
                  >
                    Cancel
                  </Button>
                </div>
                {isCapBelowSafeReserve ? (
                  <p className="text-[10px] text-destructive leading-tight">
                    {isCapBelowUsed
                      ? `Cannot set below ${mediaStorage?.formattedUsed} used.`
                      : `Safety guard: ${mediaStorage?.reservePercent ?? 35}% of remaining space (${mediaStorage?.reserveFormatted}) is reserved for live traffic. Minimum safe cap is ${minSafeCapGb} GB.`}
                  </p>
                ) : (
                  <p className="text-[10px] text-muted-foreground leading-tight">
                    Min safe cap: {minSafeCapGb} GB (includes {mediaStorage?.reservePercent ?? 35}% reserve on remaining headroom).
                  </p>
                )}
              </div>
            )}
          </div>
        </Card>

        {/* Card 2: Overall VPS Host Disk */}
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-bold text-foreground">
              <Server className="h-4 w-4 text-slate-500" />
              <span>VPS Overall Filesystem</span>
            </div>
            <Badge variant="outline" className="text-[10px] font-mono">
              {vpsPct}% OS+Code
            </Badge>
          </div>
          <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
            <div
              className="h-full bg-slate-500 transition-all"
              style={{ width: `${vpsPct}%` }}
            />
          </div>
          <div className="grid grid-cols-2 text-[11px] text-muted-foreground gap-1">
            <span>Host Used: <strong className="text-foreground">{disk.formattedUsed}</strong></span>
            <span className="text-right">Total: {disk.formattedTotal}</span>
            <span className="truncate col-span-1">Mount: <code className="text-[10px]">{disk.rootDir}</code></span>
            <span className="text-right">Free: {disk.formattedFree}</span>
          </div>
        </Card>

        {/* Card 3: Cloudinary Health & Quota */}
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-bold text-foreground">
              <Cloud className="h-4 w-4 text-sky-600" />
              <span>Cloudinary Quota & Status</span>
            </div>
            <Badge
              variant={!settings.cloudinaryHealthy ? 'destructive' : cloudinaryUsage.reachable ? 'default' : 'outline'}
              className="text-[10px]"
            >
              {!settings.credentialsConfigured
                ? 'Not Configured'
                : !settings.cloudinaryHealthy
                ? 'Circuit Open (Down)'
                : cloudinaryUsage.reachable
                ? 'Healthy'
                : 'Unreachable'}
            </Badge>
          </div>
          {cloudQuotaPct !== null ? (
            <>
              <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                <div
                  className={`h-full transition-all ${
                    cloudinaryUsage.quotaAlertNearLimit ? 'bg-amber-500' : 'bg-sky-500'
                  }`}
                  style={{ width: `${cloudQuotaPct}%` }}
                />
              </div>
              <div className="grid grid-cols-2 text-[11px] text-muted-foreground">
                <span>
                  Credits: <strong className="text-foreground">{cloudinaryUsage.creditsUsed ?? 0}</strong> / {cloudinaryUsage.creditsLimit ?? '-'}
                </span>
                <span className="text-right">{cloudQuotaPct}% quota</span>
              </div>
            </>
          ) : (
            <div className="text-[11px] text-muted-foreground py-2">
              {settings.credentialsConfigured
                ? cloudinaryUsage.error || 'Quota metrics will populate once Cloudinary responds.'
                : 'Save Cloudinary credentials in Storage & Offload to enable quota tracking.'}
            </div>
          )}
        </Card>

        {/* Card 4: Canary & Circuit Kill Switch */}
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-bold text-foreground">
              <Zap className="h-4 w-4 text-amber-500" />
              <span>Serving & Emergency Control</span>
            </div>
            <Badge variant="outline" className="text-[10px] font-mono">
              {settings.servingMode} ({settings.canaryPercent}%)
            </Badge>
          </div>
          <div className="text-[11px] text-muted-foreground space-y-1">
            <div>
              Write Mode: <strong className="text-foreground">{settings.storageMode}</strong>
              {settings.hysteresisCloudActive && <span className="ml-1 text-amber-600">(hysteresis cloud)</span>}
            </div>
            <div>
              Team-Only: <strong className="text-foreground">{settings.teamOnlyServing ? 'ON' : 'OFF'}</strong>
              {' · '}Jobs: <strong className="text-foreground">{jobs.activeCount}</strong>/{' '}
              <strong className={jobs.failedCount > 0 ? 'text-destructive' : ''}>{jobs.failedCount} fail</strong>
            </div>
          </div>
          <Button
            size="sm"
            variant="destructive"
            className="w-full h-8 text-xs font-semibold gap-1.5"
            disabled={killSwitchMutation.isPending || (settings.servingMode === 'disk' && settings.canaryPercent === 0)}
            onClick={() => killSwitchMutation.mutate('Triggered from Overview & Health panel')}
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            <span>{killSwitchMutation.isPending ? 'Forcing Disk...' : 'Emergency Kill Switch'}</span>
          </Button>
        </Card>
      </div>

      {/* Bandwidth Telemetry: Local Disk Egress vs Cloudinary Egress */}
      <div className="grid gap-4 md:grid-cols-2">
        <Card className="p-4 flex items-center justify-between border-emerald-500/20">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-bold text-foreground">
              <HardDrive className="h-4 w-4 text-emerald-600" />
              <span>Local Disk Media Bandwidth Used</span>
            </div>
            <div className="text-2xl font-extrabold text-emerald-600">
              {mediaStorage?.bandwidthFormatted || '0 B'}
            </div>
            <div className="text-[11px] text-muted-foreground">
              {(mediaStorage?.bandwidthRequests ?? 0).toLocaleString()} served requests · zero DB overhead tracking
            </div>
          </div>
          <Badge variant="outline" className="text-[10px] font-mono">
            {(mediaStorage?.nginxEdgeBandwidthBytes ?? 0) > 0 ? 'Nginx + Fastify' : 'Local Edge'}
          </Badge>
        </Card>

        <Card className="p-4 flex items-center justify-between border-sky-500/20">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-bold text-foreground">
              <Cloud className="h-4 w-4 text-sky-600" />
              <span>Cloudinary Bandwidth Used</span>
            </div>
            <div className="text-2xl font-extrabold text-sky-600">
              {cloudinaryUsage.bandwidthFormatted || (cloudinaryUsage.reachable ? '0 B' : 'Not Connected')}
            </div>
            <div className="text-[11px] text-muted-foreground">
              Cloud Storage: <strong className="text-foreground">{cloudinaryUsage.storageFormatted || '-'}</strong>
              {cloudinaryUsage.creditsLimit !== null && (
                <> · Credits: {cloudinaryUsage.creditsUsed ?? 0} / {cloudinaryUsage.creditsLimit}</>
              )}
            </div>
          </div>
          <Activity className="h-5 w-5 text-sky-500/70" />
        </Card>
      </div>

      {/* Placement Breakdown: Disk / Both / Cloud-Only */}
      <div className="grid gap-4 md:grid-cols-3">
        {([
          { key: 'disk', label: 'Disk Only', accent: 'text-emerald-600' },
          { key: 'both', label: 'Mirrored (Disk + Cloudinary)', accent: 'text-indigo-600' },
          { key: 'cloudinary', label: 'Cloudinary Only (Local Purged)', accent: 'text-sky-600' },
        ] as const).map((tier) => {
          const item = storageBreakdown[tier.key];
          return (
            <Card key={tier.key} className="p-4 flex items-center justify-between">
              <div>
                <div className="text-xs font-medium text-muted-foreground">{tier.label}</div>
                <div className={`text-xl font-bold mt-0.5 ${tier.accent}`}>{item.count.toLocaleString()}</div>
                <div className="text-[11px] text-muted-foreground">{item.formatted}</div>
              </div>
              <Layers className={`h-5 w-5 opacity-60 ${tier.accent}`} />
            </Card>
          );
        })}
      </div>
    </div>
  );
}
