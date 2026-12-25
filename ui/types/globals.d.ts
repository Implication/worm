// Ambient globals the client attaches to window at runtime (debug hooks,
// CDN-loaded audio lib, webkit-prefixed audio context).
interface Window {
  Tone?: any;
  webkitAudioContext?: typeof AudioContext;
  __voxelDebug?: () => any;
  __voxelStep?: (n?: number, dt?: number, t0Base?: number | null) => void;
  __voxelScene?: () => any;
  // worm#129 (B2): dev-only perf probes (inert unless the harness calls them).
  __perfStats?: () => any;
  __sceneCensus?: () => any;
  __decorBatches?: () => any;
  __fairyTwinkle?: () => { bulbs: number; icicles: number; sampleDelta: number } | null;
  __perfQuiesceDreams?: () => { quiesced: boolean; had: boolean };
  __cloudDebug?: () => any;
  __forceBolt?: () => void;
  __hurricaneDebug?: () => any;
  __hurricanePlace?: (i: number, x: number, z: number) => boolean;
  __xmasFolkDebug?: () => any;
  __castCharactersDebug?: () => any;
  // worm#330: per-resident occupancy audit (QA hook; inert unless called).
  __residentAudit?: () => {
    hasWorld: boolean;
    count: number;
    violations: any[];
    list: any[];
  };
  __xmasTrainDebug?: () => any;
  // issue #251: weather-recovery probe (snow cover, chimney puffs).
  __xmasWeatherDebug?: () => any;
  __arcticDebug?: () => any;
  __arcticDay?: (phase?: number | null) => void;
  __worldFeed?: () => any;
  // worm#150: portable replay envelope hooks (evidence + harness; inert unless called).
  __replayExport?: () => { ok: boolean; envelope?: any; error?: { code: string; message: string } };
  __replayImport?: (raw: string | any) => { ok: boolean; end?: number; error?: { code: string; message: string } };
  __replayExit?: () => boolean;
  __replayDigest?: (tick: number) => string | null;
  __replayLiveDigest?: () => string;
  __replayState?: () => { reviewing: boolean; mode: string; tick: number; maxTick: number; historyLoaded: boolean };
  // worm#192 (H7): loaded-site watch probe (bounded candidate state).
  __siteWatchDebug?: () => any;
  __tunerState?: () => any;
  __tunerToggle?: () => Promise<boolean>;
  __tunerPreset?: () => string;
  // worm#148: camera-bookmark + anchor-inspector probes (inert unless called).
  __tunerBookmarks?: () => { available: boolean; session: any; bookmarks: any[]; anchors: any[] };
  __tunerBookmarkCapture?: (name: string, subject?: any) => any;
  __tunerBookmarkApply?: (ref: string | any) => any;
  __tunerBookmarkCancel?: () => any;
  __tunerBookmarkExport?: (ref: string | any) => string | null;
  __tunerAnchors?: () => any[];
}
