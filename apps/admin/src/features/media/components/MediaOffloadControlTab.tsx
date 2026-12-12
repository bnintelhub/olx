import { useEffect, useState } from 'react';
import { useAuthStore } from '../../../stores/auth.store';
import { Card } from '../../../components/ui/card';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';
import {
  CheckCircle2,
  Cloud,
  KeyRound,
  Lock,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Sliders,
  StopCircle,
  Unlock,
} from 'lucide-react';
import { MediaServingMode, MediaStorageMode } from '../service/media.service';
import {
  useMediaCredentialsQuery,
  useMediaSettingsQuery,
  useOffloadHealthQuery,
} from '../hook/useMediaQuery';
import {
  useKillSwitchMutation,
  useRotateCredentialsMutation,
  useSaveCredentialsMutation,
  useSyncCanaryMutation,
  useTestCredentialsMutation,
  useUpdateMediaSettingsMutation,
} from '../hook/useMediaMutation';
import { FeatureToggleSwitch } from './FeatureToggleSwitch';
import { MigrationEnginePanel } from './MigrationEnginePanel';

export function MediaOffloadControlTab() {
  const isSuperAdmin = useAuthStore((s) => s.user?.role === 'SUPER_ADMIN');
  const { data: settings } = useMediaSettingsQuery();
  const { data: health } = useOffloadHealthQuery();
  const { data: creds } = useMediaCredentialsQuery();

  const saveCredsMutation = useSaveCredentialsMutation();
  const testCredsMutation = useTestCredentialsMutation();
  const rotateCredsMutation = useRotateCredentialsMutation();
  const updateSettingsMutation = useUpdateMediaSettingsMutation();
  const syncCanaryMutation = useSyncCanaryMutation();
  const killSwitchMutation = useKillSwitchMutation();

  // Vault edit guard
  const [isVaultUnlocked, setIsVaultUnlocked] = useState(false);
  const [showUnlockDialog, setShowUnlockDialog] = useState(false);
  const [unlockConfirmText, setUnlockConfirmText] = useState('');

  // Cloudinary credential inputs (write-only)
  const [cloudName, setCloudName] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');

  // Storage, serving, website proxy & rollout
  const [storageMode, setStorageMode] = useState<MediaStorageMode>('disk');
  const [servingMode, setServingMode] = useState<MediaServingMode>('disk');
  const [canaryPercent, setCanaryPercent] = useState(0);
  const [teamOnlyServing, setTeamOnlyServing] = useState(false);
  const [proxyThroughWebsite, setProxyThroughWebsite] = useState(true);
  const [cloudinaryAccessType, setCloudinaryAccessType] = useState<'upload' | 'authenticated'>('authenticated');
  const [teamIpsText, setTeamIpsText] = useState('');

  // Capacity & thresholds
  const [autoThresholdsEnabled, setAutoThresholdsEnabled] = useState(false);
  const [localDiskCapGb, setLocalDiskCapGb] = useState(5);
  const [warnPct, setWarnPct] = useState(80);
  const [offloadNewPct, setOffloadNewPct] = useState(90);
  const [resumePct, setResumePct] = useState(70);
  const [emergencyPct, setEmergencyPct] = useState(95);
  const [graceDays, setGraceDays] = useState(7);

  useEffect(() => {
    if (!settings) return;
    setStorageMode(settings.storageMode);
    setServingMode(settings.servingMode);
    setCanaryPercent(settings.canaryPercent);
    setTeamOnlyServing(settings.teamOnlyServing);
    setProxyThroughWebsite(settings.proxyThroughWebsite ?? true);
    setCloudinaryAccessType(settings.cloudinaryAccessType ?? 'authenticated');
    setTeamIpsText((settings.teamIpAllowlist || []).join(', '));
    setAutoThresholdsEnabled(settings.autoThresholdsEnabled);
    setLocalDiskCapGb(Number(((settings.localDiskCapBytes || 5 * 1024 ** 3) / 1024 ** 3).toFixed(2)));
    setWarnPct(settings.diskWarnPercent);
    setOffloadNewPct(settings.diskOffloadNewPercent);
    setResumePct(settings.diskResumePercent);
    setEmergencyPct(settings.diskEmergencyMigratePercent);
    setGraceDays(settings.localDeleteGraceDays);
  }, [settings]);

  useEffect(() => {
    if (creds?.cloudName && !cloudName) {
      setCloudName(creds.cloudName);
    }
  }, [creds?.cloudName]);

  const handleSaveCredentials = async () => {
    if (!cloudName.trim() || !apiKey.trim() || !apiSecret.trim()) return;
    await saveCredsMutation.mutateAsync({
      cloudName: cloudName.trim(),
      apiKey: apiKey.trim(),
      apiSecret: apiSecret.trim(),
    });
    setApiKey('');
    setApiSecret('');
    setIsVaultUnlocked(false);
  };

  const handleTestConnection = () => {
    if (apiKey.trim() && apiSecret.trim() && cloudName.trim()) {
      testCredsMutation.mutate({
        cloudName: cloudName.trim(),
        apiKey: apiKey.trim(),
        apiSecret: apiSecret.trim(),
      });
    } else {
      testCredsMutation.mutate(undefined);
    }
  };

  const handleRotate = async () => {
    if (apiKey.trim() && apiSecret.trim()) {
      await rotateCredsMutation.mutateAsync({ cloudName: cloudName || undefined, apiKey, apiSecret });
      setApiKey('');
      setApiSecret('');
      setIsVaultUnlocked(false);
    } else {
      await rotateCredsMutation.mutateAsync(undefined);
    }
  };

  const handleSaveSettings = () => {
    const teamIpAllowlist = teamIpsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const currentSavedCapGb = Number(((settings?.localDiskCapBytes ?? 5 * 1024 ** 3) / 1024 ** 3).toFixed(2));
    const capChanged = Math.abs(Number(localDiskCapGb) - currentSavedCapGb) >= 0.01;

    updateSettingsMutation.mutate({
      storageMode,
      servingMode,
      canaryPercent,
      teamOnlyServing,
      proxyThroughWebsite,
      cloudinaryAccessType,
      teamIpAllowlist,
      autoThresholdsEnabled,
      ...(isSuperAdmin && capChanged ? { localDiskCapGb: Number(localDiskCapGb) } : {}),
      diskWarnPercent: warnPct,
      diskOffloadNewPercent: offloadNewPct,
      diskResumePercent: resumePct,
      diskEmergencyMigratePercent: emergencyPct,
      localDeleteGraceDays: graceDays,
    });
  };

  const isVaultLocked = Boolean(creds?.credentialsConfigured) && !isVaultUnlocked;

  return (
    <div className="space-y-5">
      {/* 1. Website Proxy Origin Lock & Cloud Delivery Security */}
      <Card className="p-5 border-border/80 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-primary" />
              <h3 className="text-sm font-semibold text-foreground">
                First-Party Origin Proxy & Access Protection
              </h3>
              <Badge variant={proxyThroughWebsite ? 'default' : 'outline'} className="text-[11px]">
                {proxyThroughWebsite ? 'Website URLs Only' : 'Direct CDN Allowed'}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              Keeps every image under <code className="font-mono">/media/...</code> so browsers never connect to or expose raw Cloudinary URLs. Nginx caches signed responses on disk.
            </p>
          </div>

          <Button
            size="sm"
            onClick={handleSaveSettings}
            disabled={updateSettingsMutation.isPending}
            className="h-8 text-xs gap-1.5 font-medium shrink-0"
          >
            {updateSettingsMutation.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            Save Delivery Config
          </Button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t text-xs">
          <div className="rounded-lg border p-3.5 flex items-center justify-between gap-4 bg-muted/20">
            <div className="space-y-1">
              <div className="font-semibold text-foreground">Proxy All Cloud Media Through Website</div>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                Streams signed Cloudinary bytes server-side through Fastify and caches at Nginx edge instead of returning HTTP 302 redirects.
              </p>
            </div>
            <FeatureToggleSwitch
              label="Proxy all cloud media through website"
              checked={proxyThroughWebsite}
              onChange={setProxyThroughWebsite}
            />
          </div>

          <div className="rounded-lg border p-3.5 flex flex-col justify-between gap-2 bg-muted/20">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-foreground">Cloudinary Resource Delivery Type</span>
              <span className="text-[11px] font-mono text-muted-foreground">{cloudinaryAccessType}</span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setCloudinaryAccessType('authenticated')}
                className={`p-2 rounded-md border text-left transition-colors ${
                  cloudinaryAccessType === 'authenticated'
                    ? 'border-primary bg-primary/10 text-foreground'
                    : 'border-border bg-background text-muted-foreground'
                }`}
              >
                <div className="font-semibold">Authenticated (Signed)</div>
                <div className="text-[10px] text-muted-foreground">Blocks anonymous remote fetches</div>
              </button>
              <button
                type="button"
                onClick={() => setCloudinaryAccessType('upload')}
                className={`p-2 rounded-md border text-left transition-colors ${
                  cloudinaryAccessType === 'upload'
                    ? 'border-primary bg-primary/10 text-foreground'
                    : 'border-border bg-background text-muted-foreground'
                }`}
              >
                <div className="font-semibold">Standard Upload</div>
                <div className="text-[10px] text-muted-foreground">Public CDN access type</div>
              </button>
            </div>
          </div>
        </div>
      </Card>

      {/* 2. Storage Mode + Serving / Canary + Auto Thresholds */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        <Card className="p-5 border-border/80 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Cloud className="h-4 w-4 text-primary" />
              <h3 className="text-sm font-semibold text-foreground">Storage Mode & Canary Rollout</h3>
            </div>
            <Button
              size="sm"
              variant="destructive"
              onClick={() => killSwitchMutation.mutate('Admin emergency rollback triggered')}
              disabled={killSwitchMutation.isPending}
              className="h-7 text-[11px] gap-1.5 font-semibold"
            >
              <StopCircle className="h-3.5 w-3.5" />
              Kill Switch (* Disk)
            </Button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <label className="block font-medium text-muted-foreground mb-1">Write Storage Mode</label>
              <select
                value={storageMode}
                onChange={(e) => setStorageMode(e.target.value as MediaStorageMode)}
                className="w-full h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
              >
                <option value="disk">disk (Local Storage Only)</option>
                <option value="both">both (Mirror Disk + Cloudinary)</option>
                <option value="cloudinary">cloudinary (Cloud Primary)</option>
              </select>
            </div>

            <div>
              <label className="block font-medium text-muted-foreground mb-1">Read Serving Mode</label>
              <select
                value={servingMode}
                onChange={(e) => setServingMode(e.target.value as MediaServingMode)}
                className="w-full h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
              >
                <option value="disk">disk (Serve from Local)</option>
                <option value="auto">auto (Smart Canary / Fallback)</option>
                <option value="cloudinary">cloudinary (Serve from Cloud)</option>
              </select>
            </div>
          </div>

          <div className="space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-medium text-muted-foreground">Public Canary Bucket (%)</span>
              <span className="font-mono font-semibold tabular-nums text-foreground">{canaryPercent}%</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {[0, 1, 10, 50, 100].map((pct) => (
                <button
                  key={pct}
                  type="button"
                  onClick={() => setCanaryPercent(pct)}
                  className={`px-2.5 py-1 rounded border text-[11px] font-medium tabular-nums ${
                    canaryPercent === pct
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-background text-muted-foreground'
                  }`}
                >
                  {pct}%
                </button>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground">
              {proxyThroughWebsite
                ? 'While Website Proxy is enabled, Nginx canary redirects are safely overridden so every client receives local /media/... responses.'
                : 'Splits direct Cloudinary CDN redirects across sticky visitor buckets.'}
            </p>
          </div>

          <div className="pt-2 border-t space-y-3 text-xs">
            <label className="flex items-center justify-between gap-3">
              <span className="font-medium text-foreground">Team-Only IP Verification Mode</span>
              <FeatureToggleSwitch
                label="Team only serving"
                checked={teamOnlyServing}
                onChange={setTeamOnlyServing}
              />
            </label>
            <div>
              <label className="block font-medium text-muted-foreground mb-1">Team IP Allowlist (comma CIDR/IPs)</label>
              <Input
                value={teamIpsText}
                onChange={(e) => setTeamIpsText(e.target.value)}
                placeholder="10.0.0.0/8, 203.0.113.42"
                className="h-8 text-xs font-mono"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => syncCanaryMutation.mutate()}
                disabled={syncCanaryMutation.isPending}
                className="h-8 text-xs gap-1.5"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Sync Nginx Config
              </Button>
            </div>
          </div>
        </Card>

        {/* Auto-Thresholds + Capacity Cap */}
        <Card className="p-5 border-border/80 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sliders className="h-4 w-4 text-primary" />
              <h3 className="text-sm font-semibold text-foreground">Media Storage Cap & Auto-Thresholds</h3>
            </div>
            <FeatureToggleSwitch
              label="Enable automated disk thresholds"
              checked={autoThresholdsEnabled}
              onChange={setAutoThresholdsEnabled}
            />
          </div>

          <div className="rounded-lg border p-3 bg-muted/20 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-foreground">Local Media Cap (GB)</span>
              <Badge variant="outline" className="text-[10px]">
                {isSuperAdmin ? 'Super Admin Editable' : 'Read-Only (Admin)'}
              </Badge>
            </div>
            <div className="flex items-center gap-3">
              <Input
                type="number"
                step="0.5"
                min={0.5}
                max={10000}
                disabled={!isSuperAdmin}
                value={localDiskCapGb}
                onChange={(e) => setLocalDiskCapGb(Number(e.target.value))}
                className="h-8 w-32 text-xs tabular-nums"
              />
              {health?.mediaStorage && (
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  Used: {health.mediaStorage.formattedUsed} ({health.mediaStorage.usagePercent}%)
                  {health.mediaStorage.minSafeCapFormatted ? ` · Min Safe: ${health.mediaStorage.minSafeCapFormatted}` : ''}
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            <div>
              <label className="block font-medium text-muted-foreground mb-1">Warn Alert (%)</label>
              <Input
                type="number"
                value={warnPct}
                onChange={(e) => setWarnPct(Number(e.target.value))}
                className="h-8 text-xs tabular-nums"
              />
            </div>
            <div>
              <label className="block font-medium text-muted-foreground mb-1">Switch Cloud (%)</label>
              <Input
                type="number"
                value={offloadNewPct}
                onChange={(e) => setOffloadNewPct(Number(e.target.value))}
                className="h-8 text-xs tabular-nums"
              />
            </div>
            <div>
              <label className="block font-medium text-muted-foreground mb-1">Resume Disk (%)</label>
              <Input
                type="number"
                value={resumePct}
                onChange={(e) => setResumePct(Number(e.target.value))}
                className="h-8 text-xs tabular-nums"
              />
            </div>
            <div>
              <label className="block font-medium text-muted-foreground mb-1">Auto-Migrate (%)</label>
              <Input
                type="number"
                value={emergencyPct}
                onChange={(e) => setEmergencyPct(Number(e.target.value))}
                className="h-8 text-xs tabular-nums"
              />
            </div>
            <div>
              <label className="block font-medium text-muted-foreground mb-1">Cold Purge Grace (d)</label>
              <Input
                type="number"
                value={graceDays}
                onChange={(e) => setGraceDays(Number(e.target.value))}
                className="h-8 text-xs tabular-nums"
              />
            </div>
          </div>
        </Card>
      </div>

      {/* 3. Encrypted Credentials Vault */}
      <Card className="p-5 border-border/80 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <KeyRound className="h-4 w-4 text-primary" />
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-foreground">
                  Cloudinary Credentials Vault (AES-256-GCM)
                </h3>
                {creds?.credentialsConfigured ? (
                  <Badge variant="default" className="text-[10px]">
                    Key {creds.keyVersion} Locked
                  </Badge>
                ) : (
                  <Badge variant="secondary" className="text-[10px]">
                    Not Configured
                  </Badge>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                Write-only secret storage. API keys/secrets are never echoed back from the backend or logged.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {creds?.credentialsConfigured && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => (isVaultUnlocked ? setIsVaultUnlocked(false) : setShowUnlockDialog(true))}
                className="h-8 text-xs gap-1.5"
              >
                {isVaultUnlocked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                {isVaultUnlocked ? 'Relock Vault' : 'Unlock to Edit'}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleTestConnection}
              disabled={testCredsMutation.isPending}
              className="h-8 text-xs gap-1.5"
            >
              {testCredsMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" />
              )}
              Test Connection
            </Button>
            {creds?.credentialsConfigured && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleRotate}
                disabled={isVaultLocked || rotateCredsMutation.isPending}
                className="h-8 text-xs gap-1.5"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Rotate Credentials
              </Button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div>
            <label className="block font-medium text-muted-foreground mb-1">Cloud Name</label>
            <Input
              value={cloudName}
              disabled={isVaultLocked}
              onChange={(e) => setCloudName(e.target.value)}
              placeholder="e.g. dxefgwzgz"
              className="h-8 text-xs font-mono"
            />
          </div>
          <div>
            <label className="block font-medium text-muted-foreground mb-1">
              API Key {creds?.apiKeyMasked ? `(${creds.apiKeyMasked})` : ''}
            </label>
            <Input
              type="password"
              value={apiKey}
              disabled={isVaultLocked}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={isVaultLocked ? creds?.apiKeyMasked || 'Locked' : 'Enter new API key'}
              className="h-8 text-xs font-mono"
            />
          </div>
          <div>
            <label className="block font-medium text-muted-foreground mb-1">
              API Secret {creds?.apiSecretMasked ? `(${creds.apiSecretMasked})` : ''}
            </label>
            <Input
              type="password"
              value={apiSecret}
              disabled={isVaultLocked}
              onChange={(e) => setApiSecret(e.target.value)}
              placeholder={isVaultLocked ? creds?.apiSecretMasked || 'Locked' : 'Enter new API secret'}
              className="h-8 text-xs font-mono"
            />
          </div>
        </div>

        {!isVaultLocked && (
          <div className="flex justify-end">
            <Button
              type="button"
              size="sm"
              onClick={handleSaveCredentials}
              disabled={saveCredsMutation.isPending || !cloudName || !apiKey || !apiSecret}
              className="h-8 text-xs gap-1.5"
            >
              <Save className="h-3.5 w-3.5" />
              Encrypt & Save Credentials
            </Button>
          </div>
        )}
      </Card>

      {/* 4. Background Migration Engine */}
      <MigrationEnginePanel />

      {/* Vault Unlock Confirmation Dialog */}
      <Dialog open={showUnlockDialog} onOpenChange={setShowUnlockDialog}>
        <DialogHeader>
          <DialogTitle>Unlock Production Cloud Credentials</DialogTitle>
          <DialogDescription className="text-xs">
            Modifying live Cloudinary credentials can immediately interrupt uploads and proxy origin reads. Type{' '}
            <code className="font-mono font-bold">UNLOCK</code> below to edit or rotate credentials.
          </DialogDescription>
        </DialogHeader>
        <div className="py-2">
          <Input
            value={unlockConfirmText}
            onChange={(e) => setUnlockConfirmText(e.target.value)}
            placeholder="Type UNLOCK to confirm"
            className="h-8 text-xs font-mono"
          />
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => setShowUnlockDialog(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={unlockConfirmText.trim() !== 'UNLOCK'}
            onClick={() => {
              setIsVaultUnlocked(true);
              setShowUnlockDialog(false);
              setUnlockConfirmText('');
            }}
          >
            Unlock Vault
          </Button>
        </DialogFooter>
      </Dialog>
    </div>
  );
}
