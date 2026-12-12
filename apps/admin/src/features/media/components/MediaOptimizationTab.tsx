import { useEffect, useMemo, useState } from 'react';
import { Card } from '../../../components/ui/card';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import {
  CheckCircle2,
  Code2,
  Crop,
  Eye,
  FileImage,
  Gauge,
  Layers,
  Loader2,
  MonitorSmartphone,
  RotateCcw,
  Save,
  SlidersHorizontal,
} from 'lucide-react';
import {
  DEFAULT_MEDIA_TRANSFORMATION_CONFIG,
  MediaTransformPreviewResult,
  MediaTransformationConfig,
} from '../service/media.service';
import { useMediaSettingsQuery } from '../hook/useMediaQuery';
import {
  usePreviewTransformationMutation,
  useUpdateMediaSettingsMutation,
} from '../hook/useMediaMutation';
import { FeatureToggleSwitch } from './FeatureToggleSwitch';

type PresetOption = 'original' | 'thumb' | 'card' | 'hero' | 'avatar';

const PRESET_SPECS: Array<{
  preset: 'thumb' | 'card' | 'hero' | 'avatar';
  bounds: string;
  fit: string;
  usage: string;
}> = [
  { preset: 'thumb', bounds: '480 x 480 px', fit: 'inside', usage: 'Grid thumbnails and chat previews' },
  { preset: 'card', bounds: '640 x 480 px', fit: 'inside', usage: 'Feed & search result listing cards' },
  { preset: 'hero', bounds: '1600 x 900 px', fit: 'inside', usage: 'Listing gallery & homepage banners' },
  { preset: 'avatar', bounds: '320 x 320 px', fit: 'cover (auto)', usage: 'User profile & seller avatars' },
];

