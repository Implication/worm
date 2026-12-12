// Ambient globals the client attaches to window at runtime (debug hooks,
// CDN-loaded audio lib, webkit-prefixed audio context).
interface Window {
  Tone?: any;
  webkitAudioContext?: typeof AudioContext;
  __voxelDebug?: () => any;
  __voxelStep?: (n?: number, dt?: number, t0Base?: number | null) => void;
  __cloudDebug?: () => any;
  __forceBolt?: () => void;
  __hurricaneDebug?: () => any;
  __hurricanePlace?: (i: number, x: number, z: number) => boolean;
  __worldFeed?: () => any;
  __tunerState?: () => any;
  __tunerToggle?: () => Promise<boolean>;
  __tunerPreset?: () => string;
}