function buildCloudinaryPreviewArray(
  cfg: MediaTransformationConfig,
  preset: PresetOption
): Array<Record<string, unknown>> {
  const steps: Array<Record<string, unknown>> = [];

  if (preset !== 'original') {
    const map: Record<Exclude<PresetOption, 'original'>, Record<string, unknown>> = {
      thumb: { width: 480, height: 480, crop: 'limit' },
      card: { width: 640, height: 480, crop: 'limit' },
      hero: { width: 1600, height: 900, crop: 'limit' },
      avatar: { width: 320, height: 320, crop: 'fill', gravity: 'auto' },
    };
    steps.push(map[preset]);
  } else if (cfg.resizing.enabled) {
    steps.push({
      ...(cfg.resizing.width ? { width: cfg.resizing.width } : {}),
      ...(cfg.resizing.height ? { height: cfg.resizing.height } : {}),
      crop: cfg.resizing.crop,
      ...(['fill', 'crop', 'thumb'].includes(cfg.resizing.crop) ? { gravity: cfg.resizing.gravity } : {}),
    });
  }

  if (cfg.effects.enabled) {
    if (cfg.effects.angle !== 0) steps.push({ angle: cfg.effects.angle });
    if (cfg.effects.grayscale) steps.push({ effect: 'grayscale' });
    if (cfg.effects.blur > 0) steps.push({ effect: `blur:${cfg.effects.blur}` });
    if (cfg.effects.sharpen > 0) steps.push({ effect: `sharpen:${cfg.effects.sharpen}` });
    if (cfg.effects.brightness !== 0) steps.push({ effect: `brightness:${cfg.effects.brightness}` });
    if (cfg.effects.contrast !== 0) steps.push({ effect: `contrast:${cfg.effects.contrast}` });
    if (cfg.effects.outline.enabled) {
      steps.push({ effect: `outline:${cfg.effects.outline.width}`, color: cfg.effects.outline.color });
    }
  }

  if (cfg.overlay.enabled) {
    if (cfg.overlay.mode === 'image' && cfg.overlay.imagePublicId) {
      steps.push({
        overlay: cfg.overlay.imagePublicId.replace(/\//g, ':'),
        gravity: cfg.overlay.gravity,
        opacity: cfg.overlay.opacity,
      });
    } else {
      steps.push({
        overlay: {
          font_family: 'Arial',
          font_size: cfg.overlay.fontSize,
          text: cfg.overlay.text || 'BLX Orbit',
        },
        color: cfg.overlay.color,
        gravity: cfg.overlay.gravity,
        opacity: cfg.overlay.opacity,
      });
    }
  }

  if (cfg.optimization.enabled) {
    steps.push({
      quality: cfg.optimization.smartCompression ? cfg.optimization.quality : String(cfg.optimization.quality),
      ...(cfg.optimization.stripMetadata ? { flags: 'strip_profile' } : {}),
    });
  }

  if (cfg.formatConversion.enabled) {
    steps.push({ fetch_format: cfg.formatConversion.format });
  }

  if (cfg.responsive.enabled && cfg.responsive.dprAuto) {
    steps.push({ dpr: 'auto' });
  }

  return steps;
}

export function MediaOptimizationTab() {
  const { data: settings, isLoading } = useMediaSettingsQuery();
  const updateSettings = useUpdateMediaSettingsMutation();
  const previewMutation = usePreviewTransformationMutation();

  const [config, setConfig] = useState<MediaTransformationConfig>(DEFAULT_MEDIA_TRANSFORMATION_CONFIG);
  const [breakpointsText, setBreakpointsText] = useState('320, 640, 960, 1280');
  const [previewPreset, setPreviewPreset] = useState<PresetOption>('original');
  const [previewResult, setPreviewResult] = useState<MediaTransformPreviewResult | null>(null);
  const [showSdkJson, setShowSdkJson] = useState(true);

  useEffect(() => {
    if (!settings) return;
    if (settings.transformationConfig) {
      setConfig(settings.transformationConfig);
      setBreakpointsText((settings.transformationConfig.responsive?.breakpoints || [320, 640, 960, 1280]).join(', '));
    } else {
      setConfig({
        ...DEFAULT_MEDIA_TRANSFORMATION_CONFIG,
        resizing: {
          ...DEFAULT_MEDIA_TRANSFORMATION_CONFIG.resizing,
          width: settings.maxResizeWidth || 1600,
          height: settings.maxResizeHeight || 1200,
        },
        formatConversion: {
          enabled: true,
          format: settings.optimizationFormat || 'webp',
        },
        optimization: {
          ...DEFAULT_MEDIA_TRANSFORMATION_CONFIG.optimization,
          quality: settings.optimizationQuality || 80,
          smartCompression: settings.smartCompression ?? true,
        },
      });
    }
  }, [settings]);

  const compiledSdkSteps = useMemo(
    () => buildCloudinaryPreviewArray(config, previewPreset),
    [config, previewPreset]
  );

  const runLivePreview = (targetPreset: PresetOption = previewPreset) => {
    previewMutation.mutate(
      {
        preset: targetPreset === 'original' ? undefined : targetPreset,
        transformationConfig: config,
      },
      {
        onSuccess: (res) => setPreviewResult(res),
      }
    );
  };

  const handleSave = () => {
    const parsedBreakpoints = breakpointsText
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n >= 100 && n <= 3840);

    const nextConfig: MediaTransformationConfig = {
      ...config,
      responsive: {
        ...config.responsive,
        breakpoints: parsedBreakpoints.length > 0 ? Array.from(new Set(parsedBreakpoints)).sort((a, b) => a - b) : [320, 640, 960, 1280],
      },
    };

    updateSettings.mutate({
      transformationConfig: nextConfig,
    });
  };

  const handleReset = () => {
    setConfig(DEFAULT_MEDIA_TRANSFORMATION_CONFIG);
    setBreakpointsText(DEFAULT_MEDIA_TRANSFORMATION_CONFIG.responsive.breakpoints.join(', '));
  };

  const togglePresetGeneration = (preset: 'thumb' | 'card' | 'hero' | 'avatar') => {
    const exists = config.responsive.generatePresets.includes(preset);
    const next = exists
      ? config.responsive.generatePresets.filter((p) => p !== preset)
      : [...config.responsive.generatePresets, preset];
    if (next.length === 0) return;
    setConfig((prev) => ({
      ...prev,
      responsive: { ...prev.responsive, generatePresets: next },
    }));
  };

  if (isLoading && !settings) {
    return (
      <Card className="p-10 text-center text-sm text-muted-foreground">
        Loading transformation pipeline configuration...
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      {/* Top Action Header */}
      <Card className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-4 border-border/80">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-primary" />
            <h2 className="text-sm font-semibold text-foreground">Unified Transformation Studio</h2>
            <Badge variant="outline" className="text-[11px] font-medium">
              Sharp Disk + Cloudinary Parity
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Each capability below toggles independently. Saving updates both the local Sharp worker pipeline and signed Cloudinary transforms without altering database URLs.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button variant="outline" size="sm" onClick={handleReset} className="h-8 text-xs gap-1.5">
            <RotateCcw className="h-3.5 w-3.5" />
            Reset
          </Button>
          <Button
            size="sm"
            onClick={handleSave}
            disabled={updateSettings.isPending}
            className="h-8 text-xs gap-1.5 font-medium"
          >
            {updateSettings.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            Save Transformation Policy
          </Button>
        </div>
      </Card>

      {/* Main Split: 6 Modular Toggleable Feature Cards + Sticky Live Workbench */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className="xl:col-span-7 space-y-4">
          {/* 1. Resizing and Cropping */}
          <Card className="p-4 border-border/80 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="h-8 w-8 rounded-lg bg-muted/60 flex items-center justify-center">
                  <Crop className="h-4 w-4 text-foreground" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Resizing & Cropping</h3>
                  <p className="text-xs text-muted-foreground">Constrain max bounding box, crop mode, and focal gravity</p>
                </div>
              </div>
              <FeatureToggleSwitch
                label="Toggle resizing and cropping"
                checked={config.resizing.enabled}
                onChange={(enabled) =>
                  setConfig((prev) => ({ ...prev, resizing: { ...prev.resizing, enabled } }))
                }
              />
            </div>

            {config.resizing.enabled && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t text-xs">
                <div>
                  <label className="block font-medium text-muted-foreground mb-1">Width (px)</label>
                  <Input
                    type="number"
                    min={16}
                    max={4096}
                    value={config.resizing.width ?? ''}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        resizing: {
                          ...prev.resizing,
                          width: e.target.value ? Number(e.target.value) : null,
                        },
                      }))
                    }
                    className="h-8 text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-medium text-muted-foreground mb-1">Height (px)</label>
                  <Input
                    type="number"
                    min={16}
                    max={4096}
                    value={config.resizing.height ?? ''}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        resizing: {
                          ...prev.resizing,
                          height: e.target.value ? Number(e.target.value) : null,
                        },
                      }))
                    }
                    className="h-8 text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-medium text-muted-foreground mb-1">Crop Mode</label>
                  <select
                    value={config.resizing.crop}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        resizing: {
                          ...prev.resizing,
                          crop: e.target.value as MediaTransformationConfig['resizing']['crop'],
                        },
                      }))
                    }
                    className="w-full h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                  >
                    <option value="limit">limit (fit inside)</option>
                    <option value="fill">fill (exact cover)</option>
                    <option value="fit">fit (aspect scale)</option>
                    <option value="scale">scale (stretch)</option>
                    <option value="crop">crop (exact extract)</option>
                    <option value="thumb">thumb (smart crop)</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-muted-foreground mb-1">Gravity</label>
                  <select
                    value={config.resizing.gravity}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        resizing: {
                          ...prev.resizing,
                          gravity: e.target.value as MediaTransformationConfig['resizing']['gravity'],
                        },
                      }))
                    }
                    className="w-full h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                  >
                    <option value="auto">auto (salient focus)</option>
                    <option value="center">center</option>
                    <option value="north">north</option>
                    <option value="south">south</option>
                    <option value="east">east</option>
                    <option value="west">west</option>
                  </select>
                </div>
              </div>
            )}
          </Card>

          {/* 2. Format Conversion */}
          <Card className="p-4 border-border/80 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="h-8 w-8 rounded-lg bg-muted/60 flex items-center justify-center">
                  <FileImage className="h-4 w-4 text-foreground" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Format Conversion</h3>
                  <p className="text-xs text-muted-foreground">Convert incoming disk assets & CDN delivery to modern formats</p>
                </div>
              </div>
              <FeatureToggleSwitch
                label="Toggle format conversion"
                checked={config.formatConversion.enabled}
                onChange={(enabled) =>
                  setConfig((prev) => ({ ...prev, formatConversion: { ...prev.formatConversion, enabled } }))
                }
              />
            </div>

            {config.formatConversion.enabled && (
              <div className="pt-2 border-t flex flex-wrap gap-2">
                {(['auto', 'webp', 'avif', 'jpeg', 'png'] as const).map((fmt) => {
                  const active = config.formatConversion.format === fmt;
                  return (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() =>
                        setConfig((prev) => ({
                          ...prev,
                          formatConversion: { ...prev.formatConversion, format: fmt },
                        }))
                      }
                      className={`px-3 py-1.5 rounded-md border text-xs font-medium transition-colors ${
                        active
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-border bg-background text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {fmt === 'auto' ? 'Auto (f_auto / WebP)' : fmt.toUpperCase()}
                    </button>
                  );
                })}
              </div>
            )}
          </Card>

          {/* 3. Effects and Filters */}
          <Card className="p-4 border-border/80 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="h-8 w-8 rounded-lg bg-muted/60 flex items-center justify-center">
                  <SlidersHorizontal className="h-4 w-4 text-foreground" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Effects & Filters</h3>
                  <p className="text-xs text-muted-foreground">Rotation angle, tone adjustments, grayscale, sharpen, and outline border</p>
                </div>
              </div>
              <FeatureToggleSwitch
                label="Toggle image effects and filters"
                checked={config.effects.enabled}
                onChange={(enabled) =>
                  setConfig((prev) => ({ ...prev, effects: { ...prev.effects, enabled } }))
                }
              />
            </div>

            {config.effects.enabled && (
              <div className="space-y-3 pt-2 border-t text-xs">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block font-medium text-muted-foreground mb-1">Angle (deg)</label>
                    <Input
                      type="number"
                      min={-360}
                      max={360}
                      value={config.effects.angle}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          effects: { ...prev.effects, angle: Number(e.target.value || 0) },
                        }))
                      }
                      className="h-8 text-xs tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-muted-foreground mb-1">Brightness (-99..100)</label>
                    <Input
                      type="number"
                      min={-99}
                      max={100}
                      value={config.effects.brightness}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          effects: { ...prev.effects, brightness: Number(e.target.value || 0) },
                        }))
                      }
                      className="h-8 text-xs tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-muted-foreground mb-1">Contrast (-100..100)</label>
                    <Input
                      type="number"
                      min={-100}
                      max={100}
                      value={config.effects.contrast}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          effects: { ...prev.effects, contrast: Number(e.target.value || 0) },
                        }))
                      }
                      className="h-8 text-xs tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-muted-foreground mb-1">Blur (0..2000)</label>
                    <Input
                      type="number"
                      min={0}
                      max={2000}
                      value={config.effects.blur}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          effects: { ...prev.effects, blur: Number(e.target.value || 0) },
                        }))
                      }
                      className="h-8 text-xs tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-muted-foreground mb-1">Sharpen (0..400)</label>
                    <Input
                      type="number"
                      min={0}
                      max={400}
                      value={config.effects.sharpen}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          effects: { ...prev.effects, sharpen: Number(e.target.value || 0) },
                        }))
                      }
                      className="h-8 text-xs tabular-nums"
                    />
                  </div>
                  <div className="flex items-end pb-1.5">
                    <label className="flex items-center justify-between w-full gap-2 px-2.5 h-8 rounded-md border bg-muted/20">
                      <span className="font-medium text-foreground">Grayscale</span>
                      <FeatureToggleSwitch
                        label="Grayscale"
                        checked={config.effects.grayscale}
                        onChange={(grayscale) =>
                          setConfig((prev) => ({ ...prev, effects: { ...prev.effects, grayscale } }))
                        }
                      />
                    </label>
                  </div>
                </div>

                {/* Outline Border Sub-section */}
                <div className="rounded-lg border p-3 bg-muted/20 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <FeatureToggleSwitch
                      label="Enable border outline"
                      checked={config.effects.outline.enabled}
                      onChange={(enabled) =>
                        setConfig((prev) => ({
                          ...prev,
                          effects: { ...prev.effects, outline: { ...prev.effects.outline, enabled } },
                        }))
                      }
                    />
                    <span className="font-medium text-foreground">Outline Frame Border</span>
                  </div>
                  {config.effects.outline.enabled && (
                    <div className="flex items-center gap-2">
                      <Input
                        type="number"
                        min={1}
                        max={50}
                        value={config.effects.outline.width}
                        onChange={(e) =>
                          setConfig((prev) => ({
                            ...prev,
                            effects: {
                              ...prev.effects,
                              outline: { ...prev.effects.outline, width: Number(e.target.value || 6) },
                            },
                          }))
                        }
                        className="h-7 w-16 text-xs tabular-nums"
                      />
                      <Input
                        type="text"
                        value={config.effects.outline.color}
                        onChange={(e) =>
                          setConfig((prev) => ({
                            ...prev,
                            effects: {
                              ...prev.effects,
                              outline: { ...prev.effects.outline, color: e.target.value },
                            },
                          }))
                        }
                        placeholder="#8B4513"
                        className="h-7 w-24 font-mono text-xs"
                      />
                    </div>
                  )}
                </div>
              </div>
            )}
          </Card>

          {/* 4. Text & Image Overlay / Watermark */}
          <Card className="p-4 border-border/80 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="h-8 w-8 rounded-lg bg-muted/60 flex items-center justify-center">
                  <Layers className="h-4 w-4 text-foreground" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Text & Image Overlay (Watermark)</h3>
                  <p className="text-xs text-muted-foreground">Stamp brand mark, custom text, or image badge on processed photos</p>
                </div>
              </div>
              <FeatureToggleSwitch
                label="Toggle watermark overlay"
                checked={config.overlay.enabled}
                onChange={(enabled) =>
                  setConfig((prev) => ({ ...prev, overlay: { ...prev.overlay, enabled } }))
                }
              />
            </div>

            {config.overlay.enabled && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t text-xs">
                <div>
                  <label className="block font-medium text-muted-foreground mb-1">Overlay Type</label>
                  <select
                    value={config.overlay.mode}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        overlay: {
                          ...prev.overlay,
                          mode: e.target.value as MediaTransformationConfig['overlay']['mode'],
                        },
                      }))
                    }
                    className="w-full h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                  >
                    <option value="brand_svg">BLX Orbit Brand Mark</option>
                    <option value="text">Custom Text Layer</option>
                    <option value="image">Image Overlay (Public ID)</option>
                  </select>
                </div>

                {config.overlay.mode === 'image' ? (
                  <div className="sm:col-span-2">
                    <label className="block font-medium text-muted-foreground mb-1">Overlay Public ID</label>
                    <Input
                      value={config.overlay.imagePublicId}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          overlay: { ...prev.overlay, imagePublicId: e.target.value },
                        }))
                      }
                      placeholder="system/watermark-badge"
                      className="h-8 text-xs font-mono"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block font-medium text-muted-foreground mb-1">Watermark Text</label>
                    <Input
                      value={config.overlay.text}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          overlay: { ...prev.overlay, text: e.target.value },
                        }))
                      }
                      placeholder="BLX Orbit"
                      className="h-8 text-xs"
                    />
                  </div>
                )}

                <div>
                  <label className="block font-medium text-muted-foreground mb-1">Position Gravity</label>
                  <select
                    value={config.overlay.gravity}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        overlay: {
                          ...prev.overlay,
                          gravity: e.target.value as MediaTransformationConfig['overlay']['gravity'],
                        },
                      }))
                    }
                    className="w-full h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                  >
                    <option value="south_east">Bottom Right</option>
                    <option value="south_west">Bottom Left</option>
                    <option value="north_east">Top Right</option>
                    <option value="north_west">Top Left</option>
                    <option value="center">Center</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-muted-foreground mb-1">Opacity (10..100%)</label>
                  <Input
                    type="number"
                    min={10}
                    max={100}
                    value={config.overlay.opacity}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        overlay: { ...prev.overlay, opacity: Number(e.target.value || 75) },
                      }))
                    }
                    className="h-8 text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-medium text-muted-foreground mb-1">Font Size (px) & Color</label>
                  <div className="flex gap-2">
                    <Input
                      type="number"
                      min={12}
                      max={120}
                      value={config.overlay.fontSize}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          overlay: { ...prev.overlay, fontSize: Number(e.target.value || 24) },
                        }))
                      }
                      className="h-8 w-20 text-xs tabular-nums"
                    />
                    <Input
                      type="text"
                      value={config.overlay.color}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          overlay: { ...prev.overlay, color: e.target.value },
                        }))
                      }
                      className="h-8 font-mono text-xs"
                    />
                  </div>
                </div>
              </div>
            )}
          </Card>

          {/* 5. Image Optimization */}
          <Card className="p-4 border-border/80 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="h-8 w-8 rounded-lg bg-muted/60 flex items-center justify-center">
                  <Gauge className="h-4 w-4 text-foreground" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Image Optimization</h3>
                  <p className="text-xs text-muted-foreground">Perceptual quality encoding, EXIF stripping, and progressive scan</p>
                </div>
              </div>
              <FeatureToggleSwitch
                label="Toggle image optimization"
                checked={config.optimization.enabled}
                onChange={(enabled) =>
                  setConfig((prev) => ({ ...prev, optimization: { ...prev.optimization, enabled } }))
                }
              />
            </div>

            {config.optimization.enabled && (
              <div className="space-y-3 pt-2 border-t text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium text-muted-foreground mb-1">Quality Preset / Level</label>
                    <select
                      value={typeof config.optimization.quality === 'number' ? 'numeric' : config.optimization.quality}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          optimization: {
                            ...prev.optimization,
                            quality:
                              e.target.value === 'numeric'
                                ? 80
                                : (e.target.value as MediaTransformationConfig['optimization']['quality']),
                          },
                        }))
                      }
                      className="w-full h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                    >
                      <option value="numeric">Custom Numeric Quality</option>
                      <option value="auto">Cloudinary q_auto (Balanced ~80)</option>
                      <option value="auto:best">q_auto:best (~92)</option>
                      <option value="auto:good">q_auto:good (~82)</option>
                      <option value="auto:eco">q_auto:eco (~68)</option>
                      <option value="auto:low">q_auto:low (~52)</option>
                    </select>
                  </div>

                  {typeof config.optimization.quality === 'number' && (
                    <div>
                      <div className="flex justify-between mb-1">
                        <label className="font-medium text-muted-foreground">Numeric Quality</label>
                        <span className="font-mono font-semibold tabular-nums text-foreground">
                          {config.optimization.quality}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={10}
                        max={100}
                        value={config.optimization.quality}
                        onChange={(e) =>
                          setConfig((prev) => ({
                            ...prev,
                            optimization: { ...prev.optimization, quality: Number(e.target.value) },
                          }))
                        }
                        className="w-full accent-primary"
                      />
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <label className="flex items-center justify-between gap-2 p-2.5 rounded-lg border bg-muted/20">
                    <span className="font-medium text-foreground">Strip EXIF / GPS</span>
                    <FeatureToggleSwitch
                      label="Strip EXIF"
                      checked={config.optimization.stripMetadata}
                      onChange={(stripMetadata) =>
                        setConfig((prev) => ({
                          ...prev,
                          optimization: { ...prev.optimization, stripMetadata },
                        }))
                      }
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 p-2.5 rounded-lg border bg-muted/20">
                    <span className="font-medium text-foreground">Progressive Scan</span>
                    <FeatureToggleSwitch
                      label="Progressive scan"
                      checked={config.optimization.progressive}
                      onChange={(progressive) =>
                        setConfig((prev) => ({
                          ...prev,
                          optimization: { ...prev.optimization, progressive },
                        }))
                      }
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 p-2.5 rounded-lg border bg-muted/20">
                    <span className="font-medium text-foreground">Smart Compression</span>
                    <FeatureToggleSwitch
                      label="Smart compression"
                      checked={config.optimization.smartCompression}
                      onChange={(smartCompression) =>
                        setConfig((prev) => ({
                          ...prev,
                          optimization: { ...prev.optimization, smartCompression },
                        }))
                      }
                    />
                  </label>
                </div>
              </div>
            )}
          </Card>

          {/* 6. Responsive Image Settings */}
          <Card className="p-4 border-border/80 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="h-8 w-8 rounded-lg bg-muted/60 flex items-center justify-center">
                  <MonitorSmartphone className="h-4 w-4 text-foreground" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Responsive Image Settings</h3>
                  <p className="text-xs text-muted-foreground">Named disk cache presets, srcset widths, and auto-DPR delivery</p>
                </div>
              </div>
              <FeatureToggleSwitch
                label="Toggle responsive image settings"
                checked={config.responsive.enabled}
                onChange={(enabled) =>
                  setConfig((prev) => ({ ...prev, responsive: { ...prev.responsive, enabled } }))
                }
              />
            </div>

            {config.responsive.enabled && (
              <div className="space-y-3 pt-2 border-t text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium text-muted-foreground mb-1">Breakpoints (comma px)</label>
                    <Input
                      value={breakpointsText}
                      onChange={(e) => setBreakpointsText(e.target.value)}
                      placeholder="320, 640, 960, 1280"
                      className="h-8 text-xs font-mono"
                    />
                  </div>
                  <div className="flex items-end">
                    <label className="flex items-center justify-between w-full gap-2 px-3 h-8 rounded-md border bg-muted/20">
                      <span className="font-medium text-foreground">Auto DPR (`dpr: auto`)</span>
                      <FeatureToggleSwitch
                        label="Auto DPR"
                        checked={config.responsive.dprAuto}
                        onChange={(dprAuto) =>
                          setConfig((prev) => ({ ...prev, responsive: { ...prev.responsive, dprAuto } }))
                        }
                      />
                    </label>
                  </div>
                </div>

                <div>
                  <span className="block font-medium text-muted-foreground mb-1.5">Active Named Presets</span>
                  <div className="flex flex-wrap gap-2">
                    {(['thumb', 'card', 'hero', 'avatar'] as const).map((p) => {
                      const active = config.responsive.generatePresets.includes(p);
                      return (
                        <button
                          key={p}
                          type="button"
                          onClick={() => togglePresetGeneration(p)}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium ${
                            active
                              ? 'border-primary bg-primary/10 text-primary'
                              : 'border-border bg-background text-muted-foreground'
                          }`}
                        >
                          {active && <CheckCircle2 className="h-3 w-3" />}
                          {p}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </Card>
        </div>

        {/* Sticky Live Preview Workbench + Compiled SDK Inspector */}
        <div className="xl:col-span-5 space-y-4 xl:sticky xl:top-4">
          <Card className="p-4 border-border/80 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Eye className="h-4 w-4 text-primary" />
                <h3 className="text-sm font-semibold text-foreground">Live Pipeline Preview</h3>
              </div>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => runLivePreview(previewPreset)}
                disabled={previewMutation.isPending}
                className="h-7 text-xs gap-1.5"
              >
                {previewMutation.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Eye className="h-3.5 w-3.5" />
                )}
                Render Sample
              </Button>
            </div>

            {/* Preset Switcher */}
            <div className="flex flex-wrap gap-1.5">
              {(['original', 'thumb', 'card', 'hero', 'avatar'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => {
                    setPreviewPreset(p);
                    if (previewResult) runLivePreview(p);
                  }}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
                    previewPreset === p
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-background text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>

            {/* Rendered Preview Canvas */}
            <div className="rounded-lg border bg-muted/30 min-h-[220px] flex items-center justify-center overflow-hidden p-3">
              {previewResult?.previewDataUrl ? (
                <img
                  src={previewResult.previewDataUrl}
                  alt="Transformation preview"
                  className="max-h-64 w-auto rounded object-contain shadow-sm"
                />
              ) : (
                <div className="text-center space-y-2 py-8 px-4">
                  <p className="text-xs text-muted-foreground">
                    Click <span className="font-semibold text-foreground">Render Sample</span> to process a real asset through Sharp with your active switches.
                  </p>
                </div>
              )}
            </div>

            {previewResult && (
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="rounded-md border p-2.5 bg-muted/20">
                  <div className="text-muted-foreground">Output</div>
                  <div className="font-semibold tabular-nums text-foreground">
                    {previewResult.width} x {previewResult.height}
                  </div>
                </div>
                <div className="rounded-md border p-2.5 bg-muted/20">
                  <div className="text-muted-foreground">Size Delta</div>
                  <div className="font-semibold tabular-nums text-emerald-600">
                    {(previewResult.transformedBytes / 1024).toFixed(1)} KB ({previewResult.savingsPercent > 0 ? `-${previewResult.savingsPercent}%` : `+${Math.abs(previewResult.savingsPercent)}%`})
                  </div>
                </div>
                <div className="rounded-md border p-2.5 bg-muted/20">
                  <div className="text-muted-foreground">Format</div>
                  <div className="font-semibold uppercase text-foreground">{previewResult.format}</div>
                </div>
              </div>
            )}

            {/* Decoupled Spec Readout */}
            <div className="border-t pt-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-foreground flex items-center gap-1.5">
                  <Code2 className="h-3.5 w-3.5 text-muted-foreground" />
                  Compiled Transformation Steps
                </span>
                <button
                  type="button"
                  onClick={() => setShowSdkJson((s) => !s)}
                  className="text-[11px] text-primary hover:underline"
                >
                  {showSdkJson ? 'Hide spec' : 'Inspect spec'}
                </button>
              </div>
              {showSdkJson && (
                <pre className="rounded-md border bg-muted/40 p-2.5 text-[11px] font-mono text-foreground overflow-x-auto max-h-56 leading-relaxed">
                  {JSON.stringify({ transformation: compiledSdkSteps }, null, 2)}
                </pre>
              )}
            </div>
          </Card>

          {/* Compact Preset Contract Matrix */}
          <Card className="p-4 border-border/80 space-y-3">
            <h3 className="text-xs font-semibold text-foreground">Named Preset Bounds</h3>
            <div className="divide-y text-xs border rounded-lg">
              {PRESET_SPECS.map((item) => (
                <div key={item.preset} className="flex items-center justify-between gap-3 px-3 py-2">
                  <div>
                    <code className="font-mono font-semibold text-primary">{item.preset}</code>
                    <p className="text-[11px] text-muted-foreground">{item.usage}</p>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-mono tabular-nums text-foreground">{item.bounds}</div>
                    <div className="text-[11px] text-muted-foreground">{item.fit}</div>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
